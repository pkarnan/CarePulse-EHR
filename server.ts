import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import {
  buildClarityLabOrder,
  parseFhirR4LabPayload,
  parseHl7V2OruPayload,
  validateClarityLabBaseUrl,
} from './server/claritylab.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
let expectedProjectId = '';
if (fs.existsSync(firebaseConfigPath)) {
  try {
    const rawCfg = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8')) as { projectId?: string };
    expectedProjectId = rawCfg.projectId ?? '';
  } catch {
    expectedProjectId = '';
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

function parseBearerAuth(req: Request): AuthenticatedUser | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  try {
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf-8');
    const claims = JSON.parse(payloadJson) as {
      aud?: string;
      sub?: string;
      exp?: number;
      email?: string;
      email_verified?: boolean;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (!claims.sub || typeof claims.sub !== 'string') return null;
    if (typeof claims.exp !== 'number' || claims.exp < nowSec) return null;
    if (expectedProjectId && claims.aud !== expectedProjectId) return null;
    if (claims.email_verified !== true) return null;
    return {
      uid: claims.sub,
      email: typeof claims.email === 'string' ? claims.email : '',
      emailVerified: true,
    };
  } catch {
    return null;
  }
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = parseBearerAuth(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in with a verified Google account.' });
    return;
  }
  (req as Request & { authUser?: AuthenticatedUser }).authUser = user;
  next();
}

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '6mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'carepulse-ehr' });
  });

  app.post('/api/ai/diagnose', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const reportTitle = typeof body.reportTitle === 'string' ? body.reportTitle.trim() : '';
      const reportInputText = typeof body.reportInputText === 'string' ? body.reportInputText.trim() : '';
      const patientSummary = typeof body.patientSummary === 'string' ? body.patientSummary.trim().slice(0, 1000) : '';
      const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      const imageMimeType = typeof body.imageMimeType === 'string' ? body.imageMimeType.trim() : '';

      if (reportTitle.length < 2 || reportTitle.length > 140) {
        res.status(400).json({ error: 'Report title must be between 2 and 140 characters.' });
        return;
      }
      if (reportInputText.length < 1 && !imageBase64) {
        res.status(400).json({ error: 'Provide diagnostic report text or upload a report image.' });
        return;
      }
      if (reportInputText.length > 4000) {
        res.status(400).json({ error: 'Report text cannot exceed 4,000 characters.' });
        return;
      }
      if (imageBase64) {
        if (!ALLOWED_IMAGE_MIMES.has(imageMimeType)) {
          res.status(400).json({ error: 'Uploaded image must be PNG, JPEG, or WebP.' });
          return;
        }
        if (imageBase64.length > 5_000_000) {
          res.status(400).json({ error: 'Uploaded image exceeds maximum size limit.' });
          return;
        }
      }

      const ai = getGeminiClient();
      const promptText = [
        `Analyze the following patient diagnostic report for clinical decision support.`,
        `Report Title: ${reportTitle}`,
        patientSummary ? `Patient Clinical Context: ${patientSummary}` : '',
        reportInputText ? `Report Findings / Lab Values:\n${reportInputText}` : 'See attached clinical report image.',
      ]
        .filter(Boolean)
        .join('\n\n');

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imageBase64) {
        parts.push({
          inlineData: {
            mimeType: imageMimeType,
            data: imageBase64,
          },
        });
      }
      parts.push({ text: promptText });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction:
            'You are a clinical diagnostic decision-support assistant for an Electronic Health Record (EHR) system. ' +
            'Extract key abnormal and normal biomarkers, assign a realistic clinical risk level (low, moderate, high, critical), ' +
            'provide concise differential insights and recommended next steps, and keep language clear and medically grounded. ' +
            'Always frame findings as decision-support requiring licensed clinician sign-off.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              riskLevel: {
                type: Type.STRING,
                description: 'Must be one of: low, moderate, high, critical',
              },
              summary: {
                type: Type.STRING,
                description: 'Concise 2-3 sentence clinical synthesis of the report.',
              },
              primaryFindings: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    parameter: { type: Type.STRING },
                    value: { type: Type.STRING },
                    status: {
                      type: Type.STRING,
                      description: 'Must be one of: normal, borderline, abnormal',
                    },
                    explanation: { type: Type.STRING },
                  },
                  required: ['parameter', 'value', 'status', 'explanation'],
                },
              },
              differentialInsights: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              recommendedActions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              suggestedFollowUpWindow: {
                type: Type.STRING,
                description: 'Recommended follow-up timeframe, e.g., Within 48 hours or Routine 3-month checkup.',
              },
            },
            required: [
              'riskLevel',
              'summary',
              'primaryFindings',
              'differentialInsights',
              'recommendedActions',
              'suggestedFollowUpWindow',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        riskLevel?: string;
        summary?: string;
        primaryFindings?: Array<{ parameter: string; value: string; status: string; explanation: string }>;
        differentialInsights?: string[];
        recommendedActions?: string[];
        suggestedFollowUpWindow?: string;
      };

      const validRiskLevels = new Set(['low', 'moderate', 'high', 'critical']);
      const riskLevel = validRiskLevels.has(parsed.riskLevel ?? '') ? parsed.riskLevel! : 'moderate';

      res.json({
        riskLevel,
        summary: (parsed.summary ?? 'Diagnostic summary generated.').slice(0, 1900),
        primaryFindings: Array.isArray(parsed.primaryFindings) ? parsed.primaryFindings.slice(0, 8) : [],
        differentialInsights: Array.isArray(parsed.differentialInsights)
          ? parsed.differentialInsights.slice(0, 5).map((s) => String(s).slice(0, 280))
          : [],
        recommendedActions: Array.isArray(parsed.recommendedActions)
          ? parsed.recommendedActions.slice(0, 6).map((s) => String(s).slice(0, 280))
          : [],
        suggestedFollowUpWindow: (parsed.suggestedFollowUpWindow ?? 'Clinician review within 1 week').slice(0, 150),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to analyze diagnostic report.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/ai/schedule', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      const patientSummary = typeof body.patientSummary === 'string' ? body.patientSummary.trim().slice(0, 1000) : '';
      const preferredWindow = typeof body.preferredWindow === 'string' ? body.preferredWindow.trim().slice(0, 100) : 'Anytime';
      const currentIsoTime = typeof body.currentIsoTime === 'string' ? body.currentIsoTime.trim().slice(0, 40) : new Date().toISOString();
      const bookedSlots = Array.isArray(body.bookedSlots)
        ? body.bookedSlots.slice(0, 30).map((s) => String(s).slice(0, 40))
        : [];

      if (reason.length < 2 || reason.length > 500) {
        res.status(400).json({ error: 'Appointment reason must be between 2 and 500 characters.' });
        return;
      }

      const ai = getGeminiClient();
      const prompt = [
        `Current Reference Timestamp (ISO): ${currentIsoTime}`,
        `Visit Reason / Symptoms: ${reason}`,
        patientSummary ? `Patient Context: ${patientSummary}` : '',
        `Preferred Window: ${preferredWindow}`,
        bookedSlots.length > 0 ? `Already Booked Slots (MUST AVOID): ${bookedSlots.join(', ')}` : 'No conflicting slots.',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'You are an automated EHR clinical appointment scheduler. Assess symptom urgency (routine, priority, urgent), ' +
            'recommend visitType (telehealth or in_person) and durationMinutes (15, 30, or 45), and propose exactly 3 future ' +
            'conflict-free ISO-8601 appointment slots within clinic hours (08:30 to 17:00) starting after Current Reference Timestamp. ' +
            'Provide a concise pre-visit patient checklist and provider brief.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              assessedUrgency: {
                type: Type.STRING,
                description: 'Must be one of: routine, priority, urgent',
              },
              recommendedVisitType: {
                type: Type.STRING,
                description: 'Must be one of: telehealth, in_person',
              },
              recommendedDurationMinutes: {
                type: Type.INTEGER,
                description: 'Duration in minutes: 15, 30, or 45',
              },
              suggestedSlots: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    isoStart: { type: Type.STRING, description: 'ISO 8601 timestamp e.g. 2026-12-07T09:30:00' },
                    displayLabel: { type: Type.STRING, description: 'Readable label e.g. Mon, Dec 7 · 9:30 AM' },
                    rationale: { type: Type.STRING },
                  },
                  required: ['isoStart', 'displayLabel', 'rationale'],
                },
              },
              preVisitChecklist: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              providerBrief: { type: Type.STRING },
            },
            required: [
              'assessedUrgency',
              'recommendedVisitType',
              'recommendedDurationMinutes',
              'suggestedSlots',
              'preVisitChecklist',
              'providerBrief',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        assessedUrgency?: string;
        recommendedVisitType?: string;
        recommendedDurationMinutes?: number;
        suggestedSlots?: Array<{ isoStart: string; displayLabel: string; rationale: string }>;
        preVisitChecklist?: string[];
        providerBrief?: string;
      };

      const validUrgencies = new Set(['routine', 'priority', 'urgent']);
      const validVisitTypes = new Set(['telehealth', 'in_person']);

      res.json({
        assessedUrgency: validUrgencies.has(parsed.assessedUrgency ?? '') ? parsed.assessedUrgency! : 'routine',
        recommendedVisitType: validVisitTypes.has(parsed.recommendedVisitType ?? '')
          ? parsed.recommendedVisitType!
          : 'telehealth',
        recommendedDurationMinutes:
          typeof parsed.recommendedDurationMinutes === 'number' &&
          parsed.recommendedDurationMinutes >= 15 &&
          parsed.recommendedDurationMinutes <= 60
            ? Math.round(parsed.recommendedDurationMinutes)
            : 30,
        suggestedSlots: Array.isArray(parsed.suggestedSlots) ? parsed.suggestedSlots.slice(0, 3) : [],
        preVisitChecklist: Array.isArray(parsed.preVisitChecklist)
          ? parsed.preVisitChecklist.slice(0, 6).map((s) => String(s).slice(0, 180))
          : [],
        providerBrief: (parsed.providerBrief ?? 'Patient scheduled via automated clinical triage.').slice(0, 750),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to generate scheduling recommendations.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/ai/draft-message', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const clinicalContext = typeof body.clinicalContext === 'string' ? body.clinicalContext.trim() : '';
      const senderRole = body.senderRole === 'provider' ? 'provider' : 'patient';

      if (clinicalContext.length < 2 || clinicalContext.length > 2000) {
        res.status(400).json({ error: 'Context must be between 2 and 2,000 characters.' });
        return;
      }

      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Draft a clear, concise ${senderRole === 'provider' ? 'provider-to-patient' : 'patient-to-provider'} care message based on:\n${clinicalContext}`,
        config: {
          systemInstruction:
            'Write a clear, respectful, plain-language clinical communication message under 120 words. ' +
            'Do not invent unstated lab numbers or diagnoses. Keep formatting clean without markdown headings.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      res.json({
        draftedMessage: (response.text ?? '').trim().slice(0, 1400),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to draft care message.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/claritylab/status', requireAuth, async (_req: Request, res: Response) => {
    const rawUrl = process.env.CLARITYLAB_BASE_URL?.trim() ?? '';
    const hasKey = Boolean(process.env.CLARITYLAB_API_KEY?.trim());
    if (!rawUrl || !hasKey) {
      res.json({
        configured: false,
        host: null,
        message: 'Set CLARITYLAB_BASE_URL and CLARITYLAB_API_KEY in server Secrets to enable live ClarityLab LIS polling.',
      });
      return;
    }
    try {
      const parsed = await validateClarityLabBaseUrl(rawUrl);
      res.json({
        configured: true,
        host: parsed.host,
        message: `Connected to ClarityLab endpoint (${parsed.host}).`,
      });
    } catch (error) {
      res.json({
        configured: false,
        host: null,
        message: error instanceof Error ? error.message : 'Invalid ClarityLab endpoint configuration.',
      });
    }
  });

  app.post('/api/claritylab/ingest', requireAuth, (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const format = typeof body.format === 'string' ? body.format : 'auto';
      const payload = typeof body.payload === 'string' ? body.payload.trim() : '';

      if (payload.length < 10 || payload.length > 150_000) {
        res.status(400).json({ error: 'ClarityLab payload must be between 10 and 150,000 characters.' });
        return;
      }

      const detectedFormat =
        format === 'fhir_r4' || format === 'hl7_v2'
          ? format
          : payload.startsWith('{') || payload.startsWith('[')
          ? 'fhir_r4'
          : 'hl7_v2';

      if (detectedFormat === 'fhir_r4') {
        let jsonObj: unknown;
        try {
          jsonObj = JSON.parse(payload);
        } catch {
          res.status(400).json({ error: 'Invalid JSON syntax in FHIR R4 ClarityLab payload.' });
          return;
        }
        const parsedReport = parseFhirR4LabPayload(jsonObj);
        res.json({ report: parsedReport });
        return;
      }

      const parsedReport = parseHl7V2OruPayload(payload);
      res.json({ report: parsedReport });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to parse ClarityLab report.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/claritylab/sync', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const mrn = typeof body.mrn === 'string' ? body.mrn.trim() : '';
      const accessionId = typeof body.accessionId === 'string' ? body.accessionId.trim() : '';

      if (!mrn && !accessionId) {
        res.status(400).json({ error: 'Provide a Patient MRN or ClarityLab Accession ID.' });
        return;
      }
      if ((mrn && !/^[a-zA-Z0-9_-]{2,32}$/.test(mrn)) || (accessionId && !/^[a-zA-Z0-9_-]{2,48}$/.test(accessionId))) {
        res.status(400).json({ error: 'MRN and Accession ID may only contain letters, numbers, hyphens, and underscores.' });
        return;
      }

      const rawBaseUrl = process.env.CLARITYLAB_BASE_URL?.trim() ?? '';
      const apiKey = process.env.CLARITYLAB_API_KEY?.trim() ?? '';
      if (!rawBaseUrl || !apiKey) {
        res.status(424).json({
          configured: false,
          error:
            'ClarityLab live API credentials are not configured on the server. Add CLARITYLAB_BASE_URL and CLARITYLAB_API_KEY in Secrets, or import a FHIR R4 / HL7 v2 report file below.',
        });
        return;
      }

      const baseUrl = await validateClarityLabBaseUrl(rawBaseUrl);
      const targetUrl = new URL('DiagnosticReport', baseUrl.toString().endsWith('/') ? baseUrl.toString() : `${baseUrl.toString()}/`);
      if (accessionId) {
        targetUrl.searchParams.set('identifier', accessionId);
      } else if (mrn) {
        targetUrl.searchParams.set('patient.identifier', mrn);
      }
      targetUrl.searchParams.set('_include', 'DiagnosticReport:result');
      targetUrl.searchParams.set('_count', '10');

      const upstream = await fetch(targetUrl.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/fhir+json, application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });

      if (!upstream.ok) {
        const errText = (await upstream.text()).slice(0, 240);
        res.status(502).json({
          error: `ClarityLab endpoint returned HTTP ${upstream.status}${errText ? `: ${errText}` : ''}`,
        });
        return;
      }

      const fhirJson = (await upstream.json()) as unknown;
      const report = parseFhirR4LabPayload(fhirJson);
      res.json({ configured: true, host: baseUrl.host, report });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to sync with ClarityLab endpoint.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/claritylab/orders', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const mrn = typeof body.mrn === 'string' ? body.mrn.trim() : '';
      const patientName = typeof body.patientName === 'string' ? body.patientName.trim() : '';
      const age = typeof body.age === 'number' && Number.isFinite(body.age) ? Math.round(body.age) : 0;
      const sex = typeof body.sex === 'string' ? body.sex.trim().slice(0, 24) : 'Other';
      const panelCode = typeof body.panelCode === 'string' ? body.panelCode.trim() : '';
      const panelName = typeof body.panelName === 'string' ? body.panelName.trim() : '';
      const priorityRaw = typeof body.priority === 'string' ? body.priority.trim() : 'routine';
      const priority = priorityRaw === 'stat' || priorityRaw === 'urgent' ? priorityRaw : 'routine';
      const clinicalNotes = typeof body.clinicalNotes === 'string' ? body.clinicalNotes.trim().slice(0, 400) : '';
      const orderingProvider = typeof body.orderingProvider === 'string' ? body.orderingProvider.trim().slice(0, 100) : 'CarePulse Clinician';

      const conditions = Array.isArray(body.conditions) ? body.conditions.slice(0, 10).map((s) => String(s).slice(0, 80)) : [];
      const symptoms = Array.isArray(body.symptoms) ? body.symptoms.slice(0, 10).map((s) => String(s).slice(0, 80)) : [];
      const medications = Array.isArray(body.medications) ? body.medications.slice(0, 15).map((s) => String(s).slice(0, 100)) : [];

      if (!/^[a-zA-Z0-9_-]{2,32}$/.test(mrn) || patientName.length < 2 || panelCode.length < 2 || panelName.length < 2) {
        res.status(400).json({ error: 'Valid patient MRN, patient name, panel code, and panel name are required.' });
        return;
      }

      const order = buildClarityLabOrder({
        mrn,
        patientName,
        age,
        sex,
        conditions,
        symptoms,
        medications,
        panelCode: panelCode.slice(0, 32),
        panelName: panelName.slice(0, 120),
        priority,
        clinicalNotes,
        orderingProvider,
      });

      const rawBaseUrl = process.env.CLARITYLAB_BASE_URL?.trim() ?? '';
      const apiKey = process.env.CLARITYLAB_API_KEY?.trim() ?? '';

      if (rawBaseUrl && apiKey) {
        const baseUrl = await validateClarityLabBaseUrl(rawBaseUrl);
        const postUrl = new URL('ServiceRequest', baseUrl.toString().endsWith('/') ? baseUrl.toString() : `${baseUrl.toString()}/`);
        const upstream = await fetch(postUrl.toString(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/fhir+json',
            Accept: 'application/fhir+json, application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(order.serviceRequestFhir),
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });

        if (!upstream.ok) {
          const errText = (await upstream.text()).slice(0, 240);
          res.status(502).json({
            error: `ClarityLab rejected ServiceRequest (HTTP ${upstream.status})${errText ? `: ${errText}` : ''}`,
          });
          return;
        }

        const remoteAck = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        res.json({
          transmitted: true,
          mode: 'live_api',
          host: baseUrl.host,
          remoteOrderId: typeof remoteAck.id === 'string' ? remoteAck.id : order.orderId,
          order,
        });
        return;
      }

      res.json({
        transmitted: false,
        mode: 'standards_export',
        order,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to generate ClarityLab requisition.';
      res.status(500).json({ error: message });
    }
  });

  const httpServer = http.createServer(app);
  const isProduction = process.env.NODE_ENV === 'production';
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`CarePulse EHR server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start CarePulse EHR server:', err);
  process.exit(1);
});
