# Behaviour workbook v1: the contract (campaign "Nexo for behaviour datasets", phase P0)

The file the Admin publishes for a **behaviour study dataset** (phase P3 writes it) and the Nexo API opens (phase P4
reads it). It is the only thing that crosses from the Admin to Nexo for behaviour. Shared context and the decisions
that are not reopened: `docs/integration/nexo-behaviour/CONTEXT.md`. Fixture: `tests/fixtures/behaviour-dataset-v1/`.

Words: **draw** = one blood sample of one patient on one day (one tube, one visit in the Admin). **Sample** = one draw
in one condition: the unit of this file, pooled over its wells and positions, never over draws (the Atlas pools the
positions of one sample and condition, never samples: ATLAS `app/lib/core/followup.ts:72`, `compare.ts:53`, as cited
by CONTEXT.md). **Cell** = one tracked neutrophil with one track behaviour B1..B5.

Citations: LES paths were re-read on this branch (base `946bcced`). ATLAS paths (under `projects/behaviour-atlas/`)
are CONTEXT.md's and were not re-checked at `b8540e39`, except `measureInfo.ts` (section 14, Q1).

Marks used below:
- **Default, pending Gerardo**: an open point of CONTEXT.md ("Open points"); written as the proposed default, not decided.
- **Default, pending coordinator**: a choice this contract had to make; see "Questions for the coordinator".

## 1. File, storage and integrity

- One `.xlsx` workbook (Office Open XML), stored like every lipid dataset: a frozen object in the Storage bucket
  `admin-files`, named by the dataset row's `storage_path`, its sha256 recorded on the row
  (`docs/integration/admin-nexo-open.md:3-10`). The workbook is never edited after it is stored; a change is a new version.
- The row is `admin.study_dataset` with `kind = 'behaviour'` (CONTEXT.md "Dataset kind"; reusing the table is
  **Default, pending Gerardo**). `Provenance.dataset_kind` must equal the row's `kind`.
- The reader downloads it, recomputes the sha256 of the downloaded bytes and refuses it when it differs from the row's,
  exactly as for lipids (`frontends/nexo-api/datasets.R:386-388`: HTTP 502 `dataset_integrity_failed`).
- Today's lipid reader refuses this file by construction: it requires the five lipid sheets first
  (`frontends/nexo-api/datasets.R:4`, `:33-35`) and an Abundance sheet starting with `Lipid` (`:41-42`). The kind
  check of P1 (422 `kind_not_supported`) comes before that, so a behaviour file never reaches Team.

## 2. Workbook layout and cell rules

Exactly five sheets, in this order, and no other sheet: **Provenance, Samples, Behaviours, Transitions, Cells**.

In every sheet:
- Row 1 is the header, with exactly the column names below, in that order, and nothing to their right.
- One record per row from row 2, no blank row between records, nothing below the last record.
- A cell is a **number** (an xlsx numeric cell), a **text** (shared or inline string), or **empty** (no cell). Dates,
  booleans, formulas, rich text and error cells are never written and a reader refuses them. "Integer" means a numeric
  cell holding a whole number (not the text `"12"`).
- No styles, merged cells, comments, hidden sheets, defined names or data validation.
- Text is UTF-8, trimmed, never empty (an absent value is an empty cell).

## 3. Sheets

### 3.1 Provenance

Two columns, `Key` and `Value`; one row per key, these nine keys in this order, each exactly once:

| Key | Type | Allowed values | Meaning |
|---|---|---|---|
| `dataset_kind` | text | `behaviour` | The dataset kind (CONTEXT.md "Dataset kind"). |
| `dataset_format` | integer | `1` | This contract. See section 10. |
| `study_code` | text | `STD` + 3 or more digits | The Admin study's code (`admin.study.code`, `db/admin/migrations/0043_followup_study.sql:32`), as lipid study datasets carry it (`frontends/admin/src/lib/study-dataset-build.ts:256`). |
| `study_version` | integer | >= 1 | The version of this study dataset (1, 2, ...). |
| `atlas_version` | text | 1-64 of `A-Z a-z 0-9 . _ + -` | The Atlas version the bridge export names (P2 defines its source). |
| `bridge_revision` | integer | >= 1 | Identifies the bridge export the build read. **Default, pending coordinator**: the `meta.status_seq` of that export (Q5). |
| `cells_per_sample_cap` | integer | >= 1; `400` | The most Cells rows one sample may have. **Default, pending Gerardo**: 400. |
| `min_cells_default` | integer | >= 1; `30` | Below this many cells a sample is "low": marked, never dropped (ATLAS `followup.ts:15`, `:228-242`, as cited by CONTEXT.md). |
| `built_at` | text | `YYYY-MM-DDTHH:MM:SSZ` (UTC) | When the bridge export was written: taken from the build's input, never from the clock, so the same input gives the same bytes (section 8). **Default, pending coordinator** (Q5). |

Signatures are not written in the file: the file is frozen before anyone signs, and signatures live on the dataset
row (one lab signature before a client sees it: **Default, pending Gerardo**).

### 3.2 Samples

One row per sample (one draw in one condition).

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | `S` + at least 3 digits: `S001`, `S002` ... in row order | Opaque id, unique in the file, meaningful only inside it. Never an Admin or Atlas sample code. |
| `draw_id` | text | `DR` + at least 3 digits: `DR001` ... | Opaque id of the draw; the two conditions of one blood sample share it (pairing, ATLAS `compare.ts:143-145`). **Default, pending coordinator**: added to the brief's list (Q4). |
| `patient` | text | `PX-01` ... `PX-99`, `PX-100` ... (`^PX-(0[1-9]\|[1-9][0-9]+)$`) | The client pseudonym of the patient (`frontends/admin/src/lib/pseudonym.ts:15-17`; `db/admin/migrations/0058_client_pseudonym.sql:72`). Never a patient code. |
| `group` | text | `Healthy donor`, `Hospitalized control`, `Severe sepsis`, `Septic shock`, `Diagnosis pending` | The Atlas diagnosis label sent over the bridge (`diagnosisOf`, ATLAS `app/lib/core/samples.ts:75`), or `Healthy donor`, or `Diagnosis pending`. One group per patient. Never from the Admin's clinical workbook or a file name. The three diagnosis strings are the brief's; to be checked against `diagnosisOf` (Q2). |
| `day` | integer or empty | 0 to 999, or empty | Days since the patient's first blood sample (day 0; ATLAS `app/lib/core/samples.ts:117-123`); the Admin's visit day, as the bridge label carries it (`docs/integration/admin-atlas-bridge.md:72`). Empty while the day is not known. Shown as `D<day>` (`frontends/admin/src/lib/study-dataset.ts:66`). |
| `condition` | text | 1-30 of `A-Z a-z 0-9 +` (`db/admin/migrations/0065_visit_conditions.sql:21-22`) | As named on the wells, for example `Vehicle`, `TL0259`. `Vehicle` is the reference condition when present; a draw need not have it. |
| `wells` | integer | >= 1 | Wells pooled into this sample. |
| `cells` | integer | >= 0 | Tracked cells with a track behaviour B1..B5, pooled over the wells, **before** the cell cap. Equals B1+...+B5 of Behaviours. |
| `minutes_since_first_recording` | integer | >= 0 | Minutes from the first recording of the draw (any condition) to the first recording of this condition; 0 for the condition recorded first. **Default, pending coordinator** (Q3). |

### 3.3 Behaviours

Exactly one row per Samples row, in the same order.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` | |
| `B1` ... `B5` | integer | >= 0 | Cell **counts** by track behaviour. Never shares, percentages or fractions: a reader computes shares as count / cells. |

Only B1..B5 (CONTEXT.md "Rules"), shown in Max's colours `--b1 #E8E654 --b2 #5EC468 --b3 #C780CF --b4 #DB5390
--b5 #5DACF5` (ATLAS `app/app/globals.css:13`, as cited). No B6..B8 column, ever.

### 3.4 Transitions

Exactly 25 rows per Samples row: `from` B1..B5 by `to` B1..B5, row-major (`B1→B1, B1→B2 ... B5→B5`), self transitions
included, zeros written; samples in Samples order.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` | |
| `from` | text | `B1`..`B5` | Window state before. |
| `to` | text | `B1`..`B5` | Window state after. |
| `count` | integer | >= 0 | Number of consecutive smoothed-window pairs from → to in the sample's tracks (ATLAS `app/lib/core/transitions.ts:23-39`, per sample `followup.ts:254`). |

These are **window behaviours, not track behaviours** (ATLAS `transitions.ts:16-17`): the sum of the counts has no
relation to `cells`, and a cell of track behaviour B2 can have windows in B4. Every plot of this sheet carries that note.

### 3.5 Cells

At most `cells_per_sample_cap` rows per sample, exactly `min(cells, cells_per_sample_cap)`; the rows of one sample
are contiguous, samples in Samples order.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` | |
| `cell_seq` | integer | 1, 2, ... contiguous within the sample | Position in the selection below. Not an Atlas track id. |
| `behaviour` | text | `B1`..`B5` | The cell's track behaviour. |
| `umap_x`, `umap_y` | number | finite | The cell's place on the Atlas map (ATLAS `migrations/0002_atlas.sql:30-43`). |
| the 27 measures | number or empty | finite; empty when the Atlas has no finite value | Per-track measures, by their Atlas names, in the Atlas order (below). |

The 27 measures, in order (ATLAS `app/lib/core/measureInfo.ts:9-38`; read from a copy of the Atlas that is **not**
`b8540e39`, so to be re-checked against that commit, Q1):
`TraveledDistance, MeanVelocity, StdVelocity, MaxVelocity, MinVelocity, CVvelocity, LinearDistance, Tortuosity,
MeanVolume, MeanSurfaceArea, MeanSphericity, MeanProlateEllipt, MeanOblateEllipt, MeanMajorAxis, MeanMidAxis,
MeanMinAxis, MeanAR1, MeanAR2, MeanAR3, AngleOfDirection_Sum, StdVolume, StdSurfaceArea, StdSphericity, StdMajorAxis,
StdMidAxis, StdMinAxis, AngleOfDirection_Std`.

Units are **not confirmed** by Max (ATLAS `measureInfo.ts:7`): the file carries none and every axis says "units not
confirmed" (**Default, pending Gerardo**). Values are written as the Atlas exports them; the build never rounds or
rescales them.

Selection (**Default, pending Gerardo**: cap 400, regular intervals, no randomness; the Atlas map's rule, ATLAS
`app/lib/server/patientData.ts:110-114`): take every cell of the sample with a track behaviour B1..B5 in the Atlas's
stable track order (P2 fixes it: run, then cell id); with `n` cells and cap `c`, keep all of them when `n <= c`, else
the cells at positions `floor(k * n / c)` for `k = 0 .. c-1`. `cell_seq` is `k + 1`. Cell plots are a picture of the
sample, not a statistic: medians and ranges of shares always come from Behaviours, never from Cells.

## 4. Identity and joins

- `sample_id` is unique in Samples. Every `sample_id` of Behaviours, Transitions and Cells is a Samples `sample_id`.
- Every sample has exactly one Behaviours row and exactly 25 Transitions rows; it has `min(cells, cap)` Cells rows
  (none when `cells = 0`).
- (`draw_id`, `condition`) is unique. All rows of one `draw_id` have the same `patient`, `group` and `day`.
- All rows of one `patient` have the same `group`.
- The patient is the subject: between groups each patient counts once, at the first day that has the condition
  (ATLAS `compare.ts:132-140`); between conditions both values come from the same draw (`draw_id`, `compare.ts:143-145`).

## 5. Invariants a reader checks

A reader (P4) checks every line below on every file before it serves anything; each failure has the code given, used
in section 7. `tests/fixtures/behaviour-dataset-v1/check.mjs` implements all of them (except the row's `kind`, which it cannot see).

| Code | Check |
|---|---|
| `sheets` | Exactly the five sheets, in order. |
| `header` / `extra_column` | Each header exactly as section 3; no value right of the last column. |
| `cell_type` | Only numbers, texts and empty cells. |
| `provenance_keys` | The nine keys, in order, once each. |
| `dataset_kind` | `behaviour`, and equal to the row's `kind`. |
| `dataset_format` | `1` (section 10). |
| `provenance_value` | Each Provenance value of the type and shape in 3.1. |
| `sample_id`, `sample_id_duplicate` | `S` + 3 or more digits; unique. |
| `draw_id`, `draw_condition_duplicate`, `draw_inconsistent` | Shape; (`draw_id`, `condition`) unique; one patient, group and day per draw. |
| `patient` | A pseudonym `PX-NN`. |
| `group`, `group_not_constant` | One of the five labels; one per patient. |
| `day` | Integer 0..999 or empty. |
| `condition` | 1-30 of `A-Z a-z 0-9 +`. |
| `wells`, `cells`, `minutes`, `count` | Integers: `wells >= 1`; `cells`, minutes and every count `>= 0`; in every draw one condition has minute 0. |
| `unknown_sample` | Every Behaviours, Transitions and Cells row names a Samples row. |
| `behaviours_rows`, `behaviour_sum` | One Behaviours row per sample; `B1 + ... + B5 = cells`. |
| `transitions_rows` | 25 rows per sample, in the order of 3.4, `from` and `to` in B1..B5. |
| `cells_rows`, `cell_seq`, `behaviour`, `cells_behaviour` | `min(cells, cap)` contiguous rows per sample, `cell_seq` 1..k, behaviour in B1..B5 only, and per sample no more cells of a behaviour than its Behaviours count. |
| `umap`, `measure` | `umap_x`, `umap_y` finite; a measure finite or empty. |
| `size` | Within the bounds of section 9. |
| `leak_*` | The privacy scan of section 6 finds nothing. |

The row order and the `S001...` numbering (section 8) are build rules; `check.mjs` checks them for the fixture, a
reader does not need to.

## 6. What is never in the file, and how the build blocks it

Never in the file: subject or patient codes, Admin or Atlas sample codes (`<order>-S<nnn>`), tube tokens
(`T-` + 5 of `BCDFGHJKLMNPQRSTVWXZ23456789`, ATLAS `app/lib/core/tubeToken.ts:3-13`, as cited by CONTEXT.md), collection or recording dates
and times (only `built_at`), file names (`.nd2` and the movie name `YYYYMMDD_<ID>_<assay>_<conditions>_<token>.nd2`,
`docs/integration/admin-atlas-bridge.md:85-86`), server paths, emails, people's names, and any clinical field beyond
`group` (CONTEXT.md "Rules"; client members only get pseudonymised versions, `0058_client_pseudonym.sql:491,508`).
The fixed layout is the first guard: there is no column where such a field could go, and a reader refuses any other
sheet or column.

The build (P3) writes the workbook, then holds it with blockers, as the lipid study build does
(`frontends/admin/src/lib/study-dataset-build.ts:264-265`), and publishes nothing while any blocker stands:
1. **Pseudonym collisions**: a `PX-NN` of the file spelled by one of the client's patient codes or terms
   (`pseudonymCollisions` / `collisionProblem`, `frontends/admin/src/lib/pseudonym.ts:76`, `:89`).
2. **Codes and terms anywhere**: the built bytes go through the shared identifier check against the client's patient
   codes and terms (`identifierHits` / `identifierProblem`, `frontends/admin/src/lib/identifier-check.ts:88`, `:164`),
   as `codeBlockers` does (`study-dataset-build.ts:159-167`). The behaviour sheets have no lipid exception: the check
   reads every text cell of them and every sheet name (`identifier-check.ts:126`, `:145-151`); numbers are never read.
3. **Missing patient or day** (as `blockersOf`, `study-dataset-build.ts:123-141`): a sample without a pseudonym holds
   the build; an empty `day` does **not** (it is allowed, section 3.2) but is listed for the lab.
4. **Behaviour-specific, new in P3**: any text cell matching a tube token, a date (`YYYY-MM-DD` or `YYYYMMDD`), a
   file name extension, an order sample code, an email or a path (the patterns of `check.mjs` `LEAKS`); a `group`
   outside the five labels; any B6..B8 state in the export; a sample over the cap; any invariant of section 5. These
   are blockers of the build, before the file is stored.

## 7. Reader errors

P4 answers, for a behaviour dataset, with the shapes the Nexo API already uses (`frontends/nexo-api/datasets.R:23-27`):

| HTTP | `reason` | When |
|---|---|---|
| 404 | `dataset_not_found` | No row for the caller (`datasets.R:356`, `:373`). |
| 502 | `dataset_integrity_failed` | The download is refused or its sha256 differs from the row's (`datasets.R:386-388`). |
| 422 | `kind_not_supported` | The row's kind is `behaviour` and the API has no behaviour reader yet (P1). |
| 422 | `dataset_invalid` | The file breaks the contract. The body adds `"check": "<code>"` (section 5) for the first failure and a plain `message` naming the sheet and row. **Default, pending coordinator** (Q9). |
| 422 | `dataset_format_unsupported` | `dataset_format` is not a format this reader knows (section 10). |

A behaviour session never goes through Team: no `MockShinySession` (`datasets.R:123-135`), no Team checkpoint
validation (`frontends/nexo-api/storage.R:221-240`).

## 8. Determinism

The same bridge input gives the same bytes and the same sha256. The build (and the fixture generator):
- Writes with `exceljs` 4.4.0, the writer the Admin already uses (`packages/admin-ingest/src/workbook.ts:74`,
  pinned in `packages/admin-ingest/package.json` and `frontends/admin/package.json:23`), `xlsx.writeBuffer()` with its
  default options (DEFLATE). One `addWorksheet` per sheet in section 2 order, one `addRow` per row, values as numbers
  or strings, `null` for an empty cell; nothing else.
- Fixes every timestamp at `built_at`: `workbook.created` and `workbook.modified`, and the zip entries' dates (jszip
  stamps each entry with the current time, so the write runs with the clock frozen at `built_at`; see `atFixedTime`
  in `tests/fixtures/behaviour-dataset-v1/generate.mjs`). `workbook.creator` and `lastModifiedBy` are the text
  `behaviour-dataset-v1`.
- Orders Samples by patient number, then `day` (empty last), then `draw_id`, then `condition` (`Vehicle` first, then
  by code point); `sample_id` is `S` + the row number padded to 3 digits; `draw_id` numbers the draws in the same
  order. Behaviours, Transitions and Cells follow Samples order. No set, map or hash iteration order reaches the file.
- Copies numbers as received (no rounding, no locale formatting).

P3's test: read the fixture's rows back and build them again; the bytes must equal the fixture's (same sha256).

## 9. Size bounds

**Default, pending coordinator** (Q6): Samples at most 1,000 rows; Cells at most `1,000 x cap` (400,000) rows, far
under the 1,048,575 data rows an xlsx sheet holds; the file at most 200 MB. The build blocks a version over any bound;
a reader refuses it (`size`). For scale: a cell row costs about 190 bytes compressed with 3 decimals (the fixture:
21,966 cells, 4.2 MB) and about 410 bytes at full double precision (same rows: 9.0 MB), so a full study at the cap is
about 165 KB per sample.

## 10. Versioning

- `dataset_format` is the contract version. It stays `1` while changes are only additions a v1 reader can ignore
  safely: **none** in v1, because a v1 reader refuses unknown sheets, columns and Provenance keys.
- Any change to a sheet, a column, a type, an allowed value, a Provenance key, the meaning of a value, the cell
  selection or the row order makes `dataset_format = 2`, with this file updated, a new fixture folder
  (`tests/fixtures/behaviour-dataset-v2/`) and a reader that accepts both before any v2 file is published.
- A new group label or a new condition name is not a format change only when the list it belongs to already allows
  it (conditions: any name of the pattern; groups: the fixed five, so a new group is a format change).
- `study_version` counts versions of one study's behaviour dataset; it is not the format.

## 11. Sheets and the plots of the three levels

Statistics are median and range only; never a test or a p-value (CONTEXT.md decision 3). Low samples (< 30 cells)
are marked, not dropped. "Diagnosis pending" never enters a group plot (decision 6).

| Sheet | Level 1: one patient at one visit | Level 2: groups of patients | Level 3: same patient over visits |
|---|---|---|---|
| Samples | Which draw and conditions, wells, cells, low mark | Group of each patient; the day per patient = first day with the condition (`compare.ts:132-140`); at least 3 patients to compare (`compare.ts:255`) | The days of the patient (D0, D2, D5), missing visits shown as missing |
| Behaviours | B1..B5 shares per condition (count / cells), Vehicle vs condition | Shares per patient → median and range per group | Shares by day: trajectories and change from D0, per condition |
| Transitions | 5x5 window matrix per condition (window note) | Per-patient matrices → median and range per cell of the matrix | Matrix by day |
| Cells | Cell map (umap_x, umap_y coloured B1..B5) and measures by behaviour | Not in v1 by default (Q8) | Cell map and measures by day |

## 12. The fixture

`tests/fixtures/behaviour-dataset-v1/`: `generate.mjs` (seed 0) writes `behaviour-dataset-v1.xlsx`; `check.mjs`
checks it against sections 2-9 and the cases it must cover; `README.md` has the commands and the sha256. Synthetic
only: 20 subjects PX-01..PX-20 (5 healthy donors, D0 only; 5 Hospitalized control, 5 Severe sepsis, 4 Septic shock with
D0, D2, D5 and some visits missing; PX-20 Diagnosis pending with a draw whose day is empty), conditions Vehicle and
TL0259, one draw with Vehicle only, 2 or 3 wells, four samples under 30 cells (one with none), ten above the cap of 400.

## 13. Open points written here as defaults (pending Gerardo; never decided here)

- Cells per sample: 400, regular intervals, no randomness (3.1, 3.5).
- One lab signature before a client sees the dataset (3.1; on the row, not in the file).
- Who prepares a client's dataset: same rule as lipids (`members_prepare`, `db/admin/migrations/0024_nexo_members_prepare.sql:16`); nothing in the file.
- Units of the 27 measures: not confirmed; the file carries none (3.5).
- Storage: `admin.study_dataset` with a `kind` column (1).

## 14. Questions for the coordinator

1. **The 27 measure names.** The ATLAS checkout is empty on this machine. The list in 3.5 is read from another copy
   of the Atlas (`projects/behaviour-atlas/app/lib/core/measureInfo.ts:9-38` in a repository whose history does not
   contain `b8540e39`; the file there was last changed in its commit `70f59bd3`). Lines 9-38 and line 7 match
   CONTEXT.md's citations, but someone with ATLAS at `b8540e39` must confirm the names and order. That copy also has a
   per-atlas unit switch (`measures.units`, `voxel_frame` or `um_min`, `measureInfo.ts:40-60`): should Provenance
   carry the atlas's `measures.units`? Default: not in v1.
2. **Group labels.** `diagnosisOf` (ATLAS `app/lib/core/samples.ts:75`) was not readable here. Are the strings
   exactly `Hospitalized control`, `Severe sepsis`, `Septic shock` (the brief's), and is the diagnosis per patient (the
   contract assumes one group per patient, `group_not_constant`)?
3. **`minutes_since_first_recording`.** Default: minutes from the draw's first recording (any condition) to this
   condition's first recording, so each draw has a 0. Is it rather minutes since the patient's first recording, or
   since the blood draw?
4. **`draw_id`.** Added so a reader can pair the two conditions of one blood sample even when `day` is empty. Keep it,
   or pair by (`patient`, `day`) and forbid two draws of one patient with an empty day?
5. **`bridge_revision` and `built_at`.** Default: both come from the bridge export P2 writes (`meta.status_seq` and
   `meta.written_at`), so the build is deterministic. A clock time in `built_at` would break "same input, same bytes".
6. **Size bounds and precision.** The Storage object limit of the Admin stack is not in this repository. Are 1,000
   samples and 200 MB right? Should P2 round the measures (for example to 6 significant digits, about half the size)?
   Default: no rounding.
7. **Empty or excluded values.** Can a track lack `umap_x`/`umap_y` or a measure (NaN, infinite)? Default: UMAP always
   present, a measure may be empty. Can a sample have 0 cells (the fixture has one)? Are tracks outside B1..B5 dropped
   by P2 before counting `cells`? Default: yes.
8. **Level 2 cell plots.** Pooling capped cells of several patients is not a per-patient statistic. Default: no
   group-level cell plot in v1.
9. **Error shape.** Reuse `dataset_invalid` with a `check` field (default) or one `reason` per check?
10. **Window size.** The transitions note names the window size in frames (ATLAS `transitions.ts:16-17`). Should
    Provenance carry `transition_window_frames`? Default: not in v1; the note says "window behaviour" without a size.
11. **Bridge contract number.** CONTEXT.md plans "bridge contract 1.6 (ATLAS)" for P0, but the Admin side is already
    v1.6 (`docs/integration/admin-atlas-bridge.md:1`, `:22`, migration 0064). The behaviour export is probably v1.7.

## 15. Corrections to CONTEXT.md

- `publish_study_dataset` starts at `db/admin/migrations/0048_study_dataset.sql:89`, not `:83` (`:83` is
  `admin.study_current_sources`); it ends at `:139`.
- ATLAS citations other than `measureInfo.ts:7` and `:9-38` could not be re-checked (see Q1).
