import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MetricCard, finiteOrDash } from "../components/MetricCard";
import type { MetricCardProps } from "../components/MetricCard";

/**
 * Component-level checks for the metric anatomy (doc 18 §5): value + denominator,
 * n= sample size, frozen definition, as-of freshness — and the numeric-sanity
 * guard that keeps NaN/Infinity/undefined out of the DOM.
 */

const BASE: MetricCardProps = {
  metricId: "acknowledgement-latency",
  label: "Acknowledgement latency",
  value: null,
  numerator: null,
  denominator: 0,
  denominatorLabel: " of 0 acknowledged requests",
  sampleSize: 0,
  definition:
    "Request creation → first valid acknowledgement (coordination.requested → coordination.acknowledged). Opening a page is not acknowledgement.",
  freshness: null,
  cursor: null,
  valueKind: "aggregate",
  zeroMessage: "no acknowledgements yet — nothing to measure",
};

function render(overrides: Partial<MetricCardProps> = {}): string {
  return renderToStaticMarkup(createElement(MetricCard, { ...BASE, ...overrides }));
}

describe("MetricCard — four-part anatomy", () => {
  it("renders value+denominator, n=, Definition and as-of for a measured value", () => {
    const html = render({
      value: "367.5s",
      numerator: 367.5,
      denominator: 3,
      denominatorLabel: " of 3 acknowledged requests",
      sampleSize: 3,
      sampleNote: "n=3 acknowledged · median of 3 requests",
      freshness: "2026-12-17T13:37:14.000Z",
      cursor: 12,
    });

    expect(html).toContain("367.5s");
    expect(html).toContain(" of 3 acknowledged requests");
    expect(html).toContain("n=3");
    expect(html).toContain("Definition.");
    expect(html).toContain("as of 2026-12-17T13:37:14.000Z · cursor 12");
    expect(html).toContain('data-num="367.5"');
    expect(html).toContain('data-den="3"');
    expect(html).toContain('data-state="measured"');
    expect(html).not.toContain("NaN");
  });
});

describe("MetricCard — zero state", () => {
  it("renders 'n=0 · no acknowledgements yet — nothing to measure' and never NaN", () => {
    const html = render();

    expect(html).toContain("n=0");
    expect(html).toContain("no acknowledgements yet — nothing to measure");
    expect(html).toContain("Definition.");
    expect(html).toContain("as of — · cursor —");
    expect(html).toContain(" of 0 acknowledged requests");
    expect(html).toContain('data-state="no_data"');
    expect(html).toContain('data-num="—"');
    // a zero-sample metric must not fabricate a value
    expect(html).not.toMatch(/stat-val">\s*0/);
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).not.toContain("undefined");
  });

  it("keeps the definition and denominator visible when the value is null", () => {
    const html = render({ sampleSize: 0, value: null, denominator: 5 });

    expect(html).toContain("Definition.");
    expect(html).toContain("n=0");
    expect(html).toContain('data-den="5"');
    expect(html).not.toContain("NaN");
  });
});

describe("MetricCard — withheld aggregate (n < 3)", () => {
  it("hides the aggregate value and says so, without rendering NaN", () => {
    const html = render({
      value: "6m 07s",
      numerator: 367,
      denominator: 1,
      denominatorLabel: " of 1 acknowledged request",
      sampleSize: 1,
      freshness: "2026-12-17T13:37:14.000Z",
      cursor: 7,
    });

    expect(html).toContain("aggregate withheld until n≥3");
    expect(html).toContain("n=1");
    expect(html).toContain("Definition.");
    expect(html).toContain("as of 2026-12-17T13:37:14.000Z · cursor 7");
    expect(html).toContain('data-state="withheld"');
    expect(html).toContain('data-num="—"');
    // the aggregate number itself must not reach the surface
    expect(html).not.toContain("6m 07s");
    expect(html).not.toContain("367");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("undefined");
  });

  it("shows the aggregate again once n reaches the threshold", () => {
    const html = render({
      value: "6m 07s",
      numerator: 367,
      denominator: 3,
      denominatorLabel: " of 3 acknowledged requests",
      sampleSize: 3,
      sampleNote: "n=3 acknowledged · median of 3 requests",
      freshness: "2026-12-17T13:37:14.000Z",
      cursor: 7,
    });

    expect(html).toContain("6m 07s");
    expect(html).not.toContain("aggregate withheld");
    expect(html).toContain('data-state="measured"');
  });

  it("does not withhold an individual value below the threshold", () => {
    const html = render({
      value: "6m 07s",
      numerator: 367,
      denominator: 1,
      denominatorLabel: " of 1 acknowledged request",
      sampleSize: 1,
      valueKind: "individual",
      sampleNote: "n=1 acknowledged · individual value shown",
      freshness: "2026-12-17T13:37:14.000Z",
    });

    expect(html).toContain("6m 07s");
    expect(html).toContain("individual value shown");
    expect(html).not.toContain("aggregate withheld");
  });
});

describe("MetricCard — numeric-sanity guard", () => {
  it("renders an em dash instead of NaN/Infinity for non-finite inputs", () => {
    const html = render({
      value: Number.NaN,
      numerator: Number.NaN,
      denominator: Number.POSITIVE_INFINITY,
      denominatorLabel: " of NaN acknowledged requests",
      sampleSize: 2,
      valueKind: "individual",
      sampleNote: "n=2 · median NaN",
      freshness: "undefined",
      cursor: null,
    });

    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).not.toContain("undefined");
    expect(html).toContain('data-num="—"');
    expect(html).toContain('data-den="—"');
    expect(html).toContain("as of — · cursor —");
  });

  it("finiteOrDash collapses every non-finite shape and leaves prose alone", () => {
    expect(finiteOrDash(Number.NaN)).toBe("—");
    expect(finiteOrDash(Number.POSITIVE_INFINITY)).toBe("—");
    expect(finiteOrDash(Number.NEGATIVE_INFINITY)).toBe("—");
    expect(finiteOrDash("undefined")).toBe("—");
    expect(finiteOrDash("value is NaN")).toBe("—");
    expect(finiteOrDash(null)).toBe("—");
    expect(finiteOrDash(undefined)).toBe("—");
    expect(finiteOrDash(0)).toBe("0");
    expect(finiteOrDash("n=3")).toBe("n=3");
    expect(finiteOrDash("Request creation → first valid acknowledgement")).toBe(
      "Request creation → first valid acknowledgement",
    );
  });
});
