/**
 * `import * as React` keeps this component renderable under both JSX runtimes:
 * Next's SWC uses the automatic runtime, while vitest's esbuild falls back to
 * the classic transform because tsconfig sets jsx: "preserve". Without the
 * import, a component-level render test fails with "React is not defined".
 *
 * MetricCard — the one metric anatomy used by every number in the product
 * (doc 18 §5, SC-12 / SC-19). A bare number never appears: the card always
 * renders four parts, in this order:
 *
 *   1. value + denominator        "4/5 of 5 mandatory criteria (rubric v1)"
 *   2. sample size                "n=5 criteria (rubric v1) · gaps recorded: …"
 *   3. frozen definition          "Definition. Required criteria with valid …"
 *   4. as-of freshness            "as of 14:12:30Z · cursor 67"
 *
 * Two rules are structural, not cosmetic:
 *
 *   - Zero state (sample_size = 0): the value renders as an em dash with
 *     "n=0 · <zero message>" — never a fabricated 0 that implies measurement.
 *   - Withheld aggregate: a value that is a statistic over samples (a median)
 *     is hidden until n >= 3 (doc 05 §5C). Individual values stay visible.
 *
 * Hard numeric-sanity guard (mirrors the prototype fix in design/prototype.html):
 * every dynamic field passes through `finiteOrDash`, so a non-finite value can
 * never reach the DOM as "NaN", "Infinity" or "undefined" — it renders as "—".
 */

import * as React from "react";

/** "aggregate" = a statistic over samples (median); withheld below the threshold. */
export type MetricValueKind = "aggregate" | "individual";

export interface MetricCardProps {
  /** Stable metric key, e.g. "acknowledgement-latency" (rendered as data-metric). */
  metricId: string;
  label: string;
  /**
   * Numerator as rendered: a number, a preformatted duration or ratio, or null
   * when there is no sample. Never rendered alone — always beside the denominator.
   */
  value: number | string | null;
  /** Numeric numerator for data-num (finite-guarded). Defaults to a numeric `value`. */
  numerator?: number | null;
  /** Denominator population for data-den (finite-guarded). */
  denominator?: number | null;
  /** Text that follows the value, e.g. " of 0 acknowledged requests". Always rendered. */
  denominatorLabel: string;
  /** Number of measurements contributing to the value (rendered as n=). */
  sampleSize: number;
  /** Overrides the derived "n=…" sample line when provided. */
  sampleNote?: string | null;
  /** Frozen definition, rendered inline (docs/product-definitions.md §6). */
  definition: string;
  /** ISO timestamp of the newest underlying record; null when there is no data. */
  freshness?: string | null;
  /** Durable event cursor at projection time. */
  cursor?: number | null;
  /**
   * "aggregate" marks a value that is a statistic over samples (e.g. a median):
   * the value is withheld until sampleSize >= aggregateThreshold. "individual"
   * (the default) shows a single measurement.
   */
  valueKind?: MetricValueKind;
  /** Minimum sample size before an aggregate may be shown. Default 3 (doc 05 §5C). */
  aggregateThreshold?: number;
  /** Zero-state copy appended after "n=0 · ". */
  zeroMessage?: string | null;
}

/** Word-bounded so ordinary prose can never trip the guard. */
const NON_FINITE = /(^|[^A-Za-z])(NaN|-?Infinity|undefined)(?![A-Za-z])/;

/**
 * Numeric-sanity guard: null/undefined, non-finite numbers and strings carrying
 * NaN/Infinity/undefined all collapse to an em-dash placeholder.
 */
export function finiteOrDash(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "—";
  return NON_FINITE.test(value) ? "—" : value;
}

function nonNegativeInt(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

export function MetricCard(props: MetricCardProps) {
  const {
    metricId,
    label,
    value,
    numerator,
    denominator,
    denominatorLabel,
    definition,
    sampleNote = null,
    freshness = null,
    cursor = null,
    valueKind = "individual",
    zeroMessage = null,
  } = props;

  const threshold =
    Number.isFinite(props.aggregateThreshold) && (props.aggregateThreshold ?? 0) > 0
      ? Math.floor(props.aggregateThreshold ?? 3)
      : 3;
  const sampleSize = nonNegativeInt(props.sampleSize, 0);

  const hasValue =
    value !== null &&
    value !== undefined &&
    !(typeof value === "string" && value.trim().length === 0);

  const zeroSample = sampleSize === 0 || !hasValue;
  const withheld = !zeroSample && valueKind === "aggregate" && sampleSize < threshold;

  const valueText = zeroSample || withheld ? "—" : finiteOrDash(value);

  const samples = zeroSample
    ? `n=0 · ${zeroMessage ?? "nothing to measure yet"}`
    : withheld
      ? `n=${sampleSize} · individual values shown · aggregate withheld until n≥${threshold}`
      : (sampleNote ?? `n=${sampleSize}`);

  const dataNum =
    zeroSample || withheld
      ? "—"
      : finiteOrDash(numerator ?? (typeof value === "number" ? value : null));
  const dataDen = finiteOrDash(denominator ?? null);
  const dataState = zeroSample ? "no_data" : withheld ? "withheld" : "measured";
  const asOf = `as of ${finiteOrDash(freshness)} · cursor ${finiteOrDash(cursor)}`;

  return (
    <div
      className="stat"
      data-metric={metricId}
      data-num={dataNum}
      data-den={dataDen}
      data-state={dataState}
    >
      <div className="stat-top">
        <span className="stat-label">{finiteOrDash(label)}</span>
        <span className="stat-fresh">{asOf}</span>
      </div>
      <div className="stat-val">
        {valueText}
        <span className="stat-den">{finiteOrDash(denominatorLabel)}</span>
      </div>
      <div className="stat-samples">{finiteOrDash(samples)}</div>
      <div className="stat-def">
        <b>Definition.</b> {finiteOrDash(definition)}{" "}
        <b>Never a bare number:</b> numerator/denominator, sample size and freshness are part of
        the value (frozen metric definitions, product-definitions §6).
      </div>
    </div>
  );
}
