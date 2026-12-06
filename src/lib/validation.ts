export const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
export const MRN_PATTERN = /^[a-zA-Z0-9_-]+$/;

export const BLUEPRINT_LIMITS = {
  DISPLAY_NAME_MAX: 100,
  PATIENT_NAME_MAX: 120,
  MRN_MAX: 24,
  ALLERGY_ITEM_MAX: 80,
  ALLERGIES_COUNT_MAX: 10,
  CONDITIONS_COUNT_MAX: 10,
  SYMPTOMS_COUNT_MAX: 10,
  MEDICATIONS_COUNT_MAX: 15,
  MEDICATION_ITEM_MAX: 100,
  RECORD_TITLE_MAX: 140,
  RECORD_SUMMARY_MAX: 2500,
  RECORD_METRICS_MAX: 600,
  REPORT_TITLE_MAX: 140,
  REPORT_INPUT_MAX: 4000,
  DIAGNOSIS_SUMMARY_MAX: 2000,
  CLINICIAN_NOTES_MAX: 1200,
  APPOINTMENT_REASON_MAX: 500,
  APPOINTMENT_RATIONALE_MAX: 800,
  CHECKLIST_ITEM_MAX: 200,
  CHECKLIST_COUNT_MAX: 8,
  MESSAGE_BODY_MAX: 1500,
  EMAIL_MAX: 160,
  PHONE_MAX: 32,
  DOB_MAX: 20,
  EMERGENCY_CONTACT_MAX: 160,
} as const;

export function clampText(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

export function sanitizeList(items: string[], maxItems: number, maxItemLength: number): string[] {
  return items
    .map((item) => item.trim().slice(0, maxItemLength))
    .filter((item) => item.length > 0)
    .slice(0, maxItems);
}

export function isValidFirestoreId(id: string): boolean {
  return id.length >= 1 && id.length <= 128 && ID_PATTERN.test(id);
}

export function clampNumber(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

export function formatTimestamp(ts?: { toDate?: () => Date } | string | null): string {
  if (!ts) return 'Just now';
  if (typeof ts === 'string') {
    const parsed = new Date(ts);
    if (Number.isNaN(parsed.getTime())) return ts;
    return parsed.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
  if (typeof ts.toDate === 'function') {
    return ts.toDate().toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
  return 'Just now';
}
