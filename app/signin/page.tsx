"use client";

import Link from "next/link";
import { useState } from "react";
import type { FormEvent } from "react";
import { AlertIcon, LockIcon } from "@/components/icons";
import {
  authMode,
  signInWithPassword,
  signOut,
  supabaseAuthUrl,
  useSession,
} from "@/components/session";

/**
 * Sign in — email + password against Supabase Auth.
 *
 * Live mode posts exactly what lib/auth.ts verifies:
 *   POST {NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password
 *   headers: apikey: NEXT_PUBLIC_SUPABASE_ANON_KEY, Content-Type: application/json
 *   body: { email, password }
 * The returned access_token is kept in sessionStorage (components/session.ts) and sent as
 * `Authorization: Bearer` by the console forms. Supabase's own error text is shown as-is.
 *
 * Mock mode (no Supabase project in this build) has no password check to perform: the API
 * resolves every request to the labelled simulated owner. The page says so instead of
 * pretending a password was verified. The demo password is never embedded here.
 */
export default function SignInPage() {
  const { session, expired, hydrated } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mode = authMode();
  const signedIn = session !== null && !expired;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await signInWithPassword(email, password);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setPassword("");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="doc signin-doc">
      <div className="view-head">
        <h1>Sign in</h1>
        <span className="vh-sub">Supabase Auth · email + password</span>
      </div>
      <p className="lede">
        Signing in exchanges your email and password for a Supabase Auth access token. Write
        commands — creating a Goal Space, a Source Space, a task, a document upload, a task
        transition — carry that token as <code>Authorization: Bearer</code> so the API can record
        which principal acted. Reading the public Space View and the decision dossier never
        needs an account.
      </p>

      {!hydrated ? (
        <div className="card form-card" aria-busy="true">
          <div className="skeleton sk-line" />
          <p className="loading-note">checking session…</p>
        </div>
      ) : signedIn && session ? (
        <div className="panel" data-testid="signed-in-panel">
          <div className="panel-head">
            <div>
              <h2>Signed in</h2>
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
              <dt>Access token</dt>
              <dd className="mono">
                {session.simulated ? "not a real token (mock mode)" : `ends …${session.access_token.slice(-6)}`}
              </dd>
              <dt>Expires</dt>
              <dd className="mono">
                {session.expires_at === null
                  ? "no expiry reported"
                  : new Date(session.expires_at * 1000).toISOString()}
              </dd>
              <dt>Storage</dt>
              <dd>
                sessionStorage key <code>spacecoord.session.v1</code> — cleared when this tab closes
                or you sign out
              </dd>
            </dl>
            {session.simulated ? (
              <p className="small muted">
                Mock mode has no Supabase project, so nothing was verified: the API resolves every
                request to the labelled simulated demo owner and ignores the bearer token. Signing
                out only clears this browser.
              </p>
            ) : null}
            <div className="btn-row signin-actions">
              <Link className="btn primary" href="/goals/new">
                Create a Goal Space
              </Link>
              <Link className="btn quiet" href="/">
                Overview
              </Link>
              <button type="button" className="btn quiet" onClick={() => signOut()}>
                Sign out
              </button>
            </div>
          </div>
          <div className="panel-note">
            a 401 from a write command means this session is missing or expired — sign in again
          </div>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="card form-card signin-card" noValidate>
          {expired && session ? (
            <div className="notice" role="status">
              Your session for {session.email} expired at{" "}
              {session.expires_at === null
                ? "an unknown time"
                : new Date(session.expires_at * 1000).toISOString()}
              . Sign in again to keep authoring.
            </div>
          ) : null}

          {mode === "mock" ? (
            <div className="notice" role="note" data-testid="mock-auth-note">
              Mock mode — no Supabase project is configured in this build. There is no password
              check here: any email and password is accepted locally and stored as a{" "}
              <b>simulated</b> session, and the API resolves every request to the labelled
              simulated demo owner. Nothing is sent to Supabase. In live mode the same form posts
              to <code>/auth/v1/token?grant_type=password</code> and a wrong password is rejected
              with Supabase&rsquo;s own error.
            </div>
          ) : null}

          <label htmlFor="signin-email">Email</label>
          <input
            id="signin-email"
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

          <div className="label-row">
            <label htmlFor="signin-password">Password</label>
            <Link href="/forgot-password" className="small link-quiet" data-testid="forgot-link">
              Forgot password?
            </Link>
          </div>
          <input
            id="signin-password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Your password"
            required
          />

          {error ? (
            <div className="error-box" role="alert" data-testid="signin-error">
              <div className="eb-code">
                <AlertIcon size={13} /> SIGN_IN_FAILED
              </div>
              <div className="eb-msg">{error}</div>
              <div className="eb-req">nothing was stored — you are still signed out</div>
            </div>
          ) : null}

          <div className="btn-row signin-actions">
            <button type="submit" className="btn primary" disabled={submitting}>
              <LockIcon size={13} />
              {submitting ? "Signing in…" : "Sign in"}
            </button>
            <span className="small muted">
              {mode === "live" && supabaseAuthUrl() !== null ? (
                <>
                  Sends <code>POST {supabaseAuthUrl()}/auth/v1/token?grant_type=password</code> with
                  the anon key as <code>apikey</code>.
                </>
              ) : (
                <>
                  Live mode sends <code>POST {"{NEXT_PUBLIC_SUPABASE_URL}"}/auth/v1/token?grant_type=password</code>{" "}
                  with the anon key as <code>apikey</code>.
                </>
              )}
            </span>
          </div>
        </form>
      )}

      <p className="small muted signin-demo-note">
        New here? <Link href="/signup">Create an account</Link> — self-serve, provisions your
        own workspace.
      </p>
      <p className="small muted signin-demo-note">
        Demo account: demo-owner@spacecoord.example (credentials are provided separately by the
        project maintainers; they are never committed to the repo)
      </p>
    </div>
  );
}
