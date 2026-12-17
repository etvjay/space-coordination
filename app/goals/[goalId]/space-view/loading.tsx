/**
 * Loading state for Space View (doc 18 §6): skeleton blocks + "loading from
 * durable projection". Never optimistic content.
 */
export default function SpaceViewLoading() {
  return (
    <div>
      <div className="view-head">
        <h1>Space View</h1>
        <span className="vh-sub">loading from durable projection…</span>
      </div>
      <div className="stats-row" aria-hidden="true">
        <div className="stat">
          <div className="skeleton sk-line" />
          <div className="skeleton sk-line" />
          <div className="skeleton sk-line" />
        </div>
        <div className="stat">
          <div className="skeleton sk-line" />
          <div className="skeleton sk-line" />
          <div className="skeleton sk-line" />
        </div>
        <div className="stat">
          <div className="skeleton sk-line" />
          <div className="skeleton sk-line" />
          <div className="skeleton sk-line" />
        </div>
      </div>
      <div className="skeleton sk-block" aria-hidden="true" />
      <div className="skeleton sk-block" aria-hidden="true" />
      <p className="small muted" role="status">
        loading from durable projection…
      </p>
    </div>
  );
}
