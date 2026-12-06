import React, { useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Edit3,
  HeartPulse,
  Plus,
  ShieldAlert,
  Thermometer,
  UserCog,
  UserPlus,
  Wind,
  X,
} from 'lucide-react';
import { addDoc, collection, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  BLUEPRINT_LIMITS,
  clampNumber,
  clampText,
  formatTimestamp,
  MRN_PATTERN,
  sanitizeList,
} from '../lib/validation';
import type {
  BloodType,
  PatientChart,
  PatientStatus,
  SexType,
  UserPrivateInfo,
  UserProfile,
} from '../types/ehr';

interface OverviewTabProps {
  userProfile: UserProfile;
  privateInfo: UserPrivateInfo | null;
  patients: PatientChart[];
  selectedPatient: PatientChart | null;
  onSelectPatient: (id: string) => void;
  isClinician: boolean;
  isAdmin: boolean;
}

const STATUS_META: Record<PatientStatus, { label: string; style: string; icon: React.ReactNode }> = {
  stable: {
    label: 'Stable',
    style: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    icon: <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />,
  },
  monitoring: {
    label: 'Monitoring',
    style: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: <AlertCircle className="h-4 w-4 text-amber-700" aria-hidden="true" />,
  },
  urgent: {
    label: 'Urgent Attention',
    style: 'bg-rose-50 text-rose-800 border-rose-200',
    icon: <ShieldAlert className="h-4 w-4 text-rose-700" aria-hidden="true" />,
  },
};

export const OverviewTab: React.FC<OverviewTabProps> = ({
  userProfile,
  privateInfo,
  patients,
  selectedPatient,
  onSelectPatient,
  isClinician,
  isAdmin,
}) => {
  const [showVitalsModal, setShowVitalsModal] = useState(false);
  const [showNewPatientModal, setShowNewPatientModal] = useState(false);
  const [showEditPatientModal, setShowEditPatientModal] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Vitals form state
  const [hr, setHr] = useState('76');
  const [sbp, setSbp] = useState('124');
  const [dbp, setDbp] = useState('80');
  const [spo2, setSpo2] = useState('98');
  const [tempC, setTempC] = useState('36.7');

  // Edit patient intake & clinical details state
  const [editName, setEditName] = useState('');
  const [editAge, setEditAge] = useState('40');
  const [editGender, setEditGender] = useState<SexType>('Female');
  const [editBloodType, setEditBloodType] = useState<BloodType>('O+');
  const [editAllergies, setEditAllergies] = useState('');
  const [editPrevConditions, setEditPrevConditions] = useState('');
  const [editCurrentSymptoms, setEditCurrentSymptoms] = useState('');
  const [editCurrentMeds, setEditCurrentMeds] = useState('');

  // New patient form state
  const [newFullName, setNewFullName] = useState('');
  const [newMrn, setNewMrn] = useState(() => `MRN-${Math.floor(10000 + Math.random() * 89999)}`);
  const [newAge, setNewAge] = useState('42');
  const [newSex, setNewSex] = useState<SexType>('Female');
  const [newBloodType, setNewBloodType] = useState<BloodType>('O+');
  const [newAllergies, setNewAllergies] = useState('');
  const [newConditions, setNewConditions] = useState('');
  const [newSymptoms, setNewSymptoms] = useState('');
  const [newMedications, setNewMedications] = useState('');
  const [newPatientUid, setNewPatientUid] = useState('');

  // Private PII / Profile form state
  const [phoneInput, setPhoneInput] = useState(privateInfo?.phone ?? '');
  const [dobInput, setDobInput] = useState(privateInfo?.dob ?? '');
  const [emergencyInput, setEmergencyInput] = useState(privateInfo?.emergencyContact ?? '');

  const openEditPatientSheet = () => {
    if (!selectedPatient) return;
    setEditName(selectedPatient.fullName);
    setEditAge(String(selectedPatient.age));
    setEditGender(selectedPatient.sex);
    setEditBloodType(selectedPatient.bloodType);
    setEditAllergies(selectedPatient.allergies.join(', '));
    setEditPrevConditions(selectedPatient.chronicConditions.join(', '));
    setEditCurrentSymptoms((selectedPatient.currentSymptoms ?? []).join(', '));
    setEditCurrentMeds((selectedPatient.currentMedications ?? []).join(', '));
    setShowEditPatientModal(true);
  };

  const openVitalsSheet = () => {
    if (selectedPatient) {
      setHr(String(selectedPatient.latestVitals.heartRate));
      setSbp(String(selectedPatient.latestVitals.systolicBp));
      setDbp(String(selectedPatient.latestVitals.diastolicBp));
      setSpo2(String(selectedPatient.latestVitals.spo2));
      setTempC(String(selectedPatient.latestVitals.tempC));
    }
    setShowVitalsModal(true);
  };

  const handleSaveVitals = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient) return;
    setSaving(true);
    setFeedback(null);

    const heartRate = Math.round(clampNumber(Number(hr), 30, 240, 72));
    const systolicBp = Math.round(clampNumber(Number(sbp), 60, 260, 120));
    const diastolicBp = Math.round(clampNumber(Number(dbp), 35, 160, 80));
    const oxygen = Math.round(clampNumber(Number(spo2), 60, 100, 98));
    const temperature = Number(clampNumber(Number(tempC), 32, 43, 36.7).toFixed(1));
    const recordedAt = new Date().toISOString();

    const patientPath = `patients/${selectedPatient.id}`;
    try {
      await updateDoc(doc(db, 'patients', selectedPatient.id), {
        latestVitals: {
          heartRate,
          systolicBp,
          diastolicBp,
          spo2: oxygen,
          tempC: temperature,
          recordedAt,
        },
        updatedAt: serverTimestamp(),
      });

      const urgency =
        oxygen < 92 || systolicBp >= 180 || heartRate >= 130
          ? 'critical'
          : systolicBp >= 140 || heartRate >= 105 || temperature >= 38.0
          ? 'attention'
          : 'routine';

      await addDoc(collection(db, 'patients', selectedPatient.id, 'records'), {
        patientId: selectedPatient.id,
        authorUid: userProfile.uid,
        authorName: clampText(userProfile.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
        authorRole: isClinician ? 'provider' : 'patient',
        type: 'vitals',
        title: 'Live Vitals Telemetry Update',
        summary: `Updated bedside vitals check logged by ${userProfile.displayName}.`,
        metricsText: `HR: ${heartRate} bpm · BP: ${systolicBp}/${diastolicBp} mmHg · SpO2: ${oxygen}% · Temp: ${temperature}°C`,
        urgency,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setShowVitalsModal(false);
      setFeedback('Vitals updated and synced to medical records.');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, patientPath);
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (nextStatus: PatientStatus) => {
    if (!selectedPatient || !isClinician) return;
    setFeedback(null);
    try {
      await updateDoc(doc(db, 'patients', selectedPatient.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      setFeedback(`Patient triage status updated to ${STATUS_META[nextStatus].label}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `patients/${selectedPatient.id}`);
    }
  };

  const handleUpdatePatientDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient) return;
    const cleanName = clampText(editName, BLUEPRINT_LIMITS.PATIENT_NAME_MAX);
    if (cleanName.length < 2) {
      setFeedback('Patient name must be at least 2 characters.');
      return;
    }
    setSaving(true);
    setFeedback(null);

    try {
      await updateDoc(doc(db, 'patients', selectedPatient.id), {
        fullName: cleanName,
        age: Math.round(clampNumber(Number(editAge), 0, 130, selectedPatient.age)),
        sex: editGender,
        bloodType: editBloodType,
        allergies: sanitizeList(
          editAllergies.split(','),
          BLUEPRINT_LIMITS.ALLERGIES_COUNT_MAX,
          BLUEPRINT_LIMITS.ALLERGY_ITEM_MAX
        ),
        chronicConditions: sanitizeList(
          editPrevConditions.split(','),
          BLUEPRINT_LIMITS.CONDITIONS_COUNT_MAX,
          BLUEPRINT_LIMITS.ALLERGY_ITEM_MAX
        ),
        currentSymptoms: sanitizeList(
          editCurrentSymptoms.split(','),
          BLUEPRINT_LIMITS.SYMPTOMS_COUNT_MAX,
          BLUEPRINT_LIMITS.ALLERGY_ITEM_MAX
        ),
        currentMedications: sanitizeList(
          editCurrentMeds.split(','),
          BLUEPRINT_LIMITS.MEDICATIONS_COUNT_MAX,
          BLUEPRINT_LIMITS.MEDICATION_ITEM_MAX
        ),
        updatedAt: serverTimestamp(),
      });
      setShowEditPatientModal(false);
      setFeedback('Patient details, symptoms, and medications updated in real time.');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `patients/${selectedPatient.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCreatePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isClinician) return;
    setSaving(true);
    setFeedback(null);

    const safeName = clampText(newFullName, BLUEPRINT_LIMITS.PATIENT_NAME_MAX);
    const cleanMrn = newMrn.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, BLUEPRINT_LIMITS.MRN_MAX);
    if (safeName.length < 2 || !MRN_PATTERN.test(cleanMrn) || cleanMrn.length < 4) {
      setFeedback('Please enter a valid patient name and MRN.');
      setSaving(false);
      return;
    }

    const chartId = `pat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const linkedPatientUid =
      newPatientUid.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || `patient_${Date.now()}`;

    try {
      await setDoc(doc(db, 'patients', chartId), {
        patientUid: linkedPatientUid,
        providerUid: userProfile.uid,
        fullName: safeName,
        mrn: cleanMrn,
        age: Math.round(clampNumber(Number(newAge), 0, 120, 40)),
        sex: newSex,
        bloodType: newBloodType,
        status: 'stable',
        allergies: sanitizeList(
          newAllergies.split(','),
          BLUEPRINT_LIMITS.ALLERGIES_COUNT_MAX,
          BLUEPRINT_LIMITS.ALLERGY_ITEM_MAX
        ),
        chronicConditions: sanitizeList(
          newConditions.split(','),
          BLUEPRINT_LIMITS.CONDITIONS_COUNT_MAX,
          BLUEPRINT_LIMITS.ALLERGY_ITEM_MAX
        ),
        currentSymptoms: sanitizeList(
          newSymptoms.split(','),
          BLUEPRINT_LIMITS.SYMPTOMS_COUNT_MAX,
          BLUEPRINT_LIMITS.ALLERGY_ITEM_MAX
        ),
        currentMedications: sanitizeList(
          newMedications.split(','),
          BLUEPRINT_LIMITS.MEDICATIONS_COUNT_MAX,
          BLUEPRINT_LIMITS.MEDICATION_ITEM_MAX
        ),
        latestVitals: {
          heartRate: 72,
          systolicBp: 120,
          diastolicBp: 78,
          spo2: 99,
          tempC: 36.7,
          recordedAt: new Date().toISOString(),
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      onSelectPatient(chartId);
      setShowNewPatientModal(false);
      setNewFullName('');
      setNewMrn(`MRN-${Math.floor(10000 + Math.random() * 89999)}`);
      setNewAllergies('');
      setNewConditions('');
      setNewSymptoms('');
      setNewMedications('');
      setNewPatientUid('');
      setFeedback(`Registered new patient chart for ${safeName}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `patients/${chartId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSavePrivateInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    const piiPath = `users/${userProfile.uid}/private/info`;
    try {
      await setDoc(
        doc(db, 'users', userProfile.uid, 'private', 'info'),
        {
          email: clampText(privateInfo?.email || 'verified@carepulse.local', BLUEPRINT_LIMITS.EMAIL_MAX),
          phone: clampText(phoneInput, BLUEPRINT_LIMITS.PHONE_MAX),
          dob: clampText(dobInput, BLUEPRINT_LIMITS.DOB_MAX),
          emergencyContact: clampText(emergencyInput, BLUEPRINT_LIMITS.EMERGENCY_CONTACT_MAX),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      setShowProfileModal(false);
      setFeedback('Private contact details updated securely.');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, piiPath);
    } finally {
      setSaving(false);
    }
  };

  if (!selectedPatient) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="text-base font-semibold text-slate-900">No patient chart selected</p>
        <p className="mt-1 text-sm text-slate-600">Select or register a patient chart to inspect real-time vitals.</p>
        {isClinician && (
          <button
            type="button"
            onClick={() => setShowNewPatientModal(true)}
            className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>Register Patient Chart</span>
          </button>
        )}
      </div>
    );
  }

  const statusMeta = STATUS_META[selectedPatient.status];

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900"
        >
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-teal-700 hover:bg-teal-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Mobile Patient Switcher for Clinicians */}
      {isClinician && patients.length > 1 && (
        <div className="lg:hidden">
          <div className="flex items-center justify-between gap-2 pb-2">
            <span className="text-xs font-medium text-slate-500">Patient Roster ({patients.length})</span>
            <button
              type="button"
              onClick={() => setShowNewPatientModal(true)}
              className="inline-flex min-h-[36px] items-center gap-1 text-xs font-semibold text-teal-700"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Chart</span>
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {patients.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectPatient(p.id)}
                className={`min-h-[44px] rounded-xl border px-3.5 py-2 text-left text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  p.id === selectedPatient.id
                    ? 'border-teal-700 bg-teal-700 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {p.fullName} · {p.mrn}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Patient Chart Header Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {selectedPatient.fullName}
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${statusMeta.style}`}
              >
                {statusMeta.icon}
                <span>{statusMeta.label}</span>
              </span>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600">
              <span className="font-mono text-xs font-medium text-slate-700">{selectedPatient.mrn}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{selectedPatient.age} yrs</span>
              <span aria-hidden="true">·</span>
              <span>{selectedPatient.sex}</span>
              <span aria-hidden="true">·</span>
              <span>Blood {selectedPatient.bloodType}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openVitalsSheet}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <HeartPulse className="h-4 w-4" aria-hidden="true" />
              <span>Log Vitals</span>
            </button>

            <button
              type="button"
              onClick={openEditPatientSheet}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Edit3 className="h-4 w-4" aria-hidden="true" />
              <span>Edit Details</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPhoneInput(privateInfo?.phone ?? '');
                setDobInput(privateInfo?.dob ?? '');
                setEmergencyInput(privateInfo?.emergencyContact ?? '');
                setShowProfileModal(true);
              }}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <UserCog className="h-4 w-4" aria-hidden="true" />
              <span>My PII</span>
            </button>

            {isClinician && (
              <button
                type="button"
                onClick={() => setShowNewPatientModal(true)}
                className="hidden lg:inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                <span>New Patient</span>
              </button>
            )}
          </div>
        </div>

        {/* Provider Triage Status Segmented Control */}
        {isClinician && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <span className="text-xs font-medium text-slate-500">Clinical Acuity Status</span>
            <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1">
              {(['stable', 'monitoring', 'urgent'] as PatientStatus[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => void handleStatusChange(st)}
                  className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selectedPatient.status === st
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {STATUS_META[st].label}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Live Vitals Telemetry Grid */}
      <section aria-labelledby="vitals-heading">
        <div className="mb-3 flex items-center justify-between gap-4">
          <h2 id="vitals-heading" className="text-base font-semibold text-slate-900">
            Latest Vitals Telemetry
          </h2>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            Recorded {formatTimestamp(selectedPatient.latestVitals.recordedAt)}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Heart Rate</span>
              <HeartPulse className="h-4 w-4 text-teal-700" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {selectedPatient.latestVitals.heartRate}
              <span className="ml-1 text-xs font-normal text-slate-500">bpm</span>
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Blood Pressure</span>
              <Activity className="h-4 w-4 text-teal-700" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {selectedPatient.latestVitals.systolicBp}/{selectedPatient.latestVitals.diastolicBp}
              <span className="ml-1 text-xs font-normal text-slate-500">mmHg</span>
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Oxygen (SpO2)</span>
              <Wind className="h-4 w-4 text-teal-700" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {selectedPatient.latestVitals.spo2}
              <span className="ml-1 text-xs font-normal text-slate-500">%</span>
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Temperature</span>
              <Thermometer className="h-4 w-4 text-teal-700" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {selectedPatient.latestVitals.tempC}
              <span className="ml-1 text-xs font-normal text-slate-500">°C</span>
            </p>
          </div>
        </div>
      </section>

      {/* Patient Intake & Clinical Profile + Account Summary */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-slate-900">Patient Clinical Profile</h3>
            <button
              type="button"
              onClick={openEditPatientSheet}
              className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-teal-700 hover:text-teal-800"
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Update</span>
            </button>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3 border-b border-slate-100 pb-3.5 text-sm">
            <div>
              <p className="text-xs font-medium text-slate-500">Name</p>
              <p className="mt-0.5 font-medium text-slate-900 truncate">{selectedPatient.fullName}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Age</p>
              <p className="mt-0.5 font-mono text-slate-900 tabular-nums">{selectedPatient.age} yrs</p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Gender</p>
              <p className="mt-0.5 text-slate-900">{selectedPatient.sex}</p>
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            <div className="py-3">
              <p className="text-xs font-medium text-slate-500">Previous Medical Conditions</p>
              <p className="mt-1 text-sm text-slate-800">
                {selectedPatient.chronicConditions.length > 0
                  ? selectedPatient.chronicConditions.join(' · ')
                  : 'No previous medical conditions recorded'}
              </p>
            </div>
            <div className="py-3">
              <p className="text-xs font-medium text-slate-500">Current Symptoms</p>
              <p className="mt-1 text-sm text-slate-800">
                {(selectedPatient.currentSymptoms ?? []).length > 0
                  ? (selectedPatient.currentSymptoms ?? []).join(' · ')
                  : 'No active symptoms reported'}
              </p>
            </div>
            <div className="py-3">
              <p className="text-xs font-medium text-slate-500">Current Medicine</p>
              <p className="mt-1 text-sm text-slate-800">
                {(selectedPatient.currentMedications ?? []).length > 0
                  ? (selectedPatient.currentMedications ?? []).join(' · ')
                  : 'No active medicines documented'}
              </p>
            </div>
            <div className="pt-3">
              <p className="text-xs font-medium text-slate-500">Documented Allergies</p>
              <p className="mt-1 text-sm text-slate-800">
                {selectedPatient.allergies.length > 0
                  ? selectedPatient.allergies.join(' · ')
                  : 'No known drug or environmental allergies'}
              </p>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900">Verified Account &amp; Security</h3>
            <span className="text-xs font-medium text-teal-700">
              {isAdmin ? 'Admin & Provider' : isClinician ? 'Verified Provider' : 'Patient Portal'}
            </span>
          </div>
          <div className="mt-4 divide-y divide-slate-100 text-sm">
            <div className="flex items-center justify-between gap-4 pb-2.5">
              <span className="text-slate-500">Signed-in User</span>
              <span className="font-medium text-slate-900 truncate">{userProfile.displayName}</span>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <span className="text-slate-500">Private Phone</span>
              <span className="font-mono text-xs text-slate-800">{privateInfo?.phone || 'Not set'}</span>
            </div>
            <div className="flex items-center justify-between gap-4 pt-2.5">
              <span className="text-slate-500">Emergency Contact</span>
              <span className="text-right text-xs text-slate-700 truncate max-w-[220px]">
                {privateInfo?.emergencyContact || 'Not set'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Log Vitals Sheet / Modal */}
      {showVitalsModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={(e) => void handleSaveVitals(e)}
            className="w-full max-w-md rounded-t-3xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">Update Real-Time Vitals</h3>
              <button
                type="button"
                onClick={() => setShowVitalsModal(false)}
                aria-label="Close vitals form"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-slate-700">
                Heart Rate (bpm)
                <input
                  type="number"
                  min={30}
                  max={240}
                  required
                  value={hr}
                  onChange={(e) => setHr(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                SpO2 (%)
                <input
                  type="number"
                  min={60}
                  max={100}
                  required
                  value={spo2}
                  onChange={(e) => setSpo2(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Systolic BP (mmHg)
                <input
                  type="number"
                  min={60}
                  max={260}
                  required
                  value={sbp}
                  onChange={(e) => setSbp(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Diastolic BP (mmHg)
                <input
                  type="number"
                  min={35}
                  max={160}
                  required
                  value={dbp}
                  onChange={(e) => setDbp(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="col-span-2 block text-xs font-medium text-slate-700">
                Temperature (°C)
                <input
                  type="number"
                  step="0.1"
                  min={32}
                  max={43}
                  required
                  value={tempC}
                  onChange={(e) => setTempC(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="mt-5 flex min-h-[48px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {saving ? 'Syncing Vitals...' : 'Save & Sync Vitals'}
            </button>
          </form>
        </div>
      )}

      {/* Register New Patient Modal (Clinician/Admin) */}
      {showNewPatientModal && isClinician && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={(e) => void handleCreatePatient(e)}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">Register Patient EHR Chart</h3>
              <button
                type="button"
                onClick={() => setShowNewPatientModal(false)}
                aria-label="Close new patient modal"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                Full Legal Name
                <input
                  type="text"
                  required
                  maxLength={BLUEPRINT_LIMITS.PATIENT_NAME_MAX}
                  value={newFullName}
                  onChange={(e) => setNewFullName(e.target.value)}
                  placeholder="e.g., Amara Okafor"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-slate-700">
                  MRN Identifier
                  <input
                    type="text"
                    required
                    maxLength={BLUEPRINT_LIMITS.MRN_MAX}
                    value={newMrn}
                    onChange={(e) => setNewMrn(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Age
                  <input
                    type="number"
                    min={0}
                    max={120}
                    required
                    value={newAge}
                    onChange={(e) => setNewAge(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-slate-700">
                  Gender
                  <select
                    value={newSex}
                    onChange={(e) => setNewSex(e.target.value as SexType)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Non-binary">Non-binary</option>
                    <option value="Other">Other</option>
                  </select>
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Blood Type
                  <select
                    value={newBloodType}
                    onChange={(e) => setNewBloodType(e.target.value as BloodType)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    {(['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'Unknown'] as BloodType[]).map((bt) => (
                      <option key={bt} value={bt}>
                        {bt}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block text-xs font-medium text-slate-700">
                Previous Medical Conditions (comma-separated)
                <input
                  type="text"
                  value={newConditions}
                  onChange={(e) => setNewConditions(e.target.value)}
                  placeholder="Asthma, Type 2 Diabetes, Hypertension"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Current Symptoms (comma-separated)
                <input
                  type="text"
                  value={newSymptoms}
                  onChange={(e) => setNewSymptoms(e.target.value)}
                  placeholder="Persistent cough, mild fever, fatigue"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Current Medicine (comma-separated)
                <input
                  type="text"
                  value={newMedications}
                  onChange={(e) => setNewMedications(e.target.value)}
                  placeholder="Metformin 500mg daily, Albuterol inhaler PRN"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Allergies (comma-separated)
                <input
                  type="text"
                  value={newAllergies}
                  onChange={(e) => setNewAllergies(e.target.value)}
                  placeholder="Penicillin, Peanuts"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Patient Account UID (optional, links patient login)
                <input
                  type="text"
                  value={newPatientUid}
                  onChange={(e) => setNewPatientUid(e.target.value)}
                  placeholder="Leave blank to auto-assign clinical ID"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="mt-5 flex min-h-[48px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {saving ? 'Creating Chart...' : 'Create Secure Patient Chart'}
            </button>
          </form>
        </div>
      )}

      {/* Edit Patient Details Modal */}
      {showEditPatientModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={(e) => void handleUpdatePatientDetails(e)}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">Edit Patient Details</h3>
              <button
                type="button"
                onClick={() => setShowEditPatientModal(false)}
                aria-label="Close patient details editor"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                Name
                <input
                  type="text"
                  required
                  maxLength={BLUEPRINT_LIMITS.PATIENT_NAME_MAX}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-3 gap-3">
                <label className="block text-xs font-medium text-slate-700">
                  Age
                  <input
                    type="number"
                    min={0}
                    max={130}
                    required
                    value={editAge}
                    onChange={(e) => setEditAge(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Gender
                  <select
                    value={editGender}
                    onChange={(e) => setEditGender(e.target.value as SexType)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Non-binary">Non-binary</option>
                    <option value="Other">Other</option>
                  </select>
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Blood Type
                  <select
                    value={editBloodType}
                    onChange={(e) => setEditBloodType(e.target.value as BloodType)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    {(['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'Unknown'] as BloodType[]).map((bt) => (
                      <option key={bt} value={bt}>
                        {bt}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block text-xs font-medium text-slate-700">
                Previous Medical Conditions (comma-separated)
                <input
                  type="text"
                  value={editPrevConditions}
                  onChange={(e) => setEditPrevConditions(e.target.value)}
                  placeholder="e.g., Hypertension, Prediabetes"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Current Symptoms (comma-separated)
                <input
                  type="text"
                  value={editCurrentSymptoms}
                  onChange={(e) => setEditCurrentSymptoms(e.target.value)}
                  placeholder="e.g., Morning dizziness, mild headache"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Current Medicine (comma-separated)
                <input
                  type="text"
                  value={editCurrentMeds}
                  onChange={(e) => setEditCurrentMeds(e.target.value)}
                  placeholder="e.g., Lisinopril 10mg daily, Metformin 500mg"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Allergies (comma-separated)
                <input
                  type="text"
                  value={editAllergies}
                  onChange={(e) => setEditAllergies(e.target.value)}
                  placeholder="e.g., Penicillin, Latex"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="mt-5 flex min-h-[48px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {saving ? 'Updating Chart...' : 'Save Patient Details'}
            </button>
          </form>
        </div>
      )}

      {/* Private PII Edit Modal */}
      {showProfileModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={(e) => void handleSavePrivateInfo(e)}
            className="w-full max-w-md rounded-t-3xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">Isolated Private Contact Info</h3>
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                aria-label="Close private profile modal"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Stored in your owner-isolated private record. Not exposed to general queries.
            </p>

            <div className="mt-4 space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                Phone Number
                <input
                  type="text"
                  maxLength={BLUEPRINT_LIMITS.PHONE_MAX}
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Date of Birth
                <input
                  type="date"
                  maxLength={BLUEPRINT_LIMITS.DOB_MAX}
                  value={dobInput}
                  onChange={(e) => setDobInput(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Emergency Contact
                <input
                  type="text"
                  maxLength={BLUEPRINT_LIMITS.EMERGENCY_CONTACT_MAX}
                  value={emergencyInput}
                  onChange={(e) => setEmergencyInput(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="mt-5 flex min-h-[48px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save Private Info'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
