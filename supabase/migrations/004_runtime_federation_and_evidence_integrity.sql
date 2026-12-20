-- 004_runtime_federation_and_evidence_integrity.sql
-- Closes three honest limits:
--   1. one execution runtime adapter -> executions record which runtime served the run
--      (runtime_id), so a goal can mix runtimes and a mandate can restrict allowed_runtimes
--      (scope_json.allowed_runtimes, no schema change);
--   2. structural evidence checks -> page text is hashed at extraction (text_sha256) so a later
--      verification can prove the stored page text has not changed, documents can carry a
--      document_date for a freshness check, and a model-assisted support assessment can be
--      recorded separately (advisory_assessments) without touching the deterministic result.

alter table executions add column if not exists runtime_id text not null default 'fireworks-nexus';

alter table documents add column if not exists document_date date;

alter table document_pages add column if not exists text_sha256 text;
alter table document_pages drop constraint if exists document_pages_text_sha256_format;
alter table document_pages add constraint document_pages_text_sha256_format
  check (text_sha256 is null or text_sha256 ~ '^[a-f0-9]{64}$');

-- Rows extracted before this migration keep text_sha256 = null and are reported as
-- PAGE_TEXT_HASH_NOT_RECORDED (neutral) until the document is extracted again; every new
-- extraction records the hash. A backfill would only prove the text had not changed since the
-- migration, not since extraction, so none is claimed.

create table if not exists advisory_assessments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  artifact_version_id uuid not null references artifact_versions(id) on delete cascade,
  runtime_id text not null,
  model text not null,
  summary text not null,
  findings jsonb not null default '[]'::jsonb check (jsonb_typeof(findings) = 'array'),
  created_by_principal_id uuid not null references principals(id),
  created_at timestamptz not null default now()
);

create index if not exists advisory_assessments_version_idx
  on advisory_assessments (artifact_version_id, created_at desc);
