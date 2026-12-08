# Nexo API (R Plumber) — dataset v1 sessions

The API is a separate process, not part of the Shiny app, so it lives in `frontends/nexo-api/` (next to
`frontends/nexo/`), outside Team's `R/` tree. It still runs from the repository root with Team's `R/` beside
it: `Rscript --vanilla frontends/nexo-api/run.R` (`LIPIDOMIC_API_ROOT` points it at another Team tree).
Machine-dependent wall-clock budgets (`test_api_stress.R`, the 50-render p95/RSS part of `test_api_cache.R`)
SKIP unless `NEXO_API_PERF=1`.

Admin wave 1 added one entry point: `POST /api/v1/datasets/sessions` opens a Nexo session straight
from an Admin dataset v1 workbook (multipart `file` + `settings` JSON, or JSON `datasetId` stored in
the `<workspace>-datasets` project of the storage layer). It runs Team's own steps (upload, confirmed
metadata snapshot, sample selection, Prepare, policy "team") with the explicit settings, returns the
same body as `POST /api/v1/sessions` with an empty canvas, and answers 422 `preparation_choices_required`
with the missing choices when the request does not carry them. Design and Team analysis:
`docs/integration/admin-dataset-session.md`.

Dataset kind (decision G1, `docs/integration/nexo-behaviour/P0-ANSWERS.md`): the API derives a dataset's kind from
which Admin lookup answered its row, never from a field of the row. `api_dataset_lookups` names each kind's lookups
(today only `lipidomics`: `nexo_dataset`, `nexo_dataset_for_caller`, `nexo_dataset_reopen`, `nexo_datasets_for_caller`)
and `api_dataset_kind_of(lookup)` is the one place a kind is derived. A row from a lipid lookup takes the path below
with the same requests and the same answers as before. A row of another kind (behaviour, whose own lookups phase P3
registers beside the lipid ones) answers 422 `{"error": "unprocessable", "reason": "kind_not_supported", "message": ...}`
after the client-workspace check and before its workbook is downloaded. `GET /api/v1/datasets` asks every registered
kind's list lookup in turn (today only the lipid one), reads each answer under its own 64 KiB cap, merges the rows and
adds the kind of the list that answered as `"datasetKind"` to each row of its own answer; the lipid request to the Admin
and the Admin rows it reads are unchanged. The API's session field `kind` (legacy or collab) is a different thing and is never used for this
(`tests/dual-ui/test_api_dataset_kind.R`).

Files: `datasets.R` (reader, choices, session, route handler), route in `plumber.R`.

Tests (from the repository root; on the RTX use `<home>/miniforge3/envs/nexo-api/bin/Rscript`):

    Rscript tests/dual-ui/fixtures/make_admin_dataset_v1_synthetic.R   # rebuilds the synthetic fixture
    Rscript tests/dual-ui/test_api_dataset_session.R                   # parity with Team's path
    Rscript tests/dual-ui/test_api_dataset_route.R                     # the route through plumber and checkpoint round trip
    Rscript tests/dual-ui/test_api_dataset_http.R                      # real httpuv transport limits (Unix fork)
    Rscript tests/dual-ui/test_api_dataset_kind.R                      # dataset kind from the lookup, 422 kind_not_supported

JSON also accepts `{ "adminDatasetId": "<uuid>", "settings": {...} }` for a released,
current Admin dataset. Configure `LIPIDOMIC_ADMIN_SUPABASE_URL` (gateway base URL),
`LIPIDOMIC_ADMIN_ANON_KEY`, and `LIPIDOMIC_ADMIN_NEXO_TOKEN` (restricted `nexo_reader` JWT).
The request carries a person's Admin token, whatever `LIPIDOMIC_ADMIN_REQUIRE_USER` (without one: 401
`admin_auth_required`): the API asks `/rest/v1/rpc/nexo_dataset_for_caller` with that token
(`docs/integration/admin-identity.md`). Only the collab sidecar's service identity is served by the
reader alone; the sidecar authorizes the dataset for its project's workspace first
(`frontends/nexo-collab/src/auth.mjs`), and the API checks again that a project of a client's workspace
gets only that client's dataset (`client_id`, migration 0057; another client's: 404 `dataset_not_found`). For the sidecar,
the API posts `{p_dataset_id: ...}` to `/rest/v1/rpc/nexo_dataset` with both
`Content-Profile: admin` and `Accept-Profile: admin`; either way it then downloads
`/storage/v1/object/authenticated/admin-files/<storage_path>` and verifies the SHA256 of the raw
bytes before reading the workbook. Downloads stream to a temporary file with a hard 90 MiB
limit; RPC responses have a separate 64 KiB limit. libcurl rejects oversized Content-Length
headers early, and a streaming callback caps actual decoded bytes even for chunked and error
responses. Partial files are removed on failure; SHA256 is computed from the accepted file.
Every storage-path segment is encoded as literal data, including percent signs. Credentials and
upstream exception messages are never logged.
No verified-byte cache is added; each request rechecks release eligibility and downloads the workbook.

Without settings this returns the same 422 preparation dialog as multipart; with explicit settings
it uses the same Team preparation path. The 200 response additionally includes
`dataset.adminDatasetId`, `dataset.orderCode`, and `dataset.version`. Admin provenance is attached
per response, so session reuse by workbook/settings cannot leak another request's dataset identity.
No eligible RPC row returns 404 `dataset_not_found`; a digest mismatch returns 502
`dataset_integrity_failed`; missing configuration or upstream failures return 503
`admin_datasets_unavailable`. The existing SHA256 `datasetId` form remains supported.

The route test injects `options(lipidomic.admin.http_fetcher = function(method, url, headers, body)
...)`, returning `list(status = <HTTP status>, body = <raw bytes>)`; it runs entirely offline and
checks RPC headers/body, authenticated storage URL, preparation parity, and the Admin error responses.

## Store per client (`LIPIDOMIC_ADMIN_REQUIRE_USER=1`)

Contract: `docs/integration/nexo-store-scope.md`. Unset, nothing changes and the RPC below is never called.
On, every checkpoint route (`GET/POST /api/v1/checkpoints`, `GET .../<id>/download`, `DELETE .../<id>`,
`POST /api/v1/sessions` with `checkpointId`, `POST /api/v1/sessions/<id>/checkpoints`) and the dataset route without
`adminDatasetId` need `Authorization: Bearer <Admin access token>`:

- `api_admin_caller()` (`datasets.R`) posts `{}` to `/rest/v1/rpc/nexo_caller` (migration 0011) with `apikey: <anon>`
  and the user's `Authorization`; rows `caller, caller_view, client_id` become `list(staff, clients)`. Missing token or
  a PostgREST 401: `401 admin_auth_required`; Admin unreachable or a malformed answer: `503 admin_datasets_unavailable`.
  The answer is kept 60 s in memory, keyed by the token's SHA-256 (the token itself is never kept, logged or stored).
- Workspaces (`storage.R`): staff keep `LIPIDOMIC_API_WORKSPACE` (`nexo-pilot`) and the legacy folder; a client member
  reads `nexo-client-<client uuid>` for each of its clients, never the folder, and its list records carry `clientId`.
- Save goes into the session's workspace: `nexo-client-<openedBy.clientId>` for a dataset a member opened, the
  checkpoint's own workspace for a restored one, else the staff workspace. Staff may save anywhere; a member outside
  it gets `403 forbidden_scope`. Restore, download and delete outside the caller's workspaces: `404` (as unknown).
- Members get `403 staff_only` on ZIP upload and on `POST /api/v1/datasets/sessions` without `adminDatasetId`
  (multipart workbook or stored `datasetId`).
- A restored session is reused only within its workspace (a clean session of another workspace with the same bytes is
  left to its tab and a fresh one opens).

Not covered, on purpose: session ids (`/sessions/<id>/...` card routes) stay unguessable capabilities without a per-call
token check; staff do not list client workspaces; existing checkpoints are not migrated (they stay in `nexo-pilot`).

    Rscript tests/dual-ui/test_api_checkpoint_scope.R                  # switch off and on, fake RPC through the fetcher option

Left: factor the module wiring shared with `api_session_open()`; Team itself should read only the Abundance sheet of a v1
workbook (see the design doc, §2).

## Importing Team checkpoints

Before importing, back up the storage directory first.

```sh
Rscript --vanilla frontends/nexo-api/tools/import_checkpoints.R --manifest checkpoints.tsv --storage checkpoint-store --workspace lab --report import-report.tsv
```

Run from the application root. The manifest is a TSV with header `path<TAB>label`,
followed by one ZIP path and operator label per row. Use `--verify-only` to perform
all checks in temporary storage without writing the destination storage directory.

The report has columns `label`, `sha256`, `size_bytes`, `imported`, `cards`,
`cards_rendered`, `equal`, `differences`, `metadata_id_policy`, and `error`. `imported` is `yes` for a new record,
`already` for identical bytes already stored, or `no` when no import occurred
(including verify-only). Each row opens through Nexo, renders its plot cards, and
compares Team inputs, analysis, design, cohort and canvas nodes after re-saving.
Newly materialized default inputs and regenerated applied receipt `request_id`,
`completed_at`, and `revision` are excluded; opening reapplies preparation and may
advance that revision. Every archived input and the dataset bytes are checked.
`analysis$applied$spec$metadata_id` must match: it hashes the scientific metadata,
so a change requires review rather than a blanket exclusion. The report repeats
this rule in `metadata_id_policy`.
`equal=yes` records that comparison. `differences` lists differing input IDs and
state keys separated by semicolons, never values (including nested sample/file
names); a mismatch stays `equal=no` without using R's fragile list-difference
formatter. `error` contains the boundary error on failure.
Failures do not stop later rows. Exit status is zero only if every row passes
(and is imported or already present, except in verify-only mode). Reports contain
operator labels and verification metadata; they do not dump scientific values.

Nexo preserves all archived input values that a person has not edited, including
structured custom inputs, explicit nulls and controls belonging to unmounted Team
panels. Browser update echoes retain the archived vector/list types. Explicit Nexo
input edits take precedence when saving. QC decision history is carried from the
archive because Nexo has no QC decision editor and Team's exporter otherwise
rebuilds that history from the absent QC settings bridge.
