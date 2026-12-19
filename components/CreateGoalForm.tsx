"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

const DEFAULT_TITLE = "Evaluate Northstar Data Systems";
const DEFAULT_OBJECTIVE =
  "Prepare an evidence-backed vendor assessment for the stated business use, using only the supplied fictional vendor packet.";
const DEFAULT_CONSTRAINTS = "Use only the supplied fictional vendor packet.";
const DEFAULT_CRITERIA = `retention_deletion | Retention period and post-termination deletion | true
subprocessors | Subprocessor disclosure and change notification | true
data_residency | Documented storage/processing region | true
incident_notice | Incident notification commitment | true
security_assurance | Available independent security assurance | false`;

interface CriterionDraft {
  id: string;
  title: string;
  mandatory: boolean;
}

type CriteriaParse =
  | { ok: true; value: CriterionDraft[] }
  | { ok: false; error: string };

function parseCriteria(text: string): CriteriaParse {
  const value: CriterionDraft[] = [];
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (const [index, line] of lines.entries()) {
    const parts = line.split("|").map((part) => part.trim());
    const [id, title, mandatoryRaw] = parts;
    if (!id || !title) {
      return { ok: false, error: `Criterion line ${index + 1}: expected "id | title | mandatory".` };
    }
    const mandatory = mandatoryRaw === undefined ? true : mandatoryRaw.toLowerCase() !== "false";
    value.push({ id, title, mandatory });
  }
  if (value.length === 0) {
    return { ok: false, error: "At least one definition-of-done criterion is required." };
  }
  return { ok: true, value };
}

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: { issues?: Array<{ path: string; message: string }> };
  };
}

export function CreateGoalForm() {
  const router = useRouter();
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [objective, setObjective] = useState(DEFAULT_OBJECTIVE);
  const [constraintsText, setConstraintsText] = useState(DEFAULT_CONSTRAINTS);
  const [criteriaText, setCriteriaText] = useState(DEFAULT_CRITERIA);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const criteria = parseCriteria(criteriaText);
    if (!criteria.ok) {
      setError(criteria.error);
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch("/api/v1/goals", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Every mutating command requires an Idempotency-Key (8-128 visible ASCII chars).
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          title,
          objective,
          constraints: constraintsText
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
          definition_of_done: criteria.value,
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const failure = (payload ?? {}) as ApiErrorPayload;
        const code = failure.error?.code ?? `HTTP_${response.status}`;
        const message = failure.error?.message ?? "Request failed";
        const issues = failure.error?.details?.issues;
        const suffix = issues
          ? ` — ${issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`
          : "";
        setError(`${code}: ${message}${suffix}`);
        return;
      }
      const created = payload as { data?: { id?: unknown } } | null;
      const id = created?.data?.id;
      if (typeof id === "string") {
        router.push(`/goals/${id}`);
      } else {
        setError("Response did not include a goal id.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Request failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card form-card">
      <label htmlFor="goal-title">Title</label>
      <input
        id="goal-title"
        name="title"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={200}
        required
      />

      <label htmlFor="goal-objective">Objective</label>
      <textarea
        id="goal-objective"
        name="objective"
        value={objective}
        onChange={(event) => setObjective(event.target.value)}
        maxLength={10000}
        required
      />

      <label htmlFor="goal-constraints">Constraints (one per line)</label>
      <textarea
        id="goal-constraints"
        name="constraints"
        value={constraintsText}
        onChange={(event) => setConstraintsText(event.target.value)}
      />

      <label htmlFor="goal-criteria">
        Definition of done — one criterion per line: <code>id | title | mandatory</code>
      </label>
      <textarea
        id="goal-criteria"
        name="definition_of_done"
        value={criteriaText}
        onChange={(event) => setCriteriaText(event.target.value)}
        required
      />
      <p className="small muted">
        Prefilled with the fictional demonstration criteria from
        docs/implementation/06-demo-workflow-and-fixtures.md §4. They are evaluation criteria, not
        certifications — edit or replace them.
      </p>

      {error ? (
        <div className="error-box" role="alert">
          {error}
        </div>
      ) : null}

      <div className="btn-row">
        <button type="submit" className="btn primary" disabled={submitting}>
          {submitting ? "Creating…" : "Create Goal Space"}
        </button>
        <span className="small muted">
          Sends <code>POST /api/v1/goals</code> with a generated <code>Idempotency-Key</code>.
        </span>
      </div>
    </form>
  );
}
