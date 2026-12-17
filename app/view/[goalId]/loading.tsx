/**
 * Loading state for the public guest Space View (doc 18 §6): skeleton of the
 * redacted projection, same empty states as Space View. Never optimistic content.
 */
export default function PublicSpaceViewLoading() {
  return (
    <div>
      <div className="view-head">
        <h1>Public Space View</h1>
        <span className="vh-sub">loading from durable projection…</span>
      </div>
      <div className="skeleton sk-line" aria-hidden="true" />
      <div className="skeleton sk-block" aria-hidden="true" />
      <div className="skeleton sk-block" aria-hidden="true" />
      <div className="skeleton sk-block" aria-hidden="true" />
      <p className="small muted" role="status">
        loading from durable projection…
      </p>
    </div>
  );
}
