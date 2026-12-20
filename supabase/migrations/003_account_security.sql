-- 003_account_security.sql
-- Account security: principal email + verification state, and single-use hashed tokens for
-- password reset and email verification.
--
-- Tokens are stored as sha256 hex digests only (the raw token exists only in the emailed
-- link), are single-use (consumed_at), and expire (expires_at). A principal belongs to one
-- organization (principals.organization_id), so email is unique across principals.

alter table principals add column if not exists email text;
alter table principals add column if not exists email_verified_at timestamptz;

create unique index if not exists principals_email_unique
  on principals (lower(email)) where email is not null;

create table if not exists auth_tokens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  principal_id uuid not null references principals(id) on delete cascade,
  purpose text not null check (purpose in ('password_reset', 'email_verification')),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists auth_tokens_principal_idx
  on auth_tokens (principal_id, purpose, consumed_at);

create table if not exists recovery_codes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  principal_id uuid not null references principals(id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[a-f0-9]{64}$'),
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists recovery_codes_principal_idx
  on recovery_codes (principal_id, consumed_at);
