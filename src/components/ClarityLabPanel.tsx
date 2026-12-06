import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileCode2,
  FileSearch,
  FlaskConical,
  Loader2,
  RefreshCw,
  Send,
  Upload,
} from 'lucide-react';
import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { BLUEPRINT_LIMITS, clampText } from '../lib/validation';
import type {
  ClarityLabOrderResponse,
  ClarityLabParsedReport,
  ClarityLabStatus,
  PatientChart,
  UserProfile,
} from '../types/ehr';

interface ClarityLabPanelProps {
  patient: PatientChart;
  userProfile: UserProfile;
  isClinician: boolean;
  onSavedToRecords: () => void;
  onAnalyzeInAiDx: (title: string, reportText: string) => void;
}

const LAB_PANELS = [
  { code: '24323-8', name: 'Comprehensive Metabolic Panel (CMP)' },
  { code: '58410-2', name: 'Complete Blood Count w/ Differential (CBC)' },
  { code: '57698-3', name: 'Lipid Panel w/ Direct LDL' },
  { code: '4548-4', name: 'Hemoglobin A1c (HbA1c)' },
  { code: '24348-5', name: 'Thyroid Cascade (TSH / Free T4)' },
  { code: '24356-8', name: 'Urinalysis Complete w/ Microscopy' },
] as const;

function buildSampleFhirBundle(patient: PatientChart): string {
  return JSON.stringify(
    {
      resourceType: 'Bundle',
      type: 'collection',
      entry: [
        {
          resource: {
            resourceType: 'DiagnosticReport',
            id: `CL-${patient.mrn}-CMP01`,
            status: 'final',
            code: {
              coding: [{ system: 'http://loinc.org', code: '24323-8', display: 'ClarityLab Metabolic & Lipid Panel' }],
              text: 'ClarityLab Metabolic & Lipid Panel',
            },
            identifier: [{ system: 'urn:claritylab:accession', value: `CL-ACC-${patient.mrn}` }],
            effectiveDateTime: new Date().toISOString(),
          },
        },
        {
          resource: {
            resourceType: 'Observation',
            code: { coding: [{ system: 'http://loinc.org', code: '2345-7', display: 'Glucose [Mass/volume] in Serum' }], text: 'Fasting Glucose' },
            valueQuantity: { value: 126, unit: 'mg/dL' },
            referenceRange: [{ text: '70-99' }],
            interpretation: [{ coding: [{ code: 'H' }] }],
          },
        },
        {
          resource: {
            resourceType: 'Observation',
            code: { coding: [{ system: 'http://loinc.org', code: '4548-4', display: 'Hemoglobin A1c' }], text: 'HbA1c' },
            valueQuantity: { value: 6.7, unit: '%' },
            referenceRange: [{ text: '<5.7' }],
            interpretation: [{ coding: [{ code: 'H' }] }],
          },
        },
        {
          resource: {
            resourceType: 'Observation',
            code: { coding: [{ system: 'http://loinc.org', code: '2160-0', display: 'Creatinine' }], text: 'Serum Creatinine' },
            valueQuantity: { value: 0.94, unit: 'mg/dL' },
            referenceRange: [{ text: '0.6-1.2' }],
            interpretation: [{ coding: [{ code: 'N' }] }],
          },
        },
      ],
    },
    null,
    2
  );
}

function buildSampleHl7Oru(patient: PatientChart): string {
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return [
    `MSH|^~\\&|CLARITYLAB_LIS|LAB_HUB|CAREPULSE_EHR|CLINIC|${ts}||ORU^R01|CL-${ts}|P|2.5.1`,
    `PID|1||${patient.mrn}^^^CAREPULSE^MR||${patient.fullName.replace(/\s+/g, '^')}`,
    `OBR|1|ORD-${patient.mrn}|CL-ACC-8842|58410-2^ClarityLab CBC w/ Differential^LN|||${ts}`,
    `OBX|1|NM|6690-2^WBC Count^LN||11.8|K/uL|4.0-11.0|H|||F`,
    `OBX|2|NM|718-7^Hemoglobin^LN||11.4|g/dL|12.0-16.0|L|||F`,
    `OBX|3|NM|777-3^Platelets^LN||248|K/uL|150-400|N|||F`,
    `OBX|4|NM|1988-5^C-Reactive Protein (CRP)^LN||18.2|mg/L|<5.0|H|||F`,
  ].join('\n');
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const ClarityLabPanel: React.FC<ClarityLabPanelProps> = ({
  patient,
  userProfile,
  isClinician,
  onSavedToRecords,
  onAnalyzeInAiDx,
}) => {
  const [status, setStatus] = useState<ClarityLabStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  // Sync section
  const [syncMrn, setSyncMrn] = useState(patient.mrn);
  const [accessionId, setAccessionId] = useState('');
  const [syncing, setSyncing] = useState(false);

  // Import/parse section
  const [rawPayload, setRawPayload] = useState('');
  const [formatMode, setFormatMode] = useState<'auto' | 'fhir_r4' | 'hl7_v2'>('auto');
  const [parsing, setParsing] = useState(false);
  const [parsedReport, setParsedReport] = useState<ClarityLabParsedReport | null>(null);
  const [savingRecord, setSavingRecord] = useState(false);
  const [recordSavedNotice, setRecordSavedNotice] = useState<string | null>(null);

  // Order requisition section
  const [selectedPanelCode, setSelectedPanelCode] = useState<string>(LAB_PANELS[0].code);
  const [orderPriority, setOrderPriority] = useState<'routine' | 'urgent' | 'stat'>('routine');
  const [orderNotes, setOrderNotes] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [orderResult, setOrderResult] = useState<ClarityLabOrderResponse | null>(null);
  const [loggingOrder, setLoggingOrder] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setSyncMrn(patient.mrn);
    setParsedReport(null);
    setOrderResult(null);
    setRecordSavedNotice(null);
  }, [patient.id, patient.mrn]);

  const loadStatus = async () => {
    setStatusLoading(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) return;
      const resp = await fetch('/api/claritylab/status', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as ClarityLabStatus;
        setStatus(data);
      }
    } catch {
      // Ignore transient probe errors
    } finally {
      setStatusLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const handleSyncLive = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setRecordSavedNotice(null);
    setSyncing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sign in required for ClarityLab sync.');
      const resp = await fetch('/api/claritylab/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          mrn: syncMrn.trim(),
          accessionId: accessionId.trim(),
        }),
      });
      const data = (await resp.json()) as { report?: ClarityLabParsedReport; error?: string };
      if (!resp.ok || !data.report) {
        throw new Error(data.error || 'ClarityLab sync failed.');
      }
      setParsedReport(data.report);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Unable to sync ClarityLab results.');
    } finally {
      setSyncing(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 150_000) {
      setErrorMsg('Lab file must be under 150 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      setRawPayload(text);
      setErrorMsg(null);
    };
    reader.readAsText(file);
  };

  const handleIngestPayload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawPayload.trim()) return;
    setErrorMsg(null);
    setRecordSavedNotice(null);
    setParsing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sign in required to parse ClarityLab reports.');
      const resp = await fetch('/api/claritylab/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          format: formatMode,
          payload: rawPayload,
        }),
      });
      const data = (await resp.json()) as { report?: ClarityLabParsedReport; error?: string };
      if (!resp.ok || !data.report) {
        throw new Error(data.error || 'Failed to parse ClarityLab lab payload.');
      }
      setParsedReport(data.report);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Unable to parse lab report.');
    } finally {
      setParsing(false);
    }
  };

  const handleSaveParsedToEhr = async () => {
    if (!parsedReport) return;
    setSavingRecord(true);
    setErrorMsg(null);
    try {
      await addDoc(collection(db, 'patients', patient.id, 'records'), {
        patientId: patient.id,
        authorUid: userProfile.uid,
        authorName: clampText(userProfile.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
        authorRole: isClinician ? 'provider' : 'patient',
        type: 'lab_result',
        title: clampText(parsedReport.panelTitle, BLUEPRINT_LIMITS.RECORD_TITLE_MAX),
        summary: clampText(parsedReport.summary, BLUEPRINT_LIMITS.RECORD_SUMMARY_MAX),
        metricsText: clampText(parsedReport.metricsText, BLUEPRINT_LIMITS.RECORD_METRICS_MAX),
        urgency: parsedReport.urgency,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setRecordSavedNotice('Lab results saved to patient medical records.');
      onSavedToRecords();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `patients/${patient.id}/records`);
    } finally {
      setSavingRecord(false);
    }
  };

  const handleSendParsedToAiDx = () => {
    if (!parsedReport) return;
    const formattedLines = parsedReport.biomarkers
      .map(
        (b) =>
          `${b.parameter}${b.loincCode ? ` (LOINC ${b.loincCode})` : ''}: ${b.value}${b.unit ? ` ${b.unit}` : ''}${
            b.referenceRange ? ` (ref ${b.referenceRange})` : ''
          }${b.flag !== 'normal' ? ` [${b.flagCode}]` : ''}`
      )
      .join('\n');
    onAnalyzeInAiDx(
      parsedReport.panelTitle,
      `${parsedReport.summary}\n\nParsed Biomarkers:\n${formattedLines}`.slice(0, BLUEPRINT_LIMITS.REPORT_INPUT_MAX)
    );
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingOrder(true);
    setErrorMsg(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sign in required to submit lab requisitions.');

      const panel = LAB_PANELS.find((p) => p.code === selectedPanelCode) ?? LAB_PANELS[0];
      const resp = await fetch('/api/claritylab/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          mrn: patient.mrn,
          patientName: patient.fullName,
          age: patient.age,
          sex: patient.sex,
          conditions: patient.chronicConditions,
          symptoms: patient.currentSymptoms ?? [],
          medications: patient.currentMedications ?? [],
          panelCode: panel.code,
          panelName: panel.name,
          priority: orderPriority,
          clinicalNotes: orderNotes,
          orderingProvider: userProfile.displayName,
        }),
      });
      const data = (await resp.json()) as ClarityLabOrderResponse & { error?: string };
      if (!resp.ok || !data.order) {
        throw new Error(data.error || 'Failed to generate ClarityLab requisition.');
      }
      setOrderResult(data);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Unable to generate lab order.');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleLogOrderToRecords = async () => {
    if (!orderResult) return;
    setLoggingOrder(true);
    try {
      const { order } = orderResult;
      await addDoc(collection(db, 'patients', patient.id, 'records'), {
        patientId: patient.id,
        authorUid: userProfile.uid,
        authorName: clampText(userProfile.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
        authorRole: isClinician ? 'provider' : 'patient',
        type: 'lab_result',
        title: clampText(`ClarityLab Order: ${order.panelName}`, BLUEPRINT_LIMITS.RECORD_TITLE_MAX),
        summary: clampText(
          `ClarityLab diagnostic requisition ${order.orderId} (${order.priority.toUpperCase()}) generated for ${
            patient.fullName
          } (MRN ${patient.mrn}). Transmission mode: ${
            orderResult.transmitted ? `Transmitted to ${orderResult.host}` : 'FHIR R4 / HL7 v2 Requisition Export'
          }.`,
          BLUEPRINT_LIMITS.RECORD_SUMMARY_MAX
        ),
        metricsText: clampText(
          `Order ID: ${order.orderId} · LOINC ${order.panelCode} · Priority: ${order.priority.toUpperCase()}`,
          BLUEPRINT_LIMITS.RECORD_METRICS_MAX
        ),
        urgency: order.priority === 'stat' ? 'critical' : order.priority === 'urgent' ? 'attention' : 'routine',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setRecordSavedNotice(`Order ${order.orderId} logged to patient medical records.`);
      onSavedToRecords();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `patients/${patient.id}/records`);
    } finally {
      setLoggingOrder(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* ClarityLab Connector Summary */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
              <FlaskConical className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">ClarityLab LIS Interoperability</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                {statusLoading
                  ? 'Checking server-side ClarityLab configuration...'
                  : status?.message ?? 'FHIR R4 DiagnosticReport and HL7 v2 ORU^R01 / ORM^O01 ready.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadStatus()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${statusLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh Link</span>
          </button>
        </div>

        {/* Live Endpoint Fetch by MRN / Accession */}
        <form onSubmit={(e) => void handleSyncLive(e)} className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
          <label className="block text-xs font-medium text-slate-700">
            Patient MRN
            <input
              type="text"
              value={syncMrn}
              onChange={(e) => setSyncMrn(e.target.value)}
              placeholder="e.g., MRN-4021"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Accession ID (optional)
            <input
              type="text"
              value={accessionId}
              onChange={(e) => setAccessionId(e.target.value)}
              placeholder="e.g., CL-ACC-8842"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={syncing}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
              <span>{syncing ? 'Polling ClarityLab...' : 'Sync Live Labs'}</span>
            </button>
          </div>
        </form>
      </section>

      {errorMsg && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          {errorMsg}
        </div>
      )}

      {recordSavedNotice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <span>{recordSavedNotice}</span>
        </div>
      )}

      {/* Standards Ingestion: FHIR R4 / HL7 v2 ORU^R01 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Import ClarityLab Report (FHIR R4 / HL7 v2)</h3>
            <p className="mt-0.5 text-xs text-slate-600">
              Upload or paste a ClarityLab FHIR R4 DiagnosticReport/Bundle JSON or HL7 v2 ORU^R01 result file.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setFormatMode('fhir_r4');
                setRawPayload(buildSampleFhirBundle(patient));
                setErrorMsg(null);
              }}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              Sample FHIR R4
            </button>
            <button
              type="button"
              onClick={() => {
                setFormatMode('hl7_v2');
                setRawPayload(buildSampleHl7Oru(patient));
                setErrorMsg(null);
              }}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              Sample HL7 v2
            </button>
          </div>
        </div>

        <form onSubmit={(e) => void handleIngestPayload(e)} className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {(
                [
                  ['auto', 'Auto-Detect'],
                  ['fhir_r4', 'FHIR R4 JSON'],
                  ['hl7_v2', 'HL7 v2 ORU^R01'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setFormatMode(mode)}
                  className={`min-h-[36px] rounded-lg px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                    formatMode === mode ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0">
              <Upload className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
              <span>Upload .json / .hl7</span>
              <input type="file" accept=".json,.hl7,.txt,application/json,text/plain" onChange={handleFileUpload} className="sr-only" />
            </label>
          </div>

          <textarea
            rows={5}
            value={rawPayload}
            onChange={(e) => setRawPayload(e.target.value)}
            placeholder="Paste ClarityLab FHIR R4 JSON or HL7 v2 ORU^R01 segments (MSH|..., OBR|..., OBX|...)..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 focus:border-teal-700 focus:bg-white focus:outline-none"
          />

          <button
            type="submit"
            disabled={parsing || !rawPayload.trim()}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {parsing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileCode2 className="h-4 w-4" aria-hidden="true" />}
            <span>{parsing ? 'Parsing Lab Payload...' : 'Parse & Verify Biomarkers'}</span>
          </button>
        </form>

        {parsedReport && (
          <div className="mt-5 space-y-4 border-t border-slate-200 pt-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="font-mono text-xs text-slate-500">
                  {parsedReport.sourceFormat === 'fhir_r4' ? 'FHIR R4' : 'HL7 v2'}
                  {parsedReport.accessionId ? ` · Accession ${parsedReport.accessionId}` : ''}
                </p>
                <h4 className="mt-0.5 text-base font-semibold text-slate-900">{parsedReport.panelTitle}</h4>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{parsedReport.summary}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingRecord}
                  onClick={() => void handleSaveParsedToEhr()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>{savingRecord ? 'Saving...' : 'Save to Medical Records'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleSendParsedToAiDx}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <FileSearch className="h-4 w-4" aria-hidden="true" />
                  <span>Analyze in AI Dx</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Biomarker</th>
                    <th className="px-3 py-2.5 font-semibold">LOINC</th>
                    <th className="px-3 py-2.5 font-semibold">Result</th>
                    <th className="px-3 py-2.5 font-semibold">Reference</th>
                    <th className="px-3 py-2.5 font-semibold">Flag</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parsedReport.biomarkers.map((b, idx) => (
                    <tr key={`${b.loincCode}-${idx}`}>
                      <td className="px-3 py-2.5 font-medium text-slate-900">{b.parameter}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-500 tabular-nums">{b.loincCode || '—'}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-900 tabular-nums">
                        {b.value} {b.unit}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-500 tabular-nums">{b.referenceRange || '—'}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={
                            b.flag === 'critical'
                              ? 'font-semibold text-rose-700'
                              : b.flag === 'abnormal'
                              ? 'font-semibold text-amber-700'
                              : 'text-emerald-700'
                          }
                        >
                          {b.flagCode}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Lab Order Requisition Builder */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h3 className="text-base font-semibold text-slate-900">ClarityLab Order Requisition</h3>
        <p className="mt-0.5 text-xs text-slate-600">
          Generate a standards-compliant FHIR R4 ServiceRequest and HL7 v2 ORM^O01 order pre-populated with {patient.fullName}&apos;s clinical profile.
        </p>

        <form onSubmit={(e) => void handleCreateOrder(e)} className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              Diagnostic Lab Panel
              <select
                value={selectedPanelCode}
                onChange={(e) => setSelectedPanelCode(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              >
                {LAB_PANELS.map((panel) => (
                  <option key={panel.code} value={panel.code}>
                    {panel.name} ({panel.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Order Priority
              <select
                value={orderPriority}
                onChange={(e) => setOrderPriority(e.target.value as 'routine' | 'urgent' | 'stat')}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              >
                <option value="routine">Routine</option>
                <option value="urgent">Urgent</option>
                <option value="stat">STAT</option>
              </select>
            </label>
          </div>

          <label className="block text-xs font-medium text-slate-700">
            Clinical Indication / Specimen Notes (optional)
            <input
              type="text"
              maxLength={400}
              value={orderNotes}
              onChange={(e) => setOrderNotes(e.target.value)}
              placeholder="e.g., Fasting 10 hours; monitor glycemic response and renal function"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </label>

          <button
            type="submit"
            disabled={creatingOrder}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {creatingOrder ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
            <span>{creatingOrder ? 'Generating Requisition...' : status?.configured ? 'Submit Lab Order to ClarityLab' : 'Generate FHIR / HL7 Lab Order'}</span>
          </button>
        </form>

        {orderResult && (
          <div className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-mono text-xs font-semibold text-slate-900">
                  Requisition {orderResult.order.orderId} · LOINC {orderResult.order.panelCode}
                </p>
                <p className="text-xs text-slate-600">
                  {orderResult.transmitted
                    ? `Transmitted directly to ClarityLab (${orderResult.host})`
                    : 'Ready for EHR chart logging and FHIR R4 / HL7 v2 requisition export.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={loggingOrder}
                  onClick={() => void handleLogOrderToRecords()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{loggingOrder ? 'Logging...' : 'Log Order to Records'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `${orderResult.order.orderId}-servicerequest.json`,
                      JSON.stringify(orderResult.order.serviceRequestFhir, null, 2),
                      'application/fhir+json'
                    )
                  }
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>FHIR JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `${orderResult.order.orderId}.hl7`,
                      orderResult.order.hl7OrmO01,
                      'text/plain'
                    )
                  }
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>HL7 ORM^O01</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
