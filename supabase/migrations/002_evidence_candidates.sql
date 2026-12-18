-- SpaceCoord — migration 002: candidate evidence rows may cite out-of-range pages.
--
-- WHY (Captain decision, 2026-12-17). Migration 001 declared evidence_document_page_fk,
-- requiring (document_id, page_number) to exist in document_pages at INSERT time. Doc 17
-- (docs/implementation/17-agent-execution-and-checks.md §9) requires the opposite for the
-- hallucination-detection path: candidate evidence rows proposed by the model are stored
-- UNVALIDATED, so the deterministic verification run can RECORD them as FAILING
-- (e.g. PAGE_OUT_OF_RANGE) instead of the database silently rejecting the write and the
-- failed citation disappearing. The in-memory harness (tests/helpers/execution-store.ts)
-- already models this; this migration reconciles the database with that contract.
--
-- WHAT STAYS ENFORCED:
--  - evidence.document_id -> documents(id) single-column FK (unchanged — a candidate must
--    still reference a real document of the Goal Space; the evidence_scope_guard trigger
--    also still applies);
--  - page_number must be a positive integer when present (new named check, same rule the
--    inline check already implied: pages are one-based, so 0/negative is a malformed
--    citation, not a detectable hallucination);
--  - document_quote rows still require a document, a page and a non-empty quote.
--
-- Verification, not validation-at-insert, is where an out-of-range citation is judged:
-- the candidate is stored and the verification run records PAGE_OUT_OF_RANGE against it.

begin;

-- Drop ONLY the composite (document_id, page_number) FK. The single-column
-- evidence.document_id FK is auto-named evidence_document_id_fkey and is kept.
alter table evidence
  drop constraint if exists evidence_document_page_fk;

-- Named check making the positive-page rule explicit (idempotent re-apply safe).
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'evidence_page_number_positive'
  ) then
    alter table evidence
      add constraint evidence_page_number_positive
      check (page_number is null or page_number > 0);
  end if;
end $$;

commit;
