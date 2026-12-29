"use client";

import { useEffect, useRef, useState } from "react";
import { miniApiClient, type MiniApiClient } from "@/lib/mini/api-client";
import { deleteMyData, deletedMessage } from "@/lib/mini/delete-data";
import own from "./delete-data.module.css";
import styles from "./follow.module.css";

export const DELETE_OUTSIDE_COPY = "Open in Farcaster to delete your data.";
export const DELETE_CONFIRM_COPY =
  "This deletes the tags you follow and your usage events from Tagcaster's database. It can't be undone.";

type Step =
  /** Not known yet whether this is a Farcaster client: the button is shown disabled. */
  | "checking"
  /** Not inside a Farcaster client: a note instead of the button. */
  | "outside"
  | "idle"
  /** The first click: asks before deleting. */
  | "confirming"
  | "pending";

/**
 * Delete everything Tagcaster stores for the signed-in person, inside a Farcaster client. Two clicks: "Delete my data"
 * asks, "Delete" sends DELETE /api/me/data. The outcome (what was deleted, or the API's message) is announced in a
 * status line. Outside a client it shows a one-line note instead.
 */
export function DeleteMyData({ client = miniApiClient() }: { client?: MiniApiClient }) {
  const [step, setStep] = useState<Step>("checking");
  const [message, setMessage] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<"confirm" | "start" | null>(null);

  useEffect(() => {
    let cancelled = false;
    void client.available().then((inside) => {
      if (!cancelled) setStep(inside ? "idle" : "outside");
    });
    return () => {
      cancelled = true;
    };
  }, [client]);

  // Keep keyboard and screen reader focus on the control that replaced the one just used.
  useEffect(() => {
    const target = focusNext.current === "confirm" ? confirmRef.current : focusNext.current === "start" ? startRef.current : null;
    if (target) {
      target.focus();
      focusNext.current = null;
    }
  }, [step]);

  if (step === "outside") return <p className={styles.note}>{DELETE_OUTSIDE_COPY}</p>;

  const ask = () => {
    if (step !== "idle") return;
    setMessage(null);
    focusNext.current = "confirm";
    setStep("confirming");
  };
  const cancel = () => {
    focusNext.current = "start";
    setStep("idle");
  };
  const confirm = () => {
    if (step !== "confirming") return;
    setStep("pending");
    void deleteMyData(client).then((result) => {
      setMessage(result.ok ? deletedMessage(result.data?.deleted) : result.message);
      focusNext.current = "start";
      setStep("idle");
    });
  };

  return (
    <div className={styles.follow}>
      {step === "confirming" || step === "pending" ? (
        <>
          <p className={own.line}>{DELETE_CONFIRM_COPY}</p>
          <button
            ref={confirmRef}
            type="button"
            className={styles.button}
            aria-busy={step === "pending" || undefined}
            onClick={confirm}
          >
            {step === "pending" ? "Deleting…" : "Delete"}
          </button>
          <button
            type="button"
            className={`${styles.button} ${styles.followed}`}
            disabled={step === "pending"}
            onClick={cancel}
          >
            Cancel
          </button>
        </>
      ) : (
        <button ref={startRef} type="button" className={styles.button} disabled={step === "checking"} onClick={ask}>
          Delete my data
        </button>
      )}
      {/* Always rendered, so the outcome is announced when it appears. */}
      <p className={own.line} role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );
}
