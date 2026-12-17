-- SpaceCoord — initial schema (migration 001)
-- Adapted from docs/implementation/db/001_initial_schema.sql (reference draft, 2026-12-17).
-- Reconciled against docs/implementation/02-domain-model-and-database.md and
-- docs/implementation/03-api-and-command-contract.md.
--
-- SECURITY DEFAULT: RLS is enabled on every table and NO browser/client policies are granted.
-- All protected access is expected to pass through authenticated server code that performs
-- explicit tenant, membership, mandate and state-transition checks. Never expose the
-- service-role key to the browser.
--
-- DELTAS FROM THE REFERENCE SCHEMA — every one is a MORE RESTRICTIVE interpretation.
--  1. Tenant consistency: child rows carry composite foreign keys
--     (goal_id, organization_id) -> goal_spaces(id, organization_id) and
--     (source_space_id, goal_id) -> source_spaces(id, goal_id) so a row cannot point at a
--     parent in another Goal Space or another organization.
--  2. Source Space parent: parent must be in the same goal (trigger, clearer error than the
--     FK) and the MVP permits one child level only (02 §6).
--  3. memberships / tasks / mandates: Source Space scope must match the goal; mandates and
--     tasks get unique (id, source_space_id) so executions can be tied to the same space.
--  4. tasks: assignee must hold an active membership in the Source Space or Goal Space
--     (02 §6, trigger); completed tasks require completed_at.
--  5. executions: task and mandate must belong to the execution's Source Space; finished
--     statuses require finished_at; token/duration counters must be non-negative.
--  6. coordination_requests: requester and target spaces must both belong to the stated goal
--     and must differ (cross-space request); state/timestamp consistency (acknowledged states
--     require acknowledged_at, resolved requires resolved_at).
--  7. coordination_responses: content must carry text or an artifact version; rows are
--     append-only (UPDATE/DELETE blocked by trigger, 02 §3 "immutable response records").
--  8. dependencies: required dependency graph must be acyclic and prerequisite tasks must be
--     in the same goal (trigger, 02 §6); waived dependencies require a reason and a resolver.
--  9. evidence: (document_id, page_number) must resolve to a real document_pages row
--     (02 §6); document_quote evidence requires a non-empty quote; the document must belong
--     to the same Goal Space and organization as the artifact version (trigger).
-- 10. verification_runs: completed_at >= started_at.
-- 11. acceptance_decisions: version must be submitted or under_review; a referenced
--     verification run must belong to the same artifact version; the reviewer must be a
--     human or system principal, never an agent (07 Phase 7 "Model cannot accept itself").
-- 12. artifact_versions: 'superseded' removed from the status enum — 02 §4 keeps an old
--     accepted version historically accepted and tracks the current contribution on
--     artifacts.current_version_number. Submitted versions require submitted_at.
-- 13. goal_spaces / tasks / source_spaces jsonb columns must be the documented JSON types.
-- 14. domain_events: source/target space must belong to the event's goal; organization and
--     goal remain ON DELETE RESTRICT (append-only history).
-- 15. documents: failed extraction requires extraction_error; idempotency_keys validates
--     response_status and request_hash length.
-- 16. Missing FK indexes added: coordination_requests(goal_id), dependencies(goal_id),
--     evidence(document_id, page_number), idempotency_keys(expires_at).
-- 17. The artifact_versions -> executions FK is added idempotently (DO block) so the
--     migration can be re-applied.
--
-- Deliberately unchanged: principals.auth_user_id is NOT a FK to auth.users, so the migration
-- applies to a plain PostgreSQL database as well as Supabase. Link it to auth.users in a
-- Supabase-specific migration if the project wants that referential guarantee.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tenant, identity, goal
-- ---------------------------------------------------------------------------

create table if not exists organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 160),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  created_at timestamptz not null default now()
);

create table if not exists principals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  principal_type text not null check (principal_type in ('human', 'agent', 'system')),
  display_name text not null check (length(trim(display_name)) between 1 and 160),
  auth_user_id uuid,
  external_ref text,
  status text not null default 'active' check (status in ('active', 'suspended', 'revoked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (principal_type = 'human' and auth_user_id is not null)
    or (principal_type <> 'human' and auth_user_id is null)
  )
);
create unique index if not exists principals_auth_user_unique
  on principals(auth_user_id) where auth_user_id is not null;
create index if not exists principals_org_idx on principals(organization_id, status);

create table if not exists goal_spaces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  owner_principal_id uuid not null references principals(id),
  title text not null check (length(trim(title)) between 1 and 200),
  objective text not null check (length(trim(objective)) between 1 and 10000),
  constraints_json jsonb not null default '[]'::jsonb
    check (jsonb_typeof(constraints_json) = 'array'),
  definition_of_done jsonb not null default '[]'::jsonb
    check (jsonb_typeof(definition_of_done) = 'array'),
  criteria_revision text not null default 'v1'
    check (length(trim(criteria_revision)) between 1 and 32),
  status text not null default 'draft'
    check (status in ('draft', 'active', 'paused', 'completed', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);
create index if not exists goal_spaces_org_idx on goal_spaces(organization_id, created_at desc);

create table if not exists source_spaces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  parent_space_id uuid references source_spaces(id) on delete restrict,
  name text not null check (length(trim(name)) between 1 and 160),
  purpose text not null check (length(trim(purpose)) between 1 and 4000),
  responsibility_statement text not null
    check (length(trim(responsibility_statement)) between 1 and 4000),
  context_policy jsonb not null
    default '{"read_goal_context": true, "read_other_drafts": false}'::jsonb
    check (jsonb_typeof(context_policy) = 'object'),
  lifecycle_status text not null default 'draft'
    check (lifecycle_status in ('draft', 'active', 'paused', 'archived')),
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, goal_id),
  constraint source_spaces_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  check (parent_space_id is null or parent_space_id <> id)
);
create index if not exists source_spaces_goal_idx on source_spaces(goal_id, lifecycle_status);
create index if not exists source_spaces_parent_idx on source_spaces(parent_space_id);

-- ---------------------------------------------------------------------------
-- Membership and mandate
-- ---------------------------------------------------------------------------

create table if not exists memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  source_space_id uuid,
  principal_id uuid not null references principals(id) on delete cascade,
  role text not null
    check (role in ('owner', 'space_lead', 'contributor', 'reviewer', 'observer')),
  status text not null default 'active' check (status in ('active', 'revoked')),
  granted_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint memberships_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint memberships_space_goal_fk
    foreign key (source_space_id, goal_id)
    references source_spaces(id, goal_id) on delete cascade,
  check (status <> 'revoked' or revoked_at is not null)
);
create unique index if not exists memberships_goal_scope_unique
  on memberships(goal_id, principal_id) where source_space_id is null and status = 'active';
create unique index if not exists memberships_space_scope_unique
  on memberships(source_space_id, principal_id) where source_space_id is not null and status = 'active';
create index if not exists memberships_principal_idx on memberships(principal_id, status);
create index if not exists memberships_goal_idx on memberships(goal_id, status);

create table if not exists mandates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  source_space_id uuid not null,
  subject_principal_id uuid not null references principals(id),
  issued_by_principal_id uuid not null references principals(id),
  scope_json jsonb not null default '{}'::jsonb check (jsonb_typeof(scope_json) = 'object'),
  allowed_operations text[] not null default '{}',
  denied_operations text[] not null default '{}',
  allowed_models text[] not null default '{}',
  allowed_tools text[] not null default '{}',
  resource_limits jsonb not null default '{}'::jsonb
    check (jsonb_typeof(resource_limits) = 'object'),
  approval_gates jsonb not null default '[]'::jsonb
    check (jsonb_typeof(approval_gates) = 'array'),
  status text not null default 'active' check (status in ('active', 'revoked', 'expired')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  unique (id, source_space_id),
  constraint mandates_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint mandates_space_goal_fk
    foreign key (source_space_id, goal_id)
    references source_spaces(id, goal_id) on delete cascade,
  check (expires_at is null or expires_at > issued_at),
  check (status <> 'revoked' or revoked_at is not null)
);
create index if not exists mandates_subject_idx on mandates(subject_principal_id, status, expires_at);
create index if not exists mandates_space_idx on mandates(source_space_id, status);
create index if not exists mandates_goal_idx on mandates(goal_id, status);

-- ---------------------------------------------------------------------------
-- Tasks, artifacts
-- ---------------------------------------------------------------------------

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  source_space_id uuid not null,
  title text not null check (length(trim(title)) between 1 and 200),
  description text not null default '',
  assignee_principal_id uuid references principals(id),
  mandate_id uuid references mandates(id),
  acceptance_criteria jsonb not null default '[]'::jsonb
    check (jsonb_typeof(acceptance_criteria) = 'array'),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'in_progress', 'blocked', 'submitted', 'completed', 'canceled')),
  due_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, source_space_id),
  unique (id, goal_id),
  constraint tasks_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint tasks_space_goal_fk
    foreign key (source_space_id, goal_id)
    references source_spaces(id, goal_id) on delete cascade,
  check (status <> 'completed' or completed_at is not null),
  check (completed_at is null or started_at is null or completed_at >= started_at)
);
create index if not exists tasks_space_status_idx on tasks(source_space_id, status, created_at desc);
create index if not exists tasks_goal_idx on tasks(goal_id, status);
create index if not exists tasks_assignee_idx on tasks(assignee_principal_id, status);

create table if not exists artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  source_space_id uuid not null,
  task_id uuid references tasks(id),
  name text not null check (length(trim(name)) between 1 and 200),
  artifact_type text not null check (length(trim(artifact_type)) between 1 and 80),
  current_version_number integer not null default 0 check (current_version_number >= 0),
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint artifacts_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint artifacts_space_goal_fk
    foreign key (source_space_id, goal_id)
    references source_spaces(id, goal_id) on delete cascade
);
create index if not exists artifacts_space_idx on artifacts(source_space_id, created_at desc);
create index if not exists artifacts_task_idx on artifacts(task_id);

create table if not exists artifact_versions (
  id uuid primary key default gen_random_uuid(),
  artifact_id uuid not null references artifacts(id) on delete cascade,
  version_number integer not null check (version_number > 0),
  content_type text not null,
  storage_key text not null,
  content_sha256 text not null check (content_sha256 ~ '^[a-f0-9]{64}$'),
  created_by_principal_id uuid not null references principals(id),
  execution_id uuid,
  status text not null default 'draft'
    check (status in ('draft', 'submitted', 'under_review', 'revision_requested', 'accepted', 'rejected')),
  source_refs jsonb not null default '[]'::jsonb check (jsonb_typeof(source_refs) = 'array'),
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  unique (artifact_id, version_number),
  unique (id, artifact_id),
  check (status = 'draft' or submitted_at is not null)
);
create index if not exists artifact_versions_status_idx on artifact_versions(status, created_at desc);

-- ---------------------------------------------------------------------------
-- Documents
-- ---------------------------------------------------------------------------

create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  source_space_id uuid,
  original_filename text not null check (length(trim(original_filename)) between 1 and 400),
  content_type text not null,
  byte_size bigint not null check (byte_size > 0),
  storage_key text not null unique,
  content_sha256 text not null check (content_sha256 ~ '^[a-f0-9]{64}$'),
  extraction_status text not null default 'pending'
    check (extraction_status in ('pending', 'processing', 'completed', 'failed', 'unsupported')),
  extraction_error text,
  uploaded_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  constraint documents_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint documents_space_goal_fk
    foreign key (source_space_id, goal_id)
    references source_spaces(id, goal_id) on delete set null,
  check (extraction_status <> 'failed' or extraction_error is not null)
);
create index if not exists documents_goal_idx on documents(goal_id, created_at desc);
create index if not exists documents_space_idx on documents(source_space_id);

create table if not exists document_pages (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  page_number integer not null check (page_number > 0),
  extracted_text text not null,
  created_at timestamptz not null default now(),
  unique (document_id, page_number)
);

-- ---------------------------------------------------------------------------
-- Executions
-- ---------------------------------------------------------------------------

create table if not exists executions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  source_space_id uuid not null,
  task_id uuid not null,
  principal_id uuid not null references principals(id),
  mandate_id uuid not null,
  provider text not null,
  model text not null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'canceled', 'timed_out')),
  trace_id uuid not null,
  provider_request_id text,
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  error_code text,
  error_message_safe text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  constraint executions_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint executions_space_goal_fk
    foreign key (source_space_id, goal_id)
    references source_spaces(id, goal_id) on delete cascade,
  constraint executions_task_space_fk
    foreign key (task_id, source_space_id)
    references tasks(id, source_space_id) on delete cascade,
  constraint executions_mandate_space_fk
    foreign key (mandate_id, source_space_id)
    references mandates(id, source_space_id),
  check (status not in ('completed', 'failed', 'timed_out') or finished_at is not null),
  check (started_at is null or finished_at is null or finished_at >= started_at)
);
create index if not exists executions_task_idx on executions(task_id, created_at desc);
create index if not exists executions_goal_idx on executions(goal_id, created_at desc);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'artifact_versions_execution_fk'
  ) then
    alter table artifact_versions
      add constraint artifact_versions_execution_fk
      foreign key (execution_id) references executions(id) on delete set null;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Coordination
-- ---------------------------------------------------------------------------

create table if not exists coordination_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  requester_space_id uuid not null,
  target_space_id uuid not null,
  requester_principal_id uuid not null references principals(id),
  recipient_principal_id uuid references principals(id),
  request_type text not null
    check (request_type in ('clarification', 'input_required', 'artifact_request', 'review_request', 'handoff', 'dependency_resolution', 'escalation')),
  title text not null check (length(trim(title)) between 1 and 200),
  description text not null default '',
  required_output jsonb not null default '{}'::jsonb
    check (jsonb_typeof(required_output) = 'object'),
  linked_objects jsonb not null default '{}'::jsonb
    check (jsonb_typeof(linked_objects) = 'object'),
  state text not null default 'open'
    check (state in ('open', 'acknowledged', 'in_progress', 'resolved', 'declined', 'disputed', 'canceled', 'expired')),
  trace_id uuid not null,
  due_at timestamptz,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint coordination_requests_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint coordination_requests_requester_space_fk
    foreign key (requester_space_id, goal_id)
    references source_spaces(id, goal_id) on delete cascade,
  constraint coordination_requests_target_space_fk
    foreign key (target_space_id, goal_id)
    references source_spaces(id, goal_id) on delete cascade,
  check (requester_space_id <> target_space_id),
  check (state not in ('acknowledged', 'in_progress', 'resolved', 'disputed') or acknowledged_at is not null),
  check (state <> 'resolved' or resolved_at is not null)
);
create index if not exists coordination_target_state_idx
  on coordination_requests(target_space_id, state, created_at desc);
create index if not exists coordination_requester_idx
  on coordination_requests(requester_space_id, state, created_at desc);
create index if not exists coordination_trace_idx on coordination_requests(trace_id);
create index if not exists coordination_goal_idx on coordination_requests(goal_id, created_at desc);

create table if not exists coordination_responses (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references coordination_requests(id) on delete cascade,
  responder_principal_id uuid not null references principals(id),
  response_text text not null default '',
  artifact_version_id uuid references artifact_versions(id),
  created_at timestamptz not null default now(),
  check (length(trim(response_text)) > 0 or artifact_version_id is not null)
);
create index if not exists coordination_responses_request_idx on coordination_responses(request_id, created_at);

create table if not exists dependencies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null,
  dependent_task_id uuid not null,
  prerequisite_type text not null
    check (prerequisite_type in ('task', 'artifact_version', 'coordination_request', 'acceptance_decision')),
  prerequisite_id uuid not null,
  dependency_kind text not null default 'required'
    check (dependency_kind in ('required', 'informational')),
  state text not null default 'pending' check (state in ('pending', 'satisfied', 'waived', 'failed')),
  created_by_principal_id uuid not null references principals(id),
  resolution_reason text,
  resolved_by_principal_id uuid references principals(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint dependencies_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete cascade,
  constraint dependencies_task_goal_fk
    foreign key (dependent_task_id, goal_id)
    references tasks(id, goal_id) on delete cascade,
  check (prerequisite_type <> 'task' or prerequisite_id <> dependent_task_id),
  check (
    state <> 'waived'
    or (resolution_reason is not null and length(trim(resolution_reason)) > 0 and resolved_by_principal_id is not null)
  )
);
create index if not exists dependencies_dependent_idx on dependencies(dependent_task_id, state);
create index if not exists dependencies_prerequisite_idx on dependencies(prerequisite_type, prerequisite_id);
create index if not exists dependencies_goal_idx on dependencies(goal_id, state);

-- ---------------------------------------------------------------------------
-- Evidence, verification, acceptance
-- ---------------------------------------------------------------------------

create table if not exists evidence (
  id uuid primary key default gen_random_uuid(),
  artifact_version_id uuid not null references artifact_versions(id) on delete cascade,
  criterion_id text not null check (length(trim(criterion_id)) between 1 and 100),
  evidence_type text not null
    check (evidence_type in ('document_quote', 'test_result', 'human_attestation', 'api_record', 'other')),
  document_id uuid references documents(id),
  page_number integer,
  quote_text text,
  locator text,
  check_reference jsonb,
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  check ((document_id is null and page_number is null) or (document_id is not null and page_number is not null and page_number > 0)),
  check (
    evidence_type <> 'document_quote'
    or (document_id is not null and page_number is not null and quote_text is not null and length(trim(quote_text)) > 0)
  ),
  constraint evidence_document_page_fk
    foreign key (document_id, page_number)
    references document_pages(document_id, page_number) on delete restrict
);
create index if not exists evidence_artifact_idx on evidence(artifact_version_id, criterion_id);
create index if not exists evidence_document_idx on evidence(document_id, page_number);

create table if not exists verification_runs (
  id uuid primary key default gen_random_uuid(),
  artifact_version_id uuid not null references artifact_versions(id) on delete cascade,
  check_set_id text not null,
  check_set_revision text not null,
  result text not null check (result in ('passed', 'failed', 'inconclusive', 'error')),
  findings jsonb not null default '[]'::jsonb check (jsonb_typeof(findings) = 'array'),
  started_at timestamptz not null,
  completed_at timestamptz not null,
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  check (completed_at >= started_at)
);
create index if not exists verification_artifact_idx on verification_runs(artifact_version_id, created_at desc);

create table if not exists acceptance_decisions (
  id uuid primary key default gen_random_uuid(),
  artifact_version_id uuid not null references artifact_versions(id) on delete cascade,
  decision text not null check (decision in ('accepted', 'revision_requested', 'rejected')),
  reviewer_principal_id uuid not null references principals(id),
  criteria_revision text not null,
  reason text not null check (length(trim(reason)) between 1 and 4000),
  verification_run_id uuid references verification_runs(id),
  created_at timestamptz not null default now()
);
create index if not exists acceptance_artifact_idx on acceptance_decisions(artifact_version_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Event ledger and outbox
-- ---------------------------------------------------------------------------

create table if not exists domain_events (
  event_seq bigint generated always as identity unique,
  event_id uuid primary key default gen_random_uuid(),
  schema_version text not null default '1.0',
  organization_id uuid not null references organizations(id) on delete restrict,
  goal_id uuid not null,
  source_space_id uuid,
  target_space_id uuid,
  actor_principal_id uuid references principals(id),
  actor_type text not null check (actor_type in ('human', 'agent', 'system')),
  event_type text not null,
  aggregate_type text not null,
  aggregate_id uuid not null,
  trace_id uuid not null,
  correlation_id uuid,
  causation_id uuid,
  idempotency_key text,
  visibility text not null default 'goal_participants'
    check (visibility in ('goal_participants', 'involved_spaces', 'private')),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  constraint domain_events_goal_org_fk
    foreign key (goal_id, organization_id)
    references goal_spaces(id, organization_id) on delete restrict,
  constraint domain_events_source_space_fk
    foreign key (source_space_id, goal_id)
    references source_spaces(id, goal_id) on delete restrict,
  constraint domain_events_target_space_fk
    foreign key (target_space_id, goal_id)
    references source_spaces(id, goal_id) on delete restrict
);
create index if not exists domain_events_goal_cursor_idx on domain_events(goal_id, event_seq);
create index if not exists domain_events_trace_idx on domain_events(trace_id, event_seq);
create index if not exists domain_events_aggregate_idx on domain_events(aggregate_type, aggregate_id, event_seq);

create table if not exists event_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique references domain_events(event_id) on delete cascade,
  destination text not null,
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  published_at timestamptz,
  last_error_safe text,
  created_at timestamptz not null default now()
);
create index if not exists event_outbox_pending_idx
  on event_outbox(next_attempt_at) where published_at is null;

create table if not exists idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  principal_id uuid not null references principals(id) on delete cascade,
  operation text not null,
  idempotency_key text not null check (length(idempotency_key) between 8 and 128),
  request_hash text not null check (length(request_hash) between 16 and 128),
  response_status integer check (response_status is null or response_status between 100 and 599),
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  unique (principal_id, operation, idempotency_key)
);
create index if not exists idempotency_keys_expiry_idx on idempotency_keys(expires_at);

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------

-- Protect the append-only event ledger and immutable response records.
create or replace function reject_immutable_row_mutation()
returns trigger language plpgsql as $$
begin
  raise exception 'IMMUTABLE_RECORD: updates and deletes are not permitted';
end;
$$;

drop trigger if exists domain_events_immutable on domain_events;
create trigger domain_events_immutable
before update or delete on domain_events
for each row execute function reject_immutable_row_mutation();

drop trigger if exists coordination_responses_immutable on coordination_responses;
create trigger coordination_responses_immutable
before update or delete on coordination_responses
for each row execute function reject_immutable_row_mutation();

-- The application must still prevent edits to a submitted version. This database
-- trigger blocks content/provenance changes after submission while allowing the
-- workflow status column to advance.
create or replace function protect_submitted_artifact_version()
returns trigger language plpgsql as $$
begin
  if old.status <> 'draft' and new.status = 'draft' then
    raise exception 'INVALID_ARTIFACT_TRANSITION: submitted versions cannot return to draft';
  end if;
  if (old.status <> 'draft' or new.status <> 'draft') and (
    new.artifact_id is distinct from old.artifact_id or
    new.version_number is distinct from old.version_number or
    new.content_type is distinct from old.content_type or
    new.storage_key is distinct from old.storage_key or
    new.content_sha256 is distinct from old.content_sha256 or
    new.created_by_principal_id is distinct from old.created_by_principal_id or
    new.execution_id is distinct from old.execution_id or
    new.source_refs is distinct from old.source_refs or
    new.created_at is distinct from old.created_at
  ) then
    raise exception 'IMMUTABLE_ARTIFACT_VERSION: submitted content/provenance cannot change';
  end if;
  return new;
end;
$$;

drop trigger if exists artifact_version_content_immutable on artifact_versions;
create trigger artifact_version_content_immutable
before update on artifact_versions
for each row execute function protect_submitted_artifact_version();

create or replace function protect_submitted_artifact_version_delete()
returns trigger language plpgsql as $$
begin
  if old.status <> 'draft' then
    raise exception 'IMMUTABLE_ARTIFACT_VERSION: submitted versions cannot be deleted';
  end if;
  return old;
end;
$$;

drop trigger if exists artifact_version_delete_immutable on artifact_versions;
create trigger artifact_version_delete_immutable
before delete on artifact_versions
for each row execute function protect_submitted_artifact_version_delete();

-- Source Space parent must belong to the same Goal Space and organization; the MVP
-- supports one child level only (02 §6).
create or replace function enforce_source_space_parent()
returns trigger language plpgsql as $$
declare
  v_parent record;
begin
  if new.parent_space_id is null then
    return new;
  end if;
  if new.parent_space_id = new.id then
    raise exception 'SPACE_PARENT_SELF: a Source Space cannot be its own parent';
  end if;
  select id, goal_id, organization_id, parent_space_id
    into v_parent
    from source_spaces
   where id = new.parent_space_id;
  if not found then
    raise exception 'SPACE_PARENT_NOT_FOUND: parent Source Space does not exist';
  end if;
  if v_parent.goal_id <> new.goal_id or v_parent.organization_id <> new.organization_id then
    raise exception 'SPACE_PARENT_SCOPE: parent Source Space must belong to the same Goal Space';
  end if;
  if v_parent.parent_space_id is not null then
    raise exception 'SPACE_PARENT_DEPTH: MVP supports one child Source Space level only';
  end if;
  return new;
end;
$$;

drop trigger if exists source_space_parent_guard on source_spaces;
create trigger source_space_parent_guard
before insert or update of parent_space_id, goal_id, organization_id on source_spaces
for each row execute function enforce_source_space_parent();

-- A task assignee must hold an active membership in the relevant Source Space or Goal Space
-- (02 §6). Seeding order: memberships first, then tasks.
create or replace function enforce_task_assignee_membership()
returns trigger language plpgsql as $$
begin
  if new.assignee_principal_id is null then
    return new;
  end if;
  if not exists (
    select 1
      from memberships m
     where m.principal_id = new.assignee_principal_id
       and m.status = 'active'
       and m.goal_id = new.goal_id
       and (m.source_space_id is null or m.source_space_id = new.source_space_id)
  ) then
    raise exception 'TASK_ASSIGNEE_NOT_MEMBER: assignee must hold an active membership in the Source Space or Goal Space';
  end if;
  return new;
end;
$$;

drop trigger if exists task_assignee_membership_guard on tasks;
create trigger task_assignee_membership_guard
before insert or update of assignee_principal_id, source_space_id, goal_id on tasks
for each row execute function enforce_task_assignee_membership();

-- Required dependency graph must be acyclic; task prerequisites must be in the same goal.
create or replace function enforce_dependency_integrity()
returns trigger language plpgsql as $$
declare
  v_prereq_goal uuid;
  v_cycle boolean;
begin
  if new.prerequisite_type = 'task' then
    select goal_id into v_prereq_goal from tasks where id = new.prerequisite_id;
    if v_prereq_goal is null then
      raise exception 'DEPENDENCY_PREREQUISITE_NOT_FOUND: prerequisite task does not exist';
    end if;
    if v_prereq_goal <> new.goal_id then
      raise exception 'DEPENDENCY_SCOPE: prerequisite task must belong to the same Goal Space';
    end if;
  end if;

  if new.prerequisite_type <> 'task' or new.dependency_kind <> 'required' or new.state = 'waived' then
    return new;
  end if;

  -- Adding "dependent depends on prerequisite" closes a cycle when the prerequisite already
  -- depends (transitively) on the dependent task.
  with recursive reach(task_id) as (
    select new.prerequisite_id
    union
    select d.prerequisite_id
      from dependencies d
      join reach r on d.dependent_task_id = r.task_id
     where d.prerequisite_type = 'task'
       and d.dependency_kind = 'required'
       and d.state <> 'waived'
  )
  select exists (select 1 from reach where task_id = new.dependent_task_id) into v_cycle;

  if v_cycle then
    raise exception 'DEPENDENCY_CYCLE: required dependency would create a cycle';
  end if;
  return new;
end;
$$;

drop trigger if exists dependency_integrity_guard on dependencies;
create trigger dependency_integrity_guard
before insert or update of dependent_task_id, prerequisite_type, prerequisite_id, dependency_kind, state, goal_id on dependencies
for each row execute function enforce_dependency_integrity();

-- Evidence must cite a document that belongs to the same Goal Space and organization as the
-- artifact version it supports (02 §7 checker rule 1).
create or replace function validate_evidence_scope()
returns trigger language plpgsql as $$
declare
  v_goal uuid;
  v_org uuid;
  v_doc_goal uuid;
  v_doc_org uuid;
begin
  select a.goal_id, a.organization_id
    into v_goal, v_org
    from artifact_versions av
    join artifacts a on a.id = av.artifact_id
   where av.id = new.artifact_version_id;
  if v_goal is null then
    raise exception 'EVIDENCE_SCOPE: artifact version not found';
  end if;

  if new.document_id is not null then
    select d.goal_id, d.organization_id
      into v_doc_goal, v_doc_org
      from documents d
     where d.id = new.document_id;
    if v_doc_goal is null then
      raise exception 'EVIDENCE_SCOPE: document not found';
    end if;
    if v_doc_goal <> v_goal or v_doc_org <> v_org then
      raise exception 'EVIDENCE_SCOPE: evidence document must belong to the same Goal Space as the artifact version';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists evidence_scope_guard on evidence;
create trigger evidence_scope_guard
before insert or update of artifact_version_id, document_id, page_number on evidence
for each row execute function validate_evidence_scope();

-- Acceptance is human/policy-owned: the version must be in review, the verification run must
-- belong to that exact version, and the reviewer must not be an agent principal.
create or replace function validate_acceptance_decision()
returns trigger language plpgsql as $$
declare
  v_status text;
  v_run_version uuid;
  v_reviewer_type text;
begin
  select av.status
    into v_status
    from artifact_versions av
   where av.id = new.artifact_version_id;
  if v_status is null then
    raise exception 'ACCEPTANCE_SCOPE: artifact version not found';
  end if;
  if v_status not in ('submitted', 'under_review') then
    raise exception 'ACCEPTANCE_INVALID_STATE: artifact version must be submitted or under_review (current: %)', v_status;
  end if;

  if new.verification_run_id is not null then
    select artifact_version_id into v_run_version
      from verification_runs
     where id = new.verification_run_id;
    if v_run_version is null or v_run_version <> new.artifact_version_id then
      raise exception 'ACCEPTANCE_VERIFICATION_MISMATCH: verification run must belong to the same artifact version';
    end if;
  end if;

  select principal_type into v_reviewer_type
    from principals
   where id = new.reviewer_principal_id;
  if v_reviewer_type is null or v_reviewer_type = 'agent' then
    raise exception 'ACCEPTANCE_REVIEWER_NOT_HUMAN: acceptance must be recorded by a human or system policy principal, not an agent';
  end if;
  return new;
end;
$$;

drop trigger if exists acceptance_decision_guard on acceptance_decisions;
create trigger acceptance_decision_guard
before insert on acceptance_decisions
for each row execute function validate_acceptance_decision();

-- ---------------------------------------------------------------------------
-- Row level security: enabled everywhere, no client policies granted.
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'organizations', 'principals', 'goal_spaces', 'source_spaces', 'memberships',
    'mandates', 'tasks', 'artifacts', 'artifact_versions', 'documents',
    'document_pages', 'executions', 'coordination_requests', 'coordination_responses',
    'dependencies', 'evidence', 'verification_runs', 'acceptance_decisions',
    'domain_events', 'event_outbox', 'idempotency_keys'
  ] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

commit;
