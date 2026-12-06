import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { signOut } from 'firebase/auth';
import {
  Activity,
  CalendarClock,
  FileSearch,
  FileText,
  LogOut,
  ShieldCheck,
  Stethoscope,
  UserCheck,
} from 'lucide-react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { initializeClinicalWorkspace } from '../lib/seedWorkspace';
import type {
  AiDiagnosis,
  Appointment,
  CareMessage,
  MedicalRecord,
  PatientChart,
  UserPrivateInfo,
  UserProfile,
} from '../types/ehr';
import { AiDiagnosisTab } from './AiDiagnosisTab';
import { CareTab } from './CareTab';
import { OverviewTab } from './OverviewTab';
import { PWAInstallButton } from './PWAInstallButton';
import { RecordsTab } from './RecordsTab';

type NavTab = 'overview' | 'records' | 'ai_dx' | 'care';

interface EhrShellProps {
  user: User;
}

const ADMIN_EMAIL = 'pkarnan35@gmail.com';

export const EhrShell: React.FC<EhrShellProps> = ({ user }) => {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [profileLoading, setProfileLoading] = useState(true);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [privateInfo, setPrivateInfo] = useState<UserPrivateInfo | null>(null);
  const [isAdminDoc, setIsAdminDoc] = useState(false);
  const [isProviderDoc, setIsProviderDoc] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);

  const [patients, setPatients] = useState<PatientChart[]>([]);
  const [selectedPatientId, setSelectedPatientId] = useState<string>('');
  const [records, setRecords] = useState<MedicalRecord[]>([]);
  const [diagnoses, setDiagnoses] = useState<AiDiagnosis[]>([]);
  const [messages, setMessages] = useState<CareMessage[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [prefilledReason, setPrefilledReason] = useState('');
  const [prefilledDxReport, setPrefilledDxReport] = useState<{ title: string; text: string } | null>(null);
  const [avatarError, setAvatarError] = useState(false);

  const isAdmin = (user.email === ADMIN_EMAIL && user.emailVerified) || isAdminDoc;
  const isClinician = isAdmin || isProviderDoc || userProfile?.role === 'provider';

  const loadAccountContext = useCallback(async () => {
    setProfileLoading(true);
    try {
      const [userSnap, piiSnap, adminSnap, provSnap] = await Promise.all([
        getDoc(doc(db, 'users', user.uid)),
        getDoc(doc(db, 'users', user.uid, 'private', 'info')),
        getDoc(doc(db, 'admins', user.uid)),
        getDoc(doc(db, 'providers', user.uid)),
      ]);

      setIsAdminDoc(adminSnap.exists());
      setIsProviderDoc(provSnap.exists());

      if (userSnap.exists()) {
        setUserProfile(userSnap.data() as UserProfile);
      } else {
        setUserProfile(null);
      }

      if (piiSnap.exists()) {
        setPrivateInfo(piiSnap.data() as UserPrivateInfo);
      } else {
        setPrivateInfo(null);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `users/${user.uid}`);
    } finally {
      setProfileLoading(false);
    }
  }, [user.uid]);

  useEffect(() => {
    void loadAccountContext();
  }, [loadAccountContext]);

  // Real-time Patients Roster Listener
  useEffect(() => {
    if (!userProfile) return;
    const patientsPath = 'patients';
    const q = isAdmin
      ? query(collection(db, patientsPath), limit(25))
      : isClinician
      ? query(collection(db, patientsPath), where('providerUid', '==', user.uid), limit(25))
      : query(collection(db, patientsPath), where('patientUid', '==', user.uid), limit(10));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PatientChart, 'id'>) }));
        setPatients(list);
        setSelectedPatientId((prev) => {
          if (prev && list.some((p) => p.id === prev)) return prev;
          return list[0]?.id ?? '';
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, patientsPath);
      }
    );

    return unsubscribe;
  }, [userProfile, isAdmin, isClinician, user.uid]);

  // Real-time Appointments Listener
  useEffect(() => {
    if (!userProfile) return;
    const apptPath = 'appointments';
    const q = isAdmin
      ? query(collection(db, apptPath), limit(30))
      : isClinician
      ? query(collection(db, apptPath), where('providerUid', '==', user.uid), limit(30))
      : query(collection(db, apptPath), where('patientUid', '==', user.uid), limit(30));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Appointment, 'id'>) }))
          .sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart));
        setAppointments(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, apptPath);
      }
    );

    return unsubscribe;
  }, [userProfile, isAdmin, isClinician, user.uid]);

  // Real-time Subcollection Listeners for Selected Patient
  useEffect(() => {
    if (!userProfile || !selectedPatientId) {
      setRecords([]);
      setDiagnoses([]);
      setMessages([]);
      return;
    }

    const recordsPath = `patients/${selectedPatientId}/records`;
    const unsubRecords = onSnapshot(
      query(collection(db, recordsPath), orderBy('createdAt', 'desc'), limit(30)),
      (snap) => {
        setRecords(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MedicalRecord, 'id'>) })));
      },
      (error) => handleFirestoreError(error, OperationType.LIST, recordsPath)
    );

    const dxPath = `patients/${selectedPatientId}/diagnoses`;
    const unsubDx = onSnapshot(
      query(collection(db, dxPath), orderBy('createdAt', 'desc'), limit(20)),
      (snap) => {
        setDiagnoses(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AiDiagnosis, 'id'>) })));
      },
      (error) => handleFirestoreError(error, OperationType.LIST, dxPath)
    );

    const msgPath = `patients/${selectedPatientId}/messages`;
    const unsubMessages = onSnapshot(
      query(collection(db, msgPath), orderBy('createdAt', 'asc'), limit(40)),
      (snap) => {
        setMessages(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CareMessage, 'id'>) })));
      },
      (error) => handleFirestoreError(error, OperationType.LIST, msgPath)
    );

    return () => {
      unsubRecords();
      unsubDx();
      unsubMessages();
    };
  }, [userProfile, selectedPatientId]);

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === selectedPatientId) ?? null,
    [patients, selectedPatientId]
  );

  const handleInitializeWorkspace = async () => {
    setInitializing(true);
    setInitError(null);
    try {
      await initializeClinicalWorkspace(user);
      await loadAccountContext();
    } catch (error) {
      setInitError(error instanceof Error ? error.message : 'Workspace setup failed.');
    } finally {
      setInitializing(false);
    }
  };

  if (profileLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-sm space-y-3 rounded-2xl border border-slate-200 bg-white p-6">
          <div className="h-5 w-40 animate-pulse rounded bg-slate-200" />
          <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-4 w-3/4 animate-pulse rounded bg-slate-100" />
        </div>
      </div>
    );
  }

  // First-time user explicit onboarding (never auto-seeds on mount)
  if (!userProfile) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 sm:p-6">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="flex items-center justify-between gap-4">
            <span className="text-lg font-bold tracking-tight text-slate-900">CarePulse EHR</span>
            <button
              type="button"
              onClick={() => void signOut(auth)}
              className="inline-flex min-h-[40px] items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>

          <h1 className="mt-5 text-2xl font-bold text-slate-900">
            {user.email === ADMIN_EMAIL
              ? 'Initialize Clinical Provider Workspace'
              : 'Set Up Your Personal EHR Chart'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {user.email === ADMIN_EMAIL
              ? 'Create your verified attending physician profile, sample clinical patient roster, baseline lab records, and automated appointment schedule.'
              : 'Create your secure patient chart with owner-isolated contact details, baseline vitals, and real-time care messaging.'}
          </p>

          {initError && (
            <div role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
              {initError}
            </div>
          )}

          <button
            type="button"
            disabled={initializing}
            onClick={() => void handleInitializeWorkspace()}
            className="mt-6 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
          >
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            <span>
              {initializing
                ? 'Provisioning Secure EHR...'
                : user.email === ADMIN_EMAIL
                ? 'Initialize Clinical Workspace'
                : 'Create My EHR Chart'}
            </span>
          </button>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <Activity className="h-5 w-5" aria-hidden="true" /> },
    { id: 'records', label: 'Records', icon: <FileText className="h-5 w-5" aria-hidden="true" /> },
    { id: 'ai_dx', label: 'AI Dx', icon: <FileSearch className="h-5 w-5" aria-hidden="true" /> },
    { id: 'care', label: 'Care', icon: <CalendarClock className="h-5 w-5" aria-hidden="true" /> },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      {/* Desktop Left Clinical Rail */}
      <aside className="hidden lg:flex lg:w-72 lg:shrink-0 lg:flex-col lg:justify-between lg:border-r lg:border-slate-200 lg:bg-white lg:p-5">
        <div className="space-y-6">
          <div className="flex items-center justify-between gap-2">
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              CarePulse EHR
            </span>
          </div>

          <nav aria-label="Primary EHR Navigation" className="space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {item.icon}
                  <span>{item.label === 'AI Dx' ? 'AI Diagnostics' : item.label === 'Care' ? 'Schedule & Messages' : item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Desktop Patient Roster Switcher */}
          {patients.length > 0 && (
            <div className="border-t border-slate-100 pt-5">
              <p className="px-2 text-xs font-semibold text-slate-500">
                {isClinician ? `Assigned Patients (${patients.length})` : 'My EHR Chart'}
              </p>
              <div className="mt-2 space-y-1">
                {patients.map((p) => {
                  const isSelected = p.id === selectedPatientId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedPatientId(p.id)}
                      className={`flex min-h-[44px] w-full flex-col items-start rounded-xl px-3 py-2 text-left transition-colors ${
                        isSelected
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="text-sm font-semibold truncate w-full">{p.fullName}</span>
                      <span className={`font-mono text-[11px] ${isSelected ? 'text-slate-300' : 'text-slate-500'}`}>
                        {p.mrn} · {p.status}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Desktop Clinician / User Footer */}
        <div className="space-y-3 border-t border-slate-100 pt-4">
          <PWAInstallButton />

          <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-2.5">
            {!avatarError ? (
              <img
                src="/src/assets/images/clinician_avatar_1796565827072.jpg"
                alt={userProfile.displayName}
                referrerPolicy="no-referrer"
                onError={() => setAvatarError(true)}
                className="h-10 w-10 shrink-0 rounded-xl object-cover"
              />
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-700 text-white">
                {isClinician ? <Stethoscope className="h-5 w-5" /> : <UserCheck className="h-5 w-5" />}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-slate-900">{userProfile.displayName}</p>
              <p className="truncate text-xs text-slate-500">
                {isClinician ? 'Clinical Provider' : 'Patient Member'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void signOut(auth)}
              aria-label="Sign out"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Sticky Top App Bar (52px height) */}
      <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-md lg:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            CarePulse
          </span>
          {selectedPatient && (
            <span className="truncate text-xs text-slate-500">
              · {selectedPatient.fullName}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <PWAInstallButton compact />
          <button
            type="button"
            onClick={() => void signOut(auth)}
            aria-label="Sign out"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 pb-24 pt-5 px-4 sm:px-6 lg:px-8 lg:py-8">
        <div className="mx-auto max-w-5xl">
          {activeTab === 'overview' && (
            <OverviewTab
              userProfile={userProfile}
              privateInfo={privateInfo}
              patients={patients}
              selectedPatient={selectedPatient}
              onSelectPatient={setSelectedPatientId}
              isClinician={isClinician}
              isAdmin={isAdmin}
            />
          )}

          {activeTab === 'records' && (
            <RecordsTab
              patient={selectedPatient}
              records={records}
              userProfile={userProfile}
              isClinician={isClinician}
              onAnalyzeInAiDx={(title, reportText) => {
                setPrefilledDxReport({ title, text: reportText });
                setActiveTab('ai_dx');
              }}
            />
          )}

          {activeTab === 'ai_dx' && (
            <AiDiagnosisTab
              patient={selectedPatient}
              diagnoses={diagnoses}
              userProfile={userProfile}
              isClinician={isClinician}
              prefilledReport={prefilledDxReport}
              onClearPrefilledReport={() => setPrefilledDxReport(null)}
              onScheduleFromDiagnosis={(reasonText) => {
                setPrefilledReason(reasonText);
                setActiveTab('care');
              }}
            />
          )}

          {activeTab === 'care' && (
            <CareTab
              patient={selectedPatient}
              appointments={appointments}
              messages={messages}
              userProfile={userProfile}
              isClinician={isClinician}
              prefilledReason={prefilledReason}
              onClearPrefilledReason={() => setPrefilledReason('')}
            />
          )}
        </div>
      </main>

      {/* Mobile Fixed Bottom Thumb Navigation Bar (60px height) */}
      <nav
        aria-label="Mobile EHR Bottom Navigation"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe lg:hidden"
      >
        <div className="grid h-[60px] grid-cols-4 items-center">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 px-1 transition-colors ${
                  active ? 'text-teal-700' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.icon}
                <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
