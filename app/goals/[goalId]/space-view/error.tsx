"use client";

import Link from "next/link";
import { useEffect } from "react";

/**
 * Error state for Space View (doc 18 §6, SC-72): stable code + plain-language
 * message + recovery, never a stack trace or a raw provider error. The digest
 * is the only identifier surfaced.
 */
export default function SpaceViewError({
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
      <div className="eb-code">PROJECTION_UNAVAILABLE</div>
      <div className="eb-msg">
        The Space View projection could not be loaded. Refetch the projection, then catch up on
        events after the last applied cursor (doc 05 §7). Nothing was changed.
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
