/**
 * Loading state for the member Space View (same skeleton as the public one,
 * minus the public header).
 */
export default function SpaceViewLoading() {
  return (
    <div aria-busy="true">
      <div className="view-head">
        <div className="skeleton sk-line" style={{ width: 180, height: 30 }} aria-hidden="true" />
        <span className="loading-note" role="status">
          loading the live projection…
        </span>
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
      </div>
    </div>
  );
}
