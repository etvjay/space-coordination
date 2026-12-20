"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";
import { AlertIcon, UserPlusIcon } from "@/components/icons";
import { authMode, signInWithPassword, signOut, useSession } from "@/components/session";

/**
 * Sign up — self-serve account creation.
 *
 * Two real calls, no simulation:
 *   1. POST /api/v1/auth/signup (same origin, anon-readable route)
 *      body { email, password, display_name } — the server creates the Supabase Auth user
 *      via the admin API (service-role key stays server-side, email pre-confirmed because
 *      the deployment sends no email) and provisions one personal organization + human
 *      principal. No token is returned by design.
 *   2. The same password grant /signin performs, immediately, so you land signed in.
 *
 * A brand-new account holds exactly one bootstrap capability — goal.create — until its
 * first Goal Space is created; the created goal grants the owner membership that unlocks
 * the rest. Mock mode has no Supabase project: this page says so and simulates the local
 * session exactly like /signin does (labelled, nothing sent anywhere).
 */
export default function SignUpPage() {
  const { session, expired, hydrated } = useSession();
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Set when the API returned one-time recovery codes: shown once before continuing.
  const [created, setCreated] = useState<{
    email: string;
    password: string;
    codes: string[];
    verificationEmail: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const mode = authMode();
  const signedIn = session !== null && !expired;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    const trimmedName = displayName.trim();
    if (trimmedName === "") {
      setError("Enter a display name (shown on your principal record).");
      return;
    }
    if (trimmedEmail === "" || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(trimmedEmail)) {
      setError("Enter an email address (for example name@example.com).");
      return;
    }
    if (password.length < 8) {
      setError("Choose a password of at least 8 characters.");
      return;
    }

    // Mock mode: no Supabase Auth exists to create an account in. Mirror /signin's honest
    // simulated session instead of pretending an account was created.
    if (mode === "mock") {
      const result = await signInWithPassword(trimmedEmail, password);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      router.push("/goals/new");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/v1/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmedEmail,
          password,
          display_name: trimmedName,
        }),
        cache: "no-store",
      });
      const payload: unknown = await response.json().catch(() => null);
      const message =
        (payload as { error?: { message?: unknown } })?.error?.message ??
        (payload as { data?: { next?: unknown } })?.data?.next;

      if (response.status === 409) {
        setError(
          typeof message === "string"
            ? `${message} Use the sign-in page with your existing password.`
            : "An account with this email already exists. Sign in instead.",
        );
        return;
      }
      if (!response.ok) {
        setError(
          typeof message === "string"
            ? message
            : `Sign-up failed (HTTP ${response.status}). Nothing was provisioned.`,
        );
        return;
      }

      const data = (payload as { data?: { recovery_codes?: unknown; verification_email?: unknown } })?.data;
      const codes = Array.isArray(data?.recovery_codes)
        ? data.recovery_codes.filter((code): code is string => typeof code === "string")
        : [];
      if (codes.length > 0) {
        // Recovery codes are shown exactly once: hold the user here before signing in.
        setCreated({
          email: trimmedEmail,
          password,
          codes,
          verificationEmail: typeof data?.verification_email === "string" ? data.verification_email : "unconfigured",
        });
        return;
      }

      // Account created (or already provisioned): exchange for a session immediately.
      const result = await signInWithPassword(trimmedEmail, password);
      if (!result.ok) {
        setNotice("Account created. Sign in on the sign-in page to start authoring.");
        setError(result.message);
        return;
      }
      setPassword("");
      router.push("/goals/new");
    } catch (fetchError) {
      setError(
        fetchError instanceof Error
          ? `Sign-up request failed: ${fetchError.message}`
          : "Sign-up request failed.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function continueToWorkspace() {
    if (created === null) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await signInWithPassword(created.email, created.password);
      setCreated(null);
      setPassword("");
      if (!result.ok) {
        setNotice("Account created. Sign in on the sign-in page to start authoring.");
        setError(result.message);
        return;
      }
      router.push("/goals/new");
    } finally {
      setSubmitting(false);
    }
  }

  async function copyCodes() {
    if (created === null) return;
    try {
      await navigator.clipboard.writeText(created.codes.join("\n"));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="doc signin-doc">
      <div className="view-head">
        <h1>Create an account</h1>
        <span className="vh-sub">Supabase Auth · email + password · self-serve</span>
      </div>
      <p className="lede">
        Signing up creates a real Supabase Auth account and provisions your own workspace:
        one personal organization and one human principal. A new account can do exactly one
        thing — create its first Goal Space — which grants the owner membership that unlocks
        everything else inside that goal. Reading the public Space View and decision dossier
        never needs an account.
      </p>

      {!hydrated ? (
        <div className="card form-card" aria-busy="true">
          <div className="skeleton sk-line" />
          <p className="loading-note">checking session…</p>
        </div>
      ) : created !== null ? (
        <div className="panel" data-testid="recovery-codes-panel">
          <div className="panel-head">
            <div>
              <h2>Save your recovery codes</h2>
              <span className="ph-sub">shown once · each code resets the password once</span>
            </div>
          </div>
          <div className="panel-body">
            <p>
              Account created for <span className="mono">{created.email}</span>. These eight
              one-time codes are the way back in if you forget your password (no email needed).
              They are not shown again.
            </p>
            <ul className="recovery-codes" data-testid="recovery-codes">
              {created.codes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
            <p className="small muted">
              {created.verificationEmail === "sent"
                ? "A verification email is on its way. Verifying unlocks more than one Goal Space."
                : created.verificationEmail === "failed"
                  ? "The verification email could not be sent right now; resend it from the console banner later."
                  : "Email delivery is not configured on this deployment, so no verification email was sent. You can create one Goal Space now; resend verification from the console once mail is configured."}
            </p>
            <div className="btn-row signin-actions">
              <button type="button" className="btn quiet" onClick={copyCodes}>
                {copied ? "Copied" : "Copy codes"}
              </button>
              <button type="button" className="btn primary" onClick={continueToWorkspace} disabled={submitting}>
                {submitting ? "Signing in…" : "I saved them — continue"}
              </button>
            </div>
          </div>
          <div className="panel-note">
            sign in later with this email and password; use a code on /reset-password if you forget it
          </div>
        </div>
      ) : signedIn && session ? (
        <div className="panel" data-testid="signed-in-panel">
          <div className="panel-head">
            <div>
              <h2>Already signed in</h2>
              <span className="ph-sub">
                {session.mode === "mock"
                  ? "mock-mode local session — no Supabase Auth in this build"
                  : "Supabase Auth session — verified server-side per request"}
              </span>
            </div>
            <div className="ph-right">
              {session.simulated ? <span className="mock-tag">simulated</span> : null}
              <span className="badge-mono">{session.mode}</span>
            </div>
          </div>
          <div className="panel-body">
            <dl className="kv">
              <dt>Email</dt>
              <dd className="mono">{session.email}</dd>
            </dl>
            <div className="btn-row signin-actions">
              <Link className="btn primary" href="/goals/new">
                Create a Goal Space
              </Link>
              <button type="button" className="btn quiet" onClick={() => signOut()}>
                Sign out
              </button>
            </div>
          </div>
          <div className="panel-note">
            sign out first if you want to create a different account
          </div>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="card form-card signin-card" noValidate>
          {mode === "mock" ? (
            <div className="notice" role="note" data-testid="mock-signup-note">
              Mock mode — no Supabase project is configured in this build, so no real account
              can be created. Submitting stores a <b>simulated</b> local session exactly like
              the sign-in page, and the API resolves every request to the labelled simulated
              demo owner. Nothing is sent to Supabase.
            </div>
          ) : null}

          <label htmlFor="signup-name">Display name</label>
          <input
            id="signup-name"
            name="display_name"
            type="text"
            autoComplete="name"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="Your name"
            maxLength={160}
            required
          />

          <label htmlFor="signup-email">Email</label>
          <input
            id="signup-email"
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

          <label htmlFor="signup-password">Password (at least 8 characters)</label>
          <input
            id="signup-password"
            name="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="At least 8 characters"
            minLength={8}
            required
          />

          {error ? (
            <div className="error-box" role="alert" data-testid="signup-error">
              <div className="eb-code">
                <AlertIcon size={13} /> SIGN_UP_FAILED
              </div>
              <div className="eb-msg">{error}</div>
              <div className="eb-req">nothing was stored — no account was created</div>
            </div>
          ) : null}

          {notice ? (
            <div className="notice" role="status">
              {notice}
            </div>
          ) : null}

          <div className="btn-row signin-actions">
            <button type="submit" className="btn primary" disabled={submitting}>
              <UserPlusIcon size={13} />
              {submitting ? "Creating account…" : "Create account"}
            </button>
            <span className="small muted">
              Sends <code>POST /api/v1/auth/signup</code> then signs in with the same
              password. The service-role key never reaches the browser.
            </span>
          </div>
        </form>
      )}

      <p className="small muted signin-demo-note">
        Already have an account? <Link href="/signin">Sign in</Link>. The demo account{" "}
        <span className="nowrap">demo-owner@spacecoord.example</span> uses the same sign-in
        form.
      </p>
    </div>
  );
}
