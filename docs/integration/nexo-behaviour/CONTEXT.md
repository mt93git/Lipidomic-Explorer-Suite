# Nexo for behaviour datasets: shared context for every agent (campaign started 2026-12-08)

Read this whole file before you start. It is the only shared channel between the agents of this campaign; the
coordinator keeps it current. Two repositories take part:

- **LES** = `mt93git/Lipidomic-Explorer-Suite`, branch base `lab/main` at `e6c14c7f` (Admin in `frontends/admin`,
  Nexo app in `frontends/nexo`, Nexo API in R in `frontends/nexo-api`, collaboration sidecar in `frontends/nexo-collab`,
  Admin SQL in `db/admin/migrations`, design docs in `docs/integration`).
- **ATLAS** = `gbarcia/behaviour-atlas`, base `main` at `b8540e39` (app in `projects/behaviour-atlas/app`, bridge
  contract in `projects/behaviour-atlas/followup/proposals/sample-registry/CONTRACT.md`).

Citations below are `path:line` in those trees (ATLAS paths are under `projects/behaviour-atlas/` unless they say
otherwise). They were read on 2026-12-07/08; re-check a line before you build on it.

## Goal

Nexo is the lipidomics analysis canvas of the Admin. It must also open **behaviour datasets** from the Behaviour
Atlas (neutrophil movies; each tracked cell has one behaviour B1 to B5) and offer the same canvas with behaviour
plots at three levels: one patient at one visit, groups of patients, and the same patient over visits (D0, D2, D5).
**Lipidomics must keep working exactly as today at every step.**

## Decisions taken by Gerardo (2026-12-07) — do not reopen

1. Data path **A, through the Admin**: the Atlas sends behaviour per tube over the existing bridge; the Admin builds
   and publishes a behaviour study dataset; Nexo opens it with "Open in Nexo" like any dataset.
2. **Lab staff and clients** see behaviour datasets (clients through the existing client switch and pseudonym filter).
3. Statistics: **median and range only**. Never a test, never a p-value, no volcano.
4. Day used between groups: **the Atlas rule**, the first day that has the condition, one value per patient.
5. **Cell-level plots inside Nexo** (measures by behaviour and the cell map): the dataset carries a cell sheet.
6. The group (diagnosis) label comes **from the Atlas diagnosis rule, sent over the bridge**; not from the Admin's
   own clinical workbook. "Diagnosis pending" stays out of group plots.

## Decided by Gerardo on 2026-12-08 (the former open points) — do not reopen

- Cells per sample in the cell sheet: **400**, taken at regular intervals with no randomness.
- Signatures before a client sees a behaviour dataset: **one lab signature** (lipid study datasets need none because
  their sources were already signed, LES `db/admin/migrations/0048_study_dataset.sql:89-139`; behaviour datasets have
  no signed source, so the version itself gets one signature from a lab release signer before clients can open it).
- Who prepares a client's behaviour dataset: **same rule as lipids** (`members_prepare`, LES `0024_nexo_members_prepare.sql:16`).
- Units of the 27 measures: **left without units**; Nexo shows "units not confirmed" (ATLAS `app/lib/core/measureInfo.ts:7`).
- Storage: **an own table for behaviour datasets** (round 2 decision 1 in `P0-ANSWERS.md`; the earlier "reuse `admin.study_dataset`" call is withdrawn).

## Rules that bind every phase

- Only B1..B5, in Max's colours `--b1 #E8E654 --b2 #5EC468 --b3 #C780CF --b4 #DB5390 --b5 #5DACF5`
  (ATLAS `app/app/globals.css:13`). Never B6..B8.
- Diagnosis only from the Atlas rule (`diagnosisOf`, ATLAS `app/lib/core/samples.ts:75`), never from a file name or by hand.
- Between groups each patient counts once (first day with the condition, ATLAS `app/lib/core/compare.ts:132-140`);
  between conditions both come from the same sample (`pairSample`, `compare.ts:143-145`). Minimum 3 subjects to
  compare (`compare.ts:255`). Low samples (< 30 cells, `followup.ts:15`) are marked, not dropped (day medians keep
  them: `followup.ts:228-242`).
- Privacy: published datasets carry `PX-NN` pseudonyms and day numbers only; no subject codes, no collection dates,
  no file names, no clinical fields beyond the group label. Client members only ever get pseudonymised versions
  (LES `0058_client_pseudonym.sql:491,508`).
- Synthetic data only in tests, fixtures and screenshots. Never real patients, codes or medical record numbers.
- Agents never deploy, never apply a migration to staging or production, never push to GitHub, never touch
  `.env` files or production databases. Migrations are written and tested on throwaway databases only.
- Lipidomics guard: a dataset read through today's lipid lookups takes exactly today's path, byte for byte.

## Facts the design rests on

LES (Admin and Nexo):
- No dataset kind exists anywhere. `admin.dataset` only has `dataset_format int DEFAULT 1` and `value_type`
  (`0001_tables.sql:279-298`); `admin.study_dataset` (`0048_study_dataset.sql:25-46`) requires `lipid_count >= 1`
  to publish (`0048:106-107`) and at least one source dataset.
- What Nexo asks the Admin for: `admin.nexo_dataset()` returns `dataset_id, order_code, version, storage_path,
  sha256, client_id`, order and study datasets in one UNION (`0057_nexo_dataset_client.sql:13-28`);
  `nexo_dataset_for_caller` and `nexo_datasets_for_caller` (`0058:471-525`); `nexo_dataset_reopen` (`0060_nexo_staff_reopen.sql:22`).
- The payload is a frozen five-sheet xlsx in Storage bucket `admin-files`, checked by sha256
  (`docs/integration/admin-nexo-open.md:3-10`). The Nexo API refuses it unless Abundance starts with `Lipid`
  (`frontends/nexo-api/datasets.R:41-42`) and then runs Team's lipidomics engine.
- A dataset session is a Shiny `MockShinySession` running Team (`datasets.R:123-135`); saving a checkpoint exports
  Team's state and validates the canvas with Team (`frontends/nexo-api/storage.R:221-240`). A behaviour session must
  not go through either.
- The Nexo follow-up charts are generic TypeScript builders fed by `{patient, timepoint, day, value, change}`
  points (`frontends/nexo/src/api/followUp.ts:32`); axis titles hard-code log2 (`followUpCharts/trajectories.ts:55`,
  `pairedChange.ts:30`, `Provenance.scale` at `api/followUp.ts:19`). With `inference = false` they already print
  "Statistics are off for this design" (`pairedChange.ts:20`, `heatmap.ts:25`).
- Follow-up cards are local nodes (`frontends/nexo/src/canvas.ts:746-755`) saved in the Nexo checkpoint member
  (`followUpCharts/checkpoint.ts:11-31`), added to the library by `sessionCatalog` (`api/followUp.ts:86-88`).
- Study datasets: built by `frontends/admin/src/lib/study-dataset-build.ts` (pseudonyms `:220-221`, blockers
  `:123-167`), published by `publish_study_dataset` (`0048:89-139`), shown in `components/study-dataset-panel.tsx`.
- Admin reads the Atlas only through the status file (`frontends/admin/src/lib/data/atlas-status.ts:32-58`);
  bridge contract on the Admin side: `docs/integration/admin-atlas-bridge.md` (what flows: `:60-84`).
- Collaboration: Hocuspocus + Yjs sidecar; project origins are `checkpoint` or `dataset`
  (`frontends/nexo-collab/migrations/002_project_origins.sql:1`).
- Latest migration on `lab/main`: `0065_visit_conditions.sql`.

ATLAS:
- The bridge today: the Atlas reads `admin.atlas_expectations()` every 10 minutes and writes
  `registry_status.sqlite` with `tube_status(token, issue, movies, positions, ready, pending, excluded, sent_back,
  to_review)` and `meta` (`app/lib/server/registry.ts:587-589`, `publishStatusFile` at `:615`). Counts only.
- Contract 1.5 lists "any change to Nexo" as out of scope (`followup/proposals/sample-registry/CONTRACT.md:292`).
- Tube token: last chunk of the file name, `T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}` (`app/lib/core/tubeToken.ts:3-13`);
  credit rule: `creditOf` (`app/lib/core/registry.ts:186-203`; the recording-day veto is `:181`).
- Pooled counts per sample and condition: `patientSeries` (`app/lib/core/followup.ts:72`) over `runCounts`
  (`compare.ts:53`); positions of one sample and condition are pooled, samples never.
- Transitions: consecutive smoothed window states into a 5x5 matrix (`app/lib/core/transitions.ts:23-39`); per sample
  `sampleTransitions` (`followup.ts:254`); window behaviour is not the track behaviour (`transitions.ts:16-17`).
- Cells: `tracks(run_id, cell_id, umap_x, umap_y, state, features_json)` (`app/migrations/0002_atlas.sql:30-43`); the 27
  measures in `measureInfo.ts:9-38`; maps subsample at regular intervals with no randomness (`evenSubsample`, `app/lib/server/patientData.ts:114-118`; 2,000 grey atlas cells per map, `:110`).
- Long follow-up CSV: `patient, sample, day, collection_date, disease, condition, cells, low, B1..B5`
  (`app/lib/core/followupCsv.ts:13`), route `app/app/api/explore/followup/route.ts`.
- Day 0 = first blood sample; the day is the number in the sample code (`app/lib/core/samples.ts:117-123`).
- No p-values in the Atlas (`compare.ts:7`).

## Dataset kind (phase 1, revised again: decision G1 in P0-ANSWERS.md)

- No migration in phase 1. The four lipid lookups and their ACLs stay exactly as after 0065.
- Behaviour datasets get their own lookups in phase P3 (CREATE only, never a DROP of a lipid function).
- Nexo API: `datasetKind` comes from which lookup answered (lipid lookup = `lipidomics`, behaviour lookup =
  `behaviour`); a behaviour dataset answers HTTP 422 `{"reason":"kind_not_supported"}` after the client-workspace check
  until phase 4. `GET /datasets` merges both lists, each under its own cap; the lipid request and response are unchanged.
  The API session field `kind` (legacy or collab) is never used for this.
- Nexo app: `datasetKind` on the session and list types (unknown wire values read as `other`); a 422
  `kind_not_supported` shows a plain message that names no kind and opens nothing.

## P4/P5 interface (coordinator, 2026-12-08): the JSON the Nexo API returns for a behaviour session

P4 implements these routes; P5's chart builders consume exactly these shapes (camelCase JSON, shares 0..1, counts as
integers, days as integers or null). Statistics follow `docs/integration/behaviour-dataset.md` section 11 (median and
range, the n rules, low samples marked not dropped). No route ever returns a p-value or a test name.

- `GET /sessions/{id}/behaviour/summary` -> `{datasetKind: "behaviour", draws, samples, subjects, cells,
  conditions: [..], groups: [..], days: [{label: "D0", day: 0}], minCells, backgroundStatus, windowFrames,
  smoothing: "on"|"off", measureUnits, missingMeasures: [..]}`
- `GET /sessions/{id}/behaviour/quality` -> `{cellsPerSample: [{sampleId, cells, low}], positionsAgree: [{sampleId,
  maxGapPoints}], minutes: [{sampleId, condition, minutes|null}]}`
- `POST /sessions/{id}/behaviour/mix` body `{level: "sample"|"group"|"visit", condition, patient?, drawId?}` ->
  `{rows: [{key, label, counts: [b1..b5], cells, low, n?}]}` (group rows: one value per subject, first draw with the
  condition; `n` = subjects)
- `POST /sessions/{id}/behaviour/points` body `{behaviour: "B1".."B5", condition, level: "group"|"visit"}` ->
  `{points: [{patient, group, drawId, drawOrder, day|null, value, cells, low}], summaries: [{key, n, median|null,
  min|null, max|null, note|null}]}` (visit summaries per numbered day only; undated draws in points, never on the axis)
- `POST /sessions/{id}/behaviour/pairs` body `{behaviour, mode: "condition"|"visit", a, b}` -> `{pairs: [{patient,
  group, drawId, a, b, change}], summary: {n, median|null, min|null, max|null, note|null}}` (condition: within one draw,
  first draw by drawOrder with both; visit: day a vs day b of the same patient)
- `POST /sessions/{id}/behaviour/transitions` body `{drawId?|patient?, condition}` -> `{items: [{drawId, day|null,
  status: "ok"|"missing", reason|null, counts: [[5x5]]|null}]}`
- `POST /sessions/{id}/behaviour/cells` body `{drawId, condition}` -> `{cells: [{seq, behaviour, x|null, y|null}],
  background: [{behaviour, x, y}], backgroundStatus}`
- `POST /sessions/{id}/behaviour/measures` body `{drawId, condition, measure}` -> `{measure, unitsNote,
  byBehaviour: [{behaviour, values: [..]}]}`

Errors: 422 `{reason, message}` with fixed reason codes, never echoing a cell value. Session field `kind` untouched;
the session carries `datasetKind: "behaviour"`.

Interface amendments after P5a (coordinator, 2026-12-08), binding for P4 and P5b:
- `/pairs` returns `summary` (all pairs) AND `summaries: [{key: group, n, median|null, min|null, max|null, note|null}]`.
- `/measures` returns `byBehaviour: [{behaviour, values: [..], n, median|null, min|null, max|null}]` (the API computes
  them with the section 11 rule; the client never recomputes a median).
- `/summary` adds `referenceGroup: "Healthy donor"` for the difference-from-donors plot.
- Notes: when a summary covers fewer than 3 subjects the API sets `note` to the Atlas wording
  "A group has fewer than 3 people: shown, but too small to test." (ATLAS `app/lib/core/compare.ts:449`); clients show
  the API's note and only fall back to that same sentence.
- Visit keys are the day labels ("D0", "D2", ...). (Group mix: see the correction below; the earlier "summed counts"
  rule is withdrawn.)
- One draw per patient and numbered day is guaranteed by the workbook (no duplicates to resolve).
- P5b titles behaviour cards with `withBehaviourTitle` (frontends/nexo/src/behaviourCharts/style.ts), not `withTitle`;
  the follow-up builders' log2 titles are now defaults (`trajectories.ts:9`, `pairedChange.ts:30` `pairedFigure`).

Interface amendments after the P5a review (coordinator, 2026-12-08), binding for P4 and P5:
- `/pairs` items also carry `cellsA`, `cellsB`, `lowA`, `lowB` so low samples stay drawn and marked on both ends.
- `/transitions` gains `level: "group"`: body `{level: "group", condition}` -> `{groups: [{key, n, missing, note|null,
  cells: [[{median, min, max}|null x5] x5]}]}`: per-cell median and range of the patients' row shares (rows with a sum
  of 0 skipped for that row), one draw per patient by the first-draw rule, samples with missing transitions counted
  in `missing`, never as zeros (behaviour-dataset.md section 11).
- `/mix` with `level: "visit"` returns one row per numbered day of the patient with `status: "exported" | "withheld" |
  "nothing" | "absent"` and `reasons: [..]` (closed-list codes from the Draws sheet); `counts` and `cells` are null
  unless `status = "exported"`. Clients show "no behaviour" with the reason for withheld or nothing, "missing" only for absent.
- Group mix keeps the "Diagnosis pending" row with its `n`; clients show that count apart, never inside a group.
- Notes: clients show the API's `note` whenever it is non-null (n = 0 included) and fall back only to the exact Atlas
  sentence quoted above; a plot built from two summaries (difference from donors) shows each side's note.

Interface correction after P4 (coordinator, 2026-12-08), binding for P4 and P5:
- **Group mix is the mean of per-subject shares, never pooled counts** (each patient counts once, as the Atlas does:
  ATLAS `app/lib/core/compare.ts:1-6`). Group rows of `/mix` carry `shares: [b1..b5]` (mean over subjects of each
  subject's pooled share in the first draw with the condition), `n` (subjects), `cells` (total, for information) and
  `counts: null`. Sample and visit rows keep `counts`.
- The overall `/pairs` `summary` leaves out "Diagnosis pending" patients, like the per-group summaries.
- `quality.positionsAgree` is not available in workbook v1 (positions are pooled): the route returns it empty with
  `positionsAgreeNote: "Not available: positions are pooled in the dataset."`, and the quality panel shows that note.
- The API's extra fields (`summary.drawList`, `summary.sampleList`, per-group `pairs.summaries`, measures statistics) are
  part of the interface.

## Phases (plan approved for preparation on 2026-12-08)

- P0 contracts: bridge contract 1.7 (ATLAS `CONTRACT-1.7-behaviour.md`; 1.8 if another bridge change lands first),
  behaviour workbook v1 (LES `docs/integration/behaviour-dataset.md` with a synthetic fixture), the Admin side
  (LES `docs/integration/behaviour-admin.md`), dataset kind (this file).
- P1 kind (LES, decision G1): no migration; the Nexo API derives `datasetKind` from which lookup answered and refuses
  behaviour with 422 until P4; Nexo app `datasetKind` and message.
- P2 Atlas export: `tube_behaviour` in the status file (per token, issue, condition: cells in B1..B5, positions,
  minutes since first recording, group by the Atlas rule) and a second file `behaviour_export.sqlite`
  (transitions; capped cell sheet), both replaced whole under the same lock.
- P3 Admin build and publish: behaviour study dataset build (`PX-NN`, `D<day>`, blockers), `publish_behaviour_dataset`, study panel.
- P4 Nexo API: a behaviour session that never calls Team; endpoints for prepare, quality, shares, groups (median
  and range), pairs, transitions, cells; its own checkpoint member.
- P5 Nexo app: behaviour Prepare and check, library, chart builders (level 3 first, reusing the follow-up builders
  with a unit option), inspector Stats tab = median and range.
- P6 pilot: staging, then lab staff in production, then clients.

## Round answers

Coordinator answers per round live next to this file: `P0-ANSWERS.md`. They bind later work.

## How to report

End with: what you changed (files), how you checked it (commands and their results), what you could not check,
and open questions. Every factual claim with `path:line`. If something in this file is wrong, say so with evidence.
