"use client";

import Link from "next/link";
import { useState } from "react";
import type { FormEvent } from "react";
import { AlertIcon } from "@/components/icons";

/**
 * Forgot password — asks the API for a reset link.
 *
 * POST /api/v1/auth/password/forgot always answers 202 for a well-formed address, so this page
 * never reveals whether an account exists. `email_delivery_configured` tells the truth about
 * whether this deployment can send mail at all: when it is false the page says so and points
 * at the recovery-code path on /reset-password instead of pretending an email went out.
 */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [accepted, setAccepted] = useState<{ deliveryConfigured: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const trimmed = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(trimmed)) {
      setError("Enter the email address of your account.");
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch("/api/v1/auth/password/forgot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmed }),
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as
        | { data?: { email_delivery_configured?: boolean }; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setError(payload?.error?.message ?? `Request failed (HTTP ${response.status}).`);
        return;
      }
      setAccepted({ deliveryConfigured: payload?.data?.email_delivery_configured === true });
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : "Request failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="doc signin-doc">
      <div className="view-head">
        <h1>Forgot password</h1>
        <span className="vh-sub">email reset link · one-time recovery code</span>
      </div>
      <p className="lede">
        Two ways back in. If this deployment can send email, we mail a single-use reset link
        that expires in 30 minutes. Either way, the one-time recovery codes you saved at signup
        reset the password on the <Link href="/reset-password">reset page</Link>.
      </p>

      {accepted ? (
        <div className="panel" data-testid="forgot-accepted">
          <div className="panel-head">
            <div>
              <h2>Check your email</h2>
              <span className="ph-sub">the answer is the same whether or not an account exists</span>
            </div>
          </div>
          <div className="panel-body">
            <p>
              If <span className="mono">{email.trim()}</span> has an account, a reset link is on its
              way. The link works once and expires in 30 minutes.
            </p>
            {!accepted.deliveryConfigured ? (
              <div className="notice" role="note" data-testid="delivery-unconfigured">
                <b>Email delivery is not configured on this deployment</b> (no mail provider key),
                so no message was actually sent. Use a recovery code on the{" "}
                <Link href="/reset-password">reset page</Link> instead.
              </div>
            ) : null}
            <div className="btn-row signin-actions">
              <Link className="btn primary" href="/reset-password">
                I have a reset link or recovery code
              </Link>
              <Link className="btn quiet" href="/signin">
                Back to sign in
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="card form-card signin-card" noValidate>
          <label htmlFor="forgot-email">Email</label>
          <input
            id="forgot-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
            required
          />
          {error ? (
            <div className="error-box" role="alert">
              <div className="eb-code">
                <AlertIcon size={13} /> RESET_REQUEST_FAILED
              </div>
              <div className="eb-msg">{error}</div>
            </div>
          ) : null}
          <div className="btn-row signin-actions">
            <button type="submit" className="btn primary" disabled={submitting}>
              {submitting ? "Sending…" : "Send reset link"}
            </button>
            <Link className="btn quiet" href="/signin">
              Back to sign in
            </Link>
          </div>
        </form>
      )}
    </div>
  );
}
