"use client";

import { useCallback, useEffect, useState } from "react";
import type { MetricView, SpaceViewProjection } from "@/lib/store/types";

const METRIC_LABELS: Array<{ key: keyof SpaceViewProjection["metrics"]; label: string }> = [
  { key: "acknowledgement_latency", label: "Acknowledgement latency" },
  { key: "blocked_duration", label: "Blocked duration" },
  { key: "evidence_completeness", label: "Evidence completeness" },
];

function formatMetric(metric: MetricView): string {
  if (metric.state === "no_data" || metric.value_seconds === null) return "no data";
  return `${metric.value_seconds}s`;
}

export function SpaceViewPanel({
  goalId,
  initial,
}: {
  goalId: string;
  initial: SpaceViewProjection;
}) {
  const [projection, setProjection] = useState<SpaceViewProjection>(initial);
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/v1/goals/${goalId}/space-view`, { cache: "no-store" });
      if (!response.ok) {
        setError(`HTTP ${response.status}`);
        return;
      }
      const data = (await response.json()) as SpaceViewProjection;
      setProjection(data);
      setLastRefreshed(new Date().toISOString());
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "request failed");
    }
  }, [goalId]);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      void refresh();
    }, 2000);
    return () => clearInterval(timer);
  }, [paused, refresh]);

  return (
    <div>
      {projection.simulated ? (
        <div className="error-box">
          Simulated projection — {projection.note}
        </div>
      ) : null}
      {error ? <div className="error-box">Polling error: {error}</div> : null}

      <div className="small muted">
        Backend: <span className="badge">{projection.backend}</span>{" "}
        Event cursor: <code>{projection.event_cursor ?? "none"}</code>{" "}
        Last refreshed: <code>{lastRefreshed ?? "initial server render"}</code>{" "}
        <button type="button" onClick={() => setPaused((value) => !value)}>
          {paused ? "Resume polling" : "Pause polling"}
        </button>
      </div>

      <h2>Metrics</h2>
      <p className="small muted">
        Each metric shows its denominator, sample size and freshness. No aggregate health score.
      </p>
      <table>
        <thead>
          <tr>
            <th>Metric</th>
            <th>Value</th>
            <th>Sample size</th>
            <th>Denominator</th>
            <th>Freshness</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {METRIC_LABELS.map(({ key, label }) => {
            const metric = projection.metrics[key];
            return (
              <tr key={key}>
                <td>
                  {label}
                  <br />
                  <span className="small muted">{metric.definition}</span>
                </td>
                <td>{formatMetric(metric)}</td>
                <td>{metric.sample_size}</td>
                <td>{metric.denominator}</td>
                <td>{metric.freshness ?? "—"}</td>
                <td>
                  <span className={metric.state === "no_data" ? "badge warn" : "badge ok"}>
                    {metric.state}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2>Topology</h2>
      {projection.topology.source_spaces.length === 0 ? (
        <div className="card">
          <p className="muted">No Source Spaces created for this goal yet.</p>
        </div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Source Space</th>
              <th>Lifecycle</th>
              <th>Parent</th>
              <th>Responsibility</th>
            </tr>
          </thead>
          <tbody>
            {projection.topology.source_spaces.map((space) => (
              <tr key={space.id}>
                <td>
                  {space.name}
                  <br />
                  <code className="small muted">{space.id}</code>
                </td>
                <td>{space.lifecycle_status}</td>
                <td>{space.parent_space_id ?? "—"}</td>
                <td className="small">{space.responsibility_statement}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Coordination requests</h2>
      {projection.coordination.requests.length === 0 ? (
        <div className="card">
          <p className="muted">No coordination requests recorded yet.</p>
        </div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Request</th>
              <th>Type</th>
              <th>State</th>
              <th>Requester → target</th>
            </tr>
          </thead>
          <tbody>
            {projection.coordination.requests.map((request) => (
              <tr key={request.id}>
                <td>
                  {request.title}
                  <br />
                  <code className="small muted">{request.id}</code>
                </td>
                <td>{request.request_type}</td>
                <td>{request.state}</td>
                <td className="small">
                  <code>{request.requester_space_id}</code>
                  <br />→ <code>{request.target_space_id}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
