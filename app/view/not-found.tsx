import Link from "next/link";
import { InfoIcon } from "@/components/icons";

/**
 * 404 body for the public guest Space View (doc 18 §6: "404 → public-link
 * explainer"). Reached when the goal id is malformed or no projection exists
 * for it — never a sign-in wall, never a dead end.
 */
export default function PublicSpaceViewNotFound() {
  return (
    <div>
      <div className="view-head">
        <h1>Public Space View</h1>
        <span className="vh-sub">read-only · no account required</span>
      </div>
      <div className="panel">
        <div className="empty">
          <InfoIcon size={18} className="e-icon" />
          <h3>This public link does not resolve</h3>
          <p>
            A public Space View link resolves only for a Goal Space that exists and is visible to
            public readers. Check the link, or ask the goal owner for the current one. Nothing on
            this route is hidden behind sign-in — a link that does not resolve simply has no
            projection to show.
          </p>
          <Link className="btn quiet small" href="/">
            Back to overview
          </Link>
        </div>
      </div>
    </div>
  );
}
