import type { User } from 'firebase/auth';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { clampText } from './validation';

const ADMIN_EMAIL = 'pkarnan35@gmail.com';

export async function initializeClinicalWorkspace(user: User): Promise<void> {
  const uid = user.uid;
  const isBootstrappedAdmin = user.email === ADMIN_EMAIL && user.emailVerified;
  const displayName = clampText(user.displayName || (isBootstrappedAdmin ? 'Dr. Priya Karnan' : 'Patient Member'), 100);
  const nowIso = new Date().toISOString();

  const batch = writeBatch(db);

  // 1. User profile & isolated PII
  batch.set(
    doc(db, 'users', uid),
    {
      uid,
      displayName,
      role: isBootstrappedAdmin ? 'provider' : 'patient',
      ...(user.photoURL ? { photoUrl: clampText(user.photoURL, 500) } : {}),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
    { merge: false }
  );

  batch.set(doc(db, 'users', uid, 'private', 'info'), {
    email: clampText(user.email || `${uid}@carepulse.local`, 160),
    phone: '+1 (555) 204-8812',
    dob: isBootstrappedAdmin ? '1986-04-12' : '1991-08-22',
    emergencyContact: 'CarePulse Triage Desk · +1 (555) 900-1140',
    updatedAt: serverTimestamp(),
  });

  if (isBootstrappedAdmin) {
    // 2. Register admin & verified clinical provider directory entry
    batch.set(doc(db, 'admins', uid), {
      uid,
      grantedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'providers', uid), {
      uid,
      displayName,
      specialty: 'Internal Medicine & Diagnostics',
      licenseCode: 'MD-94821',
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 3. Seed two clinical patient charts (<= 10 docs total in batch)
    const elenaId = `pat_elena_${uid.slice(0, 8)}`;
    batch.set(doc(db, 'patients', elenaId), {
      patientUid: uid,
      providerUid: uid,
      fullName: 'Elena Vance',
      mrn: 'MRN-48291',
      age: 44,
      sex: 'Female',
      bloodType: 'O+',
      status: 'monitoring',
      allergies: ['Penicillin', 'Latex'],
      chronicConditions: ['Stage 1 Hypertension', 'Prediabetes'],
      currentSymptoms: ['Mild morning dizziness', 'Occasional fatigue'],
      currentMedications: ['Lisinopril 10mg daily', 'Metformin 500mg daily'],
      latestVitals: {
        heartRate: 78,
        systolicBp: 134,
        diastolicBp: 84,
        spo2: 98,
        tempC: 36.8,
        recordedAt: nowIso,
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'patients', elenaId, 'records', 'rec_lipid_baseline'), {
      patientId: elenaId,
      authorUid: uid,
      authorName: displayName,
      authorRole: 'provider',
      type: 'lab_result',
      title: 'Comprehensive Metabolic & Lipid Panel',
      summary: 'Fasting glucose slightly elevated at 108 mg/dL. LDL cholesterol 138 mg/dL. Renal and hepatic enzymes within normal reference bounds.',
      metricsText: 'Glucose: 108 mg/dL · HbA1c: 5.9% · LDL: 138 mg/dL · eGFR: 92 mL/min',
      urgency: 'attention',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'patients', elenaId, 'messages', 'msg_welcome_elena'), {
      patientId: elenaId,
      senderUid: uid,
      senderName: displayName,
      senderRole: 'provider',
      body: 'Your metabolic panel has been uploaded. Please continue morning blood pressure checks and let me know if you notice any dizziness.',
      createdAt: serverTimestamp(),
    });

    const marcusId = `pat_marcus_${uid.slice(0, 8)}`;
    batch.set(doc(db, 'patients', marcusId), {
      patientUid: 'patient_marcus_demo',
      providerUid: uid,
      fullName: 'Marcus Chen',
      mrn: 'MRN-51904',
      age: 58,
      sex: 'Male',
      bloodType: 'A+',
      status: 'stable',
      allergies: ['Sulfa Drugs'],
      chronicConditions: ['Atrial Fibrillation (Controlled)'],
      currentSymptoms: ['None reported'],
      currentMedications: ['Apixaban 5mg BID', 'Metoprolol Succinate 50mg daily'],
      latestVitals: {
        heartRate: 68,
        systolicBp: 122,
        diastolicBp: 78,
        spo2: 99,
        tempC: 36.6,
        recordedAt: nowIso,
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const tomorrowIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16) + ':00';
    batch.set(doc(db, 'appointments', `appt_elena_${uid.slice(0, 8)}`), {
      patientId: elenaId,
      patientUid: uid,
      providerUid: uid,
      patientName: 'Elena Vance',
      providerName: displayName,
      reason: 'Blood pressure & metabolic panel follow-up',
      urgency: 'priority',
      scheduledStart: tomorrowIso,
      durationMinutes: 30,
      visitType: 'telehealth',
      status: 'confirmed',
      aiSchedulingRationale: 'Prioritized within 24 hours due to elevated fasting glucose and borderline systolic BP.',
      preVisitChecklist: [
        'Log 3 recent morning blood pressure readings',
        'Have current medication list available',
      ],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else {
    // Standard Patient self-onboarding (4 docs)
    const patId = `pat_${uid.slice(0, 18)}`;
    batch.set(doc(db, 'patients', patId), {
      patientUid: uid,
      providerUid: 'unassigned',
      fullName: displayName,
      mrn: `MRN-${uid.slice(0, 6).toUpperCase()}`,
      age: 34,
      sex: 'Other',
      bloodType: 'Unknown',
      status: 'stable',
      allergies: [],
      chronicConditions: [],
      currentSymptoms: [],
      currentMedications: [],
      latestVitals: {
        heartRate: 72,
        systolicBp: 118,
        diastolicBp: 76,
        spo2: 99,
        tempC: 36.7,
        recordedAt: nowIso,
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'patients', patId, 'records', 'rec_initial_baseline'), {
      patientId: patId,
      authorUid: uid,
      authorName: displayName,
      authorRole: 'patient',
      type: 'vitals',
      title: 'Initial Onboarding Vitals Baseline',
      summary: 'Baseline home health profile established upon CarePulse EHR enrollment.',
      metricsText: 'HR: 72 bpm · BP: 118/76 mmHg · SpO2: 99% · Temp: 36.7°C',
      urgency: 'routine',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'patients', patId, 'messages', 'msg_intake'), {
      patientId: patId,
      senderUid: uid,
      senderName: displayName,
      senderRole: 'patient',
      body: 'Hello care team, I have initialized my personal CarePulse EHR chart and am ready to sync lab reports.',
      createdAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'workspace_initialization_batch');
  }
}
