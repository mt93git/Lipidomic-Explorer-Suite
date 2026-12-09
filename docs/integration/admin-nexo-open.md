# Open a released Admin dataset in Nexo: shared brief and contract

Admin (lab back office) releases a frozen dataset v1 workbook after two signatures. Nexo must open it
**from the same database and storage**, without keeping its own copy. One source of truth: the row in
`admin.dataset` (status, version, signatures, sha256) and the frozen workbook in the Supabase Storage
bucket `admin-files` at `admin.dataset.storage_path`.

Read first: `docs/integration/admin-dataset-session.md` (the existing endpoint
`POST /api/v1/datasets/sessions`, its 200 and 422 `preparation_choices_required` shapes). The values in
the workbook are never copied into tables; the workbook the two people signed is what Nexo opens.

## Flow

1. Admin, on a released and current dataset, shows **Open in Nexo** (lab staff only for now: Nexo has no
   user identity yet, only the nginx password). The link is `<NEXO_URL>/?dataset=<admin.dataset.id>`.
2. Nexo sees `?dataset=<uuid>` and calls `POST /api/v1/datasets/sessions` with
   `{ "adminDatasetId": "<uuid>" }` and no settings. The API answers 422 `preparation_choices_required`
   (prefilled with Team's control defaults and the available samples).
3. Nexo shows a **Prepare dataset** dialog: samples (all ticked by default), and every required setting
   with Team's defaults. The person confirms; Nexo sends the same body plus `settings`.
4. The API returns 200 (same shape as today plus `dataset.adminDatasetId`, `dataset.orderCode`,
   `dataset.version`); Nexo opens the session in the canvas exactly as it opens a checkpoint session, with
   the title `ORD041 · v1`. The person can save a normal checkpoint.

Dataset kind (decision G1, `docs/integration/nexo-behaviour/P0-ANSWERS.md`): the Nexo API derives `datasetKind` from
which Admin lookup answered, never from a field of the row. A row from one of the four lipid lookups
(`nexo_dataset`, `nexo_dataset_for_caller`, `nexo_datasets_for_caller`, `nexo_dataset_reopen`) is `lipidomics` and
takes the flow above unchanged: the same requests to the Admin and the same Admin answers, under the same 64 KiB cap.
Behaviour datasets get their own lookups in phase P3; a row from one of them answers 422
`{"error": "unprocessable", "reason": "kind_not_supported", "message": "..."}` in step 2, after the client-workspace
check and before the workbook is downloaded; Nexo shows a plain sentence on the open screen and opens nothing.
`GET /api/v1/datasets` asks each registered kind's list lookup in turn (today only `nexo_datasets_for_caller`), each
answer under its own 64 KiB cap, merges the rows and adds the kind of the list that answered as `"datasetKind"` to each
row of the API's own answer (`lipidomics` for every row today). Nexo reads any value it does not know as `other`, in the
list and in an opened session alike. The API's session field `kind` (legacy or collab) is a different thing and is never used for
the dataset's kind.

## Contract

### Database (Admin task, migration `db/admin/migrations/0009_nexo_reader.sql`)

- Role `nexo_reader` (NOLOGIN, granted to `authenticator`, no other grants) used by PostgREST/Storage when
  the Nexo API presents a JWT whose `role` claim is `nexo_reader` (signed with the stack's JWT secret at
  deploy time; never committed).
- `admin.nexo_dataset(p_dataset_id uuid) RETURNS TABLE (dataset_id uuid, order_code text, version int,
  storage_path text, sha256 text)` — `SECURITY DEFINER`, pinned `search_path`; returns the row only when
  the dataset is `released` and not archived (withdrawn or superseded → no row, the API answers 404).
  `EXECUTE` granted to `nexo_reader` only (not `authenticated`, not `anon`). Since 0057 (2026-12-05) a last
  column `client_id` says whose dataset it is: a collaboration project of a client's workspace takes only
  that client's datasets in the API.
- Storage: `nexo_reader` may `SELECT` (download) an object in `admin-files` only when its name is the
  `storage_path` of a released, current dataset. Nothing else (no list of other objects, no write).
- Prove it in `db/admin/test/staging.integration.mjs` with a minted `nexo_reader` JWT: RPC works for a
  released dataset, 404/empty for built, withdrawn and unknown ids; download works for that path only;
  the same JWT cannot read `admin.order`, other objects, or call staff RPCs.

### Nexo API (R task, `R/frontends/api/datasets.R` + tests)

- New body form `{ "adminDatasetId": "<uuid>", "settings": {...}? }` beside the existing multipart and
  `datasetId` forms. Configuration from env: `LIPIDOMIC_ADMIN_SUPABASE_URL` (gateway with `/rest/v1` and
  `/storage/v1`), `LIPIDOMIC_ADMIN_ANON_KEY`, `LIPIDOMIC_ADMIN_NEXO_TOKEN` (the `nexo_reader` JWT). Missing
  configuration → 503 `admin_datasets_unavailable`.
- Steps: RPC `nexo_dataset` (header `Content-Profile: admin`); no row → 404 `dataset_not_found`; download
  `storage_path` from `admin-files`; **sha256 of the bytes must equal the row's sha256**, else 502
  `dataset_integrity_failed`; then exactly the existing path (Abundance only to Team's reader, Metadata
  mapping, Team preparation). Never log the token.
- A person's open (F1, 2026-12-08), in this order and before the download: no row → 404 `dataset_not_found`; then the
  dataset's kind (422 `kind_not_supported`, another campaign); then, for a client member whose client does not prepare
  (`members_prepare` false or absent in `nexo_dataset_for_caller`), 403 `{ "error": "lab_prepares", "reason":
  "lab_prepares", "message": "<sentence>" }` for the choices, an open with settings and `/datasets/preview`, and the same
  for an Excel workbook uploaded to that client's workspace. W4e review (2026-12-08): no page's word lifts it (an old
  page's `joinProject` is ignored); such a member joins a board the lab prepared on its shared Collab session, which the
  sidecar admits only for their client's workspace and a source they may open. A joined or restored session names its
  sample map (`sampleFields`) for the Day and Patient filters. The collab service's reads, lab staff and a client that
  prepares are unchanged; the sidecar still decides who creates a project.
- Admin's "Prepare in Nexo before the client opens it" (W4d review, 2026-12-08): the lab Home lists each version Nexo
  opens to such a client (released, unwithdrawn, pseudonymised, order and client active, the order's current version;
  `src/lib/data/lab-prepares.ts`) until Nexo Collab has a project for it, asked as Nexo's Start does: GET
  `<NEXO_COLLAB_URL>/projects?dataset=<id>&workspace=nexo-client-<client>` with the staff member's token
  (`src/lib/data/nexo-prepared.ts`); prepared means a project in the client's workspace with its preparation settings.
  `NEXO_COLLAB_URL` is a server variable of Admin: the sidecar's absolute address as the Admin server reaches it, https
  or http on loopback only (for example `http://127.0.0.1:<NEXO_COLLAB_PORT>/collab`); redirects are never followed with
  the token. The whole read has one deadline and at most four requests at once. Unset, or a version Nexo could not
  answer for: the version stays listed as not confirmed in Nexo.
- Cache the verified bytes in the existing store under the sha256 so a second open does not download again
  (optional; only if it is a few lines).
- Tests (testthat, `tests/dual-ui/`): inject the HTTP fetcher so tests run offline with the synthetic
  fixture: 422 without settings, 200 with settings and parity with the multipart path, 404 no row, 502 bad
  digest, 503 not configured, and one route test through plumber.

### Nexo frontend (UI task, `frontends/nexo/` only)

- `?dataset=<uuid>` on load: call the API as above; render the **Prepare dataset** dialog from the 422
  body (`missing[]` with `kind`, `choices` or `min/max`, `teamControlDefault`; `availableSamples`), in
  Nexo's existing visual language; Cancel leaves an empty canvas. Show 404/502/503 as clear messages.
- 403 `lab_prepares` (from the API or the sidecar's POST /projects): Start's "Waiting for the lab" for that dataset, never
  the raw code (`src/ui/entry/WaitingForLab.tsx`).
- On 200, load the session through the same code path a checkpoint open uses; window/project title
  `ORD041 · v1`.
- Tests: vitest for mapping 422 → form state → settings body (defaults kept exactly, integer slider stays
  integer); one Playwright spec with the mock API: open `?dataset=…`, see the dialog, untick one sample,
  confirm, see the canvas with the session's lipid count.

### Admin app (Admin task, `frontends/admin/`)

- Replace the current `?project=` link with **Open in Nexo** → `<NEXT_PUBLIC_NEXO_URL>/?dataset=<id>`, shown
  only on a released, current dataset (release page, datasets list, order detail) and only to lab staff.
  Withdrawn/superseded → no link. vitest for the visibility rule; extend `e2e/release.spec.ts` to assert
  the link after release (no new spec).

## Study datasets (0048, 2026-11-30)

A follow-up study gets **one workbook that grows by versions**, which Nexo opens like any Admin dataset (same link
`<NEXT_PUBLIC_NEXO_URL>/?dataset=<id>`, same API path, no R change).

- **What a version holds.** v1 = the released, current datasets of the study's orders at that time; v(N+1) = the
  study's released, current order datasets again. A version only adds: it must keep every order of vN (an order whose
  dataset was superseded comes in with its newer version, and `study_sources` names the version it replaces). No new
  signatures: every source is already a signed release; `released_by` records who published.
- **Database.** `admin.study_dataset` (one row per version: `source_dataset_ids`, `storage_path`, `sha256`, counts,
  `status` `released`/`withdrawn`), written only by `admin.publish_study_dataset` (lab writers) and
  `admin.withdraw_study_dataset` (an eligible release signer). `admin.nexo_dataset` and `admin.nexo_dataset_for_caller`
  also return a released, unwithdrawn study dataset none of whose sources was withdrawn, with the same columns
  (`order_code` = the study code, e.g. `STD001`; `version` = its version) and grants; `admin.is_nexo_object` lets
  `nexo_reader` download its `storage_path` only. Order datasets get exactly the rows they got before (proved in
  `db/admin/test/study_dataset.test.js` by comparing every answer before and after 0048). Nexo's title becomes
  `STD001 · v2`.
- **Workbook.** `frontends/admin/src/lib/study-dataset-build.ts`, written by the same `buildDatasetV1` as every order
  dataset, stored at `admin-files/<client>/<STDnnn>/study-datasets/<sha256>/study-dataset-v<N>.xlsx`:
  - Abundance and Internal_Standards: the union of lipids (first seen first), every source's sample columns; a lipid an
    order did not measure is empty for its samples. QC_Injections: every source's QC columns, named `<order>/<name>`.
  - Metadata keeps **exactly the six columns** Nexo's reader accepts (`api_dataset_read` refuses any other set). The
    follow-up fields go where Nexo already reads them: `PatientTerm` = the patient pseudonym of the sample's visit
    (Nexo: **PatientNumber**), `TimePointTerm` = `D<day>` (Nexo: **TimePoint**); both empty for a sample without a
    visit, `TimePointTerm` empty while the visit's day is pending. Group1/Group2/Replicate stay as each source wrote them.
  - **Batch** (Admin's batch of the sample's injections, else the order code) and **SourceOrder** are per sample in
    Provenance `study_samples` (JSON), because a seventh Metadata column would make Nexo refuse the workbook. Provenance
    also has `study_code`, `study_version` and `study_sources` (each source's order, dataset id, version, sha256, sample
    count, what it replaces); `dataset_version` is `STD001 v2` and `source_txt_sha256` is the digest of the
    `study_sources` text.
- **Not published when Nexo could not open it.** Nexo (like Team) refuses a design column that is empty for some samples
  only, so a version where PatientNumber or TimePoint (or a group column) is empty for part of the samples is refused
  with the samples named; link them to a visit, or give the day, and publish again.
- **Admin.** The study page's **Study dataset** panel (lab staff): versions (`vN · date · orders · samples`, Open in
  Nexo, Download) and **Publish version N+1**, enabled only when a released order dataset is not in the latest version
  (it says which orders it adds or updates). Demo: STD001 shows v1 (ORD044) and publishes v2 (adds ORD057).
- Not done: Nexo's landing list (`admin.nexo_datasets_for_caller`) still lists order datasets only; a study dataset
  opens from Admin's link.

## Practice

TDD (red first), one integration test at the real boundary, one E2E per flow, Pareto, no speculative
abstractions. Paste every command's output. No push, no `gh`, no secrets, no lab data, English in code and
docs. Do not touch `R/modules`, `R/core`, `R/server.R`, `R/ui.R`, `www/` or Classic files.
