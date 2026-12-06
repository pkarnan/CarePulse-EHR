import dns from 'node:dns/promises';
import net from 'node:net';

export interface ClarityLabBiomarker {
  parameter: string;
  loincCode: string;
  value: string;
  unit: string;
  referenceRange: string;
  flag: 'normal' | 'abnormal' | 'critical';
  flagCode: string;
}

export interface ClarityLabParsedReport {
  sourceFormat: 'fhir_r4' | 'hl7_v2';
  panelTitle: string;
  accessionId: string;
  collectedAt: string;
  urgency: 'routine' | 'attention' | 'critical';
  summary: string;
  metricsText: string;
  biomarkers: ClarityLabBiomarker[];
}

export interface ClarityLabOrderPayload {
  orderId: string;
  panelCode: string;
  panelName: string;
  priority: 'routine' | 'urgent' | 'stat';
  serviceRequestFhir: Record<string, unknown>;
  hl7OrmO01: string;
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe80:')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

export async function validateClarityLabBaseUrl(rawUrl: string): Promise<URL> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('CLARITYLAB_BASE_URL is empty.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('CLARITYLAB_BASE_URL is not a valid URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('ClarityLab endpoint must use HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('ClarityLab endpoint URL must not embed credentials.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Blocked internal ClarityLab hostname.');
  }

  const allowlistRaw = process.env.CLARITYLAB_ALLOWED_HOSTS?.trim() ?? '';
  if (allowlistRaw) {
    const allowed = new Set(
      allowlistRaw
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
    );
    if (!allowed.has(host)) {
      throw new Error(`ClarityLab host "${host}" is not in CLARITYLAB_ALLOWED_HOSTS.`);
    }
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('Blocked private or loopback ClarityLab IP address.');
    }
    return parsed;
  }

  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length) {
    throw new Error('Unable to resolve ClarityLab hostname.');
  }
  for (const record of resolved) {
    if (isPrivateOrBlockedIp(record.address)) {
      throw new Error('ClarityLab hostname resolves to a blocked private or loopback address.');
    }
  }

  return parsed;
}

function normalizeFlag(rawFlag: string): { flag: 'normal' | 'abnormal' | 'critical'; code: string } {
  const upper = rawFlag.trim().toUpperCase();
  if (!upper || upper === 'N' || upper === 'NORMAL') {
    return { flag: 'normal', code: 'N' };
  }
  if (['HH', 'LL', 'CRIT', 'CRITICAL', 'PANIC', 'AA'].includes(upper)) {
    return { flag: 'critical', code: upper };
  }
  if (['H', 'L', 'A', 'ABNORMAL', 'HIGH', 'LOW', 'POS', 'POSITIVE'].includes(upper)) {
    return { flag: 'abnormal', code: upper };
  }
  return { flag: 'abnormal', code: upper.slice(0, 12) };
}

function formatFhirObsValue(obs: Record<string, unknown>): { value: string; unit: string } {
  const vq = obs.valueQuantity as Record<string, unknown> | undefined;
  if (vq && (typeof vq.value === 'number' || typeof vq.value === 'string')) {
    return {
      value: String(vq.value),
      unit: typeof vq.unit === 'string' ? vq.unit : typeof vq.code === 'string' ? vq.code : '',
    };
  }
  if (typeof obs.valueString === 'string') {
    return { value: obs.valueString, unit: '' };
  }
  const vcc = obs.valueCodeableConcept as Record<string, unknown> | undefined;
  if (vcc) {
    const text =
      (typeof vcc.text === 'string' && vcc.text) ||
      (Array.isArray(vcc.coding) && typeof (vcc.coding[0] as Record<string, unknown>)?.display === 'string'
        ? String((vcc.coding[0] as Record<string, unknown>).display)
        : '');
    if (text) return { value: text, unit: '' };
  }
  return { value: 'Reported', unit: '' };
}

function formatFhirRefRange(obs: Record<string, unknown>): string {
  const ranges = obs.referenceRange;
  if (!Array.isArray(ranges) || ranges.length === 0) return '';
  const first = ranges[0] as Record<string, unknown>;
  if (typeof first.text === 'string' && first.text.trim()) return first.text.trim();
  const low = (first.low as Record<string, unknown> | undefined)?.value;
  const high = (first.high as Record<string, unknown> | undefined)?.value;
  if (low !== undefined && high !== undefined) return `${low}-${high}`;
  if (low !== undefined) return `>=${low}`;
  if (high !== undefined) return `<=${high}`;
  return '';
}

function buildReportSummary(
  sourceFormat: 'fhir_r4' | 'hl7_v2',
  panelTitle: string,
  accessionId: string,
  collectedAt: string,
  biomarkers: ClarityLabBiomarker[]
): ClarityLabParsedReport {
  const hasCritical = biomarkers.some((b) => b.flag === 'critical');
  const abnormalCount = biomarkers.filter((b) => b.flag !== 'normal').length;
  const urgency: 'routine' | 'attention' | 'critical' = hasCritical
    ? 'critical'
    : abnormalCount > 0
    ? 'attention'
    : 'routine';

  const formatLabel = sourceFormat === 'fhir_r4' ? 'FHIR R4' : 'HL7 v2 ORU^R01';
  const highlighted = biomarkers
    .filter((b) => b.flag !== 'normal')
    .slice(0, 4)
    .map((b) => `${b.parameter}: ${b.value}${b.unit ? ` ${b.unit}` : ''} [${b.flagCode}]`);

  const summaryParts = [
    `ClarityLab ${formatLabel} report synced${accessionId ? ` (Accession: ${accessionId})` : ''}.`,
    `${biomarkers.length} biomarker${biomarkers.length === 1 ? '' : 's'} parsed; ${abnormalCount} flagged outside reference range.`,
    highlighted.length > 0 ? `Flagged values: ${highlighted.join('; ')}.` : 'All reported biomarkers within reference intervals.',
  ];

  const metricsJoined = biomarkers
    .slice(0, 12)
    .map(
      (b) =>
        `${b.parameter}: ${b.value}${b.unit ? ` ${b.unit}` : ''}${
          b.referenceRange ? ` (ref ${b.referenceRange})` : ''
        }${b.flag !== 'normal' ? ` [${b.flagCode}]` : ''}`
    )
    .join(' · ');

  return {
    sourceFormat,
    panelTitle: panelTitle.slice(0, 140) || 'ClarityLab Diagnostic Panel',
    accessionId: accessionId.slice(0, 48),
    collectedAt: collectedAt.slice(0, 40),
    urgency,
    summary: summaryParts.join(' ').slice(0, 2400),
    metricsText: metricsJoined.slice(0, 580),
    biomarkers: biomarkers.slice(0, 40),
  };
}

export function parseFhirR4LabPayload(rawJson: unknown): ClarityLabParsedReport {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('FHIR R4 payload must be a valid JSON object.');
  }

  const root = rawJson as Record<string, unknown>;
  const resourceType = typeof root.resourceType === 'string' ? root.resourceType : '';
  const observations: Array<Record<string, unknown>> = [];
  let diagnosticReport: Record<string, unknown> | null = null;

  if (resourceType === 'Bundle' && Array.isArray(root.entry)) {
    for (const entry of root.entry) {
      const res = (entry as Record<string, unknown>)?.resource as Record<string, unknown> | undefined;
      if (!res || typeof res.resourceType !== 'string') continue;
      if (res.resourceType === 'DiagnosticReport' && !diagnosticReport) {
        diagnosticReport = res;
      } else if (res.resourceType === 'Observation') {
        observations.push(res);
      }
    }
  } else if (resourceType === 'DiagnosticReport') {
    diagnosticReport = root;
    if (Array.isArray(root.contained)) {
      for (const c of root.contained) {
        const res = c as Record<string, unknown>;
        if (res?.resourceType === 'Observation') {
          observations.push(res);
        }
      }
    }
  } else if (resourceType === 'Observation') {
    observations.push(root);
  } else {
    throw new Error('Unsupported FHIR R4 resourceType. Expected Bundle, DiagnosticReport, or Observation.');
  }

  if (observations.length === 0 && !diagnosticReport) {
    throw new Error('No Observation or DiagnosticReport entries found in FHIR R4 payload.');
  }

  const codeObj = (diagnosticReport?.code ?? observations[0]?.code) as Record<string, unknown> | undefined;
  const codingArr = Array.isArray(codeObj?.coding) ? (codeObj?.coding as Array<Record<string, unknown>>) : [];
  const panelTitle =
    (typeof codeObj?.text === 'string' && codeObj.text.trim()) ||
    (typeof codingArr[0]?.display === 'string' && codingArr[0].display.trim()) ||
    'ClarityLab FHIR R4 Panel';

  const idList = Array.isArray(diagnosticReport?.identifier)
    ? (diagnosticReport?.identifier as Array<Record<string, unknown>>)
    : [];
  const accessionId =
    (typeof idList[0]?.value === 'string' && idList[0].value) ||
    (typeof diagnosticReport?.id === 'string' ? diagnosticReport.id : '');

  const collectedAt =
    (typeof diagnosticReport?.effectiveDateTime === 'string' && diagnosticReport.effectiveDateTime) ||
    (typeof diagnosticReport?.issued === 'string' && diagnosticReport.issued) ||
    (typeof observations[0]?.effectiveDateTime === 'string' ? observations[0].effectiveDateTime : '');

  const biomarkers: ClarityLabBiomarker[] = observations.map((obs) => {
    const obsCode = obs.code as Record<string, unknown> | undefined;
    const obsCodings = Array.isArray(obsCode?.coding) ? (obsCode?.coding as Array<Record<string, unknown>>) : [];
    const parameter =
      (typeof obsCode?.text === 'string' && obsCode.text.trim()) ||
      (typeof obsCodings[0]?.display === 'string' && obsCodings[0].display.trim()) ||
      'Biomarker';
    const loincCode = typeof obsCodings[0]?.code === 'string' ? obsCodings[0].code : '';
    const { value, unit } = formatFhirObsValue(obs);
    const referenceRange = formatFhirRefRange(obs);

    const interpArr = Array.isArray(obs.interpretation)
      ? (obs.interpretation as Array<Record<string, unknown>>)
      : [];
    const interpCoding = Array.isArray(interpArr[0]?.coding)
      ? (interpArr[0].coding as Array<Record<string, unknown>>)
      : [];
    const rawFlag =
      (typeof interpCoding[0]?.code === 'string' && interpCoding[0].code) ||
      (typeof interpArr[0]?.text === 'string' ? interpArr[0].text : 'N');
    const { flag, code } = normalizeFlag(rawFlag);

    return {
      parameter: parameter.slice(0, 90),
      loincCode: loincCode.slice(0, 32),
      value: value.slice(0, 60),
      unit: unit.slice(0, 32),
      referenceRange: referenceRange.slice(0, 48),
      flag,
      flagCode: code,
    };
  });

  return buildReportSummary('fhir_r4', panelTitle, accessionId, collectedAt, biomarkers);
}

export function parseHl7V2OruPayload(rawText: string): ClarityLabParsedReport {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0 || !lines.some((l) => l.startsWith('MSH|') || l.startsWith('OBX|'))) {
    throw new Error('Invalid HL7 v2 ORU^R01 payload. Expected MSH and OBX segments.');
  }

  let panelTitle = 'ClarityLab HL7 Panel';
  let accessionId = '';
  let collectedAt = '';
  const biomarkers: ClarityLabBiomarker[] = [];

  for (const line of lines) {
    const fields = line.split('|');
    const seg = fields[0]?.toUpperCase();

    if (seg === 'OBR') {
      accessionId = accessionId || fields[3] || fields[2] || '';
      const obrService = (fields[4] ?? '').split('^');
      panelTitle = obrService[1] || obrService[0] || panelTitle;
      collectedAt = collectedAt || fields[7] || '';
    } else if (seg === 'OBX') {
      const idParts = (fields[3] ?? '').split('^');
      const loincCode = idParts[0] || '';
      const parameter = idParts[1] || idParts[0] || 'Lab Observation';
      const value = (fields[5] ?? '').trim() || 'Reported';
      const unitParts = (fields[6] ?? '').split('^');
      const unit = unitParts[0] || '';
      const referenceRange = (fields[7] ?? '').trim();
      const rawFlag = (fields[8] ?? 'N').trim();
      const { flag, code } = normalizeFlag(rawFlag);

      biomarkers.push({
        parameter: parameter.slice(0, 90),
        loincCode: loincCode.slice(0, 32),
        value: value.slice(0, 60),
        unit: unit.slice(0, 32),
        referenceRange: referenceRange.slice(0, 48),
        flag,
        flagCode: code,
      });
    }
  }

  if (biomarkers.length === 0) {
    throw new Error('HL7 v2 message contained no OBX observation segments.');
  }

  return buildReportSummary('hl7_v2', panelTitle, accessionId, collectedAt, biomarkers);
}

export function buildClarityLabOrder(params: {
  mrn: string;
  patientName: string;
  age: number;
  sex: string;
  conditions: string[];
  symptoms: string[];
  medications: string[];
  panelCode: string;
  panelName: string;
  priority: 'routine' | 'urgent' | 'stat';
  clinicalNotes: string;
  orderingProvider: string;
}): ClarityLabOrderPayload {
  const nowIso = new Date().toISOString();
  const hl7Timestamp = nowIso.replace(/[-:T]/g, '').slice(0, 14);
  const orderId = `CL-${Date.now().toString(36).toUpperCase()}`;

  const cleanNotes = [
    params.clinicalNotes,
    params.conditions.length ? `Conditions: ${params.conditions.join(', ')}` : '',
    params.symptoms.length ? `Symptoms: ${params.symptoms.join(', ')}` : '',
    params.medications.length ? `Current Meds: ${params.medications.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' | ')
    .slice(0, 500);

  const serviceRequestFhir: Record<string, unknown> = {
    resourceType: 'ServiceRequest',
    id: orderId,
    status: 'active',
    intent: 'order',
    priority: params.priority,
    category: [
      {
        coding: [
          {
            system: 'http://snomed.info/sct',
            code: '108252007',
            display: 'Laboratory procedure',
          },
        ],
      },
    ],
    code: {
      coding: [
        {
          system: 'http://loinc.org',
          code: params.panelCode,
          display: params.panelName,
        },
      ],
      text: params.panelName,
    },
    subject: {
      identifier: {
        system: 'urn:carepulse:mrn',
        value: params.mrn,
      },
      display: `${params.patientName} (${params.age}y ${params.sex})`,
    },
    requester: {
      display: params.orderingProvider,
    },
    authoredOn: nowIso,
    note: cleanNotes ? [{ text: cleanNotes }] : [],
  };

  const sexCode = params.sex === 'Female' ? 'F' : params.sex === 'Male' ? 'M' : 'U';
  const priorityHl7 = params.priority === 'stat' ? 'S' : params.priority === 'urgent' ? 'A' : 'R';
  const safeName = params.patientName.replace(/[|^~\\&]/g, ' ').trim();
  const nameParts = safeName.split(/\s+/);
  const family = nameParts.length > 1 ? nameParts[nameParts.length - 1] : safeName;
  const given = nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : '';

  const hl7OrmO01 = [
    `MSH|^~\\&|CAREPULSE_EHR|CLINIC|CLARITYLAB_LIS|LAB_HUB|${hl7Timestamp}||ORM^O01|${orderId}|P|2.5.1`,
    `PID|1||${params.mrn}^^^CAREPULSE^MR||${family}^${given}||${params.age}Y|${sexCode}`,
    `ORC|NW|${orderId}|||${priorityHl7}||||${hl7Timestamp}|||${params.orderingProvider.replace(/[|^~\\&]/g, ' ')}`,
    `OBR|1|${orderId}||${params.panelCode}^${params.panelName.replace(/[|^~\\&]/g, ' ')}^LN|||${hl7Timestamp}|||||||||${params.orderingProvider.replace(/[|^~\\&]/g, ' ')}||||||${priorityHl7}`,
    cleanNotes ? `NTE|1|L|${cleanNotes.replace(/[|\r\n]/g, ' ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    orderId,
    panelCode: params.panelCode,
    panelName: params.panelName,
    priority: params.priority,
    serviceRequestFhir,
    hl7OrmO01,
  };
}
