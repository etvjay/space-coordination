/**
 * Loading state for the public guest Space View: a skeleton shaped like the
 * real page (title → status row → banner → agent activity → tabs → node grid),
 * never optimistic content.
 */
export default function PublicSpaceViewLoading() {
  return (
    <div aria-busy="true">
      <div className="view-head">
        <div className="skeleton sk-line" style={{ width: "42%", height: 30 }} aria-hidden="true" />
        <span className="sk-inline-note" role="status">
          loading the live projection…
        </span>
      </div>
      <div className="sk-row" aria-hidden="true">
        <div className="skeleton" style={{ width: 120, height: 22 }} />
        <div className="skeleton" style={{ width: 170, height: 22 }} />
        <div className="skeleton" style={{ width: 90, height: 22 }} />
      </div>
      <div className="skeleton sk-banner" aria-hidden="true" />
      <div className="skeleton sk-block" style={{ height: 132 }} aria-hidden="true" />
      <div className="sk-row" aria-hidden="true">
        <div className="skeleton" style={{ width: 92, height: 30 }} />
        <div className="skeleton" style={{ width: 70, height: 30 }} />
        <div className="skeleton" style={{ width: 82, height: 30 }} />
      </div>
      <div className="sk-grid" aria-hidden="true">
        <div className="skeleton sk-block" />
        <div className="skeleton sk-block" />
        <div className="skeleton sk-block" />
        <div className="skeleton sk-block" />
      </div>
    </div>
  );
}
