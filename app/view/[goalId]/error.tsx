"use client";

import Link from "next/link";
import { useEffect } from "react";

/**
 * Error state for the public guest Space View (doc 18 §6): a stable code, a
 * plain-language message and a recovery action. No stack traces, no raw
 * provider errors, no sign-in wall — the read-only surface stays reachable.
 */
export default function PublicSpaceViewError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="error-box" role="alert">
      <div className="eb-code">PUBLIC_PROJECTION_UNAVAILABLE</div>
      <div className="eb-msg">
        The public Space View could not be loaded. Retrying re-reads the same read-only
        projection; nothing on this page requires an account.
      </div>
      <div className="eb-req">request_id {error.digest ?? "not provided"}</div>
      <div className="btn-row">
        <button type="button" className="btn primary small" onClick={() => reset()}>
          Retry
        </button>
        <Link className="btn quiet small" href="/">
          Back to overview
        </Link>
      </div>
    </div>
  );
}
