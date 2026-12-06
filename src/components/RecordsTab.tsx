import React, { useMemo, useState } from 'react';
import {
  Activity,
  ClipboardList,
  Edit3,
  FileSpreadsheet,
  FlaskConical,
  Pill,
  Plus,
  Scan,
  Search,
  X,
} from 'lucide-react';
import { addDoc, collection, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { BLUEPRINT_LIMITS, clampText, formatTimestamp } from '../lib/validation';
import { ClarityLabPanel } from './ClarityLabPanel';
import type {
  MedicalRecord,
  PatientChart,
  RecordType,
  RecordUrgency,
  UserProfile,
} from '../types/ehr';

interface RecordsTabProps {
  patient: PatientChart | null;
  records: MedicalRecord[];
  userProfile: UserProfile;
  isClinician: boolean;
  onAnalyzeInAiDx: (title: string, reportText: string) => void;
}

const TYPE_META: Record<RecordType, { label: string; icon: React.ReactNode }> = {
  lab_result: { label: 'Lab Result', icon: <FileSpreadsheet className="h-4 w-4 text-teal-700" aria-hidden="true" /> },
  clinical_note: { label: 'Clinical Note', icon: <ClipboardList className="h-4 w-4 text-slate-700" aria-hidden="true" /> },
  prescription: { label: 'Prescription', icon: <Pill className="h-4 w-4 text-indigo-700" aria-hidden="true" /> },
  imaging: { label: 'Imaging', icon: <Scan className="h-4 w-4 text-sky-700" aria-hidden="true" /> },
  vitals: { label: 'Vitals', icon: <Activity className="h-4 w-4 text-emerald-700" aria-hidden="true" /> },
};

const URGENCY_LABEL: Record<RecordUrgency, { text: string; color: string }> = {
  routine: { text: 'Routine', color: 'text-slate-600' },
  attention: { text: 'Attention', color: 'text-amber-700 font-semibold' },
  critical: { text: 'Critical', color: 'text-rose-700 font-semibold' },
};

export const RecordsTab: React.FC<RecordsTabProps> = ({
  patient,
  records,
  userProfile,
  isClinician,
  onAnalyzeInAiDx,
}) => {
  const [subView, setSubView] = useState<'timeline' | 'claritylab'>('timeline');
  const [filterType, setFilterType] = useState<'all' | RecordType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddSheet, setShowAddSheet] = useState(false);
  const [editingRecord, setEditingRecord] = useState<MedicalRecord | null>(null);
  const [saving, setSaving] = useState(false);

  // Form state
  const [recType, setRecType] = useState<RecordType>('lab_result');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [metricsText, setMetricsText] = useState('');
  const [urgency, setUrgency] = useState<RecordUrgency>('routine');

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((r) => {
      const matchesType = filterType === 'all' || r.type === filterType;
      const matchesQuery =
        !q ||
        r.title.toLowerCase().includes(q) ||
        r.summary.toLowerCase().includes(q) ||
        (r.metricsText ?? '').toLowerCase().includes(q);
      return matchesType && matchesQuery;
    });
  }, [records, filterType, searchQuery]);

  const openCreateSheet = () => {
    setEditingRecord(null);
    setRecType('lab_result');
    setTitle('');
    setSummary('');
    setMetricsText('');
    setUrgency('routine');
    setShowAddSheet(true);
  };

  const openEditSheet = (record: MedicalRecord) => {
    setEditingRecord(record);
    setRecType(record.type);
    setTitle(record.title);
    setSummary(record.summary);
    setMetricsText(record.metricsText ?? '');
    setUrgency(record.urgency);
    setShowAddSheet(true);
  };

  const handleSubmitRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient) return;
    const cleanTitle = clampText(title, BLUEPRINT_LIMITS.RECORD_TITLE_MAX);
    const cleanSummary = clampText(summary, BLUEPRINT_LIMITS.RECORD_SUMMARY_MAX);
    const cleanMetrics = clampText(metricsText, BLUEPRINT_LIMITS.RECORD_METRICS_MAX);

    if (cleanTitle.length < 2 || cleanSummary.length < 2) return;
    setSaving(true);

    try {
      if (editingRecord) {
        const recordPath = `patients/${patient.id}/records/${editingRecord.id}`;
        await updateDoc(doc(db, 'patients', patient.id, 'records', editingRecord.id), {
          title: cleanTitle,
          summary: cleanSummary,
          ...(cleanMetrics ? { metricsText: cleanMetrics } : {}),
          urgency,
          updatedAt: serverTimestamp(),
        });
      } else {
        const colPath = `patients/${patient.id}/records`;
        await addDoc(collection(db, 'patients', patient.id, 'records'), {
          patientId: patient.id,
          authorUid: userProfile.uid,
          authorName: clampText(userProfile.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
          authorRole: isClinician ? 'provider' : 'patient',
          type: recType,
          title: cleanTitle,
          summary: cleanSummary,
          ...(cleanMetrics ? { metricsText: cleanMetrics } : {}),
          urgency,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        void colPath;
      }
      setShowAddSheet(false);
    } catch (error) {
      handleFirestoreError(
        error,
        editingRecord ? OperationType.UPDATE : OperationType.CREATE,
        `patients/${patient.id}/records`
      );
    } finally {
      setSaving(false);
    }
  };

  if (!patient) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
        Select a patient chart to view real-time medical records.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Medical Records</h1>
          <p className="text-sm text-slate-600">
            Live clinical timeline for {patient.fullName} · {records.length} synced entries
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
            <button
              type="button"
              onClick={() => setSubView('timeline')}
              className={`min-h-[38px] rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                subView === 'timeline' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Timeline
            </button>
            <button
              type="button"
              onClick={() => setSubView('claritylab')}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                subView === 'claritylab' ? 'bg-teal-700 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
              <span>ClarityLab LIS</span>
            </button>
          </div>

          <button
            type="button"
            onClick={openCreateSheet}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Record</span>
          </button>
        </div>
      </div>

      {subView === 'claritylab' ? (
        <ClarityLabPanel
          patient={patient}
          userProfile={userProfile}
          isClinician={isClinician}
          onSavedToRecords={() => setFilterType('lab_result')}
          onAnalyzeInAiDx={onAnalyzeInAiDx}
        />
      ) : (
        <>
          {/* Search & Segmented Type Filter */}
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search labs, medications, clinical notes..."
                className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {(
                [
                  ['all', 'All'],
                  ['lab_result', 'Labs'],
                  ['clinical_note', 'Notes'],
                  ['prescription', 'Prescriptions'],
                  ['imaging', 'Imaging'],
                  ['vitals', 'Vitals'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilterType(key)}
                  className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    filterType === key
                      ? 'bg-teal-700 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

      {/* Real-Time Records Timeline */}
      {filteredRecords.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-base font-semibold text-slate-900">No matching medical records</p>
          <p className="mt-1 text-sm text-slate-600">
            {records.length === 0
              ? 'Add a lab result, clinical note, or prescription to begin this chart timeline.'
              : 'Try adjusting your search query or record filter.'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {filteredRecords.map((record) => {
            const typeInfo = TYPE_META[record.type];
            const urgencyInfo = URGENCY_LABEL[record.urgency];
            return (
              <article key={record.id} className="p-5 transition-colors hover:bg-slate-50/70">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100">
                      {typeInfo.icon}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-medium text-slate-700">{typeInfo.label}</span>
                        <span aria-hidden="true">·</span>
                        <span className={urgencyInfo.color}>{urgencyInfo.text}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatTimestamp(record.createdAt)}</span>
                      </div>

                      <h3 className="mt-1 text-base font-semibold text-slate-900">{record.title}</h3>
                      <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{record.summary}</p>

                      {record.metricsText && (
                        <p className="mt-2.5 rounded-xl bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 tabular-nums">
                          {record.metricsText}
                        </p>
                      )}

                      <p className="mt-2.5 text-xs text-slate-500">
                        Logged by {record.authorName} ({record.authorRole === 'provider' ? 'Clinician' : 'Patient'})
                      </p>
                    </div>
                  </div>

                  {isClinician && (
                    <button
                      type="button"
                      onClick={() => openEditSheet(record)}
                      aria-label={`Edit ${record.title}`}
                      className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
        </>
      )}

      {/* Add / Edit Record Bottom Sheet */}
      {showAddSheet && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={(e) => void handleSubmitRecord(e)}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">
                {editingRecord ? 'Update Medical Record' : 'New Medical Record'}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddSheet(false)}
                aria-label="Close record form"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              {!editingRecord && (
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs font-medium text-slate-700">
                    Record Category
                    <select
                      value={recType}
                      onChange={(e) => setRecType(e.target.value as RecordType)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    >
                      <option value="lab_result">Lab Result</option>
                      <option value="clinical_note">Clinical Note</option>
                      <option value="prescription">Prescription</option>
                      <option value="imaging">Imaging Report</option>
                      <option value="vitals">Vitals Check</option>
                    </select>
                  </label>

                  <label className="block text-xs font-medium text-slate-700">
                    Urgency
                    <select
                      value={urgency}
                      onChange={(e) => setUrgency(e.target.value as RecordUrgency)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    >
                      <option value="routine">Routine</option>
                      <option value="attention">Attention</option>
                      <option value="critical">Critical</option>
                    </select>
                  </label>
                </div>
              )}

              {editingRecord && (
                <label className="block text-xs font-medium text-slate-700">
                  Urgency
                  <select
                    value={urgency}
                    onChange={(e) => setUrgency(e.target.value as RecordUrgency)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="routine">Routine</option>
                    <option value="attention">Attention</option>
                    <option value="critical">Critical</option>
                  </select>
                </label>
              )}

              <label className="block text-xs font-medium text-slate-700">
                Record Title
                <input
                  type="text"
                  required
                  maxLength={BLUEPRINT_LIMITS.RECORD_TITLE_MAX}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., HbA1c Follow-Up Lab Panel"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Clinical Summary &amp; Observations
                <textarea
                  required
                  rows={4}
                  maxLength={BLUEPRINT_LIMITS.RECORD_SUMMARY_MAX}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="Enter clinical findings, dosage instructions, or symptoms..."
                  className="mt-1 w-full rounded-xl border border-slate-200 p-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Structured Metrics / Dosage (optional)
                <input
                  type="text"
                  maxLength={BLUEPRINT_LIMITS.RECORD_METRICS_MAX}
                  value={metricsText}
                  onChange={(e) => setMetricsText(e.target.value)}
                  placeholder="e.g., Lisinopril 10mg PO daily · BP target <130/80"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="mt-5 flex min-h-[48px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {saving ? 'Saving to EHR...' : editingRecord ? 'Save Record Changes' : 'Publish Real-Time Record'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
