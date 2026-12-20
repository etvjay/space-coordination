# Demo fixture sources

## Real-document case (`real-vendor-case.json` + `pdf/pega-cloud-dpa-2024.pdf`)

The live demo goal "Evaluate Pegasystems Inc. — public DPA" is built on a real, publicly
published vendor document: Pegasystems, Inc., *Data Processing Addendum* (Revised August 2024),
23 pages. `real-vendor-case.json` records the source URL on pega.com, the retrieval time
(2026-12-20T21:42:11Z), byte size (638,322), sha256
(`e9acc7ac91d31c60856fd5da7ada0b8ae38b1c3b0f3c8bc68273dd7ddbed3955`) and six quotes verified to
occur on the pages cited. `scripts/seed-real-vendor-live.ts` refuses to seed if the PDF's sha256
does not match the manifest. The vendor's document and quotes are its own words; the rubric
(subprocessor disclosure, data residency, breach notification), the Goal Space and the review
tasks are ours. The document date is 2024-08-01, so verification reports it stale.

## Synthetic fixture source (fictional)

All names, organizations, service descriptions, dates, contract clauses and terms in this folder are fictional. The content is only for software demonstration and test use. It must not be represented as real vendor evidence, legal text, a real security certification or compliance advice.

Each `PAGE N` section should become a separate page when generating the PDF fixtures. Preserve the page breaks so the page anchors in evidence output are stable.

Initial packet uploaded before the request:

- `01-company-overview.md`
- `02-subprocessor-register.md`
- `03-security-summary.md`
- `04-service-terms.md`

Withheld until the live cross-space request:

- `05-data-retention-addendum-withheld.md`

The withheld file must not be included in the initial document seed or given to the first Fireworks execution. A human uploads it after the Security Review request asks for retention/deletion evidence.
