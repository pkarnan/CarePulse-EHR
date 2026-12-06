import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  FileSearch,
  ImagePlus,
  Loader2,
  ShieldCheck,
  Stethoscope,
  X,
} from 'lucide-react';
import { addDoc, collection, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { BLUEPRINT_LIMITS, clampText, formatTimestamp } from '../lib/validation';
import type { AiDiagnosis, PatientChart, PrimaryFinding, RiskLevel, UserProfile } from '../types/ehr';

interface AiDiagnosisTabProps {
  patient: PatientChart | null;
  diagnoses: AiDiagnosis[];
  userProfile: UserProfile;
  isClinician: boolean;
  prefilledReport?: { title: string; text: string } | null;
  onClearPrefilledReport?: () => void;
  onScheduleFromDiagnosis: (reason: string) => void;
}

const SAMPLE_REPORTS = [
  {
    label: 'Metabolic & Lipid Panel',
    title: 'Fasting Metabolic & Lipid Panel',
    text: 'Fasting Glucose: 128 mg/dL (ref 70-99). HbA1c: 6.6% (ref <5.7%). Total Cholesterol: 224 mg/dL. LDL: 148 mg/dL (ref <100). HDL: 42 mg/dL. Triglycerides: 190 mg/dL. Creatinine: 0.9 mg/dL. eGFR: 88 mL/min.',
  },
  {
    label: 'CBC & Thyroid Panel',
    title: 'Complete Blood Count & TSH',
    text: 'WBC: 7.4 K/uL. Hemoglobin: 10.6 g/dL (ref 12.0-15.5). MCV: 74 fL (ref 80-100). Ferritin: 11 ng/mL (ref 15-150). Platelets: 265 K/uL. TSH: 2.1 mIU/L.',
  },
  {
    label: 'Chest Radiograph Note',
    title: 'Chest X-Ray PA/Lateral Impression',
    text: 'Mild patchy opacity in right lower lung zone consistent with early community-acquired infiltrate. Cardiac silhouette normal in size. No pleural effusion or pneumothorax. SpO2 95% on room air, Temp 38.2 C.',
  },
];

const RISK_META: Record<RiskLevel, { label: string; style: string }> = {
  low: { label: 'Low Risk', style: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  moderate: { label: 'Moderate Risk', style: 'bg-amber-50 text-amber-800 border-amber-200' },
  high: { label: 'High Priority', style: 'bg-orange-50 text-orange-800 border-orange-200' },
  critical: { label: 'Critical Alert', style: 'bg-rose-50 text-rose-800 border-rose-200' },
};

export const AiDiagnosisTab: React.FC<AiDiagnosisTabProps> = ({
  patient,
  diagnoses,
  userProfile,
  isClinician,
  prefilledReport,
  onClearPrefilledReport,
  onScheduleFromDiagnosis,
}) => {
  const [reportTitle, setReportTitle] = useState('');
  const [reportInputText, setReportInputText] = useState('');
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string | null>(null);
  const [imageFileName, setImageFileName] = useState<string | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [signOffNotes, setSignOffNotes] = useState<Record<string, string>>({});
  const [signingId, setSigningId] = useState<string | null>(null);

  useEffect(() => {
    if (prefilledReport) {
      setReportTitle(prefilledReport.title);
      setReportInputText(prefilledReport.text);
      setErrorMsg(null);
      onClearPrefilledReport?.();
    }
  }, [prefilledReport, onClearPrefilledReport]);

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setErrorMsg('Please select a PNG, JPEG, or WebP report image.');
      return;
    }
    if (file.size > 3_500_000) {
      setErrorMsg('Image file must be under 3.5 MB.');
      return;
    }
    setErrorMsg(null);
    setImageFileName(file.name);
    setImageMimeType(file.type);
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setImageBase64(base64);
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patient) return;
    const cleanTitle = clampText(reportTitle, BLUEPRINT_LIMITS.REPORT_TITLE_MAX);
    const cleanInput = clampText(
      reportInputText || (imageFileName ? `Uploaded clinical report image: ${imageFileName}` : ''),
      BLUEPRINT_LIMITS.REPORT_INPUT_MAX
    );

    if (cleanTitle.length < 2 || (!cleanInput && !imageBase64)) {
      setErrorMsg('Enter a report title and either paste lab findings or attach a report image.');
      return;
    }

    setAnalyzing(true);
    setErrorMsg(null);

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error('Please sign in again to run AI diagnostic analysis.');
      }

      const patientSummary = `Name: ${patient.fullName}, Age ${patient.age}, Gender: ${patient.sex}, Blood ${
        patient.bloodType
      }, Previous Medical Conditions: ${patient.chronicConditions.join(', ') || 'None'}, Current Symptoms: ${
        (patient.currentSymptoms ?? []).join(', ') || 'None reported'
      }, Current Medicine: ${
        (patient.currentMedications ?? []).join(', ') || 'None'
      }, Allergies: ${patient.allergies.join(', ') || 'None'}, Latest Vitals: HR ${
        patient.latestVitals.heartRate
      } bpm, BP ${patient.latestVitals.systolicBp}/${patient.latestVitals.diastolicBp}, SpO2 ${
        patient.latestVitals.spo2
      }%, Temp ${patient.latestVitals.tempC}C.`;

      const resp = await fetch('/api/ai/diagnose', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          reportTitle: cleanTitle,
          reportInputText: cleanInput,
          patientSummary,
          ...(imageBase64 && imageMimeType ? { imageBase64, imageMimeType } : {}),
        }),
      });

      const data = (await resp.json()) as {
        error?: string;
        riskLevel: RiskLevel;
        summary: string;
        primaryFindings: PrimaryFinding[];
        differentialInsights: string[];
        recommendedActions: string[];
        suggestedFollowUpWindow: string;
      };

      if (!resp.ok) {
        throw new Error(data.error || 'AI diagnostic analysis failed.');
      }

      try {
        await addDoc(collection(db, 'patients', patient.id, 'diagnoses'), {
          patientId: patient.id,
          authorUid: userProfile.uid,
          reportTitle: cleanTitle,
          reportInputText: cleanInput,
          riskLevel: data.riskLevel,
          summary: clampText(data.summary, BLUEPRINT_LIMITS.DIAGNOSIS_SUMMARY_MAX),
          primaryFindings: data.primaryFindings.slice(0, 10),
          differentialInsights: data.differentialInsights.slice(0, 6).map((s) => s.slice(0, 300)),
          recommendedActions: data.recommendedActions.slice(0, 8).map((s) => s.slice(0, 300)),
          suggestedFollowUpWindow: clampText(data.suggestedFollowUpWindow, 160),
          clinicianReviewed: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (fsErr) {
        handleFirestoreError(fsErr, OperationType.CREATE, `patients/${patient.id}/diagnoses`);
      }

      setReportTitle('');
      setReportInputText('');
      setImageBase64(null);
      setImageMimeType(null);
      setImageFileName(null);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Unable to complete diagnostic analysis.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleClinicianSignOff = async (diagnosisId: string) => {
    if (!patient || !isClinician) return;
    setSigningId(diagnosisId);
    const notes = clampText(
      signOffNotes[diagnosisId] || 'Reviewed findings and concurred with recommended follow-up plan.',
      BLUEPRINT_LIMITS.CLINICIAN_NOTES_MAX
    );

    try {
      await updateDoc(doc(db, 'patients', patient.id, 'diagnoses', diagnosisId), {
        clinicianReviewed: true,
        clinicianNotes: notes,
        reviewedByUid: userProfile.uid,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.UPDATE,
        `patients/${patient.id}/diagnoses/${diagnosisId}`
      );
    } finally {
      setSigningId(null);
    }
  };

  if (!patient) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
        Select a patient chart to run AI diagnostic report analysis.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">AI Report Diagnosis</h1>
        <p className="text-sm text-slate-600">
          Analyze lab panels, imaging impressions, or uploaded report photos for {patient.fullName}.
        </p>
      </div>

      {/* Diagnostic Input Card */}
      <form onSubmit={(e) => void handleAnalyze(e)} className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-900">Submit Report for Triage</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {SAMPLE_REPORTS.map((sample) => (
              <button
                key={sample.label}
                type="button"
                onClick={() => {
                  setReportTitle(sample.title);
                  setReportInputText(sample.text);
                }}
                className="min-h-[34px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
              >
                {sample.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 space-y-3">
          <label className="block text-xs font-medium text-slate-700">
            Report Title
            <input
              type="text"
              required
              maxLength={BLUEPRINT_LIMITS.REPORT_TITLE_MAX}
              value={reportTitle}
              onChange={(e) => setReportTitle(e.target.value)}
              placeholder="e.g., Comprehensive Metabolic Panel · Dec 2026"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </label>

          <label className="block text-xs font-medium text-slate-700">
            Lab Values, Radiology Text, or Symptom Report
            <textarea
              rows={4}
              maxLength={BLUEPRINT_LIMITS.REPORT_INPUT_MAX}
              value={reportInputText}
              onChange={(e) => setReportInputText(e.target.value)}
              placeholder="Paste lab biomarkers, reference ranges, or imaging findings..."
              className="mt-1 w-full rounded-xl border border-slate-200 p-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100">
              <ImagePlus className="h-4 w-4 text-teal-700" aria-hidden="true" />
              <span>{imageFileName ? `Attached: ${imageFileName}` : 'Attach Report Image (PNG/JPG)'}</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleImagePick} className="sr-only" />
            </label>

            {imageFileName && (
              <button
                type="button"
                onClick={() => {
                  setImageBase64(null);
                  setImageMimeType(null);
                  setImageFileName(null);
                }}
                className="inline-flex min-h-[36px] items-center gap-1 text-xs font-medium text-rose-700"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Remove image</span>
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {errorMsg}
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-slate-500">
            Decision-support output is saved to the patient chart for clinician review.
          </p>
          <button
            type="submit"
            disabled={analyzing}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {analyzing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Analyzing Report...</span>
              </>
            ) : (
              <>
                <FileSearch className="h-4 w-4" aria-hidden="true" />
                <span>Run AI Diagnostic Analysis</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Diagnostic History List */}
      <section className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">
          Saved Diagnostic Evaluations ({diagnoses.length})
        </h2>

        {diagnoses.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
            No AI diagnostic reports generated yet for {patient.fullName}.
          </div>
        ) : (
          diagnoses.map((dx) => {
            const risk = RISK_META[dx.riskLevel] ?? RISK_META.moderate;
            return (
              <article key={dx.id} className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-semibold ${risk.style}`}>
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{risk.label}</span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatTimestamp(dx.createdAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span className={dx.clinicianReviewed ? 'font-medium text-emerald-700' : 'text-amber-700'}>
                        {dx.clinicianReviewed ? 'Clinician Verified' : 'Pending Clinician Sign-Off'}
                      </span>
                    </div>
                    <h3 className="mt-2 text-lg font-semibold text-slate-900">{dx.reportTitle}</h3>
                  </div>

                  <button
                    type="button"
                    onClick={() => onScheduleFromDiagnosis(`Follow-up for ${dx.reportTitle} (${dx.suggestedFollowUpWindow})`)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 whitespace-nowrap shrink-0"
                  >
                    <CalendarPlus className="h-4 w-4 text-teal-700" aria-hidden="true" />
                    <span>Schedule Follow-Up</span>
                  </button>
                </div>

                <p className="mt-3 text-sm leading-relaxed text-slate-700">{dx.summary}</p>

                {/* Primary Biomarker Findings Table */}
                {dx.primaryFindings.length > 0 && (
                  <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600">
                        <tr>
                          <th className="px-3 py-2.5 font-semibold">Parameter</th>
                          <th className="px-3 py-2.5 font-semibold">Value</th>
                          <th className="px-3 py-2.5 font-semibold">Status</th>
                          <th className="px-3 py-2.5 font-semibold">Interpretation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dx.primaryFindings.map((f, idx) => (
                          <tr key={`${dx.id}-f-${idx}`}>
                            <td className="px-3 py-2.5 font-medium text-slate-900">{f.parameter}</td>
                            <td className="px-3 py-2.5 font-mono text-slate-800 tabular-nums">{f.value}</td>
                            <td className="px-3 py-2.5">
                              <span
                                className={
                                  f.status === 'abnormal'
                                    ? 'font-semibold text-rose-700'
                                    : f.status === 'borderline'
                                    ? 'font-semibold text-amber-700'
                                    : 'text-emerald-700'
                                }
                              >
                                {f.status}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">{f.explanation}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
                  <div>
                    <h4 className="text-xs font-semibold text-slate-700">Differential Insights</h4>
                    <ul className="mt-1.5 space-y-1 text-xs text-slate-600">
                      {dx.differentialInsights.map((item, i) => (
                        <li key={i}>• {item}</li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <h4 className="text-xs font-semibold text-slate-700">Recommended Next Steps</h4>
                    <ul className="mt-1.5 space-y-1 text-xs text-slate-600">
                      {dx.recommendedActions.map((item, i) => (
                        <li key={i}>• {item}</li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs font-medium text-teal-800">
                      Follow-up window: {dx.suggestedFollowUpWindow}
                    </p>
                  </div>
                </div>

                {/* Clinician Sign-Off Block */}
                {dx.clinicianReviewed ? (
                  <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-900">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                    <div>
                      <p className="font-semibold">Clinician Sign-Off Verified</p>
                      <p className="mt-0.5 text-emerald-800">{dx.clinicianNotes}</p>
                    </div>
                  </div>
                ) : isClinician ? (
                  <div className="mt-4 border-t border-slate-100 pt-4">
                    <label className="block text-xs font-medium text-slate-700">
                      Clinician Verification Note
                      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                        <input
                          type="text"
                          value={signOffNotes[dx.id] ?? ''}
                          onChange={(e) =>
                            setSignOffNotes((prev) => ({ ...prev, [dx.id]: e.target.value }))
                          }
                          placeholder="Confirm clinical correlation and next steps..."
                          className="min-h-[44px] flex-1 rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={signingId === dx.id}
                          onClick={() => void handleClinicianSignOff(dx.id)}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                        >
                          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                          <span>{signingId === dx.id ? 'Signing...' : 'Verify & Sign Off'}</span>
                        </button>
                      </div>
                    </label>
                  </div>
                ) : (
                  <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
                    <Stethoscope className="h-4 w-4 text-slate-400" aria-hidden="true" />
                    <span>Awaiting attending clinician review and verification.</span>
                  </div>
                )}
              </article>
            );
          })
        )}
      </section>
    </div>
  );
};
