"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "@/components/session";

/**
 * Header navigation + the signed-in identity.
 *
 * The nav links are unchanged; the session area shows the signed-in email and a
 * Sign out control, or a Sign in link. A session past its Supabase `expires_at`
 * is called out as expired rather than silently treated as signed in.
 */
export function SessionNav() {
  const { session, expired, hydrated } = useSession();
  const pathname = usePathname();
  const signedIn = session !== null && !expired;

  return (
    <nav className="site-nav" aria-label="Primary">
      <Link href="/" className="nav-link nav-overview">
        Overview
      </Link>
      <Link href="/goals/new" className="nav-link">
        New Goal Space
      </Link>
      <Link href="/api/health" className="nav-link nav-secondary">
        API health
      </Link>
      <span className="nav-session">
        {!hydrated ? null : signedIn ? (
          <>
            <span
              className="nav-email"
              title={`Signed in as ${session.email}${session.simulated ? " — simulated mock-mode session (no Supabase Auth)" : ""}`}
            >
              {session.simulated ? <span className="mock-tag">simulated</span> : null}
              <span className="nav-email-text">{session.email}</span>
            </span>
            <button
              type="button"
              className="btn quiet small"
              onClick={() => signOut()}
              aria-label={`Sign out ${session.email}`}
            >
              Sign out
            </button>
          </>
        ) : (
          <>
            {expired ? (
              <span className="nav-expired small" title="The Supabase access token has expired">
                session expired
              </span>
            ) : null}
            {pathname === "/signin" ? null : (
              <Link href="/signin" className="nav-link nav-signin">
                Sign in
              </Link>
            )}
            {pathname === "/signup" ? null : (
              <Link href="/signup" className="nav-link nav-secondary">
                Sign up
              </Link>
            )}
          </>
        )}
      </span>
    </nav>
  );
}
