"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

/**
 * Verify email — consumes the single-use token from the verification link
 * (POST /api/v1/auth/email/verify). Verification unlocks more than one Goal Space.
 */
function VerifyEmailInner() {
  const params = useSearchParams();
  const token = params.get("token");
  const [state, setState] = useState<"working" | "verified" | "already" | "failed">("working");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (token === null || token === "") {
      setState("failed");
      setMessage("This link has no token. Open the link from the verification email, or sign in and resend it.");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/v1/auth/email/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
          cache: "no-store",
        });
        const payload = (await response.json().catch(() => null)) as
          | { data?: { verified?: boolean; already_verified?: boolean }; error?: { message?: string } }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          setState("failed");
          setMessage(payload?.error?.message ?? `Verification failed (HTTP ${response.status}).`);
          return;
        }
        setState(payload?.data?.already_verified === true ? "already" : "verified");
      } catch (error) {
        if (cancelled) return;
        setState("failed");
        setMessage(error instanceof Error ? error.message : "Verification failed.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="panel" data-testid="verify-panel" data-state={state}>
      <div className="panel-head">
        <div>
          <h2>
            {state === "working"
              ? "Verifying…"
              : state === "verified"
                ? "Email verified"
                : state === "already"
                  ? "Already verified"
                  : "Could not verify"}
          </h2>
          <span className="ph-sub">single-use link · expires 30 minutes after it was sent</span>
        </div>
      </div>
      <div className="panel-body">
        <p>
          {state === "working"
            ? "Checking the token with the API."
            : state === "verified" || state === "already"
              ? "Your account is verified: you can now create more than one Goal Space."
              : message}
        </p>
        <div className="btn-row signin-actions">
          <Link className="btn primary" href={state === "verified" || state === "already" ? "/goals/new" : "/signin"}>
            {state === "verified" || state === "already" ? "Create a Goal Space" : "Sign in"}
          </Link>
          <Link className="btn quiet" href="/">
            Overview
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <div className="doc signin-doc">
      <div className="view-head">
        <h1>Verify email</h1>
        <span className="vh-sub">unlocks more than one Goal Space</span>
      </div>
      <p className="lede">
        A new account can create one Goal Space. Verifying the email address lifts that limit.
      </p>
      <Suspense fallback={<p className="small muted">loading…</p>}>
        <VerifyEmailInner />
      </Suspense>
    </div>
  );
}
