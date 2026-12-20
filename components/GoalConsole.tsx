"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { IdChip } from "@/components/IdChip";
import { StatusChip } from "@/components/StatusChip";
import type { StatusTone } from "@/components/StatusChip";
import { InfoIcon, LockIcon, RefreshIcon } from "@/components/icons";
import { sessionAuthHeaders, useSession } from "@/components/session";
import type { StoredSession } from "@/components/session";
import type { SpaceViewProjection } from "@/lib/store/types";

/**
 * Owner console — the authoring surface for one Goal Space.
 *
 * Every control here maps 1:1 to an existing API command (no new endpoints):
 *   POST /api/v1/goals/{goalId}/source-spaces                       create a Source Space
 *   POST /api/v1/goals/{goalId}/source-spaces/{spaceId}/tasks       create a task
 *   POST /api/v1/goals/{goalId}/dependencies                        task → task prerequisites
 *   POST /api/v1/goals/{goalId}/documents                           multipart PDF upload
 *   POST /api/v1/tasks/{taskId}/transition                          task state machine
 *   POST /api/v1/goals/{goalId}/source-spaces/{spaceId}/mandates    issue a mandate
 *
 * Each command sends a fresh Idempotency-Key + the session's Authorization: Bearer header.
 * The projection (`GET /api/v1/goals/{goalId}/space-view`, public read) is re-fetched after
 * every success, so what is shown is the server's projection — never a locally invented row.
 * API errors (401 / 403 / 409 / 422) are displayed with the API's own code and message.
 *
 * The console is offered to any signed-in session. Whether a principal may run a command is
 * decided server-side from membership roles (owner = all capabilities); the API's 403 is
 * shown as-is rather than hidden.
 */

/* ------------------------------------------------------------------------- *
 * Projection narrowing (topology.tasks / dependencies are typed unknown[])
 * ------------------------------------------------------------------------- */

interface ConsoleTask {
  id: string;
  spaceId: string | null;
  title: string;
  status: string;
  mandateId: string | null;
}

interface ConsoleDependency {
  dependentTaskId: string;
  prerequisiteType: string;
  prerequisiteId: string;
  dependencyKind: string;
  state: string;
}

function readConsoleTasks(raw: readonly unknown[]): ConsoleTask[] {
  const tasks: ConsoleTask[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : null;
    const status = typeof record.status === "string" ? record.status : null;
    if (id === null || status === null) continue;
    tasks.push({
      id,
      spaceId: typeof record.source_space_id === "string" ? record.source_space_id : null,
      title:
        typeof record.title === "string" && record.title !== "" ? record.title : id,
      status,
      mandateId:
        typeof record.mandate_id === "string" && record.mandate_id !== ""
          ? record.mandate_id
          : null,
    });
  }
  return tasks;
}

function readConsoleDependencies(raw: readonly unknown[]): ConsoleDependency[] {
  const dependencies: ConsoleDependency[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.dependent_task_id !== "string" ||
      typeof record.prerequisite_type !== "string" ||
      typeof record.prerequisite_id !== "string" ||
      typeof record.state !== "string"
    ) {
      continue;
    }
    dependencies.push({
      dependentTaskId: record.dependent_task_id,
      prerequisiteType: record.prerequisite_type,
      prerequisiteId: record.prerequisite_id,
      dependencyKind:
        typeof record.dependency_kind === "string" ? record.dependency_kind : "required",
      state: record.state,
    });
  }
  return dependencies;
}

/* ------------------------------------------------------------------------- *
 * Command plumbing
 * ------------------------------------------------------------------------- */

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: { issues?: Array<{ path: string; message: string }> };
  };
}

interface CommandFailure {
  ok: false;
  status: number;
  code: string;
  message: string;
}

type CommandResult =
  | { ok: true; payload: unknown; data: Record<string, unknown> | null }
  | CommandFailure;

async function postCommand(
  url: string,
  body: Record<string, unknown> | FormData,
  session: StoredSession,
): Promise<CommandResult> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const headers: Record<string, string> = {
    // Every mutating command requires an Idempotency-Key (8-128 visible ASCII chars).
    "Idempotency-Key": crypto.randomUUID(),
    ...sessionAuthHeaders(session),
  };
  if (!isForm) headers["Content-Type"] = "application/json";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: isForm ? body : JSON.stringify(body),
      cache: "no-store",
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const failure = (payload ?? {}) as ApiErrorPayload;
      const code = failure.error?.code ?? `HTTP_${response.status}`;
      const message = failure.error?.message ?? "Request failed";
      const issues = failure.error?.details?.issues;
      const suffix =
        issues && issues.length > 0
          ? ` — ${issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`
          : "";
      return { ok: false, status: response.status, code, message: `${message}${suffix}` };
    }
    const data = (payload as { data?: unknown } | null)?.data;
    return {
      ok: true,
      payload,
      data:
        data !== null && typeof data === "object"
          ? (data as Record<string, unknown>)
          : null,
    };
  } catch (caught) {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      message: `Request failed: ${caught instanceof Error ? caught.message : "network error"}`,
    };
  }
}

function CommandError({ error }: { error: CommandFailure }) {
  return (
    <div className="error-box" role="alert" data-testid="console-error">
      <div className="eb-code">{error.code}</div>
      <div className="eb-msg">
        {error.message}
        {error.status === 401 ? (
          <>
            {" "}
            <Link className="link" href="/signin">
              Sign in
            </Link>{" "}
            and try again.
          </>
        ) : null}
      </div>
    </div>
  );
}

function OkNote({ children }: { children: ReactNode }) {
  return (
    <p className="small console-ok" role="status" data-testid="console-ok">
      {children}
    </p>
  );
}

function IdFromData({ data, label }: { data: Record<string, unknown> | null; label: string }) {
  const id = data && typeof data.id === "string" ? data.id : null;
  return id === null ? null : <IdChip id={id} label={label} />;
}

/* ------------------------------------------------------------------------- *
 * Criteria parsing (same `id | title | mandatory` convention as CreateGoalForm)
 * ------------------------------------------------------------------------- */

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
      return {
        ok: false,
        error: `Criterion line ${index + 1}: expected "id | title | mandatory".`,
      };
    }
    const mandatory = mandatoryRaw === undefined ? true : mandatoryRaw.toLowerCase() !== "false";
    value.push({ id, title, mandatory });
  }
  return { ok: true, value };
}

function splitList(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

const TASK_TONE: Record<string, StatusTone> = {
  draft: "neutral",
  ready: "neutral",
  in_progress: "active",
  blocked: "failed",
  submitted: "active",
  completed: "ok",
  canceled: "neutral",
};

/** Allowed edges of the task state machine (doc 02 §6) — mirrors lib/store/*. */
const NEXT_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ["ready"],
  ready: ["in_progress", "blocked"],
  in_progress: ["submitted", "blocked", "canceled"],
  blocked: ["ready"],
  submitted: ["completed"],
  completed: [],
  canceled: [],
};

/* ------------------------------------------------------------------------- *
 * Console
 * ------------------------------------------------------------------------- */

export function GoalConsole({
  goalId,
  initial,
}: {
  goalId: string;
  initial: SpaceViewProjection;
}) {
  const { session, expired, hydrated } = useSession();
  const [projection, setProjection] = useState<SpaceViewProjection>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  const [issuedMandates, setIssuedMandates] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const response = await fetch(`/api/v1/goals/${goalId}/space-view`, {
        cache: "no-store",
      });
      if (!response.ok) {
        setRefreshError(`HTTP ${response.status}`);
        return;
      }
      const next = (await response.json()) as SpaceViewProjection;
      setProjection(next);
      setRefreshError(null);
      setRefreshedAt(new Date().toISOString());
    } catch (caught) {
      setRefreshError(caught instanceof Error ? caught.message : "request failed");
    } finally {
      setRefreshing(false);
    }
  }, [goalId]);

  // One refresh on mount keeps a client-side navigation from showing a stale projection.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const tasks = useMemo(() => readConsoleTasks(projection.topology.tasks), [projection.topology.tasks]);
  const dependencies = useMemo(
    () => readConsoleDependencies(projection.topology.dependencies),
    [projection.topology.dependencies],
  );
  const spaces = projection.topology.source_spaces;

  const mandates = useMemo(() => {
    const ids = new Set<string>(issuedMandates);
    for (const task of tasks) if (task.mandateId !== null) ids.add(task.mandateId);
    return [...ids].sort();
  }, [tasks, issuedMandates]);

  const signedIn = session !== null && !expired;

  if (!hydrated) {
    return (
      <div className="panel console-panel" aria-busy="true">
        <div className="panel-body">
          <div className="skeleton sk-line" />
          <p className="loading-note">checking session…</p>
        </div>
      </div>
    );
  }

  if (!signedIn || session === null) {
    return (
      <div className="panel console-panel" data-testid="console-signin-required">
        <div className="panel-head">
          <div>
            <h2>Owner console</h2>
            <span className="ph-sub">authoring commands need a session</span>
          </div>
          <div className="ph-right">
            <span className="badge-mono">read-only visitor</span>
          </div>
        </div>
        <div className="panel-body">
          <div className="empty">
            <LockIcon size={18} className="e-icon" />
            <h3>{expired ? "Session expired — sign in again" : "Sign in to author"}</h3>
            <p>
              The console creates Source Spaces, tasks, document uploads and task transitions.
              Each command records the principal who issued it, so it needs a session. Nothing on
              this page changed: the read-only view above and the public Space View stay fully
              inspectable without an account.
            </p>
            <Link className="btn primary small" href="/signin">
              <LockIcon size={13} />
              Sign in to open the console
            </Link>
          </div>
        </div>
        <div className="panel-note">
          sign-in required for writes · reads stay anonymous · no command is sent from this page
          while signed out
        </div>
      </div>
    );
  }

  return (
    <div className="console" data-testid="goal-console">
      <div className="console-head">
        <div>
          <h2>Owner console</h2>
          <p className="small muted">
            Every control below posts an existing API command with a fresh{" "}
            <code>Idempotency-Key</code> and your session as <code>Authorization: Bearer</code>.
            The API authorises by membership role — a refusal is shown with the API&rsquo;s own
            code and message, and nothing is written locally.
          </p>
        </div>
      </div>

      <div className="panel-meta" data-testid="console-meta">
        <span className="badge-mono" title={`signed in as ${session.email}`}>
          {session.email}
        </span>
        {session.simulated ? <span className="mock-tag">simulated session</span> : null}
        <span className="badge-mono">{projection.backend}</span>
        <span>
          projection refreshed{" "}
          {refreshedAt === null ? "on load" : `${refreshedAt.slice(11, 19)}Z`}
        </span>
        <button
          type="button"
          className="btn quiet small"
          onClick={() => {
            void refresh();
          }}
          disabled={refreshing}
        >
          <RefreshIcon size={13} />
          {refreshing ? "Refreshing…" : "Refresh projection"}
        </button>
      </div>

      {refreshError !== null ? (
        <div className="error-box" role="alert">
          <div className="eb-code">PROJECTION_REFRESH_FAILED</div>
          <div className="eb-msg">
            The projection could not be refreshed ({refreshError}). The last projection received
            from the server is still shown; use Refresh projection to try again.
          </div>
        </div>
      ) : null}

      <div className="console-grid">
        <CreateSpacePanel goalId={goalId} session={session} onChanged={refresh} />
        <UploadDocumentPanel goalId={goalId} session={session} spaces={spaces} onChanged={refresh} />
        <CreateTaskPanel
          goalId={goalId}
          session={session}
          spaces={spaces}
          tasks={tasks}
          mandates={mandates}
          onChanged={refresh}
        />
        <TaskTransitionsPanel
          goalId={goalId}
          session={session}
          tasks={tasks}
          dependencies={dependencies}
          spaces={spaces}
          onChanged={refresh}
        />
        <IssueMandatePanel
          goalId={goalId}
          session={session}
          spaces={spaces}
          onIssued={(id) => setIssuedMandates((current) => (current.includes(id) ? current : [...current, id]))}
          onChanged={refresh}
        />
        <ReviewAcceptancePanel
          goalId={goalId}
          session={session}
          projection={projection}
          spaces={spaces}
          onChanged={refresh}
        />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- *
 * Create Source Space
 * ------------------------------------------------------------------------- */

function CreateSpacePanel({
  goalId,
  session,
  onChanged,
}: {
  goalId: string;
  session: StoredSession;
  onChanged: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [responsibility, setResponsibility] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<CommandFailure | null>(null);
  const [created, setCreated] = useState<{ id: string | null; name: string } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setCreated(null);
    setSubmitting(true);
    try {
      const result = await postCommand(
        `/api/v1/goals/${goalId}/source-spaces`,
        {
          name: name.trim(),
          purpose: purpose.trim(),
          responsibility_statement: responsibility.trim(),
        },
        session,
      );
      if (!result.ok) {
        setError(result);
        return;
      }
      const id = result.data && typeof result.data.id === "string" ? result.data.id : null;
      setCreated({ id, name: name.trim() });
      setName("");
      setPurpose("");
      setResponsibility("");
      await onChanged();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="panel console-panel" aria-labelledby="console-space-title">
      <div className="panel-head">
        <div>
          <h2 id="console-space-title">Create a Source Space</h2>
          <span className="ph-sub">
            <code>POST /api/v1/goals/{goalId}/source-spaces</code>
          </span>
        </div>
      </div>
      <div className="panel-body">
        <form onSubmit={onSubmit}>
          <label htmlFor="console-space-name">Name</label>
          <input
            id="console-space-name"
            name="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={160}
            placeholder="Security and Privacy Review"
            required
          />

          <label htmlFor="console-space-purpose">Purpose</label>
          <input
            id="console-space-purpose"
            name="purpose"
            value={purpose}
            onChange={(event) => setPurpose(event.target.value)}
            maxLength={4000}
            placeholder="What this workstream is for"
            required
          />

          <label htmlFor="console-space-responsibility">Responsibility statement</label>
          <textarea
            id="console-space-responsibility"
            name="responsibility_statement"
            value={responsibility}
            onChange={(event) => setResponsibility(event.target.value)}
            maxLength={4000}
            placeholder="What this space owns and answers for"
            required
          />

          {error !== null ? <CommandError error={error} /> : null}
          {created !== null ? (
            <OkNote>
              Created Source Space <b>{created.name}</b>{" "}
              {created.id !== null ? <IdChip id={created.id} label="source space id" /> : null}
            </OkNote>
          ) : null}

          <div className="btn-row console-actions">
            <button type="submit" className="btn primary" disabled={submitting}>
              {submitting ? "Creating…" : "Create Source Space"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------- *
 * Upload document (multipart: field `file`, optional `source_space_id`)
 * ------------------------------------------------------------------------- */

function UploadDocumentPanel({
  goalId,
  session,
  spaces,
  onChanged,
}: {
  goalId: string;
  session: StoredSession;
  spaces: SpaceViewProjection["topology"]["source_spaces"];
  onChanged: () => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [sourceSpaceId, setSourceSpaceId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<CommandFailure | null>(null);
  const [uploaded, setUploaded] = useState<{
    filename: string;
    id: string | null;
    extraction: string | null;
  } | null>(null);
  const [fileKey, setFileKey] = useState(0);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setUploaded(null);
    if (file === null) {
      setError({
        ok: false,
        status: 0,
        code: "NO_FILE",
        message: "Choose a PDF file first.",
      });
      return;
    }
    setSubmitting(true);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      if (sourceSpaceId !== "") form.append("source_space_id", sourceSpaceId);
      const result = await postCommand(`/api/v1/goals/${goalId}/documents`, form, session);
      if (!result.ok) {
        setError(result);
        return;
      }
      const data = result.data;
      const id = data && typeof data.id === "string" ? data.id : null;
      const filename =
        data && typeof data.original_filename === "string" ? data.original_filename : file.name;
      const extractionRaw = (result.payload as { extraction?: { status?: unknown } } | null)
        ?.extraction;
      const extraction =
        extractionRaw && typeof extractionRaw.status === "string" ? extractionRaw.status : null;
      setUploaded({ filename, id, extraction });
      setFile(null);
      setFileKey((value) => value + 1);
      await onChanged();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="panel console-panel" aria-labelledby="console-document-title">
      <div className="panel-head">
        <div>
          <h2 id="console-document-title">Upload a document</h2>
          <span className="ph-sub">
            multipart <code>POST /api/v1/goals/{goalId}/documents</code> · field <code>file</code>
          </span>
        </div>
      </div>
      <div className="panel-body">
        <form onSubmit={onSubmit}>
          <label htmlFor="console-document-file">PDF file</label>
          <input
            key={fileKey}
            id="console-document-file"
            name="file"
            type="file"
            accept="application/pdf,.pdf"
            className="file-input"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          <p className="small muted">
            Only PDFs with the <code>.pdf</code> extension and <code>application/pdf</code> content
            type are accepted; the file must start with a <code>%PDF-</code> header. Extraction
            runs after upload and its reported status is shown here.
          </p>

          <label htmlFor="console-document-space">Source Space (optional)</label>
          <select
            id="console-document-space"
            name="source_space_id"
            value={sourceSpaceId}
            onChange={(event) => setSourceSpaceId(event.target.value)}
          >
            <option value="">none — goal-level document</option>
            {spaces.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </select>

          {error !== null ? <CommandError error={error} /> : null}
          {uploaded !== null ? (
            <OkNote>
              Uploaded <b>{uploaded.filename}</b>
              {uploaded.id !== null ? (
                <>
                  {" "}
                  <IdChip id={uploaded.id} label="document id" />
                </>
              ) : null}
              {uploaded.extraction !== null ? <> · extraction {uploaded.extraction}</> : null}
            </OkNote>
          ) : null}

          <div className="btn-row console-actions">
            <button type="submit" className="btn primary" disabled={submitting}>
              {submitting ? "Uploading…" : "Upload document"}
            </button>
          </div>
        </form>
      </div>
      <div className="panel-note">
        the file is sent as multipart/form-data with a fresh Idempotency-Key · identical content
        re-uploaded is deduplicated by sha256 server-side
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------- *
 * Create task (+ optional required dependencies)
 * ------------------------------------------------------------------------- */

function CreateTaskPanel({
  goalId,
  session,
  spaces,
  tasks,
  mandates,
  onChanged,
}: {
  goalId: string;
  session: StoredSession;
  spaces: SpaceViewProjection["topology"]["source_spaces"];
  tasks: ConsoleTask[];
  mandates: string[];
  onChanged: () => Promise<void>;
}) {
  const [spaceId, setSpaceId] = useState(spaces[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [mandateId, setMandateId] = useState("");
  const [criteriaText, setCriteriaText] = useState("");
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<CommandFailure | null>(null);
  const [created, setCreated] = useState<{
    id: string | null;
    title: string;
    dependencyFailures: string[];
    dependenciesRequested: number;
  } | null>(null);

  const selectedSpace = spaces.some((space) => space.id === spaceId) ? spaceId : spaces[0]?.id ?? "";

  function toggleDependency(id: string): void {
    setDependsOn((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setCreated(null);
    if (selectedSpace === "") {
      setError({
        ok: false,
        status: 0,
        code: "NO_SOURCE_SPACE",
        message: "Create a Source Space first — tasks belong to a Source Space.",
      });
      return;
    }
    const criteria = parseCriteria(criteriaText);
    if (!criteria.ok) {
      setError({ ok: false, status: 0, code: "INVALID_CRITERIA", message: criteria.error });
      return;
    }
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        title: title.trim(),
        ...(description.trim() === "" ? {} : { description: description.trim() }),
        ...(mandateId === "" ? {} : { mandate_id: mandateId }),
        ...(criteria.value.length === 0 ? {} : { acceptance_criteria: criteria.value }),
      };
      const result = await postCommand(
        `/api/v1/goals/${goalId}/source-spaces/${selectedSpace}/tasks`,
        body,
        session,
      );
      if (!result.ok) {
        setError(result);
        return;
      }
      const taskId = result.data && typeof result.data.id === "string" ? result.data.id : null;
      const failures: string[] = [];
      if (taskId !== null) {
        for (const prerequisiteId of dependsOn) {
          const dep = await postCommand(
            `/api/v1/goals/${goalId}/dependencies`,
            {
              dependent_task_id: taskId,
              prerequisite_type: "task",
              prerequisite_id: prerequisiteId,
              dependency_kind: "required",
            },
            session,
          );
          if (!dep.ok) failures.push(`${dep.code}: ${dep.message}`);
        }
      }
      setCreated({
        id: taskId,
        title: title.trim(),
        dependencyFailures: failures,
        dependenciesRequested: dependsOn.length,
      });
      setTitle("");
      setDescription("");
      setCriteriaText("");
      setMandateId("");
      setDependsOn([]);
      await onChanged();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="panel console-panel console-span" aria-labelledby="console-task-title">
      <div className="panel-head">
        <div>
          <h2 id="console-task-title">Create a task</h2>
          <span className="ph-sub">
            <code>POST /api/v1/goals/{goalId}/source-spaces/&#123;sourceSpaceId&#125;/tasks</code>
            {" · "}dependencies via <code>POST /api/v1/goals/{goalId}/dependencies</code>
          </span>
        </div>
      </div>
      <div className="panel-body">
        {spaces.length === 0 ? (
          <div className="empty console-empty">
            <InfoIcon size={18} className="e-icon" />
            <h3>No Source Space to hold a task yet</h3>
            <p>Tasks belong to a Source Space. Create one in “Create a Source Space” above first.</p>
          </div>
        ) : null}
        <form onSubmit={onSubmit}>
          <div className="console-two">
            <div>
              <label htmlFor="console-task-space">Source Space</label>
              <select
                id="console-task-space"
                name="source_space_id"
                value={selectedSpace}
                onChange={(event) => setSpaceId(event.target.value)}
                required
              >
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="console-task-mandate">Mandate (optional)</label>
              <select
                id="console-task-mandate"
                name="mandate_id"
                value={mandateId}
                onChange={(event) => setMandateId(event.target.value)}
              >
                <option value="">none</option>
                {mandates.map((id) => (
                  <option key={id} value={id}>
                    mandate {id.slice(0, 8)}…
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="small muted">
            There is no mandate list endpoint: the options are mandate ids already referenced by
            tasks in this goal, plus any mandate issued below.
          </p>

          <label htmlFor="console-task-title-input">Title</label>
          <input
            id="console-task-title-input"
            name="title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={200}
            placeholder="Extract retention and deletion terms"
            required
          />

          <label htmlFor="console-task-description">Description (optional)</label>
          <textarea
            id="console-task-description"
            name="description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={10000}
            placeholder="What the task asks for, in one or two sentences"
          />

          <label htmlFor="console-task-criteria">
            Acceptance criteria (optional) — one per line: <code>id | title | mandatory</code>
          </label>
          <textarea
            id="console-task-criteria"
            name="acceptance_criteria"
            value={criteriaText}
            onChange={(event) => setCriteriaText(event.target.value)}
            placeholder="retention_deletion | Retention period and post-termination deletion | true"
          />

          <fieldset className="check-fieldset">
            <legend>Depends on (optional required prerequisites)</legend>
            {tasks.length === 0 ? (
              <p className="small muted">No other tasks in this goal yet.</p>
            ) : (
              <div className="check-list">
                {tasks.map((task) => (
                  <label key={task.id} className="check-row">
                    <input
                      type="checkbox"
                      checked={dependsOn.includes(task.id)}
                      onChange={() => toggleDependency(task.id)}
                    />
                    <span className="check-title">{task.title}</span>
                    <StatusChip tone={TASK_TONE[task.status] ?? "neutral"}>{task.status}</StatusChip>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <p className="small muted">
            Each selected task becomes a <code>required</code> task dependency: while it is pending
            the new task is blocked (doc 05 §8). A dependency that fails is reported below; the
            task itself is never rolled back silently.
          </p>

          {error !== null ? <CommandError error={error} /> : null}
          {created !== null ? (
            <>
              <OkNote>
                Created task <b>{created.title}</b>{" "}
                {created.id !== null ? <IdChip id={created.id} label="task id" /> : null}
                {created.dependenciesRequested > 0
                  ? ` · ${created.dependenciesRequested - created.dependencyFailures.length} of ${created.dependenciesRequested} dependencies recorded`
                  : ""}
              </OkNote>
              {created.dependencyFailures.length > 0 ? (
                <div className="error-box" role="alert">
                  <div className="eb-code">DEPENDENCY_CREATE_FAILED</div>
                  <div className="eb-msg">
                    The task was created, but {created.dependencyFailures.length} dependency
                    request(s) failed: {created.dependencyFailures.join(" · ")}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          <div className="btn-row console-actions">
            <button type="submit" className="btn primary" disabled={submitting || spaces.length === 0}>
              {submitting ? "Creating…" : "Create task"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------- *
 * Tasks + transitions
 * ------------------------------------------------------------------------- */

function TaskTransitionsPanel({
  goalId,
  session,
  tasks,
  dependencies,
  spaces,
  onChanged,
}: {
  goalId: string;
  session: StoredSession;
  tasks: ConsoleTask[];
  dependencies: ConsoleDependency[];
  spaces: SpaceViewProjection["topology"]["source_spaces"];
  onChanged: () => Promise<void>;
}) {
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, CommandFailure>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  const spaceName = (id: string | null): string => {
    if (id === null) return "no space";
    return spaces.find((space) => space.id === id)?.name ?? id;
  };

  const pendingRequiredFor = (taskId: string): number =>
    dependencies.filter(
      (dependency) =>
        dependency.dependentTaskId === taskId &&
        dependency.dependencyKind === "required" &&
        dependency.state === "pending",
    ).length;

  function clearTaskFeedback(taskId: string): void {
    setErrors((current) => {
      const next = { ...current };
      delete next[taskId];
      return next;
    });
    setNotes((current) => {
      const next = { ...current };
      delete next[taskId];
      return next;
    });
  }

  async function runAgent(task: ConsoleTask): Promise<void> {
    if (task.spaceId === null) return;
    setRunningTaskId(task.id);
    clearTaskFeedback(task.id);
    try {
      const result = await postCommand(
        `/api/v1/goals/${goalId}/source-spaces/${task.spaceId}/tasks/${task.id}/executions`,
        {},
        session,
      );
      if (!result.ok) {
        setErrors((current) => ({ ...current, [task.id]: result }));
        return;
      }
      const data = result.data;
      const execution =
        data !== null && typeof data.execution === "object" && data.execution !== null
          ? (data.execution as Record<string, unknown>)
          : null;
      const version =
        data !== null &&
        typeof data.artifact_version === "object" &&
        data.artifact_version !== null
          ? (data.artifact_version as Record<string, unknown>)
          : null;
      const status = typeof execution?.status === "string" ? execution.status : "unknown";
      if (status !== "completed" || version === null) {
        const reason =
          data !== null && typeof data.error === "string"
            ? data.error
            : "the execution finished without a draft artifact version";
        setErrors((current) => ({
          ...current,
          [task.id]: {
            ok: false,
            status: 0,
            code: "EXECUTION_FAILED",
            message: `The agent run did not produce a draft version: ${reason}.`,
          },
        }));
        await onChanged();
        return;
      }
      const model =
        typeof execution?.model === "string" && execution.model !== ""
          ? execution.model
          : typeof execution?.requested_model === "string"
            ? execution.requested_model
            : "auto";
      const versionId = typeof version.id === "string" ? version.id : "";
      setNotes((current) => ({
        ...current,
        [task.id]: `Agent ran on ${model} — draft version ${versionId.slice(0, 8)}… is waiting in Review & acceptance below.`,
      }));
      await onChanged();
    } finally {
      setRunningTaskId(null);
    }
  }

  async function transition(task: ConsoleTask, status: string): Promise<void> {
    setPendingTaskId(task.id);
    setErrors((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    setNotes((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    try {
      const result = await postCommand(
        `/api/v1/tasks/${task.id}/transition`,
        { status },
        session,
      );
      if (!result.ok) {
        setErrors((current) => ({ ...current, [task.id]: result }));
        return;
      }
      setNotes((current) => ({ ...current, [task.id]: `Moved to ${status}.` }));
      await onChanged();
    } finally {
      setPendingTaskId(null);
    }
  }

  return (
    <section className="panel console-panel console-span" aria-labelledby="console-transitions-title">
      <div className="panel-head">
        <div>
          <h2 id="console-transitions-title">Tasks &amp; transitions</h2>
          <span className="ph-sub">
            <code>POST /api/v1/tasks/&#123;taskId&#125;/transition</code> · the task state machine
          </span>
        </div>
        <div className="ph-right">
          <span className="badge-mono">
            {tasks.length} task{tasks.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>
      <div className="panel-body">
        {tasks.length === 0 ? (
          <div className="empty console-empty">
            <InfoIcon size={18} className="e-icon" />
            <h3>No tasks yet</h3>
            <p>
              Tasks appear here as soon as one is created above. Each row offers only the
              transitions the state machine allows from its current status.
            </p>
          </div>
        ) : (
          <ul className="console-tasks">
            {tasks.map((task) => {
              const next = NEXT_TRANSITIONS[task.status] ?? [];
              const pending = pendingRequiredFor(task.id);
              const running = runningTaskId === task.id;
              const busy = pendingTaskId === task.id || running;
              const canRunAgent =
                task.mandateId !== null &&
                task.spaceId !== null &&
                (task.status === "ready" || task.status === "in_progress");
              const failure = errors[task.id];
              const note = notes[task.id];
              return (
                <li key={task.id} className="console-task" data-task-id={task.id}>
                  <div className="ct-main">
                    <span className="ct-title">{task.title}</span>
                    <span className="ct-sub">
                      <StatusChip tone={TASK_TONE[task.status] ?? "neutral"}>
                        {task.status}
                      </StatusChip>
                      <span className="small muted">{spaceName(task.spaceId)}</span>
                      <IdChip id={task.id} label="task id" />
                      {task.mandateId !== null ? (
                        <span className="badge-mono" title={`mandate ${task.mandateId}`}>
                          mandate {task.mandateId.slice(0, 8)}…
                        </span>
                      ) : null}
                      {pending > 0 ? (
                        <span className="small muted">
                          {pending} pending required dependenc{pending === 1 ? "y" : "ies"}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className="ct-actions">
                    {canRunAgent ? (
                      <button
                        type="button"
                        className="btn quiet small"
                        disabled={busy}
                        onClick={() => {
                          void runAgent(task);
                        }}
                        aria-label={`Run the agent on task ${task.title}`}
                      >
                        {running ? "Running…" : "Run agent"}
                      </button>
                    ) : null}
                    {next.length === 0 ? (
                      <span className="small muted">terminal — no further transitions</span>
                    ) : (
                      next.map((status) => (
                        <button
                          key={status}
                          type="button"
                          className="btn quiet small"
                          disabled={busy}
                          onClick={() => {
                            void transition(task, status);
                          }}
                          aria-label={`Move task ${task.title} to ${status}`}
                        >
                          → {status}
                        </button>
                      ))
                    )}
                  </div>
                  {note !== undefined ? <OkNote>{note}</OkNote> : null}
                  {failure !== undefined ? <CommandError error={failure} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="panel-note">
        <code>submitted → completed</code> needs at least one accepted artifact version; without
        one the API answers 409 TASK_NOT_COMPLETABLE · <code>blocked → ready</code> needs every
        required dependency satisfied
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------------- *
 * Issue a mandate
 * ------------------------------------------------------------------------- */

function IssueMandatePanel({
  goalId,
  session,
  spaces,
  onIssued,
  onChanged,
}: {
  goalId: string;
  session: StoredSession;
  spaces: SpaceViewProjection["topology"]["source_spaces"];
  onIssued: (mandateId: string) => void;
  onChanged: () => Promise<void>;
}) {
  const [spaceId, setSpaceId] = useState(spaces[0]?.id ?? "");
  const [subjectId, setSubjectId] = useState("");
  const [allowedOperations, setAllowedOperations] = useState("");
  const [allowedModels, setAllowedModels] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<CommandFailure | null>(null);
  const [issued, setIssued] = useState<string | null>(null);
  const [agentName, setAgentName] = useState("");
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [agentError, setAgentError] = useState<CommandFailure | null>(null);
  const [createdAgent, setCreatedAgent] = useState<{ id: string; display_name: string } | null>(
    null,
  );

  const selectedSpace = spaces.some((space) => space.id === spaceId) ? spaceId : spaces[0]?.id ?? "";

  async function onCreateAgent() {
    const name = agentName.trim();
    if (name === "") return;
    setAgentError(null);
    setCreatingAgent(true);
    try {
      const result = await postCommand(
        `/api/v1/goals/${goalId}/agents`,
        { display_name: name },
        session,
      );
      if (!result.ok) {
        setAgentError(result);
        return;
      }
      const id = result.data && typeof result.data.id === "string" ? result.data.id : "";
      if (id === "") {
        setAgentError({
          ok: false,
          status: 0,
          code: "AGENT_ID_MISSING",
          message: "The API answered 201 but returned no agent id.",
        });
        return;
      }
      setCreatedAgent({ id, display_name: name });
      setSubjectId(id);
      setAgentName("");
    } finally {
      setCreatingAgent(false);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIssued(null);
    if (selectedSpace === "") {
      setError({
        ok: false,
        status: 0,
        code: "NO_SOURCE_SPACE",
        message: "Create a Source Space first — a mandate is issued inside a Source Space.",
      });
      return;
    }
    const operations = splitList(allowedOperations);
    const models = splitList(allowedModels);
    setSubmitting(true);
    try {
      const result = await postCommand(
        `/api/v1/goals/${goalId}/source-spaces/${selectedSpace}/mandates`,
        {
          subject_principal_id: subjectId.trim(),
          ...(operations.length === 0 ? {} : { allowed_operations: operations }),
          ...(models.length === 0 ? {} : { allowed_models: models }),
        },
        session,
      );
      if (!result.ok) {
        setError(result);
        return;
      }
      const id = result.data && typeof result.data.id === "string" ? result.data.id : null;
      if (id !== null) onIssued(id);
      setIssued(id);
      setSubjectId("");
      setAllowedOperations("");
      setAllowedModels("");
      await onChanged();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="panel console-panel console-span" aria-labelledby="console-mandate-title">
      <div className="panel-head">
        <div>
          <h2 id="console-mandate-title">Issue a mandate (optional)</h2>
          <span className="ph-sub">
            <code>
              POST /api/v1/goals/{goalId}/source-spaces/&#123;sourceSpaceId&#125;/mandates
            </code>
          </span>
        </div>
      </div>
      <div className="panel-body">
        <div className="agent-create">
          <label htmlFor="console-agent-name">Step 1 — create an agent principal</label>
          <div className="agent-create-row">
            <input
              id="console-agent-name"
              name="agent_display_name"
              value={agentName}
              onChange={(event) => setAgentName(event.target.value)}
              placeholder="Vendor review analyst"
              maxLength={120}
            />
            <button
              type="button"
              className="btn-secondary"
              onClick={onCreateAgent}
              disabled={creatingAgent || agentName.trim() === ""}
            >
              {creatingAgent ? "Creating…" : "Create agent"}
            </button>
          </div>
          {agentError ? <CommandError error={agentError} /> : null}
          {createdAgent ? (
            <OkNote>
              Agent {createdAgent.display_name} created as{" "}
              <IdChip id={createdAgent.id} label="agent principal id" /> and filled into the subject
              field below.
            </OkNote>
          ) : null}
        </div>
        <form onSubmit={onSubmit}>
          <div className="console-two">
            <div>
              <label htmlFor="console-mandate-space">Source Space</label>
              <select
                id="console-mandate-space"
                name="source_space_id"
                value={selectedSpace}
                onChange={(event) => setSpaceId(event.target.value)}
                required
              >
                {spaces.length === 0 ? <option value="">no Source Spaces yet</option> : null}
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="console-mandate-subject">Subject principal id (agent, UUID)</label>
              <input
                id="console-mandate-subject"
                name="subject_principal_id"
                value={subjectId}
                onChange={(event) => setSubjectId(event.target.value)}
                placeholder="00000000-0000-4000-8000-000000000000"
                spellCheck={false}
                required
              />
            </div>
          </div>
          <p className="small muted">
            Mandates are issued to agent principals only. Create one above (POST
            /api/v1/goals/&#123;goalId&#125;/agents) and its id is filled in for you; a human
            principal or an unknown id is refused by the API (VALIDATION_FAILED /
            PRINCIPAL_NOT_FOUND).
          </p>

          <div className="console-two">
            <div>
              <label htmlFor="console-mandate-operations">Allowed operations (comma separated)</label>
              <input
                id="console-mandate-operations"
                name="allowed_operations"
                value={allowedOperations}
                onChange={(event) => setAllowedOperations(event.target.value)}
                placeholder="task.execute, artifact.submit"
              />
            </div>
            <div>
              <label htmlFor="console-mandate-models">Allowed models (comma separated)</label>
              <input
                id="console-mandate-models"
                name="allowed_models"
                value={allowedModels}
                onChange={(event) => setAllowedModels(event.target.value)}
                placeholder="auto"
              />
            </div>
          </div>

          {error !== null ? <CommandError error={error} /> : null}
          {issued !== null ? (
            <OkNote>
              Issued mandate <IdChip id={issued} label="mandate id" /> — it is now offered in the
              task mandate selector.
            </OkNote>
          ) : null}

          <div className="btn-row console-actions">
            <button type="submit" className="btn primary" disabled={submitting || spaces.length === 0}>
              {submitting ? "Issuing…" : "Issue mandate"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}


/* ------------------------------------------------------------------------- *
 * Review & acceptance — the human gate in the browser
 * ------------------------------------------------------------------------- */

interface ReviewVersion {
  versionId: string;
  taskTitle: string;
  model: string;
  verification: "passed" | "failed" | "inconclusive" | null;
}

function readReviewVersions(projection: SpaceViewProjection): ReviewVersion[] {
  const seen = new Set<string>();
  const list: ReviewVersion[] = [];
  for (const execution of projection.agent_activity.executions) {
    const versionId = execution.artifact_version_id;
    if (versionId === null || seen.has(versionId)) continue;
    seen.add(versionId);
    list.push({
      versionId,
      taskTitle: execution.task_title,
      model: execution.model ?? execution.requested_model,
      verification: execution.verification_result,
    });
  }
  return list;
}

function ReviewAcceptancePanel({
  goalId,
  session,
  projection,
  spaces,
  onChanged,
}: {
  goalId: string;
  session: StoredSession;
  projection: SpaceViewProjection;
  spaces: SpaceViewProjection["topology"]["source_spaces"];
  onChanged: () => Promise<void>;
}) {
  const versions = useMemo(() => readReviewVersions(projection), [projection]);
  const defaultDossierSpaceId = useMemo(() => {
    const named = spaces.find((space) => /dossier/i.test(space.name));
    return (named ?? spaces[0])?.id ?? "";
  }, [spaces]);
  const [dossierSpaceId, setDossierSpaceId] = useState(defaultDossierSpaceId);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, CommandFailure>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [decisions, setDecisions] = useState<
    Record<string, "accepted" | "revision_requested" | "rejected">
  >({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [dossierBusy, setDossierBusy] = useState(false);
  const [dossierError, setDossierError] = useState<CommandFailure | null>(null);
  const [dossierNote, setDossierNote] = useState<string | null>(null);
  const [assessments, setAssessments] = useState<
    Record<
      string,
      {
        summary: string;
        findings: Array<{
          criterion_title: string;
          verdict: string;
          rationale: string;
        }>;
      }
    >
  >({});

  async function act(
    key: string,
    action: () => Promise<{ ok: true; data: Record<string, unknown> | null } | CommandFailure>,
    describe: (data: Record<string, unknown> | null) => string,
  ): Promise<void> {
    setBusyKey(key);
    setErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setNotes((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    try {
      const result = await action();
      if (!result.ok) {
        setErrors((current) => ({ ...current, [key]: result }));
        return;
      }
      setNotes((current) => ({ ...current, [key]: describe(result.data) }));
      await onChanged();
    } finally {
      setBusyKey(null);
    }
  }

  function submitVersion(version: ReviewVersion): void {
    void act(
      version.versionId,
      () =>
        postCommand(`/api/v1/artifact-versions/${version.versionId}/submit`, {}, session),
      () => "Version submitted for review.",
    );
  }

  function verifyVersion(version: ReviewVersion): void {
    void act(
      version.versionId,
      () =>
        postCommand(`/api/v1/artifact-versions/${version.versionId}/verification-runs`, {}, session),
      (data) => {
        const result = data !== null && typeof data.result === "string" ? data.result : "recorded";
        const findings = data !== null && Array.isArray(data.findings) ? data.findings : [];
        const integrity = findings.find(
          (entry): entry is Record<string, unknown> =>
            typeof entry === "object" &&
            entry !== null &&
            (entry as Record<string, unknown>).code === "EVIDENCE_INTEGRITY",
        );
        if (!integrity) return `Verification ${result}.`;
        const pageText = Array.isArray(integrity.page_text) ? integrity.page_text : [];
        const freshness = Array.isArray(integrity.freshness) ? integrity.freshness : [];
        const mismatches = pageText.filter(
          (page) =>
            typeof page === "object" &&
            page !== null &&
            (page as Record<string, unknown>).status === "mismatch",
        ).length;
        const stale = freshness.filter(
          (row) =>
            typeof row === "object" &&
            row !== null &&
            (row as Record<string, unknown>).status === "stale",
        ).length;
        const undated = freshness.filter(
          (row) =>
            typeof row === "object" &&
            row !== null &&
            (row as Record<string, unknown>).status === "undated",
        ).length;
        return `Verification ${result}. Integrity: ${mismatches} page hash mismatch(es); freshness: ${stale} stale, ${undated} undated document(s).`;
      },
    );
  }

  async function assessSupport(version: ReviewVersion): Promise<void> {
    const key = `advisory:${version.versionId}`;
    setBusyKey(key);
    setErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    try {
      const result = await postCommand(
        `/api/v1/artifact-versions/${version.versionId}/support-assessments`,
        {},
        session,
      );
      if (!result.ok) {
        setErrors((current) => ({ ...current, [key]: result }));
        return;
      }
      const data = result.data ?? {};
      const assessment = (data.assessment ?? {}) as {
        summary?: unknown;
        findings?: unknown;
      };
      const findings = Array.isArray(assessment.findings)
        ? (assessment.findings as Array<Record<string, unknown>>).map((finding) => ({
            criterion_title: String(finding.criterion_title ?? ""),
            verdict: String(finding.verdict ?? "unclear"),
            rationale: String(finding.rationale ?? ""),
          }))
        : [];
      setAssessments((current) => ({
        ...current,
        [version.versionId]: {
          summary: String(assessment.summary ?? "unclear"),
          findings,
        },
      }));
    } finally {
      setBusyKey(null);
    }
  }

  function decideVersion(version: ReviewVersion): void {
    const decision = decisions[version.versionId] ?? "accepted";
    const reason = (reasons[version.versionId] ?? "").trim();
    if (reason === "") return;
    void act(
      version.versionId,
      () =>
        postCommand(
          `/api/v1/artifact-versions/${version.versionId}/acceptance`,
          { decision, reason },
          session,
        ),
      () => `Decision recorded: ${decision}.`,
    );
  }

  async function assembleDossier(): Promise<void> {
    setDossierBusy(true);
    setDossierError(null);
    setDossierNote(null);
    const selectedSpace = spaces.some((space) => space.id === dossierSpaceId)
      ? dossierSpaceId
      : defaultDossierSpaceId;
    try {
      const result = await postCommand(
        `/api/v1/goals/${goalId}/dossier`,
        selectedSpace === "" ? {} : { source_space_id: selectedSpace },
        session,
      );
      if (!result.ok) {
        setDossierError(result);
        return;
      }
      setDossierNote("Decision dossier assembled from accepted versions only.");
      await onChanged();
    } finally {
      setDossierBusy(false);
    }
  }

  return (
    <section className="panel console-panel console-span" aria-labelledby="console-review-title">
      <div className="panel-head">
        <div>
          <h2 id="console-review-title">Review &amp; acceptance</h2>
          <span className="ph-sub">
            <code>POST /api/v1/artifact-versions/&#123;id&#125;/submit</code> →{" "}
            <code>/verification-runs</code> → <code>/acceptance</code>
          </span>
        </div>
        <div className="ph-right">
          <span className="badge-mono">
            {versions.length} draft version{versions.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>
      <div className="panel-body">
        {versions.length === 0 ? (
          <div className="empty console-empty">
            <InfoIcon size={18} className="e-icon" />
            <h3>Nothing to review yet</h3>
            <p>
              Run the agent on a task that carries a mandate (Tasks &amp; transitions → Run agent).
              Each run leaves a draft artifact version here; you submit it, run deterministic
              verification, and record the acceptance decision. Agents can never accept their own
              work.
            </p>
          </div>
        ) : (
          <ul className="console-tasks">
            {versions.map((version) => {
              const key = version.versionId;
              const decision = decisions[key] ?? "accepted";
              const reason = reasons[key] ?? "";
              const failure = errors[key];
              const note = notes[key];
              return (
                <li key={key} className="console-task" data-version-id={key}>
                  <div className="ct-main">
                    <span className="ct-title">{version.taskTitle}</span>
                    <span className="ct-sub">
                      <StatusChip
                        tone={
                          version.verification === "passed"
                            ? "ok"
                            : version.verification === "failed"
                              ? "failed"
                              : version.verification === "inconclusive"
                                ? "waiting"
                                : "neutral"
                        }
                      >
                        {version.verification === null ? "not verified" : version.verification}
                      </StatusChip>
                      <span className="small muted">{version.model}</span>
                      <IdChip id={key} label="version id" />
                    </span>
                  </div>
                  <div className="ct-actions">
                    <button
                      type="button"
                      className="btn quiet small"
                      disabled={busyKey !== null}
                      onClick={() => submitVersion(version)}
                    >
                      Submit version
                    </button>
                    <button
                      type="button"
                      className="btn quiet small"
                      disabled={busyKey !== null}
                      onClick={() => verifyVersion(version)}
                    >
                      Run verification
                    </button>
                    <button
                      type="button"
                      className="btn quiet small"
                      disabled={busyKey !== null}
                      title="Advisory only: asks the model whether each quote supports its criterion. Never changes verification or acceptance."
                      onClick={() => void assessSupport(version)}
                    >
                      Assess support (advisory)
                    </button>
                  </div>
                  <div className="review-decide">
                    <select
                      aria-label={`Decision for version ${key}`}
                      value={decision}
                      onChange={(event) =>
                        setDecisions((current) => ({
                          ...current,
                          [key]: event.target.value as
                            | "accepted"
                            | "revision_requested"
                            | "rejected",
                        }))
                      }
                    >
                      <option value="accepted">accepted</option>
                      <option value="revision_requested">revision_requested</option>
                      <option value="rejected">rejected</option>
                    </select>
                    <input
                      aria-label={`Reason for version ${key}`}
                      placeholder="Reason (required, recorded on the decision)"
                      value={reason}
                      onChange={(event) =>
                        setReasons((current) => ({ ...current, [key]: event.target.value }))
                      }
                    />
                    <button
                      type="button"
                      className="btn quiet small"
                      disabled={busyKey !== null || reason.trim() === ""}
                      onClick={() => decideVersion(version)}
                    >
                      Record decision
                    </button>
                  </div>
                  {assessments[key] !== undefined ? (
                    <div className="review-dossier">
                      <span className="small muted">
                        Advisory support assessment: <strong>{assessments[key].summary}</strong>{" "}
                        (model-assisted; does not change the verification result and never sets
                        acceptance)
                      </span>
                      <ul className="small">
                        {assessments[key].findings.map((finding, index) => (
                          <li key={`${key}-adv-${index}`}>
                            <strong>{finding.verdict}</strong> · {finding.criterion_title}:{" "}
                            {finding.rationale}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {note !== undefined ? <OkNote>{note}</OkNote> : null}
                  {failure !== undefined ? <CommandError error={failure} /> : null}
                  {errors[`advisory:${key}`] !== undefined ? (
                    <CommandError error={errors[`advisory:${key}`]!} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        <div className="review-dossier">
          <label htmlFor="console-dossier-space" className="small muted">
            File the dossier in
          </label>
          <select
            id="console-dossier-space"
            value={spaces.some((space) => space.id === dossierSpaceId) ? dossierSpaceId : defaultDossierSpaceId}
            onChange={(event) => setDossierSpaceId(event.target.value)}
          >
            {spaces.length === 0 ? <option value="">no Source Spaces yet</option> : null}
            {spaces.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn secondary small"
            disabled={dossierBusy}
            onClick={() => {
              void assembleDossier();
            }}
          >
            {dossierBusy ? "Assembling…" : "Assemble decision dossier"}
          </button>
          <span className="small muted">
            accepted versions only · unresolved items are listed, never hidden
          </span>
        </div>
        {dossierNote !== null ? <OkNote>{dossierNote}</OkNote> : null}
        {dossierError !== null ? <CommandError error={dossierError} /> : null}
      </div>
      <div className="panel-note">
        Agents may propose findings; only a human principal can record an acceptance decision (the
        API answers 403 ACCEPTANCE_REVIEWER_NOT_HUMAN otherwise)
      </div>
    </section>
  );
}
