"use client";

import { useEffect, useId, useRef, useState } from "react";
import SegmentedControl from "./SegmentedControl";
import SubmitButton from "./SubmitButton";

interface WelcomeSurveyProps {
  /** Called once the answers (or a skip) are saved, or when they already were (409). */
  onDone: (skipped: boolean) => void;
}

const YES_NO = [
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
];

const inputClass =
  "h-12 w-full rounded-2xl border border-outline-variant bg-surface-container-lowest px-4 font-body text-base text-on-surface outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/30";

/**
 * #302: a one-time welcome survey over home and the task screen. It stays until
 * answered or skipped, and is asked only once either way.
 */
export default function WelcomeSurvey({ onDone }: WelcomeSurveyProps) {
  const ids = useId();
  const [name, setName] = useState("");
  const [referredBy, setReferredBy] = useState("");
  const [stellar, setStellar] = useState<string | null>(null);
  const [blockchain, setBlockchain] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // The page behind stays put while the survey is open.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    nameRef.current?.focus();
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const canSubmit = name.trim() !== "" && referredBy.trim() !== "" && stellar !== null && blockchain !== null;

  const send = async (skip: boolean) => {
    if (submitting || (!skip && !canSubmit)) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/me/welcome-survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          skip
            ? { skip: true }
            : {
                name,
                referredBy,
                firstTimeStellar: stellar === "yes",
                firstTimeBlockchain: blockchain === "yes",
              },
        ),
      });
      if (res.ok || res.status === 409) {
        onDone(skip);
        return;
      }
      const data = await res.json().catch(() => ({}));
      setError(data.message || "Something went wrong. Please try again.");
    } catch {
      setError("Network error. Please check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-intro`}
    >
      <div className="absolute inset-0 bg-on-surface/40" aria-hidden="true" />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(false);
        }}
        className="relative max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-surface-container-lowest p-6 pb-8 shadow-[0_-12px_40px_rgba(25,28,30,0.08)] sm:rounded-3xl sm:pb-6"
      >
        <span className="font-label text-xs font-semibold text-primary">Centient beta</span>
        <h2 id={`${ids}-title`} className="mt-1 font-headline text-xl font-bold text-on-surface">
          Welcome! How did you find us?
        </h2>
        <p id={`${ids}-intro`} className="mt-1 font-body text-sm text-on-surface-variant">
          We&apos;re still in beta, so knowing who brought you here helps us reach more people like you. It&apos;s
          optional, stays private and is never shown on the weekly board.
        </p>

        <div className="mt-6 space-y-5">
          <div className="space-y-2">
            <label htmlFor={`${ids}-name`} className="font-label text-sm font-medium text-on-surface">
              Your name <span className="text-error">*</span>
            </label>
            <input
              ref={nameRef}
              id={`${ids}-name`}
              name="name"
              autoComplete="name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClass}
            />
          </div>

          <div className="space-y-2">
            <label htmlFor={`${ids}-referral`} className="font-label text-sm font-medium text-on-surface">
              Who referred you? <span className="text-error">*</span>
            </label>
            <input
              id={`${ids}-referral`}
              name="referredBy"
              maxLength={120}
              value={referredBy}
              onChange={(e) => setReferredBy(e.target.value)}
              aria-describedby={`${ids}-referral-hint`}
              className={inputClass}
            />
            <p id={`${ids}-referral-hint`} className="font-body text-xs text-on-surface-variant">
              A friend&apos;s name, or where you heard about Centient.
            </p>
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-2 font-label text-sm font-medium text-on-surface">
              Is this your first time using Stellar? <span className="text-error">*</span>
            </legend>
            <SegmentedControl options={YES_NO} selected={stellar} onChange={setStellar} />
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="mb-2 font-label text-sm font-medium text-on-surface">
              Is this your first time using blockchain? <span className="text-error">*</span>
            </legend>
            <SegmentedControl options={YES_NO} selected={blockchain} onChange={setBlockchain} />
          </fieldset>
        </div>

        {error && (
          <p role="alert" className="mt-4 font-body text-sm text-error">
            {error}
          </p>
        )}

        <div className="mt-6">
          <SubmitButton
            label="Continue"
            icon="arrow_forward"
            onClick={() => void send(false)}
            disabled={!canSubmit}
            loading={submitting}
            loadingLabel="Saving your answers"
          />
          <button
            type="button"
            onClick={() => void send(true)}
            disabled={submitting}
            className="mt-3 w-full rounded-full py-3 font-label text-sm font-semibold text-on-surface-variant transition-colors hover:bg-surface-container-high focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-50"
          >
            Skip for now
          </button>
        </div>
      </form>
    </div>
  );
}
