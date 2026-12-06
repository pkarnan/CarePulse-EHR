import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'patient' | 'provider';
export type PatientStatus = 'stable' | 'monitoring' | 'urgent';
export type SexType = 'Female' | 'Male' | 'Non-binary' | 'Other';
export type BloodType = 'A+' | 'A-' | 'B+' | 'B-' | 'AB+' | 'AB-' | 'O+' | 'O-' | 'Unknown';
export type RecordType = 'lab_result' | 'clinical_note' | 'prescription' | 'imaging' | 'vitals';
export type RecordUrgency = 'routine' | 'attention' | 'critical';
export type RiskLevel = 'low' | 'moderate' | 'high' | 'critical';
export type AppointmentUrgency = 'routine' | 'priority' | 'urgent';
export type VisitType = 'telehealth' | 'in_person';
export type AppointmentStatus = 'requested' | 'confirmed' | 'rescheduled' | 'completed' | 'cancelled';

export interface UserProfile {
  uid: string;
  displayName: string;
  role: UserRole;
  photoUrl?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface UserPrivateInfo {
  email: string;
  phone?: string;
  dob?: string;
  emergencyContact?: string;
  updatedAt?: Timestamp;
}

export interface ProviderProfile {
  uid: string;
  displayName: string;
  specialty: string;
  licenseCode: string;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface VitalsSnapshot {
  heartRate: number;
  systolicBp: number;
  diastolicBp: number;
  spo2: number;
  tempC: number;
  recordedAt: string;
}

export interface PatientChart {
  id: string;
  patientUid: string;
  providerUid: string;
  fullName: string;
  mrn: string;
  age: number;
  sex: SexType;
  bloodType: BloodType;
  status: PatientStatus;
  allergies: string[];
  chronicConditions: string[];
  currentSymptoms?: string[];
  currentMedications?: string[];
  latestVitals: VitalsSnapshot;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface MedicalRecord {
  id: string;
  patientId: string;
  authorUid: string;
  authorName: string;
  authorRole: UserRole;
  type: RecordType;
  title: string;
  summary: string;
  metricsText?: string;
  urgency: RecordUrgency;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface PrimaryFinding {
  parameter: string;
  value: string;
  status: 'normal' | 'borderline' | 'abnormal';
  explanation: string;
}

export interface AiDiagnosis {
  id: string;
  patientId: string;
  authorUid: string;
  reportTitle: string;
  reportInputText: string;
  riskLevel: RiskLevel;
  summary: string;
  primaryFindings: PrimaryFinding[];
  differentialInsights: string[];
  recommendedActions: string[];
  suggestedFollowUpWindow: string;
  clinicianReviewed: boolean;
  clinicianNotes?: string;
  reviewedByUid?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Appointment {
  id: string;
  patientId: string;
  patientUid: string;
  providerUid: string;
  patientName: string;
  providerName: string;
  reason: string;
  urgency: AppointmentUrgency;
  scheduledStart: string;
  durationMinutes: number;
  visitType: VisitType;
  status: AppointmentStatus;
  aiSchedulingRationale?: string;
  preVisitChecklist: string[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CareMessage {
  id: string;
  patientId: string;
  senderUid: string;
  senderName: string;
  senderRole: UserRole;
  body: string;
  relatedAppointmentId?: string;
  createdAt?: Timestamp;
}

export interface AiScheduleSuggestion {
  assessedUrgency: AppointmentUrgency;
  recommendedVisitType: VisitType;
  recommendedDurationMinutes: number;
  suggestedSlots: Array<{
    isoStart: string;
    displayLabel: string;
    rationale: string;
  }>;
  preVisitChecklist: string[];
  providerBrief: string;
}

export interface ClarityLabStatus {
  configured: boolean;
  host: string | null;
  message: string;
}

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
  urgency: RecordUrgency;
  summary: string;
  metricsText: string;
  biomarkers: ClarityLabBiomarker[];
}

export interface ClarityLabOrderResponse {
  transmitted: boolean;
  mode: 'live_api' | 'standards_export';
  host?: string;
  remoteOrderId?: string;
  order: {
    orderId: string;
    panelCode: string;
    panelName: string;
    priority: 'routine' | 'urgent' | 'stat';
    serviceRequestFhir: Record<string, unknown>;
    hl7OrmO01: string;
  };
}

