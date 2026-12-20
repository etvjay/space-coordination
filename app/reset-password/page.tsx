"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import type { FormEvent } from "react";
import { AlertIcon } from "@/components/icons";

/**
 * Reset password — two paths to the same POST /api/v1/auth/password/reset:
 *   - with ?token=… from the emailed link: { token, password }
 *   - without a token: { email, recovery_code, password } using a one-time signup code
 * Recovery codes are the path that works even when the deployment has no mail provider.
 */
function ResetPasswordForm() {
  const params = useSearchParams();
  const token = params.get("token");
  const [email, setEmail] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<"token" | "recovery_code" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Choose a password of at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    const body: Record<string, string> = { password };
    if (token !== null && token !== "") {
      body.token = token;
    } else {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email.trim())) {
        setError("Enter the email address of your account.");
        return;
      }
      if (recoveryCode.trim() === "") {
        setError("Enter one of your one-time recovery codes (XXXXX-XXXXX).");
        return;
      }
      body.email = email.trim();
      body.recovery_code = recoveryCode.trim();
    }
    setSubmitting(true);
    try {
      const response = await fetch("/api/v1/auth/password/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as
        | { data?: { reset?: boolean; method?: "token" | "recovery_code" }; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setError(payload?.error?.message ?? `Reset failed (HTTP ${response.status}).`);
        return;
      }
      setDone(payload?.data?.method ?? (token ? "token" : "recovery_code"));
      setPassword("");
      setConfirm("");
      setRecoveryCode("");
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : "Reset failed.");
    } finally {
      setSubmitting(false);
    }
  }

  if (done !== null) {
    return (
      <div className="panel" data-testid="reset-done">
        <div className="panel-head">
          <div>
            <h2>Password updated</h2>
            <span className="ph-sub">
              {done === "token" ? "via the emailed reset link" : "via a one-time recovery code"}
            </span>
          </div>
        </div>
        <div className="panel-body">
          <p>Sign in with your new password. That {done === "token" ? "link" : "recovery code"} cannot be used again.</p>
          <div className="btn-row signin-actions">
            <Link className="btn primary" href="/signin">
              Sign in
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="card form-card signin-card" noValidate>
      {token === null || token === "" ? (
        <>
          <label htmlFor="reset-email">Email</label>
          <input
            id="reset-email"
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
          <label htmlFor="reset-code">Recovery code</label>
          <input
            id="reset-code"
            name="recovery_code"
            type="text"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            value={recoveryCode}
            onChange={(event) => setRecoveryCode(event.target.value)}
            placeholder="XXXXX-XXXXX"
            required
          />
        </>
      ) : (
        <p className="small muted">
          Resetting with the single-use link from your email. It expires 30 minutes after it was
          requested.
        </p>
      )}
      <label htmlFor="reset-password">New password</label>
      <input
        id="reset-password"
        name="new_password"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder="At least 8 characters"
        required
      />
      <label htmlFor="reset-confirm">Confirm new password</label>
      <input
        id="reset-confirm"
        name="confirm_password"
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
        placeholder="Type it again"
        required
      />
      {error ? (
        <div className="error-box" role="alert" data-testid="reset-error">
          <div className="eb-code">
            <AlertIcon size={13} /> RESET_FAILED
          </div>
          <div className="eb-msg">{error}</div>
        </div>
      ) : null}
      <div className="btn-row signin-actions">
        <button type="submit" className="btn primary" disabled={submitting}>
          {submitting ? "Saving…" : "Set new password"}
        </button>
        <Link className="btn quiet" href="/forgot-password">
          Need a reset link?
        </Link>
      </div>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <div className="doc signin-doc">
      <div className="view-head">
        <h1>Reset password</h1>
        <span className="vh-sub">reset link or one-time recovery code</span>
      </div>
      <p className="lede">
        Choose a new password. Use the link from the reset email, or one of the one-time recovery
        codes shown when the account was created. Either secret works once.
      </p>
      <Suspense fallback={<p className="small muted">loading…</p>}>
        <ResetPasswordForm />
      </Suspense>
    </div>
  );
}
