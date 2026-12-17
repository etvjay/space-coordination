-- Space Coordination and Assurance: PostgreSQL reference schema
-- Prepared 2026-12-17. Review and adapt to the selected repository before applying.
-- SECURITY DEFAULT: RLS is enabled and no browser/client policies are granted here.
-- All protected access is expected to pass through authenticated server code that
-- performs explicit tenant, membership, mandate and state-transition checks.

begin;

create extension if not exists pgcrypto;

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
  constraints_json jsonb not null default '[]'::jsonb,
  definition_of_done jsonb not null default '[]'::jsonb,
  criteria_revision text not null default 'v1',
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
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  parent_space_id uuid references source_spaces(id),
  name text not null check (length(trim(name)) between 1 and 160),
  purpose text not null check (length(trim(purpose)) between 1 and 4000),
  responsibility_statement text not null check (length(trim(responsibility_statement)) between 1 and 4000),
  context_policy jsonb not null default '{"read_goal_context": true, "read_other_drafts": false}'::jsonb,
  lifecycle_status text not null default 'draft'
    check (lifecycle_status in ('draft', 'active', 'paused', 'archived')),
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, goal_id),
  check (parent_space_id is null or parent_space_id <> id)
);
create index if not exists source_spaces_goal_idx on source_spaces(goal_id, lifecycle_status);
create index if not exists source_spaces_parent_idx on source_spaces(parent_space_id);

create table if not exists memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  source_space_id uuid references source_spaces(id) on delete cascade,
  principal_id uuid not null references principals(id) on delete cascade,
  role text not null check (role in ('owner', 'space_lead', 'contributor', 'reviewer', 'observer')),
  status text not null default 'active' check (status in ('active', 'revoked')),
  granted_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index if not exists memberships_goal_scope_unique
  on memberships(goal_id, principal_id) where source_space_id is null and status = 'active';
create unique index if not exists memberships_space_scope_unique
  on memberships(source_space_id, principal_id) where source_space_id is not null and status = 'active';
create index if not exists memberships_principal_idx on memberships(principal_id, status);

create table if not exists mandates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  source_space_id uuid not null references source_spaces(id) on delete cascade,
  subject_principal_id uuid not null references principals(id),
  issued_by_principal_id uuid not null references principals(id),
  scope_json jsonb not null default '{}'::jsonb,
  allowed_operations text[] not null default '{}',
  denied_operations text[] not null default '{}',
  allowed_models text[] not null default '{}',
  allowed_tools text[] not null default '{}',
  resource_limits jsonb not null default '{}'::jsonb,
  approval_gates jsonb not null default '[]'::jsonb,
  status text not null default 'active' check (status in ('active', 'revoked', 'expired')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  check (expires_at is null or expires_at > issued_at)
);
create index if not exists mandates_subject_idx on mandates(subject_principal_id, status, expires_at);
create index if not exists mandates_space_idx on mandates(source_space_id, status);

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  source_space_id uuid not null references source_spaces(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 200),
  description text not null default '',
  assignee_principal_id uuid references principals(id),
  mandate_id uuid references mandates(id),
  acceptance_criteria jsonb not null default '[]'::jsonb,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'in_progress', 'blocked', 'submitted', 'completed', 'canceled')),
  due_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tasks_space_status_idx on tasks(source_space_id, status, created_at desc);
create index if not exists tasks_goal_idx on tasks(goal_id, status);
create index if not exists tasks_assignee_idx on tasks(assignee_principal_id, status);

create table if not exists artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  source_space_id uuid not null references source_spaces(id) on delete cascade,
  task_id uuid references tasks(id),
  name text not null check (length(trim(name)) between 1 and 200),
  artifact_type text not null,
  current_version_number integer not null default 0 check (current_version_number >= 0),
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists artifacts_space_idx on artifacts(source_space_id, created_at desc);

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
    check (status in ('draft', 'submitted', 'under_review', 'revision_requested', 'accepted', 'rejected', 'superseded')),
  source_refs jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  unique (artifact_id, version_number),
  unique (id, artifact_id)
);
create index if not exists artifact_versions_status_idx on artifact_versions(status, created_at desc);

create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  source_space_id uuid references source_spaces(id) on delete set null,
  original_filename text not null,
  content_type text not null,
  byte_size bigint not null check (byte_size > 0),
  storage_key text not null unique,
  content_sha256 text not null check (content_sha256 ~ '^[a-f0-9]{64}$'),
  extraction_status text not null default 'pending'
    check (extraction_status in ('pending', 'processing', 'completed', 'failed', 'unsupported')),
  extraction_error text,
  uploaded_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now()
);
create index if not exists documents_goal_idx on documents(goal_id, created_at desc);

create table if not exists document_pages (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  page_number integer not null check (page_number > 0),
  extracted_text text not null,
  created_at timestamptz not null default now(),
  unique (document_id, page_number)
);

create table if not exists executions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  source_space_id uuid not null references source_spaces(id) on delete cascade,
  task_id uuid not null references tasks(id) on delete cascade,
  principal_id uuid not null references principals(id),
  mandate_id uuid not null references mandates(id),
  provider text not null,
  model text not null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'canceled', 'timed_out')),
  trace_id uuid not null,
  provider_request_id text,
  input_tokens integer,
  output_tokens integer,
  duration_ms integer,
  error_code text,
  error_message_safe text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists executions_task_idx on executions(task_id, created_at desc);
create index if not exists executions_goal_idx on executions(goal_id, created_at desc);

alter table artifact_versions
  add constraint artifact_versions_execution_fk
  foreign key (execution_id) references executions(id) on delete set null;

create table if not exists coordination_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  requester_space_id uuid not null references source_spaces(id) on delete cascade,
  target_space_id uuid not null references source_spaces(id) on delete cascade,
  requester_principal_id uuid not null references principals(id),
  recipient_principal_id uuid references principals(id),
  request_type text not null check (request_type in ('clarification', 'input_required', 'artifact_request', 'review_request', 'handoff', 'dependency_resolution', 'escalation')),
  title text not null check (length(trim(title)) between 1 and 200),
  description text not null default '',
  required_output jsonb not null default '{}'::jsonb,
  linked_objects jsonb not null default '{}'::jsonb,
  state text not null default 'open'
    check (state in ('open', 'acknowledged', 'in_progress', 'resolved', 'declined', 'disputed', 'canceled', 'expired')),
  trace_id uuid not null,
  due_at timestamptz,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists coordination_target_state_idx
  on coordination_requests(target_space_id, state, created_at desc);
create index if not exists coordination_requester_idx
  on coordination_requests(requester_space_id, state, created_at desc);
create index if not exists coordination_trace_idx on coordination_requests(trace_id);

create table if not exists coordination_responses (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references coordination_requests(id) on delete cascade,
  responder_principal_id uuid not null references principals(id),
  response_text text not null default '',
  artifact_version_id uuid references artifact_versions(id),
  created_at timestamptz not null default now()
);
create index if not exists coordination_responses_request_idx on coordination_responses(request_id, created_at);

create table if not exists dependencies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  goal_id uuid not null references goal_spaces(id) on delete cascade,
  dependent_task_id uuid not null references tasks(id) on delete cascade,
  prerequisite_type text not null check (prerequisite_type in ('task', 'artifact_version', 'coordination_request', 'acceptance_decision')),
  prerequisite_id uuid not null,
  dependency_kind text not null default 'required' check (dependency_kind in ('required', 'informational')),
  state text not null default 'pending' check (state in ('pending', 'satisfied', 'waived', 'failed')),
  created_by_principal_id uuid not null references principals(id),
  resolution_reason text,
  resolved_by_principal_id uuid references principals(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists dependencies_dependent_idx on dependencies(dependent_task_id, state);
create index if not exists dependencies_prerequisite_idx on dependencies(prerequisite_type, prerequisite_id);

create table if not exists evidence (
  id uuid primary key default gen_random_uuid(),
  artifact_version_id uuid not null references artifact_versions(id) on delete cascade,
  criterion_id text not null,
  evidence_type text not null check (evidence_type in ('document_quote', 'test_result', 'human_attestation', 'api_record', 'other')),
  document_id uuid references documents(id),
  page_number integer,
  quote_text text,
  locator text,
  check_reference jsonb,
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now(),
  check ((document_id is null and page_number is null) or (document_id is not null and page_number is not null and page_number > 0))
);
create index if not exists evidence_artifact_idx on evidence(artifact_version_id, criterion_id);

create table if not exists verification_runs (
  id uuid primary key default gen_random_uuid(),
  artifact_version_id uuid not null references artifact_versions(id) on delete cascade,
  check_set_id text not null,
  check_set_revision text not null,
  result text not null check (result in ('passed', 'failed', 'inconclusive', 'error')),
  findings jsonb not null default '[]'::jsonb,
  started_at timestamptz not null,
  completed_at timestamptz not null,
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now()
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

create table if not exists domain_events (
  event_seq bigint generated always as identity unique,
  event_id uuid primary key default gen_random_uuid(),
  schema_version text not null default '1.0',
  organization_id uuid not null references organizations(id) on delete restrict,
  goal_id uuid not null references goal_spaces(id) on delete restrict,
  source_space_id uuid references source_spaces(id),
  target_space_id uuid references source_spaces(id),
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
  data jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now()
);
create index if not exists domain_events_goal_cursor_idx on domain_events(goal_id, event_seq);
create index if not exists domain_events_trace_idx on domain_events(trace_id, event_seq);
create index if not exists domain_events_aggregate_idx on domain_events(aggregate_type, aggregate_id, event_seq);

create table if not exists event_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique references domain_events(event_id) on delete cascade,
  destination text not null,
  attempts integer not null default 0,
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
  idempotency_key text not null,
  request_hash text not null,
  response_status integer,
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  unique (principal_id, operation, idempotency_key)
);

-- Protect the append-only event ledger and submitted artifact version history.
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

-- The application must still prevent edits to a submitted version. This database
-- trigger blocks content/provenance changes after submission while allowing the
-- workflow status column to advance. For stricter control, move status changes to
-- a separate artifact_version_transitions table or use a controlled DB function.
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

-- RLS is enabled on every application table. No direct client policies are added.
-- Add narrowly scoped policies only if the implementation chooses browser-side DB access.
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
