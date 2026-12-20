"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "@/components/session";

/**
 * Shown above the page when the signed-in account has not verified its email address.
 *
 * The API gates a second Goal Space on verification (403 EMAIL_VERIFICATION_REQUIRED), so the
 * banner says what is limited and offers a resend. When the deployment has no mail provider
 * configured (RESEND_API_KEY unset) the resend response says so and the banner repeats it
 * plainly instead of claiming an email went out.
 */
export function VerificationBanner() {
  const { session, expired, hydrated } = useSession();
  const [verified, setVerified] = useState<boolean | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const token = session?.access_token ?? null;
  const live = hydrated && session !== null && !expired && !session.simulated && session.mode === "live";

  useEffect(() => {
    if (!live || token === null) {
      setVerified(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/v1/auth/session", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!response.ok) return;
        const payload = (await response.json()) as {
          data?: { email_verified?: boolean; email?: string | null };
        };
        if (cancelled) return;
        setVerified(payload.data?.email_verified === true);
        setEmail(payload.data?.email ?? session.email);
      } catch {
        // Silent: the banner is advisory; the API still enforces the gate.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [live, token, session?.email]);

  const resend = useCallback(async () => {
    if (token === null) return;
    setSending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/v1/auth/email/resend", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as
        | { data?: { email_sent?: boolean; email_delivery_configured?: boolean }; error?: { message?: string } }
        | null;
      if (response.status === 409) {
        setVerified(true);
        return;
      }
      if (!response.ok) {
        setMessage(payload?.error?.message ?? `Resend failed (HTTP ${response.status}).`);
        return;
      }
      if (payload?.data?.email_sent === true) {
        setMessage(`Verification email sent to ${email ?? "your address"}. The link works once.`);
      } else if (payload?.data?.email_delivery_configured === false) {
        setMessage(
          "Email delivery is not configured on this deployment, so no message was sent. Ask the operator to set RESEND_API_KEY.",
        );
      } else {
        setMessage("The email could not be sent right now. Try again shortly.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? `Resend failed: ${error.message}` : "Resend failed.");
    } finally {
      setSending(false);
    }
  }, [token, email]);

  if (!live || verified !== false) return null;

  return (
    <div className="notice verify-banner" role="status" data-testid="verification-banner">
      <span>
        <b>Email not verified.</b> You can create one Goal Space; verify {email ?? "your email"} to
        create more.
      </span>
      <button type="button" className="btn quiet small" onClick={resend} disabled={sending}>
        {sending ? "Sending…" : "Resend verification email"}
      </button>
      {message ? <span className="small muted">{message}</span> : null}
    </div>
  );
}
