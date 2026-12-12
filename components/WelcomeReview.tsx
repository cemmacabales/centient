"use client";

import { useEffect, useId, useRef, useState } from "react";
import SubmitButton from "./SubmitButton";

interface WelcomeReviewProps {
  /** Called once the review (or a skip) is saved, or when it already was (409). */
  onDone: (skipped: boolean) => void;
}

const TEXT_MAX = 500;
const RATING_WORDS = ["", "Poor", "Fair", "Okay", "Good", "Great"];

/**
 * The welcome review: it opens right after the welcome survey (#302) closes,
 * answered or skipped. A 1–5 rating and an optional comment, asked once either way.
 */
export default function WelcomeReview({ onDone }: WelcomeReviewProps) {
  const ids = useId();
  const [rating, setRating] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstStar = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    firstStar.current?.focus();
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const send = async (skip: boolean) => {
    if (submitting || (!skip && rating === null)) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/me/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(skip ? { skip: true } : { rating, text }),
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
        <span className="font-label text-xs font-semibold text-primary">One last thing</span>
        <h2 id={`${ids}-title`} className="mt-1 font-headline text-xl font-bold text-on-surface">
          How&apos;s Centient so far?
        </h2>
        <p id={`${ids}-intro`} className="mt-1 font-body text-sm text-on-surface-variant">
          A quick rating helps us see what to fix first. It stays private to the Centient team.
        </p>

        <fieldset className="mt-6">
          <legend className="mb-2 font-label text-sm font-medium text-on-surface">
            Your rating <span className="text-error">*</span>
          </legend>
          <div className="flex items-center gap-1" role="group" aria-label="Rating from 1 to 5">
            {[1, 2, 3, 4, 5].map((n) => {
              const lit = rating !== null && n <= rating;
              return (
                <button
                  key={n}
                  ref={n === 1 ? firstStar : undefined}
                  type="button"
                  onClick={() => setRating(n)}
                  aria-pressed={rating === n}
                  aria-label={`${n} out of 5, ${RATING_WORDS[n]}`}
                  className="grid h-12 w-12 place-items-center rounded-full transition-colors hover:bg-surface-container-high focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  <span
                    aria-hidden="true"
                    className={`material-symbols-outlined text-[32px] ${lit ? "text-primary" : "text-outline"}`}
                    style={lit ? { fontVariationSettings: "'FILL' 1" } : undefined}
                  >
                    star
                  </span>
                </button>
              );
            })}
            <span className="ml-2 font-label text-sm text-on-surface-variant" aria-live="polite">
              {rating ? RATING_WORDS[rating] : ""}
            </span>
          </div>
        </fieldset>

        <div className="mt-5 space-y-2">
          <label htmlFor={`${ids}-text`} className="font-label text-sm font-medium text-on-surface">
            Anything you&apos;d tell a friend about it? <span className="font-normal text-on-surface-variant">(optional)</span>
          </label>
          <textarea
            id={`${ids}-text`}
            name="reviewText"
            rows={3}
            maxLength={TEXT_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full resize-none rounded-2xl border border-outline-variant bg-surface-container-lowest px-4 py-3 font-body text-base text-on-surface outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/30"
          />
        </div>

        {error && (
          <p role="alert" className="mt-4 font-body text-sm text-error">
            {error}
          </p>
        )}

        <div className="mt-6">
          <SubmitButton
            label="Send review"
            icon="send"
            onClick={() => void send(false)}
            disabled={rating === null}
            loading={submitting}
            loadingLabel="Sending your review"
          />
          <button
            type="button"
            onClick={() => void send(true)}
            disabled={submitting}
            className="mt-3 w-full rounded-full py-3 font-label text-sm font-semibold text-on-surface-variant transition-colors hover:bg-surface-container-high focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-50"
          >
            Maybe later
          </button>
        </div>
      </form>
    </div>
  );
}
