import React, { useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { Activity, CalendarClock, FileText, Lock, ShieldCheck, Stethoscope } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import { PWAInstallButton } from './PWAInstallButton';

export const AuthGate: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unable to complete sign-in.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
          <a href="#top" className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            CarePulse EHR
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#records" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Records
            </a>
            <a href="#diagnostics" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              AI Triage
            </a>
            <a href="#scheduling" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Scheduling
            </a>
            <a href="#security" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Security
            </a>
          </nav>

          <button
            type="button"
            onClick={() => void handleGoogleSignIn()}
            disabled={loading}
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-14">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-stretch">
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 lg:col-span-6">
            <div>
              <p className="text-xs font-medium tracking-wide text-teal-700">
                Clinical Mobile EHR · Android &amp; Web
              </p>
              <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl [text-wrap:balance]">
                Real-time patient records, AI report diagnostics, and automated care scheduling.
              </h1>
              <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-600">
                Built for bedside Android tablets, smartphones, and clinical desktops. Keep lab panels,
                vitals, diagnostic insights, and provider-patient appointments synchronized in real time.
              </p>
            </div>

            <div className="mt-8 space-y-4">
              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
                >
                  {errorMsg}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleGoogleSignIn()}
                  disabled={loading}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2.5 rounded-xl bg-teal-700 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                  <span>{loading ? 'Connecting account...' : 'Continue with Google'}</span>
                </button>

                <PWAInstallButton />
              </div>

              <p className="text-xs text-slate-500">
                Role-verified clinical access · End-to-end encrypted transport · Isolated patient PII storage
              </p>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 lg:col-span-6">
            {!imgError ? (
              <img
                src="/src/assets/images/clinical_hero_tablet_1796565827020.jpg"
                alt="Clinician reviewing real-time patient vitals and medical records on an Android clinical tablet"
                referrerPolicy="no-referrer"
                onError={() => setImgError(true)}
                className="h-64 w-full object-cover sm:h-80 lg:h-full"
              />
            ) : (
              <div className="flex h-full min-h-[280px] flex-col items-center justify-center bg-gradient-to-br from-slate-100 to-teal-50 p-8 text-center">
                <Stethoscope className="h-12 w-12 text-teal-700" aria-hidden="true" />
                <p className="mt-3 text-base font-semibold text-slate-800">CarePulse Clinical Tablet View</p>
                <p className="mt-1 text-sm text-slate-500">Real-time charts, vitals, and diagnostic triage</p>
              </div>
            )}
          </div>
        </div>

        <section className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div id="records" className="rounded-2xl border border-slate-200 bg-white p-5">
            <Activity className="h-5 w-5 text-teal-700" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-slate-900">Real-Time Chart Sync</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Vitals, lab results, prescriptions, and clinical notes update instantaneously across provider and patient devices.
            </p>
          </div>

          <div id="diagnostics" className="rounded-2xl border border-slate-200 bg-white p-5">
            <FileText className="h-5 w-5 text-teal-700" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-slate-900">AI Report Diagnosis</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Analyze uploaded lab images or clinical findings to surface abnormal biomarkers, risk level, and clinician sign-off workflows.
            </p>
          </div>

          <div id="scheduling" className="rounded-2xl border border-slate-200 bg-white p-5">
            <CalendarClock className="h-5 w-5 text-teal-700" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-slate-900">Automated Scheduling</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Urgency-aware appointment triage suggests conflict-free telehealth or in-person slots with pre-visit checklists.
            </p>
          </div>

          <div id="security" className="rounded-2xl border border-slate-200 bg-white p-5">
            <Lock className="h-5 w-5 text-teal-700" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-slate-900">Strict PII Isolation</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Patient charts and sensitive contact records enforce owner-only and assigned-provider rules with schema validation.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
};
