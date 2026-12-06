import React, { useEffect, useState } from 'react';
import {
  CalendarCheck,
  CalendarClock,
  Check,
  Clock,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  Video,
  Building2,
  XCircle,
} from 'lucide-react';
import { addDoc, collection, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { BLUEPRINT_LIMITS, clampText, formatTimestamp } from '../lib/validation';
import type {
  AiScheduleSuggestion,
  Appointment,
  AppointmentStatus,
  CareMessage,
  PatientChart,
  UserProfile,
} from '../types/ehr';

interface CareTabProps {
  patient: PatientChart | null;
  appointments: Appointment[];
  messages: CareMessage[];
  userProfile: UserProfile;
  isClinician: boolean;
  prefilledReason: string;
  onClearPrefilledReason: () => void;
}

const APPT_STATUS_LABEL: Record<AppointmentStatus, { label: string; style: string }> = {
  requested: { label: 'Requested', style: 'text-amber-700 bg-amber-50 border-amber-200' },
  confirmed: { label: 'Confirmed', style: 'text-emerald-800 bg-emerald-50 border-emerald-200' },
  rescheduled: { label: 'Rescheduled', style: 'text-sky-800 bg-sky-50 border-sky-200' },
  completed: { label: 'Completed', style: 'text-slate-700 bg-slate-100 border-slate-200' },
  cancelled: { label: 'Cancelled', style: 'text-rose-700 bg-rose-50 border-rose-200' },
};

export const CareTab: React.FC<CareTabProps> = ({
  patient,
  appointments,
  messages,
  userProfile,
  isClinician,
  prefilledReason,
  onClearPrefilledReason,
}) => {
  const [subView, setSubView] = useState<'appointments' | 'messages'>('appointments');

  // AI Scheduling state
  const [reason, setReason] = useState(prefilledReason);
  const [preferredWindow, setPreferredWindow] = useState('Morning (8:30 AM - 12:00 PM)');
  const [schedulingLoading, setSchedulingLoading] = useState(false);
  const [suggestion, setSuggestion] = useState<AiScheduleSuggestion | null>(null);
  const [bookingSlotIdx, setBookingSlotIdx] = useState<number | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  // Messaging state
  const [msgText, setMsgText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [draftingMsg, setDraftingMsg] = useState(false);

  useEffect(() => {
    if (prefilledReason) {
      setReason(prefilledReason);
      setSubView('appointments');
      onClearPrefilledReason();
    }
  }, [prefilledReason, onClearPrefilledReason]);

  const patientAppointments = patient
    ? appointments.filter((a) => a.patientId === patient.id)
    : appointments;

  const handleFindSlots = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient) return;
    const cleanReason = clampText(reason, BLUEPRINT_LIMITS.APPOINTMENT_REASON_MAX);
    if (cleanReason.length < 2) {
      setScheduleError('Describe the visit reason or symptoms.');
      return;
    }

    setSchedulingLoading(true);
    setScheduleError(null);
    setSuggestion(null);

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Authentication required.');

      const bookedSlots = appointments
        .filter((a) => a.status !== 'cancelled' && a.status !== 'completed')
        .map((a) => a.scheduledStart);

      const patientSummary = `${patient.fullName}, Age ${patient.age}, Gender: ${patient.sex}, Status: ${
        patient.status
      }, Previous Conditions: ${patient.chronicConditions.join(', ') || 'None'}, Current Symptoms: ${
        (patient.currentSymptoms ?? []).join(', ') || 'None'
      }, Current Medicine: ${(patient.currentMedications ?? []).join(', ') || 'None'}`;

      const resp = await fetch('/api/ai/schedule', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          reason: cleanReason,
          patientSummary,
          preferredWindow,
          bookedSlots,
          currentIsoTime: new Date().toISOString(),
        }),
      });

      const data = (await resp.json()) as AiScheduleSuggestion & { error?: string };
      if (!resp.ok) throw new Error(data.error || 'Failed to generate scheduling slots.');
      setSuggestion(data);
    } catch (error) {
      setScheduleError(error instanceof Error ? error.message : 'Unable to fetch AI slots.');
    } finally {
      setSchedulingLoading(false);
    }
  };

  const handleBookSlot = async (slotIdx: number) => {
    if (!patient || !suggestion) return;
    const chosen = suggestion.suggestedSlots[slotIdx];
    if (!chosen) return;
    setBookingSlotIdx(slotIdx);

    try {
      await addDoc(collection(db, 'appointments'), {
        patientId: patient.id,
        patientUid: patient.patientUid,
        providerUid: patient.providerUid,
        patientName: clampText(patient.fullName, BLUEPRINT_LIMITS.PATIENT_NAME_MAX),
        providerName: isClinician
          ? clampText(userProfile.displayName, BLUEPRINT_LIMITS.PATIENT_NAME_MAX)
          : 'Attending Physician',
        reason: clampText(reason, BLUEPRINT_LIMITS.APPOINTMENT_REASON_MAX),
        urgency: suggestion.assessedUrgency,
        scheduledStart: clampText(chosen.isoStart, 40),
        durationMinutes: suggestion.recommendedDurationMinutes,
        visitType: suggestion.recommendedVisitType,
        status: isClinician ? 'confirmed' : 'requested',
        aiSchedulingRationale: clampText(
          `${chosen.rationale} ${suggestion.providerBrief}`,
          BLUEPRINT_LIMITS.APPOINTMENT_RATIONALE_MAX
        ),
        preVisitChecklist: suggestion.preVisitChecklist
          .slice(0, BLUEPRINT_LIMITS.CHECKLIST_COUNT_MAX)
          .map((item) => clampText(item, BLUEPRINT_LIMITS.CHECKLIST_ITEM_MAX)),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await addDoc(collection(db, 'patients', patient.id, 'messages'), {
        patientId: patient.id,
        senderUid: userProfile.uid,
        senderName: clampText(userProfile.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
        senderRole: isClinician ? 'provider' : 'patient',
        body: `Scheduled ${suggestion.recommendedVisitType.replace('_', ' ')} visit for ${
          chosen.displayLabel
        } (${reason.slice(0, 120)}).`,
        createdAt: serverTimestamp(),
      });

      setSuggestion(null);
      setReason('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'appointments');
    } finally {
      setBookingSlotIdx(null);
    }
  };

  const handleAppointmentStatus = async (appt: Appointment, nextStatus: AppointmentStatus) => {
    try {
      await updateDoc(doc(db, 'appointments', appt.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `appointments/${appt.id}`);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient) return;
    const cleanBody = clampText(msgText, BLUEPRINT_LIMITS.MESSAGE_BODY_MAX);
    if (!cleanBody) return;
    setSendingMsg(true);
    try {
      await addDoc(collection(db, 'patients', patient.id, 'messages'), {
        patientId: patient.id,
        senderUid: userProfile.uid,
        senderName: clampText(userProfile.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX),
        senderRole: isClinician ? 'provider' : 'patient',
        body: cleanBody,
        createdAt: serverTimestamp(),
      });
      setMsgText('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `patients/${patient.id}/messages`);
    } finally {
      setSendingMsg(false);
    }
  };

  const handleAiDraftMessage = async () => {
    if (!patient) return;
    setDraftingMsg(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) return;
      const context =
        msgText.trim() ||
        `Patient ${patient.fullName} (Status: ${patient.status}, Vitals BP ${patient.latestVitals.systolicBp}/${patient.latestVitals.diastolicBp}, HR ${patient.latestVitals.heartRate}). Follow up on recent records and upcoming appointment.`;

      const resp = await fetch('/api/ai/draft-message', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          clinicalContext: context,
          senderRole: isClinician ? 'provider' : 'patient',
        }),
      });
      const data = (await resp.json()) as { draftedMessage?: string };
      if (resp.ok && data.draftedMessage) {
        setMsgText(data.draftedMessage);
      }
    } finally {
      setDraftingMsg(false);
    }
  };

  if (!patient) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
        Select a patient chart to manage automated appointments and care messaging.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Care Coordination &amp; Scheduling</h1>
          <p className="text-sm text-slate-600">
            Automated appointment triage and real-time care messaging for {patient.fullName}.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 rounded-xl bg-slate-200/70 p-1 self-start">
          <button
            type="button"
            onClick={() => setSubView('appointments')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              subView === 'appointments' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Appointments ({patientAppointments.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubView('messages')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              subView === 'messages' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Care Messages ({messages.length})</span>
          </button>
        </div>
      </div>

      {subView === 'appointments' ? (
        <div className="space-y-6">
          {/* Automated AI Appointment Scheduler */}
          <form onSubmit={(e) => void handleFindSlots(e)} className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">Automated AI Appointment Scheduler</h2>
            <p className="mt-1 text-xs text-slate-500">
              Assesses clinical urgency, recommends telehealth or in-person duration, and finds conflict-free times.
            </p>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
                Reason for Visit / Symptoms
                <input
                  type="text"
                  required
                  maxLength={BLUEPRINT_LIMITS.APPOINTMENT_REASON_MAX}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g., Persistent elevated blood pressure readings and dizziness"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Preferred Time Window
                <select
                  value={preferredWindow}
                  onChange={(e) => setPreferredWindow(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="Morning (8:30 AM - 12:00 PM)">Morning (8:30 AM - 12:00 PM)</option>
                  <option value="Afternoon (1:00 PM - 5:00 PM)">Afternoon (1:00 PM - 5:00 PM)</option>
                  <option value="Urgent Earliest Available">Urgent Earliest Available</option>
                </select>
              </label>
            </div>

            {scheduleError && (
              <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {scheduleError}
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="submit"
                disabled={schedulingLoading}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {schedulingLoading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Computing Optimal Slots...</span>
                  </>
                ) : (
                  <>
                    <CalendarCheck className="h-4 w-4" aria-hidden="true" />
                    <span>Find Optimal Slots with AI</span>
                  </>
                )}
              </button>
            </div>

            {/* AI Proposed Slots */}
            {suggestion && (
              <div className="mt-5 border-t border-slate-100 pt-5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                  <span className="font-semibold text-teal-800">
                    Assessed Urgency: {suggestion.assessedUrgency.toUpperCase()}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Recommended: {suggestion.recommendedVisitType === 'telehealth' ? 'Telehealth Video' : 'In-Person Clinic'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{suggestion.recommendedDurationMinutes} min</span>
                </div>
                <p className="mt-1.5 text-xs text-slate-600">{suggestion.providerBrief}</p>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {suggestion.suggestedSlots.map((slot, idx) => (
                    <div
                      key={slot.isoStart}
                      className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50 p-3.5"
                    >
                      <div>
                        <p className="font-mono text-xs font-semibold text-slate-900">{slot.displayLabel}</p>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600">{slot.rationale}</p>
                      </div>
                      <button
                        type="button"
                        disabled={bookingSlotIdx !== null}
                        onClick={() => void handleBookSlot(idx)}
                        className="mt-3 flex min-h-[40px] w-full items-center justify-center rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                      >
                        {bookingSlotIdx === idx ? 'Booking...' : 'Book This Slot'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>

          {/* Booked Appointments List */}
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-slate-900">Scheduled Visits</h2>

            {patientAppointments.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
                No appointments scheduled yet. Use the automated scheduler above to book a visit.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
                {patientAppointments.map((appt) => {
                  const statusMeta = APPT_STATUS_LABEL[appt.status];
                  const isTerminal = appt.status === 'completed' || appt.status === 'cancelled';

                  return (
                    <article key={appt.id} className="p-5">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className={`rounded-lg border px-2 py-0.5 font-semibold ${statusMeta.style}`}>
                              {statusMeta.label}
                            </span>
                            <span className="inline-flex items-center gap-1 text-slate-600">
                              {appt.visitType === 'telehealth' ? (
                                <Video className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                              ) : (
                                <Building2 className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
                              )}
                              {appt.visitType === 'telehealth' ? 'Telehealth' : 'In-Person'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 font-mono text-slate-700 tabular-nums">
                              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                              {formatTimestamp(appt.scheduledStart)} ({appt.durationMinutes}m)
                            </span>
                          </div>

                          <h3 className="mt-2 text-base font-semibold text-slate-900">{appt.reason}</h3>
                          <p className="mt-1 text-xs text-slate-500">
                            Patient: {appt.patientName} · Provider: {appt.providerName} · Priority: {appt.urgency}
                          </p>

                          {appt.aiSchedulingRationale && (
                            <p className="mt-2 text-xs leading-relaxed text-slate-600">
                              {appt.aiSchedulingRationale}
                            </p>
                          )}

                          {appt.preVisitChecklist.length > 0 && (
                            <ul className="mt-2.5 space-y-1 text-xs text-slate-600">
                              {appt.preVisitChecklist.map((c, idx) => (
                                <li key={idx}>• {c}</li>
                              ))}
                            </ul>
                          )}
                        </div>

                        {!isTerminal && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {isClinician && appt.status !== 'confirmed' && (
                              <button
                                type="button"
                                onClick={() => void handleAppointmentStatus(appt, 'confirmed')}
                                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Confirm</span>
                              </button>
                            )}
                            {isClinician && (
                              <button
                                type="button"
                                onClick={() => void handleAppointmentStatus(appt, 'completed')}
                                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                <span>Mark Completed</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleAppointmentStatus(appt, 'cancelled')}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
                            >
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Cancel</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Real-Time Provider-Patient Care Messaging */
        <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">
              Secure Care Thread · {patient.fullName}
            </h2>
            <p className="text-xs text-slate-500">
              Immutable clinical communication log synced in real time.
            </p>
          </div>

          <div className="max-h-[420px] min-h-[260px] space-y-3 overflow-y-auto bg-slate-50/50 p-5">
            {messages.length === 0 ? (
              <p className="py-12 text-center text-sm text-slate-500">
                No messages yet. Start a care update or use AI Draft to summarize clinical notes.
              </p>
            ) : (
              messages.map((m) => {
                const isSelf = m.senderUid === userProfile.uid;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm sm:max-w-[72%] ${
                        isSelf
                          ? 'bg-teal-700 text-white'
                          : 'border border-slate-200 bg-white text-slate-800'
                      }`}
                    >
                      <div
                        className={`mb-1 flex items-center gap-2 text-[11px] ${
                          isSelf ? 'text-teal-100' : 'text-slate-500'
                        }`}
                      >
                        <span className="font-semibold">{m.senderName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{m.senderRole === 'provider' ? 'Provider' : 'Patient'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatTimestamp(m.createdAt)}</span>
                      </div>
                      <p className="leading-relaxed whitespace-pre-wrap">{m.body}</p>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <form onSubmit={(e) => void handleSendMessage(e)} className="border-t border-slate-200 bg-white p-4">
            <div className="flex flex-col gap-2">
              <textarea
                rows={2}
                maxLength={BLUEPRINT_LIMITS.MESSAGE_BODY_MAX}
                value={msgText}
                onChange={(e) => setMsgText(e.target.value)}
                placeholder="Write a care update, medication clarification, or symptom note..."
                className="w-full rounded-xl border border-slate-200 p-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={draftingMsg}
                  onClick={() => void handleAiDraftMessage()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60 whitespace-nowrap"
                >
                  <Sparkles className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                  <span>{draftingMsg ? 'Drafting...' : 'AI Draft Clear Reply'}</span>
                </button>

                <button
                  type="submit"
                  disabled={sendingMsg || !msgText.trim()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  <span>{sendingMsg ? 'Sending...' : 'Send Message'}</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
