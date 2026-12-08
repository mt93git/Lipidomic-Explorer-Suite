# Behaviour workbook v1: the contract (campaign "Nexo for behaviour datasets", phase P0, round 2)

The file the Admin publishes for a **behaviour dataset** of a study (phase P3 writes it) and the Nexo API opens (phase
P4 reads it). It is the only thing that crosses from the Admin to Nexo for behaviour. Shared context:
`docs/integration/nexo-behaviour/CONTEXT.md`; binding answers and the 31 round 2 decisions:
`docs/integration/nexo-behaviour/P0-ANSWERS.md` (cited "decision N" below). The Admin side (table, versions, signature,
client listing, study inclusion, freshness) is `docs/integration/behaviour-admin.md`; the bridge as the Admin reads it is
`docs/integration/admin-atlas-bridge.md`, section "v1.7 behaviour". Fixture: `tests/fixtures/behaviour-dataset-v1/`.
The disposition of every round 1 finding is the table at the end (section 16).

Words: **draw** = one blood sample of one patient (one visit of the Admin, one tube token). **Sample** = one draw in one
condition: the unit of this file, pooled over its recording positions, never over draws (the Atlas pools the positions of
one sample and condition, never samples: ATLAS `app/lib/core/followup.ts:72`, `compare.ts:53`). **Cell** = one tracked
neutrophil with one track behaviour B1..B5. **Undated draw** = a draw whose `day` is empty: a healthy donor's draw (a
donor's visit has no study day, `frontends/admin/src/lib/study-view.ts:99-100`) or a patient's draw whose day is still
pending (`db/admin/migrations/0045_patient_clinical.sql:6-7`).

Citations: LES paths re-read on this branch (`768a7fb3`). ATLAS paths are under `projects/behaviour-atlas/` and were read
at `b8540e39` in a read-only mirror for `app/lib/core/atlasExport.ts:13-20`, `diagnosis.ts:5`, `measureInfo.ts:9-38`,
`:40-60`, `app/lib/server/patientData.ts:110`, `:114-118`, `app/lib/core/labNaming.ts:7`, `compare.ts:138-145`, `:255`,
`followup.ts:14-15`, `:139`, `:151-158`; the other ATLAS citations are CONTEXT.md's.

## 1. File, storage and integrity

- One `.xlsx` workbook (Office Open XML), stored like every Admin dataset: a frozen object in the Storage bucket
  `admin-files`, named by its row's `storage_path`, its sha256 recorded on the row (`docs/integration/admin-nexo-open.md:3-10`).
  The workbook is never edited after it is stored; a change is a new version.
- The row is a version of `admin.behaviour_dataset`, the behaviour datasets' own table (decision 1;
  `docs/integration/behaviour-admin.md` section 2), never a row of `admin.study_dataset`. Nexo learns the kind from the
  Admin's answer (`dataset_kind = 'behaviour'`, section 12); `Provenance.dataset_kind` must equal it.
- The reader downloads the file, recomputes the sha256 of the downloaded bytes and refuses it when it differs from the
  row's, exactly as for lipids (`frontends/nexo-api/datasets.R:385-388`: HTTP 502 `dataset_integrity_failed`).
- The file is under 80 MiB (83,886,080 bytes), so the Nexo API's 90 MiB download cap
  (`frontends/nexo-api/datasets.R:259`, `:333`, `:512`) never cuts it (decision 26; section 9).
- Today's lipid reader refuses this file by construction: it requires the five lipid sheets first
  (`frontends/nexo-api/datasets.R:32-35`) and an Abundance sheet starting with `Lipid` (`:40-42`). The kind check of P1
  (422 `kind_not_supported`) comes before both, so a behaviour file never reaches Team.

## 2. Package, layout and cell rules

Exactly six sheets, in this order, none hidden: **Provenance, Samples, Behaviours, Transitions, Cells, Background**.

The package holds only these parts: `[Content_Types].xml`, `_rels/.rels`, `docProps/app.xml`, `docProps/core.xml`,
`xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/styles.xml`, `xl/theme/theme1.xml`, `xl/sharedStrings.xml` and
`xl/worksheets/sheet1.xml` .. `sheet6.xml` (folder entries are allowed and carry nothing). No comments, drawings,
custom properties, macros, external links, printer settings, defined names, merged cells, data validation, hyperlinks
or conditional formats. Document metadata (decision 28): `dc:creator` and `cp:lastModifiedBy` are the text
`behaviour-dataset-v1`; `dcterms:created` and `dcterms:modified` are `1980-01-01T00:00:00Z`; every other element of
`docProps/core.xml` is empty; `Company`, `Manager` and `HyperlinkBase` of `docProps/app.xml` are empty and its part
titles are the six sheet names. The only instant in the file is `Provenance.bridge_written_at`.

In every sheet:
- Row 1 is the header, with exactly the column names below, in that order, and nothing to their right.
- One record per row from row 2, no blank row between records, nothing below the last record.
- A cell is a **number** (an xlsx numeric cell), a **text** (shared or inline string) or **empty** (no cell). Dates,
  booleans, formulas, rich text and error cells are never written and a reader refuses them. "Integer" means a numeric
  cell holding a whole number (never the text `"12"`); an on/off value is the text `on` or `off`.
- Text is UTF-8, trimmed and never empty (an absent value is an empty cell).

## 3. Sheets

### 3.1 Provenance

Two columns, `Key` and `Value`; one row per key, these fifteen keys in this order, each exactly once. Rows 2 and 3 are
always `dataset_kind` and `dataset_format`, so any future format can be recognised before its layout is read (section 7).

| Key | Type | Allowed values | Source and meaning |
|---|---|---|---|
| `dataset_kind` | text | `behaviour` | Equals the Admin's `dataset_kind` for the row (section 12). |
| `dataset_format` | integer | `1` | This contract (section 10). |
| `study_code` | text | `STD` + 3 or more digits | The study's code (`admin.study.code`, `db/admin/migrations/0043_followup_study.sql:32`). |
| `study_version` | integer | >= 1 | The behaviour version of this study (1, 2, ...), counted within behaviour only (decision 1). |
| `atlas_version` | integer | >= 1 | The Atlas's integer id of the active atlas version, as the bridge sends it (decision 19); never a label. |
| `bridge_publication_id` | text | a lowercase UUID (`8-4-4-4-12` hex) | The `publication_id` both bridge files carried (decision 8): which publication this version was built from. Its exact generation is the Atlas contract's. |
| `bridge_written_at` | text | `YYYY-MM-DDTHH:MM:SS.sssZ` | The bridge pair's `written_at`, ISO 8601 UTC with milliseconds (decision 8), copied, never the clock. |
| `cells_per_sample_cap` | integer | `400` | The most Cells rows one sample has (CONTEXT.md decision of 2026-12-08). Any other value is a format change. |
| `background_cap` | integer | `2000` | The most Background rows (P0-ANSWERS round 1, atlas background). |
| `min_cells_default` | integer | 1 to 400 | The Atlas's low threshold as the bridge sends it (setting `followup.min_cells`, default 30, ATLAS `followup.ts:14-15`): below it a sample is "low", marked and never dropped. |
| `transition_window_frames` | integer | >= 1 | The window size, in frames, of the windows the Transitions counts come from (decision 16). |
| `transition_smoothing` | text | `on`, `off` | Whether those window states were smoothed (decision 16). |
| `measure_units` | text | `voxel_frame`, `um_min` | The atlas setting `measures.units` (ATLAS `measureInfo.ts:40-60`); Nexo shows the Atlas's own description for it and never adds units (P0-ANSWERS round 1, answer 1). |
| `missing_measures` | text or empty | measure names of section 3.5, comma-separated, no spaces, in the Atlas order | Measures the active atlas version does not declare; each such column is empty in every Cells row. Empty: none. |
| `draws_withheld` | integer | >= 0 | Draws of this study that the bridge withheld as a whole, with a per-token reason (decisions 10 and 20); they have no Samples row. The reasons are listed for the lab in the Admin, never here. |

Signatures are not written in the file: the file is frozen before anyone signs; the one lab signature is recorded on
the version, bound to this file's sha256 (decision 2; `docs/integration/behaviour-admin.md` section 4).

### 3.2 Samples

One row per sample (one draw in one condition). Columns marked "per draw" hold the same value on every row of a draw.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | `S` + at least 3 digits: `S001`, `S002` ... in row order | Opaque id, unique in the file, meaningful only inside it. Never an Admin or Atlas sample code. |
| `draw_id` | text | `DR` + at least 3 digits: `DR001` ... in order of first appearance | Opaque id of the draw (per draw); pairs the conditions of one blood sample even when `day` is empty (ATLAS `compare.ts:143-145`). |
| `draw_order` | integer | 1, 2, ... per patient, contiguous | Per draw. The patient's draws in order: numbered days ascending, then undated draws; ties by reception date, then by tube token (decision 21). Carries no date. |
| `patient` | text | `^PX-(0[1-9]\|[1-9][0-9]+)$` | The client pseudonym of the visit's patient (`admin.client_pseudonym`, `db/admin/migrations/0058_client_pseudonym.sql:9-18`; shape `frontends/admin/src/lib/pseudonym.ts:17`). Never a patient code. |
| `group` | text | `Healthy donor`, `Hospitalized control`, `Infection without sepsis`, `Severe sepsis`, `Septic shock`, `Flu A`, `Diagnosis pending` | Per draw: the Atlas diagnosis label sent over the bridge for this token (decisions 6 and 12; ATLAS `atlasExport.ts:13-20` and `diagnosis.ts:5`). A patient's draws may carry different groups. A new label is a contract change. |
| `group_status` | text | `single`, `mixed` | Per draw. `mixed`: the Atlas runs of this token disagreed on the group, so `group` is `Diagnosis pending` (decision 20). |
| `day` | integer or empty | 0 to 999, or empty | Per draw: the Admin's `visit.day` (decision 5), days since the patient's first blood sample. Empty for an undated draw. Shown as `D<day>`. |
| `condition` | text | `^[A-Za-z0-9+]{1,30}$`, at least one letter (section 6) | The bridge condition (decision 11). Every control crosses as `Control`, the reference condition; a draw need not have it. |
| `conditions_filmed` | integer | >= the draw's row count, <= 99 | Per draw: how many conditions the Atlas filmed for this token after the control mapping (decision 14). Above the row count: that many conditions were withheld or had no cell. |
| `positions` | integer | >= 1 | Recording positions (Atlas runs) pooled into this sample (decision 13); not physical wells. |
| `movies` | integer | 1 to `positions` | Distinct movies (credited uploads) with a counted position here. |
| `cells` | integer | >= 1 | Tracked cells with a track behaviour B1..B5, pooled over the positions, **before** the cap. Equals B1+...+B5 of Behaviours. A condition with 0 cells is not exported (decision 17). |
| `minutes_since_first_recording` | integer or empty | >= 0 | Minutes from the subject's first recording of that lab day to this condition's first recording (P0-ANSWERS round 1, answer 3; ATLAS `app/lib/core/explore.ts:574-582`). Empty when the acquisition time is unknown or the sample's recordings span more than one clock group (decision 18). |
| `transitions_status` | text | `ok`, `missing` | `ok`: the sample has its 25 Transitions rows. `missing`: the Atlas could not compute them; the sample has no Transitions row, never zeros (decision 15). |

### 3.3 Behaviours

Exactly one row per Samples row, in the same order.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` | |
| `B1` ... `B5` | integer | >= 0 | Cell **counts** by track behaviour. Never shares: a reader computes a share as count / `cells`. |

Only B1..B5 (CONTEXT.md "Rules"), shown in Max's colours `--b1 #E8E654 --b2 #5EC468 --b3 #C780CF --b4 #DB5390
--b5 #5DACF5` (ATLAS `app/app/globals.css:13`). No B6..B8 column, ever.

### 3.4 Transitions

For every sample with `transitions_status = ok`, exactly 25 rows: `from` B1..B5 by `to` B1..B5, row-major (`B1→B1,
B1→B2 ... B5→B5`), self transitions included, zeros written; samples in Samples order. A sample with
`transitions_status = missing` has none.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` whose status is `ok` | |
| `from` | text | `B1`..`B5` | Window state before. |
| `to` | text | `B1`..`B5` | Window state after. |
| `count` | integer | >= 0 | Consecutive window pairs from → to in the sample's tracks, with the window size and smoothing of Provenance (ATLAS `app/lib/core/transitions.ts:23-39`, per sample `followup.ts:254`). |

These are **window behaviours, not track behaviours** (ATLAS `transitions.ts:16-17`): their sum has no relation to
`cells`. Every plot of this sheet carries that note with the window size and smoothing. A `from` row whose 5 counts sum
to 0 has **no windows**: it has no row shares (section 11), never shares of 0 (decision 15).

### 3.5 Cells

Exactly `min(cells, cells_per_sample_cap)` rows per sample; the rows of one sample are contiguous, samples in Samples
order. When `cells <= cap` every cell is present, so the sample's Cells rows count exactly its Behaviours counts.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `sample_id` | text | a Samples `sample_id` | |
| `cell_seq` | integer | 1, 2, ... contiguous within the sample | Position in the selection below (the bridge's 1-based `seq`). Never an Atlas track id. |
| `behaviour` | text | `B1`..`B5` | The cell's track behaviour. |
| `umap_x`, `umap_y` | number or empty | finite; both or neither | The cell's place on the atlas map, in atlas coordinates (ATLAS `app/migrations/0002_atlas.sql:30-43`), 3 decimals. Empty when the Atlas has none. |
| the 27 measures | number or empty | finite, 4 significant digits; empty when the Atlas has no finite value | Per-track measures, by their Atlas names, in the Atlas order (below). |

The 27 measures, in order (ATLAS `app/lib/core/measureInfo.ts:9-38`, confirmed at `b8540e39`): `TraveledDistance,
MeanVelocity, StdVelocity, MaxVelocity, MinVelocity, CVvelocity, LinearDistance, Tortuosity, MeanVolume,
MeanSurfaceArea, MeanSphericity, MeanProlateEllipt, MeanOblateEllipt, MeanMajorAxis, MeanMidAxis, MeanMinAxis, MeanAR1,
MeanAR2, MeanAR3, AngleOfDirection_Sum, StdVolume, StdSurfaceArea, StdSphericity, StdMajorAxis, StdMidAxis, StdMinAxis,
AngleOfDirection_Std`. Units are **not confirmed** (ATLAS `measureInfo.ts:7`): the file carries none; Nexo shows the
Atlas's description for `measure_units` and "units not confirmed" for volume and shape measures.

Selection, one rule on both sides (decision 25): the sample's tracks with a behaviour B1..B5, **ordered by Atlas track
id**, reduced with `evenSubsample` to the cap (with `n` tracks and cap `c`: all of them when `n <= c`, else the tracks at
positions `floor(k * n / c)` for `k = 0 .. c-1`, the first always in, no randomness; ATLAS
`app/lib/server/patientData.ts:114-118`). `cell_seq` is `k + 1`. The Atlas makes the selection and rounds the values
(P0-ANSWERS round 1, answer 6); the Admin copies the rows as received. Cell plots are a picture of the sample, never a
statistic of shares: shares always come from Behaviours.

### 3.6 Background

The grey atlas cloud the cell map is drawn over (P0-ANSWERS round 1, atlas background): at most `background_cap` rows,
one per atlas cell, with no subject information. Once per file, the same for every sample.

| Column | Type | Allowed values | Meaning |
|---|---|---|---|
| `seq` | integer | 1, 2, ... contiguous | Position in the selection. Never an Atlas track id. |
| `behaviour` | text | `B1`..`B5` | The atlas cell's track behaviour. |
| `umap_x`, `umap_y` | number | finite, 3 decimals | Atlas coordinates, on the same scale as Cells. |

Selection (decision 25): the active atlas's cells, those without a finite map position dropped first, ordered by atlas
track id, `evenSubsample` to 2,000 (ATLAS `patientData.ts:110`, `:114-118`), `seq` 1-based.

## 4. Identity, joins and the selection rules readers apply

- `sample_id` is unique in Samples. Every `sample_id` of Behaviours, Transitions and Cells is a Samples `sample_id`.
- Every sample has exactly one Behaviours row, 25 Transitions rows when `transitions_status = ok` and none otherwise,
  and `min(cells, cap)` Cells rows (at least one, since `cells >= 1`).
- (`draw_id`, `condition`) is unique. All rows of one `draw_id` share `patient`, `draw_order`, `group`, `group_status`,
  `day` and `conditions_filmed`; `conditions_filmed` is at least the draw's row count.
- Per patient, `draw_order` numbers the draws 1..k without gaps; numbered days rise with `draw_order` and undated draws
  come after every numbered day.
- **One draw per patient and numbered day** (decision 24): (`patient`, `day`) is unique among draws with a `day`, as
  the Admin's `UNIQUE (patient_id, day)` (`db/admin/migrations/0043_followup_study.sql:75`). Undated draws are not
  constrained (several per patient, `0045_patient_clinical.sql:6-7`).
- The patient is the subject. Which draw each level uses (decisions 22 and 23; section 11 gives the statistics):
  - **Between groups**, for a condition `c`: each patient's first draw by `draw_order` that has `c` (the Atlas rule,
    ATLAS `compare.ts:138-140`), dated or not, so a donor with no day still counts once. The patient's group there is
    that draw's `group`; a patient whose chosen draw is `Diagnosis pending` is out of the group plot and counted apart.
  - **Response to the condition** (`c` against `Control`): each patient's first draw by `draw_order` that has both
    (ATLAS `pairSample`, `compare.ts:143-145`), and its group.
  - **Over visits**: numbered days only (D0, D2, D5 ...), one draw per day. Undated draws are listed apart, by
    `draw_order`, never placed on the day axis.
  This is the follow-up rule (first draw with the condition), not the Atlas's "Between diseases" view, which first fixes
  each subject's disease from its first sample (ATLAS `compare.ts:402-414`); the two can differ (SOL-12).

## 5. Invariants a reader checks

A reader (P4) checks every line below on every file before it serves anything, in the precedence of section 7; each
failure has the code given. `tests/fixtures/behaviour-dataset-v1/check.mjs` implements all of them (except equality with
the row's `dataset_kind`, which it cannot see), and `check-mutations.mjs` shows twelve of them refusing a broken copy.

| Code | Check |
|---|---|
| `xlsx` | The bytes open as an xlsx package. |
| `provenance_keys` | The first sheet is Provenance with `dataset_kind` and `dataset_format` in rows 2 and 3; then the fifteen keys, in order, once each. |
| `dataset_format_unsupported` (its own reason) | `dataset_format` is not `1` (section 10). |
| `dataset_kind` | `behaviour`, and equal to the Admin's `dataset_kind`. |
| `package_part`, `metadata` | Only the parts of section 2; no defined names, merged cells, validation, links or drawings; the document metadata of section 2. |
| `sheets`, `header`, `extra_column`, `blank_row` | The six sheets in order, none hidden; each header exactly as section 3; nothing right of the last column; no blank row. |
| `cell_type` | Only numbers, trimmed non-empty texts and empty cells; no formula, rich text, date, boolean or error. |
| `provenance_value` | Each Provenance value of the type and values of 3.1 (`cells_per_sample_cap` 400, `background_cap` 2000). |
| `sample_id`, `sample_id_duplicate` | `S` + 3 or more digits; unique. |
| `draw_id`, `draw_condition_duplicate`, `draw_inconsistent` | Shape; (`draw_id`, `condition`) unique; the per-draw columns equal within a draw. |
| `draw_order`, `day_duplicate` | 1..k per patient, numbered days rising with it, undated after; one draw per patient and numbered day. |
| `patient`, `group`, `group_status`, `day` | Pseudonym shape; one of the seven groups; `single` or `mixed` (`mixed` only with `Diagnosis pending`); 0..999 or empty. |
| `condition`, `condition_text` | The alphabet and length; at least one letter, not record-number-like, no month-name date (section 6). |
| `conditions_filmed`, `positions`, `movies`, `cells`, `minutes`, `transitions_status` | As 3.2: `conditions_filmed` >= the draw's rows; `positions >= 1`; `1 <= movies <= positions`; `cells >= 1`; minutes >= 0 or empty; `ok` or `missing`. |
| `unknown_sample` | Every Behaviours, Transitions and Cells row names a Samples row. |
| `behaviours_rows`, `count`, `behaviour_sum` | One Behaviours row per sample; counts integers >= 0; `B1 + ... + B5 = cells`. |
| `transitions_rows` | 25 rows in the order of 3.4 for `ok`, none for `missing`. |
| `cells_rows`, `cell_seq`, `behaviour`, `cells_behaviour` | `min(cells, cap)` rows per sample, `cell_seq` 1..k, B1..B5 only; per behaviour no more cells than Behaviours counts, and exactly as many when `cells <= cap`. |
| `umap`, `measure`, `missing_measure` | Cells: `umap_x`, `umap_y` both finite or both empty; a measure finite or empty; a measure of `missing_measures` empty. Background: both finite. |
| `background_rows`, `seq` | At most `background_cap` rows; `seq` 1..n. |
| `size` | Section 9. |

The row order, the `S001` / `DR001` numbering, the rounding and the zip entry dates (section 8) are build rules:
`check.mjs` checks them (codes `order`, `rounding`, `zip_date`); a reader does not need to.

## 6. Privacy: what is never in the file, and which checks apply where

Never in the file: subject or patient codes, Admin or Atlas sample codes (`<order>-S<nnn>`), tube tokens and issues,
visit or patient ids, collection, recording or reception dates and times (only `bridge_written_at`), the Admin's
registry revision, file names, server paths, emails, people's names, and any clinical field beyond `group` (CONTEXT.md
"Rules"; client members only get pseudonymised versions, `db/admin/migrations/0058_client_pseudonym.sql:491`, `:508`).
The fixed layout is the first guard: there is no column for any of them, and a reader refuses any other sheet, column
or package part.

**Which cells are free text** (decision 28). Only `Samples.condition`. Every other text cell has a fixed vocabulary or
shape (`B1`..`B5`, the seven groups, `single`/`mixed`, `ok`/`missing`, `on`/`off`, the units, measure names,
`PX-NN`, `S001`, `DR001`, `STD001`, a UUID, an ISO instant) and is checked by its shape only. The identifier checks are
never run on those columns, so a client whose patient is coded `B-1`, `S-001` or `DR-001` is not blocked by `B1`,
`S001` or `DR001` (NEON-16). The document metadata (section 2) is the other place text could hide, and it is fixed.

**Build blockers (P3, before the file is stored; `docs/integration/behaviour-admin.md` section 3):**
1. Every condition: the closed alphabet `^[A-Za-z0-9+]{1,30}$` (`db/admin/migrations/0065_visit_conditions.sql:20-22`),
   at least one letter (a number alone could equal a legacy bare-number patient code that the shared check ignores,
   `frontends/admin/src/lib/identifier-check.ts:37-42`), not record-number-like (`looksLikeRecordNumber`,
   `frontends/admin/src/lib/atlas-file-name.ts:20-22`), no month-name date (`01Mar2099`), not a tube token without its
   hyphen, and not carrying one of the client's patient codes or terms (`carriesCode` with `keysOf`,
   `frontends/admin/src/lib/identifier-check.ts:38-61`, called on the condition texts only, with no order codes, so
   nothing is stripped before reading). A condition the Atlas let through that fails any of these blocks the build
   (the bridge should already have withheld it, decision 11).
2. Pseudonym collisions: a `PX-NN` of the file spelled by one of the client's patient codes or terms
   (`pseudonymCollisions` / `collisionProblem`, `frontends/admin/src/lib/pseudonym.ts:76`, `:89`), re-checked in SQL when
   the build is attested (`db/admin/migrations/0059_client_publication_checks.sql:378-404`).
3. The package and metadata of section 2, every invariant of section 5, and the size bound of section 9.
4. A sample without a pseudonym holds the build (as `blockersOf`, `frontends/admin/src/lib/study-dataset-build.ts:123-141`);
   an empty `day` does not (it is allowed) and is listed for the lab.
Messages of these blockers name the sheet, row and column, never the offending text (the lab sees the visit in Admin).

**Reader (P4):** it cannot know the client's codes, so it checks the shapes of section 5 only, including
`condition_text` and the package and metadata checks.

## 7. Reader: format dispatch, precedence and errors

**Precedence.** P4 stops at the first failure, in this order: (1) the Admin row for the caller and its `dataset_kind`;
(2) download and sha256; (3) the bytes open as xlsx (`xlsx`); (4) the format probe: the first sheet is Provenance and rows
2 and 3 are `dataset_kind` and `dataset_format` (`provenance_keys`); a `dataset_format` other than 1 answers
`dataset_format_unsupported` before any layout check, so a v2 file is never reported as a broken v1; (5) `dataset_kind`
equals the row's; (6) package parts and metadata; (7) sheets, headers, cell types; (8) Provenance values; (9) Samples,
Behaviours, Transitions, Cells, Background, row by row, column by column; (10) the cross-sheet checks of section 4.

**Errors**, with the shapes the Nexo API already uses: Admin-side failures are `{"error": <code>, "message": <code>}`
(`api_dataset_admin_fail`, `frontends/nexo-api/datasets.R:252-255`, answered at `:546-548`); a 422 is
`{"error": "unprocessable", "reason": ..., "message": ...}` plus fields (`api_dataset_fail`, `datasets.R:23-27`).

| HTTP | Body | When |
|---|---|---|
| 404 | `error: dataset_not_found` | No row for the caller (`datasets.R:356`, `:373`). |
| 502 | `error: dataset_integrity_failed` | The download is refused or its sha256 differs from the row's (`datasets.R:385-388`). |
| 503 | `error: admin_datasets_unavailable` | The Admin cannot be read, or the response exceeds the 90 MiB cap (`datasets.R:259`, `:311`, `:333-335`). |
| 422 | `reason: kind_not_supported` | The row's `dataset_kind` is `behaviour` and the API has no behaviour reader yet (P1). |
| 422 | `reason: dataset_format_unsupported` | Step (4). |
| 422 | `reason: dataset_invalid`, `check`, `sheet`, `row`, `column` | Any other failure of section 5. |

**Never a cell value** (decision 27): `message` is a fixed text per check code, and `sheet`, `row` and `column` are the
contract's own names and a row number; nothing read from the file is repeated (not a condition, a patient, a key, a sheet
name, a header or a metadata value). Logs follow the same rule.

A behaviour session never goes through Team: no `MockShinySession` (`datasets.R:123-135`), no Team checkpoint
validation (`frontends/nexo-api/storage.R:221-240`).

## 8. Determinism and build rules

The same inputs (the Admin snapshot and the bridge pair) give the same bytes and the same sha256. The build (and the
fixture generator):
- Writes with `exceljs` 4.4.0, the writer the Admin already uses (`packages/admin-ingest/src/workbook.ts:74`; lockfiles
  `packages/admin-ingest/package-lock.json`, `frontends/admin/package-lock.json`): one `addWorksheet` per sheet in
  section 2 order, one `addRow` per row, values as numbers or strings, `null` for an empty cell; `creator` and
  `lastModifiedBy` `behaviour-dataset-v1`; `created` and `modified` 1980-01-01T00:00:00Z.
- **Fixes the zip entry dates explicitly** (decision 30): the bytes `writeBuffer` returns are copied, entry by entry in
  the same order, into a new zip (jszip 3.10.2) with `date` 1980-01-01T00:00:00Z on every entry, no folder entries,
  DEFLATE level 6. The process clock is never read and never frozen (`withFixedEntryDates` in
  `tests/fixtures/behaviour-dataset-v1/generate.mjs`), so two concurrent builds cannot stamp each other.
- Orders Samples by **patient number** (numeric: PX-19 before PX-100), then `draw_order`, then `condition` (`Control`
  first, then by code point, never by locale). `draw_order` per patient: numbered days ascending, undated after them,
  ties by `received_on`, then by tube token, code point (decision 21). `draw_id` numbers the draws in Samples order and
  `sample_id` the rows. Behaviours, Transitions and Cells follow Samples order; Background follows `seq`. No set, map
  or hash iteration order reaches the file; nothing depends on database row order.
- Copies numbers as received: the Atlas rounds map coordinates to 3 decimals and measures to 4 significant digits
  (P0-ANSWERS round 1, answer 6; the tie rule is the Atlas contract's). The build checks the rounding and blocks a value
  that is not rounded.

P3's test: build from `tests/fixtures/behaviour-dataset-v1/bridge-input.json` (a synthetic Admin snapshot and bridge
pair) and compare with the fixture's bytes (same sha256). `check.mjs` already re-derives every row of the fixture from
that input with its own code: study inclusion, token and issue matching, pseudonyms, `draw_order`, condition order and
the cell and background selections.

## 9. Size bounds

The file is under **80 MiB** (83,886,080 bytes) (decision 26); Samples at most 1,000 rows; Cells at most
`1,000 x 400` rows; Background at most 2,000 rows. The build blocks a version over any bound (it never drops cells to
fit); a reader refuses it (`size`). Scale: a Cells row costs about 186 bytes compressed at the agreed rounding (the
fixture: 6,392 cells in 1,186 KB of its 1,288 KB), so 1,000 samples at the cap make about 71 MiB.

## 10. Versioning

- `dataset_format` is the contract version. It stays `1` while changes are only additions a v1 reader can ignore
  safely: **none** in v1, because a v1 reader refuses unknown sheets, columns, parts and Provenance keys.
- Any change to a sheet, a column, a type, an allowed value (a new group label included), a Provenance key, the cap, the
  meaning of a value, the cell or background selection or the row order makes `dataset_format = 2`, with this file
  updated, a new fixture folder (`tests/fixtures/behaviour-dataset-v2/`) and a reader that accepts both before any v2
  file is published. Rows 2 and 3 of Provenance keep their place in every format.
- A new condition name is not a format change: conditions are any name of the alphabet of section 6.
- `study_version` counts behaviour versions of one study; it is not the format and never shares numbers with the
  study's lipid versions (decision 1).

## 11. Statistics in Nexo, defined once (decision 29)

Median and range only; never a test or a p-value (CONTEXT.md decision 3). The same valid file gives one answer.
- **Share** of behaviour `b` in a sample: `count_b / cells` (`cells >= 1`), in double precision, shown in percent;
  rounding is for display only.
- **Median** of `n` values: the middle value after sorting, or the mean of the two middle values when `n` is even (R
  `median()`, `quantile(type = 7)` at 0.5, d3 `median`). **Range**: the smallest and the largest value. No other
  percentile.
- **Low samples** (`cells < min_cells_default`) are included in every median and range and marked (as the Atlas's day
  medians keep them, ATLAS `followup.ts:228-242`); never dropped.
- **Fewer than 3 patients** with a value in a group (or 3 complete pairs, for a response): the points are drawn, no
  median or range, with the note "fewer than 3 patients" (the Atlas's threshold `MIN_SUBJECTS`, ATLAS
  `compare.ts:255`, is a warning there and a "no summary" here).
- **Diagnosis pending** never enters a group plot (decision 6); such patients are counted apart.

| Sheet | Level 1: one patient, one draw | Level 2: groups of patients | Level 3: same patient over visits |
|---|---|---|---|
| Samples | The draw's conditions, positions, movies, cells, low mark, minutes; withheld conditions (`conditions_filmed` above the rows), `group_status` | Per patient and condition the draw of section 4 and its group | Numbered days only (D0, D2, D5), missing visits shown as missing; undated draws listed apart |
| Behaviours | Shares per condition, `Control` vs condition | Per group: median and range over patients of the share. Response: per patient `share(c) - share(Control)` in percentage points, then median and range per group | Shares by day per condition; change from D0 = `share(day) - share(D0)` in percentage points, only for a patient with a D0 sample in that condition (no D0: no change shown, never imputed); day medians over the patients with that day |
| Transitions | Row shares `count / row sum` per `from` row with a sum above 0; "no windows" otherwise; window note | Per patient (section 4 draw, status `ok`) row shares; per matrix cell median and range over the patients that have that `from` row; `missing` samples counted apart | Matrix by day, same rules |
| Cells, Background | Cell map (Cells coloured B1..B5 over the Background in grey) and measures by behaviour (median and range of the selected cells, labelled "of up to 400 cells") | Not in v1 (P0-ANSWERS round 1, answer 8) | Cell map and measures by day |

## 12. How Nexo carries the dataset kind (decision 31)

The Nexo API session already has a field `kind` meaning `legacy` or `collab` (`frontends/nexo-api/session.R:594`,
`:644`), and the reopen RPC's audit event uses `kind` for order or study (`db/admin/migrations/0060_nexo_staff_reopen.sql:32`,
`:38`, `:47`). The dataset's kind is therefore **never** called `kind` outside SQL table columns:
- Admin: the Nexo functions return a last column `dataset_kind` (`lipidomics` or `behaviour`;
  `docs/integration/behaviour-admin.md` section 6).
- Nexo API (R): read into `datasetKind` on the dataset row and the session's dataset; `s$kind` stays legacy/collab,
  untouched. A missing `datasetKind` means `lipidomics` and takes today's path.
- Nexo app (TypeScript): `datasetKind?: 'lipidomics' | 'behaviour'` on the session's dataset and on listing rows; the
  workbook's `Provenance.dataset_kind` must equal it. Checkpoints of behaviour sessions carry `datasetKind` in their own
  member (P4).

## 13. The fixture

`tests/fixtures/behaviour-dataset-v1/` (README there): `bridge-input.json` (synthetic Admin snapshot and bridge pair),
`generate.mjs` (seed 0) builds `behaviour-dataset-v1.xlsx` from it with the rules of section 8; `check.mjs` checks the
workbook against sections 2-9, re-derives every row from the input, runs a leak test against every identifier of the
input and lists the cases covered; `check-mutations.mjs` shows twelve refusals without echoed values. Cases: undated
donor draws, a donor with two undated draws, a patient with an undated draw after its numbered days, PX-100 after PX-19,
a withheld condition, a single-condition draw, a draw withheld as a whole, `transitions_status = missing`, a `from` row
with no windows, a mixed-group draw, low samples and a one-cell sample, three samples above the cap, empty minutes,
cells without a map position, empty measures, the 2,000-cell background, and six sets of bridge rows the build must
leave out.

## 14. Corrections to the shared documents

- Decision 11 cites ATLAS `app/lib/core/labNaming.ts:5` for "Control and PBS are written Vehicle"; at `b8540e39` the
  sentence is on line 7 (lines 5-6 are the microscope counter and position names).
- CONTEXT.md "Dataset kind" says the four Nexo functions return `kind`; decision 31 makes the API and app name
  `datasetKind`; this contract proposes `dataset_kind` as the SQL column name (section 12; open question 1).
- CONTEXT.md "Decided by Gerardo on 2026-12-08" still says "reuse `admin.study_dataset` with a `kind` column"; decision 1
  replaces it with an own table.

## 15. Open questions (not decided here)

1. The SQL column name `dataset_kind` (section 12) and whether P1 still adds the `kind` column to `admin.dataset` and
   `admin.study_dataset` now that behaviour has its own table (`docs/integration/behaviour-admin.md` section 6).
2. `bridge_publication_id` is assumed to be a lowercase UUID; the Atlas contract fixes its generation.
3. `draw_order` puts undated draws after every numbered day (as ATLAS `sampleOrder` puts unknown days last, SOL-10);
   decision 21 says "by day, then reception date, then token" without placing undated draws.
4. The "fewer than 3 patients: no median or range" rule of section 11 is this contract's reading of decision 29; the
   Atlas shows groups below its threshold with a warning (SOL-28).

## 16. Disposition of the round 1 findings

"Atlas contract": the finding belongs to the Atlas's contract 1.7, revised in parallel; what the workbook needs from it
is stated here. `behaviour-admin.md` = `docs/integration/behaviour-admin.md`.

| Finding | Disposition |
|---|---|
| NEON-1 | Accepted: Provenance `transition_window_frames` and `transition_smoothing` (3.1); the bridge field is Atlas contract (decision 16). |
| NEON-2 | Accepted: `transitions_status` per sample, no rows when `missing`, never zeros (3.2, 3.4, section 5). The bridge side is Atlas contract. |
| NEON-3 | Accepted: one alphabet on both sides, `^[A-Za-z0-9+]{1,30}$`, controls as `Control` (3.2, section 6; decision 11); the bridge's withholding is Atlas contract. |
| NEON-4 | Accepted: one draw per patient and numbered day, check `day_duplicate` (section 4, 5); `check-mutations.mjs` case 6. |
| NEON-5 | Accepted: undated draws count once between groups by `draw_order`, never on the day axis; the response uses the first draw with both conditions (section 4, 11). |
| NEON-6 | Accepted: errors carry check code, sheet, row and contract column, never a value (section 7); `check.mjs` prints no value; `check-mutations.mjs` proves it on 8 injected texts. |
| NEON-7 | Changed: the regex list is replaced by the Admin's own checks on the one free-text column, plus the closed alphabet and the letter rule (section 6); file names, slash and underscore dates and sample codes cannot pass the alphabet. The Atlas writer guard is Atlas contract. |
| NEON-8 | Accepted: `cells >= 1`, a 0-cell condition is not exported (3.2, decision 17). The bridge side is Atlas contract. |
| NEON-9 | Accepted: every control, `Vehicle` included, crosses as `Control`, the reference (3.2; decision 11). Mapping is Atlas contract. |
| NEON-10 | Accepted: under 80 MiB, below the 90 MiB download cap (section 1, 9). |
| NEON-11 | Accepted: exactly seven labels; a new one is a format change (3.2, section 10). Bridge validation is Atlas contract. |
| NEON-12 | Accepted: `atlas_version` is an integer (3.1). |
| NEON-13 | Accepted: `bridge_written_at` is ISO 8601 UTC with milliseconds, copied (3.1). |
| NEON-14 | Accepted: `missing_measures`, `movies`, `draws_withheld`, `conditions_filmed`, `group_status` and `transitions_status` carry the per-token losses into the file (3.1, 3.2). |
| NEON-15 | Accepted: row shares only where the row sum is above 0, otherwise "no windows" (3.4, section 11). |
| NEON-16 | Accepted: identifier checks only on free-text cells (conditions) and metadata, never on fixed-vocabulary columns (section 6). |
| NEON-17 | Accepted: `draw_order` breaks the tie (day, reception date, token); patient order is numeric, conditions by code point (section 8); the generator no longer uses `localeCompare`, and `check.mjs` re-derives the order. |
| NEON-18 | Accepted: one rule, tracks by Atlas track id, `evenSubsample`, `cell_seq` = bridge `seq`, 1-based; Background drops non-finite positions first, 3 decimals, `seq` 1-based, its own sheet (3.5, 3.6). |
| NEON-19 | Atlas contract (CHECK on its columns). The workbook checks `cells_per_sample_cap = 400` and `min_cells_default` 1..400 (3.1). |
| ASTRA-1 | Accepted in `behaviour-admin.md` section 3 (study inclusion); the workbook's rows are one per included visit and bridge condition (3.2). |
| ASTRA-2 | Accepted in `behaviour-admin.md` section 4 (own signature function, bound to version and sha256). |
| ASTRA-3 | Accepted in `behaviour-admin.md` section 4 (a behaviour attestation is its own row; builder and signer are distinct roles). |
| ASTRA-4 | Accepted: own table, versions counted within behaviour (section 1, 3.1, 10; `behaviour-admin.md` section 2). |
| ASTRA-5 | Accepted: the pair key is `publication_id` (3.1, `bridge_publication_id`); generation is Atlas contract. |
| ASTRA-6 | Accepted in `behaviour-admin.md` section 5 (registry revision comparison). |
| ASTRA-7 | Accepted in `behaviour-admin.md` section 4 (re-check at signing). |
| ASTRA-8 | Accepted in `behaviour-admin.md` section 7 (lab-only mapping and change list by opaque draw id). |
| ASTRA-9 | Atlas contract (writer failure points); the Admin's reading of them is `admin-atlas-bridge.md` v1.7. |
| ASTRA-10 | Accepted: `conditions_filmed` per draw tells a withheld condition from a single-condition draw (3.2); the per-token field is Atlas contract. |
| ASTRA-11 | Atlas contract (eligible runs); the workbook counts whole-token withholding in `draws_withheld` (3.1). |
| ASTRA-12 | Accepted: closed alphabet; a label that does not fit is withheld by the bridge and never mapped by the Admin (section 6). |
| ASTRA-13 | Accepted: `positions`, not wells (3.2). |
| ASTRA-14 | Accepted: Provenance carries window size and smoothing (`on`/`off` text, since booleans are forbidden) (3.1). |
| ASTRA-15 | Accepted: `draw_order` from day, reception date, token, assigned before `draw_id`; one comparator in P3 and the fixture (section 8). |
| ASTRA-16 | Accepted: one pre-sampling order (Atlas track id), `cell_seq = seq` 1-based (3.5). The rounding tie rule is Atlas contract. |
| ASTRA-17 | Accepted: undated donors count once by `draw_order`; pairs use the first draw with both (section 4). |
| ASTRA-18 | Accepted: section 11 defines shares, median, range, response and change from D0 (percentage points), transition row shares, the missing-baseline result and the 3-patient rule. |
| ASTRA-19 | Accepted: minutes empty when a sample spans clock groups (3.2); the computation is Atlas contract. |
| ASTRA-20 | Accepted: integer `atlas_version`, millisecond instant copied, cap fixed at 400, `min_cells_default` bounded (3.1). |
| ASTRA-21 | Accepted: under 80 MiB (section 9). |
| ASTRA-22 | Accepted: closed alphabet, letter rule, record-number, month-date and token checks, and the client's codes and terms on conditions (section 6). |
| ASTRA-23 | Accepted: package parts and document metadata are fixed and checked (section 2, 5); `check-mutations.mjs` cases 8 and 9. |
| ASTRA-24 | Accepted in `behaviour-admin.md` section 6 (listing change with `members_prepare`). |
| ASTRA-25 | Accepted: `datasetKind` in the API and app, `dataset_kind` in SQL, `kind` untouched (section 12). |
| ASTRA-26 | Accepted: zip entry dates set explicitly per entry; the clock is never frozen (section 8). |
| ASTRA-27 | Atlas contract (its privacy test); the workbook allows exactly one instant (section 2). |
| ASTRA-28 | Accepted: format probe first, a fixed precedence, and the real response fields (section 7). |
| ASTRA-29 | Accepted: `bridge-input.json` plus `check.mjs` re-derive every row from a synthetic Admin snapshot and bridge pair; the digest is checked by regeneration (section 8, 13). |
| SOL-1 | Accepted for the workbook (section 6 blocks such labels at build); the writer guard is Atlas contract. |
| SOL-8 | Accepted: `transitions_status` separates a missing matrix from 25 measured zeros (3.2, 3.4). |
| SOL-9 | Accepted: exact membership in the seven labels (3.2). |
| SOL-10 | Accepted: `draw_order` is the privacy-safe ordering input (3.2, section 8). |
| SOL-12 | Accepted: section 4 states that the follow-up rule differs from the Atlas's "Between diseases" view. |
| SOL-15 | Accepted: raw atlas coordinates on the Cells scale, a cap rather than a fixed count, non-finite dropped first (3.6). |
| SOL-20 | Accepted: one shared condition vocabulary (3.2, section 6). |
