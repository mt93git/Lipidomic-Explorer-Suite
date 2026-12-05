# Before any client gets Nexo: deferred privacy checklist

Items of the independent review of 2026-12-05 (third round, on migration 0058) that were deferred. Each must be fixed,
with a test, before `nexo_access` is turned on for any client. Paths are relative to the repository root.

- [ ] **Review 1 — other metadata columns can still carry a patient identifier.** The order builder replaces only
  `PatientTerm`; `Group1Term`, `Group2Term`, `ReplicateTerm` and the other mapped fields pass through, and Nexo Prepare
  returns them. The study check scans only codes from `admin.patient`, not the client's own patient terms.
  Paths: `frontends/admin/src/lib/data/release.ts` (buildDataset), `frontends/admin/src/lib/data/study-datasets.ts`,
  `frontends/admin/src/lib/study-dataset-build.ts` (codeBlockers), `frontends/nexo-api/datasets.R`.
  Smallest fix: one pre-attestation check shared by both builders, covering patient codes and source patient terms in
  all client-readable free text; keep the agreed `FullName` behaviour.
- [ ] **Review 2 — a checkpoint saved after deployment can expose a legacy source.** R stores the checkpoint ZIP
  without its source dataset ID; listing, download and standalone restore authorise by workspace only; Collab treats
  missing ancestry as allowed, and pruning the SQLite autosave row can drop the only link.
  Paths: `frontends/nexo-api/storage.R`, `frontends/nexo-collab/src/versions.mjs`, `frontends/nexo-collab/src/auth.mjs`.
  Smallest fix: persist the source dataset ID with each new checkpoint in R and enforce it on list, download and
  restore, including the restore that creates a Collab project.
- [ ] **Review 5 — in-flight releases and lab uploads can report success while clients see nothing.** A version built
  before 0058 can still be signed and released (the notification goes out, the client sees nothing); an upload attached
  to a legacy release reports "added-visible" for a file the client cannot list or download.
  Paths: `frontends/admin/src/lib/data/release.ts`, `frontends/admin/src/lib/data/deliverables.ts`.
  Smallest fix: tell staff to rebuild before releasing an old build, and give them an explicit order-level upload option
  for files independent of the dataset.
- [ ] **Review 7 — one person can still receive two pseudonyms.** A term-only order can publish one number first; when
  the lab later links the same sample to a visit of a patient whose code has a different person key, the next build
  gives that patient a second pseudonym.
  Paths: `frontends/admin/src/lib/data/pseudonyms.ts`, `db/admin/migrations/0058_client_pseudonym.sql`
  (`admin.assign_client_pseudonyms`).
  Smallest fix: carry the sample's actual term into allocation when a visit establishes the relationship; reuse its
  earlier number when unambiguous and surface conflicts before publication.
- [ ] **Review 9 — release notes and uploaded files sit outside workbook validation.** Clients read `admin.signature`
  rows of their client (legacy dataset IDs, free-text notes); a lab-uploaded file on a new version is shareable through
  the parent's marker, which attests only the generated workbook.
  Paths: `db/admin/migrations/0004_policies.sql` (signature policy), `db/admin/migrations/0058_client_pseudonym.sql`
  (`admin.client_sees_deliverable`).
  Smallest fix (in a new migration): keep signature notes staff-only and apply the parent visibility rule to
  client-facing signature metadata; treat uploaded dataset-derived files as separate artifacts that need their own check
  before sharing.
- [ ] **Quick check 2 — lab staff can list a retired-source board but cannot rebuild its R session.** Recovery without
  a checkpoint and re-preparation use the released-only R reader (0057, already in production before this change), so a
  superseded or withdrawn source still fails there.
  Paths: `frontends/nexo-collab/src/engine.mjs`, `db/admin/migrations/0057_nexo_dataset_client.sql`.
  Smallest fix: a staff-authorized source read scoped to reopening an existing project (Storage read included); keep
  the fresh-load gate.
- [ ] **Quick check 5 — concurrent intake can add a colliding term before attestation.** Both builders read codes and
  terms before generating the workbook; order version retries reuse the old scan.
  Paths: `frontends/admin/src/lib/data/release.ts`, `frontends/admin/src/lib/data/study-datasets.ts`.
  Smallest fix: pass the pseudonyms used to the attestation RPC and recheck the current spellings there on every attempt.
- [ ] **Quick check 6 — a cached staff allow can survive a downgrade to client member** (up to the cache lifetime): the
  caller and dataset caches expire independently.
  Path: `frontends/nexo-collab/src/auth.mjs`.
  Smallest fix: bind cached dataset decisions to the current caller scope and require `caller_view` to match it.
