# Sample registry bridge: contract v1.6, behaviour (amendment to v1.5)

Status: DRAFT v1.6, 8 December 2026, campaign "Nexo for behaviour datasets", phase P0 (documents only; no product code).
Amends `CONTRACT.md` v1.5 (same folder). **Every rule of v1.5 stays in force**; this file only adds. Where a v1.5 line
is extended, section 0 names it. Shared context: `followup/nexo-behaviour/CONTEXT.md` (decisions 1 to 6 are not
reopened here). Citations are `path:line`; paths without a prefix are under `projects/behaviour-atlas/`, and every one
was re-read in this checkout on 2026-12-08 (list in section 13). Citations into the Lipidomic Explorer Suite (LES) come
from `CONTEXT.md` and were **not** re-checked: LES is not checked out on this machine.

**What 1.6 adds, in one paragraph.** The Atlas already publishes `registry_status.sqlite` with movie counts per tube
(v1.5 point 11). v1.6 adds to that same file a table `tube_behaviour` (cells in B1..B5 per tube and condition, wells,
minutes since the first recording that day, the group label of the Atlas diagnosis rule, the Atlas version) and a
one-row `behaviour_meta`; and it adds a second file, `behaviour_export.sqlite`, beside it, with the transition counts
and a capped cell sheet per tube and condition. Both are written by the one writer of v1.5 under the same lock and
replaced whole. The Admin uses them to build behaviour study datasets (decision 1, `CONTEXT.md:24-25`). Nothing here
changes how a movie is credited, labelled, linked to a sample or analysed.

Terms used below: DDL = data definition language (the `CREATE TABLE` text); UMAP = the 2-D map of the atlas
(`tracks.umap_x`, `tracks.umap_y`, `app/migrations/0002_atlas.sql:37-38`); MRN = medical record number.

---

## 0. Which v1.5 lines this amendment extends

| v1.5 line | v1.5 says | v1.6 |
|---|---|---|
| `CONTRACT.md:187` | the status file is "alone in its own directory" | The directory holds exactly two published files, `registry_status.sqlite` and `behaviour_export.sqlite`, plus their temporaries and the sync lock (section 5.1). Nothing else, as before. |
| `CONTRACT.md:187-191` | written by ONE function, inside `BEGIN IMMEDIATE`, temporary name, rename, commit | The same function (`publishStatusFile`, `app/lib/server/registry.ts:615`) writes both files in the same transaction (section 5). |
| `CONTRACT.md:191-195` | called by the sync unit after every run and by the app after each action | Unchanged callers; each call now also rebuilds the export (section 5.4). |
| `CONTRACT.md:195-198` | tables `tube_status` and `meta` | Both unchanged, column for column. Added: `tube_behaviour` and `behaviour_meta` (sections 2 and 3). |
| `CONTRACT.md:198` | "No codes, labels, file names or notes." | Kept. One clinical item is added on purpose, the group label from a closed list (decision 6; section 7). |
| `CONTRACT.md:199-206` | the Admin reads only this file, read-only per request, uses a row only when token AND issue match | Kept. The same token-and-issue rule governs every new table, and the Admin may also open `behaviour_export.sqlite` read-only when it builds a dataset (section 6). |
| `CONTRACT.md:203` | "Atlas status unavailable" when `written_at` is older than 2 hours | Same two hours for `tube_behaviour` and for the export (section 6, R3 and R5). |
| `CONTRACT.md:156-157` | credit does not depend on `state` | Kept: behaviour of a withdrawn visit still crosses; what the Admin does with it is section 6, R7. |
| `CONTRACT.md:237-238` | same Unix user: the status file is a boundary of configuration | Applies to the export file too. |
| `CONTRACT.md:239` | status reaches the Admin up to 10 minutes late | Same for behaviour. |
| `CONTRACT.md:248` | stream B: no kept handle on the status file | Same for the export file. |
| `CONTRACT.md:291-292` | Out of this round: "any change to Nexo, to the analysis code or to how a movie is linked to a sample" | **Narrowed, not removed.** v1.6 still changes nothing in Nexo, in the analysis code (no behaviour is recomputed: the export reads `tracks.state`, `track_windows.state` and `features_json` as the worker stored them) or in sample linking. It only adds data to the bridge that the Admin (P3) and later Nexo (P4, P5) consume; those changes are governed by `CONTEXT.md:116-129`, not by this contract. |
| `CONTRACT.md:297-298` | "A and C share only the JSON of point 4, the token format of point 1 and the file of point 11" | They also share `behaviour_export.sqlite` and the new tables of the status file. |

---

## 1. Definitions

**Counted run of a tube.** A run counts for token `t` when ALL of these hold:
1. it belongs to an upload CREDITED to `t` by the v1.5 rule: `creditOf` (`app/lib/core/registry.ts:186-203`), i.e. a
   hand assignment to a token that is not retired, or rule 7(b) with every veto passing, the last date veto being
   "recording day read from the ND2 equals `received_on`" (`app/lib/core/registry.ts:180-181`). The runs are the ones
   `credits()` joins to that upload (`app/lib/server/registry.ts:283-285`, `:309-318`);
2. its token is stored and not retired (`reason IS NOT 'not_in_registry'`), as for `tube_status`
   (`app/lib/server/registry.ts:375-378`);
3. `runs.status = 'ready'` and the run is visible in the active atlas: `atlas_version_id` is the active version or
   NULL, the very filter of Explore, Compare and the patient page (`RUNS_OF`, `app/lib/exploreData.ts:58-61`; active
   version: `app/lib/exploreData.ts:48-56`).

Therefore never counted: runs `pending`, `excluded` (an exclusion sets `runs.status = 'excluded'`,
`app/lib/server/exclusions.ts:80`), `sent_back`, runs of a retired atlas version, and every upload that is to review
(`CONTRACT.md:157-160`) or has an unknown token. A token's `tube_status` row still reports all of them, as today.

**Follow-up condition.** The condition of a counted run as the patient page sees it: `withFollowupControls`
(`app/lib/core/followup.ts:151-159`) maps every control (`isFollowupControl`, `app/lib/core/followup.ts:139-143`: the
atlas reference condition, `PBS`, `Control` or a watcher control label, case ignored) to the single label `Control`;
every other condition is kept exactly as stored (case kept; `runsOf` compares with `===`,
`app/lib/core/followup.ts:59-60`). This is also a privacy rule: the watcher writes the control of a patient as
`Severe_Sepsis`, `Septic_Shock` or `Healthy Ctrl PBS` (`app/lib/watcher/labels.ts:22-28`), so the raw condition can
carry the diagnosis. The raw condition never crosses.

**Pooling.** Within one tube and one follow-up condition, the cells of all counted positions (runs) are added; two
tubes are never added. This is the semantics of `patientSeries` (`app/lib/core/followup.ts:66-83`: "positions of the
same sample and condition are pooled; never between samples") over `runCounts` (`app/lib/core/compare.ts:52-61`:
counts per behaviour per run). A tube is one draw (`CONTRACT.md:58-60`), the unit the patient page calls a sample.

**Group label.** The value of `runs.disease` of the tube's counted runs. `runs.disease` is written only by
`diagnosisOf` (`app/lib/core/samples.ts:66-77`: sample category, else the patient's category in Sheet1, else
`Healthy donor` for a donor and `Diagnosis pending` for a patient) and recomputed on link, unlink, workbook sync and
`apply-diagnosis-rule` (`app/lib/core/samples.ts:79-83`). Possible values: the six of `DISEASES`
(`app/lib/core/atlasExport.ts:13-20`) and `Diagnosis pending` (`app/lib/core/diagnosis.ts:5`). If the counted runs of
one token do not all carry the same value, the label is `Diagnosis pending` and `behaviour_meta.groups_mixed` counts
it (Default, pending Gerardo; section 11).

---

## 2. `tube_behaviour` (new table in `registry_status.sqlite`)

```sql
CREATE TABLE tube_behaviour (
  token               TEXT    NOT NULL,
  issue               TEXT    NOT NULL,
  condition           TEXT    NOT NULL,                       -- follow-up condition (section 1)
  b1                  INTEGER NOT NULL CHECK (b1 >= 0),       -- cells (tracks) whose state is B1
  b2                  INTEGER NOT NULL CHECK (b2 >= 0),
  b3                  INTEGER NOT NULL CHECK (b3 >= 0),
  b4                  INTEGER NOT NULL CHECK (b4 >= 0),
  b5                  INTEGER NOT NULL CHECK (b5 >= 0),
  cells               INTEGER NOT NULL,
  movies              INTEGER NOT NULL CHECK (movies >= 1),   -- distinct credited uploads with a counted run here
  wells               INTEGER NOT NULL,                       -- counted runs (one run = one position of an ND2)
  minutes_since_first INTEGER CHECK (minutes_since_first IS NULL OR minutes_since_first >= 0),
  group_label         TEXT    NOT NULL CHECK (group_label IN (<DISEASES>, 'Diagnosis pending')),
  atlas_version       INTEGER NOT NULL,                       -- atlas_versions.id of the active version
  PRIMARY KEY (token, issue, condition),
  UNIQUE (token, condition),
  CHECK (cells = b1 + b2 + b3 + b4 + b5),
  CHECK (wells >= movies)
);
```

- `<DISEASES>` is written by the writer from `DISEASES` at build time (today the six strings of
  `app/lib/core/atlasExport.ts:14-19`), so a group added to the Atlas later needs no contract change; section 6 R10
  says what the Admin accepts.
- **One row per (token, issue, follow-up condition) that has at least one counted run.** A stored token without counted
  runs has no row (its `tube_status` row says why). `issue` is the stored issue of the token, the same value as in its
  `tube_status` row (`app/lib/server/registry.ts:376-378`); `UNIQUE (token, condition)` makes one issue per token per
  file explicit.
- `b1`..`b5`: `count(*)` of `tracks` of the counted runs grouped by `tracks.state`
  (`app/migrations/0002_atlas.sql:32-43`). These are COUNTS, not shares: the Admin divides by `cells` exactly as
  `pooled` does (`app/lib/core/followup.ts:50-56`). A row with `cells = 0` is kept (the wells exist) and has no
  composition, as `patientSeries` gives no point for it (`app/lib/core/followup.ts:79`).
- A track whose state is not B1..B5 makes the patient page itself fail (`app/lib/exploreData.ts:124-125`); if the
  writer meets one, it leaves the whole row out (never partial counts) and counts it in
  `behaviour_meta.rows_omitted`.
- `minutes_since_first` (precise definition). For each counted run with a readable `acquired_at`
  (`uploads.inspect_json.acquired_at`, UTC, rounded to the second from the ND2 by
  `worker/atlas_worker/inspect_nd2.py:67-76`; read like `app/lib/exploreData.ts:99-113`), take its
  `minutesSinceFirst` value exactly as Explore computes it (`recordingClock`, `app/lib/exploreData.ts:88-120`, over
  `minutesSinceFirst`, `app/lib/core/acquisitionTime.ts:22-40`): whole minutes, rounded down, after the EARLIEST
  `acquired_at` among the runs of the same `subject_code` whose `acquired_at` falls on the same calendar day in
  `America/New_York` (`app/lib/core/acquisitionTime.ts:1`); the reference set is every run of the active version or
  of origin `new` with a batch, whatever its status, except runs of removed batches. The row's value is the MINIMUM
  over its counted runs that have one; NULL when none of them has a readable `acquired_at`. So the reference can be a
  recording of the same person that day that is not credited to this tube (for example a movie without a token):
  "first recording that day" means of that person, not of the tube. All positions of one ND2 share `acquired_at`
  (`app/lib/core/explore.ts:481`).
  Note: the patient page shows another clock, per sample and only for runs of that sample, leaving the first one
  unset (`app/lib/server/patientData.ts:207-220`); v1.6 follows the Explore clock because it is defined per person
  and day, which is what this field names. The cross-check compares with the Explore clock (section 9.2).
- `atlas_version`: `activeVersion(d).id` (`app/lib/exploreData.ts:48-56`), the same in every row of one file. With no
  active version there are no counted runs, so no rows.

## 3. `behaviour_meta` (new one-row table in `registry_status.sqlite`)

```sql
CREATE TABLE behaviour_meta (
  atlas_version  INTEGER,                    -- NULL when the atlas has no active version
  min_cells      INTEGER NOT NULL,           -- setting followup.min_cells (default 30, app/lib/core/followup.ts:14-15)
  failure        TEXT,                       -- NULL, or a code: section 8
  rows_omitted   INTEGER NOT NULL DEFAULT 0, -- rows left out by a guard (section 2, section 7)
  groups_mixed   INTEGER NOT NULL DEFAULT 0  -- tokens whose counted runs disagree on the group (section 1)
);
```

`min_cells` travels so that the Admin marks "low" with the Atlas's threshold, never its own; low samples are marked,
not dropped (`CONTEXT.md:49-50`; day medians keep them, `app/lib/core/followup.ts:228-242`). When `failure` is not
NULL, `tube_behaviour` is empty and the export file was not replaced (section 5.3). The table always has one row, so
"no behaviour yet" (row present, `failure` NULL, `tube_behaviour` empty) and "behaviour failed" are told apart.

---

## 4. `behaviour_export.sqlite` (second file, beside the status file)

### 4.1 Why a second file
The Admin opens the status file read-only on EVERY page request that shows Atlas status and closes it
(`CONTRACT.md:199-200`). Transitions (25 numbers per tube and condition) and a cell sheet (up to 400 rows of 31 columns
per tube and condition) are needed only when a lab member builds a behaviour dataset. Keeping them out of the status
file keeps that per-request open small and its contents unchanged in kind (counts only plus one label); the export
is opened only by the dataset build. The two files are tied by `status_seq` and `written_at` (section 5.2).

### 4.2 DDL

```sql
PRAGMA application_id = 0x42414558;   -- "BAEX"; the status file keeps 0x42415253 "BARS" (app/lib/server/registry.ts:529-530)

CREATE TABLE meta (
  status_seq       INTEGER NOT NULL,  -- equals meta.status_seq of the status file written in the same transaction
  written_at       TEXT    NOT NULL,  -- equals meta.written_at of that status file (ISO 8601 UTC)
  atlas_version    INTEGER NOT NULL,  -- equals behaviour_meta.atlas_version
  cells_cap        INTEGER NOT NULL,  -- cells kept per (token, condition); 400 (Default, pending Gerardo)
  measure_units    TEXT    NOT NULL,  -- the atlas setting measures.units ('voxel_frame' or 'um_min'; app/lib/queries.ts:100)
  missing_measures TEXT    NOT NULL   -- JSON array of the 27 names absent from the active version; normally '[]'
);

CREATE TABLE transitions (
  token          TEXT    NOT NULL,
  issue          TEXT    NOT NULL,
  condition      TEXT    NOT NULL,
  from_behaviour TEXT    NOT NULL CHECK (from_behaviour IN ('B1','B2','B3','B4','B5')),
  to_behaviour   TEXT    NOT NULL CHECK (to_behaviour   IN ('B1','B2','B3','B4','B5')),
  count          INTEGER NOT NULL CHECK (count >= 0),
  PRIMARY KEY (token, issue, condition, from_behaviour, to_behaviour)
);

CREATE TABLE cells (
  token     TEXT    NOT NULL,
  issue     TEXT    NOT NULL,
  condition TEXT    NOT NULL,
  seq       INTEGER NOT NULL CHECK (seq >= 0),
  behaviour TEXT    NOT NULL CHECK (behaviour IN ('B1','B2','B3','B4','B5')),
  umap_x    REAL,
  umap_y    REAL,
  TraveledDistance REAL, MeanVelocity REAL, StdVelocity REAL, MaxVelocity REAL, MinVelocity REAL, CVvelocity REAL,
  LinearDistance REAL, Tortuosity REAL, MeanVolume REAL, MeanSurfaceArea REAL, MeanSphericity REAL,
  MeanProlateEllipt REAL, MeanOblateEllipt REAL, MeanMajorAxis REAL, MeanMidAxis REAL, MeanMinAxis REAL,
  MeanAR1 REAL, MeanAR2 REAL, MeanAR3 REAL, AngleOfDirection_Sum REAL, StdVolume REAL, StdSurfaceArea REAL,
  StdSphericity REAL, StdMajorAxis REAL, StdMidAxis REAL, StdMinAxis REAL, AngleOfDirection_Std REAL,
  PRIMARY KEY (token, issue, condition, seq)
);
```

Column names `from_behaviour` and `to_behaviour` replace the `from` and `to` of the brief: `FROM` is a reserved word
in SQLite and PostgreSQL and `TO` in PostgreSQL, so they would have to be quoted on both sides forever.

**transitions.** For every row of `tube_behaviour`, exactly 25 rows (zeros included): the counts of consecutive pairs
of window states over the tracks of that row's counted runs, `sampleTransitions(windowsByRun, runIds)`
(`app/lib/core/followup.ts:250-256`) over `aggregateWindows` (`app/lib/core/transitions.ts:41-56`: windows ordered by
`track_id`, `window_index`; pairs only inside one track). Windows come from `track_windows`
(`app/migrations/0002_atlas.sql:55-62`) as `loadWindows` reads them (`app/lib/movieData.ts:406-411`). Only counts
cross; the Admin derives row probabilities as `transitionMatrix` does (row sum > 0, else 0;
`app/lib/core/transitions.ts:34-37`). A window state is not a track state (`app/lib/core/transitions.ts:11-17`): the
Admin and Nexo must keep that note wherever transitions are drawn. A window state outside B1..B5 makes
`transitionMatrix` throw (`app/lib/core/transitions.ts:30-31`); the writer then leaves out the 25 rows of that
`(token, condition)` only, and counts it in `behaviour_meta.rows_omitted`.

**cells.** For every row of `tube_behaviour`: the tracks of its counted runs ordered by `tracks.id` (the order of
Explore, `app/lib/exploreData.ts:159-164`), reduced to at most `cells_cap` with `evenSubsample`
(`app/lib/server/patientData.ts:114-118`: index `floor(i * n / max)` for `i = 0 .. max - 1`, the first always in,
no randomness). `seq` is the position in that subsample (0-based), never a track id. `behaviour` = `tracks.state`.
`umap_x`, `umap_y` = `tracks.umap_x`, `tracks.umap_y` as stored (atlas coordinates, not the fraction of the page's box;
NULL allowed, `app/migrations/0002_atlas.sql:30-31`). The 27 measure columns are the keys of `MEASURE_INFO`, in its
order (`app/lib/core/measureInfo.ts:9-38`); each value is taken from `features_json` BY NAME at the index the active
version declares (`realFeatureIndex`, `app/lib/core/explore.ts:86-93`, used by `app/lib/exploreData.ts:142-146`);
filler features never cross. A measure the active version does not declare is NULL in every row and listed in
`meta.missing_measures`. A value that is not a finite number is NULL.
Counts always come from `tube_behaviour`; the cell sheet is a sample for plots and is never used to recompute B1..B5
shares (its composition is close to, not equal to, the counts).

Units: the measures are "units not confirmed" (`app/lib/core/measureInfo.ts:7`; `CONTEXT.md:39`). `measure_units`
says only which texts of the Atlas apply (`app/lib/core/measureInfo.ts:40-61`); it is not a confirmation.

---

## 5. Writing

### 5.1 Directory and targets (extends `CONTRACT.md:187`)
Export path: `<directory of the status file>/behaviour_export.sqlite` (no new setting; `statusFilePath`,
`app/lib/server/registry.ts:515-518`, decides the directory). `targetProblem` (`app/lib/server/registry.ts:554-579`)
today refuses the publication when the directory holds anything other than the status file, its temporaries and the
sync lock (`:576-577`, `directory_not_alone`). P2 extends it: the allowed names become both bases, their temporaries
(`isTmp` with each base, `:520-528`) and the lock (`syncLockPath`, `:892-893`). Every existing check applies to the
export target too: never the Atlas database or its folder, never over a symbolic link or over a file that is not an
export file (checked by `application_id = 0x42414558`, as `isStatusFile` checks `STATUS_APP_ID`, `:540-552`).

### 5.2 One transaction, both files (extends `CONTRACT.md:187-191`)
`publishStatusFile` (`app/lib/server/registry.ts:608-654`) stays the ONLY writer of both files. Inside its existing
`BEGIN IMMEDIATE` on the Atlas database (`:623-647`):
1. increment `registry_meta.status_seq` and read the meta (as today, `:624-626`);
2. compute `tube_status` rows (as today, `:627`) and, from the same snapshot, the behaviour rows (sections 2 to 4).
   A failure in step 2's behaviour part is caught: `behaviour_meta.failure` gets its code, `tube_behaviour` stays
   empty, and step 4 skips the export (section 5.3). **A behaviour failure never stops the v1.5 status file.**
3. remove dead temporaries of BOTH bases and check both targets again (as today for one, `:628-634`);
4. build the export under a unique temporary name, then the status file, both with `journal_mode = DELETE`, closed
   and `fsync`ed (`buildStatusFile`, `:581-606`), using ONE `now` for both `written_at`;
5. rename the export over the old export, THEN the status file over the old status file, `fsync` the directory
   (`:638-644`), commit.

**Pair key.** Both files carry the same `status_seq` and the same `written_at`. The Admin treats the export as part of
the status file only when BOTH are equal (section 6, R5). `status_seq` alone is not enough: after a crash between a
rename and the commit, `status_seq` rolls back and the next writer reuses the number (v1.5 calls it "information
only", `CONTRACT.md:190-191`); `written_at` differs between those two writes, so the pair key never matches a mix.
Renaming the export first means the status file, the one the Admin opens on every request, is always the last to
change; any interruption leaves at worst an export newer than the status file, which the pair key reads as "not
ready" until the next publication (10 minutes at most, `CONTRACT.md:193-195`).

### 5.3 Partial outcomes
| What failed | Status file | Export file | What the Admin sees |
|---|---|---|---|
| nothing | new, `failure` NULL | new, same pair key | everything |
| behaviour computation (step 2) | new, `tube_behaviour` empty, `failure` = code | old (pair key differs) | `tube_status` as today; "Behaviour data unavailable in the Atlas"; build blocked |
| writing the export (step 4 or 5) | new, `tube_behaviour` filled, `failure = 'export_write_failed'` | old | counts per condition; build blocked |
| writing the status file | old (v1.5: a failure to write never undoes the action, `CONTRACT.md:193`) | possibly new | pair key differs: build blocked; status as of the old file |

### 5.4 Freshness and cost
Freshness as v1.5: written after every sync (every 10 minutes) and after each app action that publishes today
(`app/lib/server/tubeCheck.ts:233-240`; sync: `app/lib/server/registry.ts:1086`). The Admin applies the same two-hour
rule to `written_at` (section 6). The export is rebuilt on every publication (Default, pending Gerardo). Cost: the
behaviour part runs while the write lock is held; P2 measures the time on the production-database copy (section 9.2)
and reports it before the coordinator accepts P2 (question 3).

---

## 6. Reading rules for the Admin

- **R1. Files.** Open `registry_status.sqlite` read-only per request and close it (as `CONTRACT.md:199-200`). Open
  `behaviour_export.sqlite` read-only only while building a dataset, and close it. Never keep a handle
  (`CONTRACT.md:248`), never write either file, never open the Atlas database (`CONTRACT.md:199`).
- **R2. Token and issue.** A row of `tube_behaviour`, `transitions` or `cells` is used only when BOTH `token` and
  `issue` equal the visit's `tube_token` and `tube_issue`. A row with the visit's token and another issue belongs to
  another issuance and is treated as absent (as `CONTRACT.md:200-202`).
- **R3. Freshness.** Behaviour is shown only from a status file whose `written_at` is at most 2 hours old; otherwise
  the v1.5 message "Atlas status unavailable" covers it (`CONTRACT.md:202-203`).
- **R4. Failure.** `behaviour_meta.failure` not NULL: show "Behaviour data unavailable in the Atlas" (with the code
  only); `tube_status` keeps working as today.
- **R5. Build preconditions.** A behaviour dataset is built only when: R3 holds; `behaviour_meta.failure` is NULL;
  the export file exists and its `meta.status_seq` and `meta.written_at` equal those of the status file's `meta`; and
  `atlas_version` is the same in `behaviour_meta`, in every used `tube_behaviour` row and in the export's `meta`.
  Otherwise the build says "Behaviour export not ready; try again in a few minutes" and builds nothing. The build reads
  everything it freezes (counts, group labels, transitions, cells) from that one pair, opened once.
- **R6. Token unknown to the Admin.** A row whose token is not the `tube_token` of any visit is ignored: it never
  creates a patient, visit or dataset row. It can happen only after a restore of the Admin (`CONTRACT.md:124-130`).
  The Admin logs how many such rows it saw (a count, never the token list in a mail).
- **R7. Withdrawn visit.** Rows of a visit whose state is `withdrawn` (archived, or request removed;
  `CONTRACT.md:104-106`) still arrive, because credit does not depend on state (`CONTRACT.md:156-157`). Default,
  pending Gerardo: a NEW dataset version leaves such visits out and lists them in the build with the reason; a
  released version is never edited.
- **R8. Diagnosis that changes later.** The group label is frozen into a dataset version when it is built. If a later
  status file gives a visit of a released version another label (including `Diagnosis pending` becoming a group, or
  a group becoming `Diagnosis pending` after a category is removed in the workbook), the Admin shows on that version
  "The Atlas group changed for N visits since this version" and offers a new version. A released version is never
  edited; the same applies to changed counts or a changed `atlas_version` (a retrained atlas can reassign states).
- **R9. Patient still pending.** Rows with `Diagnosis pending` enter the dataset for the one-patient and over-visits
  levels, are left out of every group plot (decision 6, `CONTEXT.md:30-31`) and are counted in the build ("N visits
  with diagnosis pending, out of group plots"). Not a blocker (Default, pending Gerardo for the "enter the dataset"
  part; the "out of group plots" part is decision 6).
- **R10. Group values.** The Admin takes `group_label` as the group name as given (decision 6); it never maps it to or
  checks it against its own clinical workbook. It refuses a row (and counts it) whose label is longer than 40
  characters, contains anything other than letters and spaces, or is record-number-like (`admin.looks_like_mrn`,
  `CONTRACT.md:32-33`).
- **R11. Counts and low.** Shares are `bN / cells`; `cells = 0` means no composition. A row with
  `cells < behaviour_meta.min_cells` is marked low, never dropped (`CONTEXT.md:49-50`). Counts come only from
  `tube_behaviour`, never from the cell sheet.
- **R12. Which day between groups.** Not decided by the bridge: the Admin and Nexo apply the Atlas rule (decision 4,
  first day that has the condition, `app/lib/core/compare.ts:132-140`); the group of a patient there is the label of
  the visit that rule picks.

---

## 7. Privacy

**Crosses Atlas to Admin (v1.6 adds):** token and issue (already crossing, `CONTRACT.md:195-196`); follow-up
condition labels; integer counts (cells, movies, wells, transitions); `minutes_since_first` (a duration, not a time
of day or a date); behaviour states; UMAP coordinates and the 27 measure values of up to 400 cells per tube and
condition; `atlas_version` (an integer id); `min_cells`, `cells_cap`, `measure_units`, `missing_measures`; `written_at`;
and the group label.

**Never crosses:** subject codes, sample codes, the visit label (it goes Admin to Atlas only, `CONTRACT.md:107-108`),
names, any date other than `written_at` (no collection, acquisition or reception date, no `acquired_at`), file names,
experiment ids, run, track, upload or batch ids, `cell_id`, notes, clinical fields other than the group label,
version labels.

**Guards in the writer.** A follow-up condition is sent only if it matches `^[A-Za-z0-9+ _.-]{1,40}$` and is not
record-number-like by the Atlas's `looksLikeMrn` (`app/lib/core/addMovies.ts:201-205`; `CONTRACT.md:45`); otherwise the
whole row, its transitions and its cells are left out and counted in `behaviour_meta.rows_omitted`. Controls cross only
as `Control` (section 1), because the watcher's control labels name a diagnosis (`app/lib/watcher/labels.ts:22-28`).
Logs and mails of the writer carry codes and counts only, as v1.5 (`CONTRACT.md:122-123`).

**The group label, and why it is acceptable under decision 6.** It is the only clinical item, and it goes in one
direction, Atlas to Admin.
1. Decision 6 requires it: the group comes "from the Atlas diagnosis rule, sent over the bridge; not from the
   Admin's own clinical workbook" (`CONTEXT.md:30-31`).
2. It identifies no one the Admin does not already hold: the Admin is the registry of record for patients and visits
   (`CONTRACT.md:11`) and the one reader of the hospital workbook (`CONTRACT.md:15`); the label is keyed only by the
   opaque token of a visit the Admin itself issued.
3. It is a closed list of seven values (`app/lib/core/atlasExport.ts:13-20`, `app/lib/core/diagnosis.ts:5`), not free
   text, and the Admin refuses anything outside the shape of R10.
4. Published datasets keep the campaign's privacy rule: `PX-NN` pseudonyms and day numbers only, no clinical field
   beyond the group label, clients only ever on pseudonymised versions (`CONTEXT.md:51-53`).
5. Direction Admin to Atlas is unchanged: the Admin still shares only the reception day, never a clinical date
   (`CONTRACT.md:16-17`).

**Accepted limit.** A non-control condition typed by the lab is sent as written; if someone types a disease word in a
condition (for example a serum named after a group), it crosses. The guard catches record-number-like text, not
meaning. Same exposure as the Atlas's own Compare screen today.

---

## 8. Failure modes

| # | Failure | Detection | Effect | Recovery |
|---|---|---|---|---|
| F1 | Behaviour computation throws (unexpected data) | caught in step 2 | `failure = 'behaviour_failed'`, `tube_behaviour` empty, export old | next publication; Atlas admins see the code on "Samples and movies" |
| F2 | Track state outside B1..B5 in a counted run | per row | row left out, `rows_omitted` + 1 | fix the data in the Atlas; the next publication sends the row |
| F3 | Window state outside B1..B5 | per (token, condition) | its 25 transition rows left out, `rows_omitted` + 1 | as F2; Admin shows "transitions unavailable" for that row |
| F4 | Unsafe condition label | per row | row left out, `rows_omitted` + 1 | fix the condition in Details |
| F5 | Counted runs of a token disagree on `runs.disease` | per token | label `Diagnosis pending`, `groups_mixed` + 1 | fix links or categories; the rule recomputes `runs.disease` |
| F6 | Export temporary or rename fails | IO error in step 4 or 5 | `failure = 'export_write_failed'`, export old | next publication |
| F7 | Status file write fails | as v1.5 (`write_failed`) | both files possibly unpaired | next publication (v1.5) |
| F8 | Crash between a rename and the commit | pair key | export may be ahead of status; `status_seq` reused next time | next publication; `written_at` keeps the pair key unique |
| F9 | No active atlas version | `behaviour_meta.atlas_version` NULL | no rows; export not written; build blocked | activate a version |
| F10 | Active version changes (retraining) | `atlas_version` changes | counts and states may change | R8: released versions flagged, never edited |
| F11 | Admin restored (tokens lost) | R6 | rows ignored | v1.5 reset and reinstate (`CONTRACT.md:124-137`) |
| F12 | Export directory gains a foreign file | `directory_not_alone` | NOTHING is published (v1.5 behaviour, now for both files) | remove the file; RUNBOOK |
| F13 | Write lock held too long by the behaviour part | P2 timing | worker and app writes wait | question 3 |
| F14 | Files older than 2 hours | R3, R5 | status unavailable; build blocked | v1.5 sync alarms |

---

## 9. Test plan for phase P2

### 9.1 Synthetic fixtures (tests on temporary databases; no real patient, code or record number)
Built like the existing follow-up fixture (`app/lib/fixture/followupFixture.ts:41`, `:78-86`) and the v1.5 registry
tests, with invented codes (for example `Zz-901`), the token form of `CONTRACT.md:69-71` (for example `T-7K3QF`) and
invented times. Each case asserts exact rows of both files:
1. One tube, two positions of `Vehicle` and one of `LTB4`: two rows; `b1..b5` equal the sum over positions; `wells` 2
   and 1; `movies` 1.
2. Two tubes of one patient (D0 and D5) in the same condition: two rows, never added together.
3. Same tube with `PBS` and `Severe_Sepsis`: ONE row `Control` with both runs pooled; neither raw label appears in
   either file.
4. Excluded, pending and sent-back runs of a credited upload: not counted; `tube_status` unchanged.
5. An upload to review (every reason of `CONTRACT.md:158-159`), an unknown token, a retired token, a hand assignment
   to a retired token: no row.
6. A hand-assigned upload (rule 7(a)) recorded on another day: counted; its minutes computed within its own day.
7. Run of a retired atlas version with the same upload: not counted.
8. `minutes_since_first`: first recording of the person that day is an uncredited movie: reference is that movie; a run
   without `acquired_at`: NULL when it is the only one in its row; a removed batch never sets the clock; recordings
   across the lab midnight in `America/New_York` (two days).
9. Group: sample category, patient category, donor with no category (`Healthy donor`), patient with none
   (`Diagnosis pending`), runs that disagree (`Diagnosis pending`, `groups_mixed` 1).
10. Track with state `B6`: row omitted, counted. Window with state `B7`: only transitions omitted.
11. Condition `1234567` (record-number-like) and a condition of 41 characters: row omitted, counted.
12. `cells = 0` (runs without tracks): row kept with zeros, 25 zero transitions, no cells.
13. Cell cap: 399, 400, 401 and 1001 tracks; `seq` contiguous; the chosen tracks equal `evenSubsample` of the ordered
    ids; two runs give byte-identical cell tables (determinism).
14. Measures: a version without one of the 27 names: NULL column, listed in `missing_measures`; a filler feature never
    appears; `null` inside `features_json` gives NULL.
15. Transitions: 25 rows per row of `tube_behaviour`, sums equal `sampleTransitions` over the same run ids.
16. Pair key: both files carry the same `status_seq` and `written_at`; crash after the export rename (simulated with
    the existing `afterRename` hook, `app/lib/server/registry.ts:513`, extended to the first rename): the next
    publication rewrites both with a new `written_at`.
17. Behaviour failure injected: status file still published with `tube_status` intact and `failure` set; export
    untouched.
18. Directory: a foreign file blocks both; an old export temporary is removed; a non-export file at the export path is
    never replaced (`target_not_status_file` equivalent).
19. Privacy sweep: dump every text cell of both files and assert none matches a subject code, sample code, label, date
    other than `written_at`, file name or `looksLikeMrn` of the fixture.
20. Lipidomics and v1.5 guard: with no stored tokens, `tube_status` and `meta` are byte-for-byte what v1.5 writes
    today (golden file), plus empty new tables.

### 9.2 Read-only cross-check against the patient page, on a copy of production (the 4080)
Purpose: show on real data that every token's numbers equal what the patient page shows for the same draw. Design
only; P2 writes the script (`app/scripts/behaviour-crosscheck.ts`), and who runs it is question 2, because agents
never touch production databases (`CONTEXT.md:55-56`).

Prerequisite in P2's code: the rows are computed by pure functions that only read (as `tubeStatusRows` is,
`app/lib/server/registry.ts:375-379`), separate from `publishStatusFile`, including one that takes an explicit set of
runs (`behaviourOfRuns`), so the script can call them on a read-only connection.

Steps:
1. **Input.** The latest daily backup (`~/behaviour-atlas/data/backups/daily/`, each with a `.sha256`;
   `ops/RUNBOOK.md:22`), checked against its `.sha256`, copied into a new directory from `mktemp -d` (mode 700) on the
   4080. The script refuses to start if the path it is given resolves to the production database
   (`~/behaviour-atlas/data/atlas.sqlite`, `ops/RUNBOOK.md:21`) or to `ATLAS_DB`, and opens the copy with
   `readonly: true, fileMustExist: true` and `PRAGMA query_only = ON`. It writes nothing to the copy and publishes no
   file.
2. **Atlas side.** `tube_behaviour`, `transitions` and `cells` rows from P2's pure functions.
3. **Patient-page side.** `loadExploreData` (`app/lib/exploreData.ts:131`), `loadCompareData`
   (`app/lib/compareData.ts:12`), `withFollowupControls`, then for each row's subject and the sample its counted runs
   link to: `patientSeries` (`app/lib/core/followup.ts:72`) gives `n` and shares; counts are `share * n` rounded (exact,
   since `share = k / n`). Minutes: the `sinceFirst.minutes` that `loadExploreData` attaches to each run
   (`app/lib/exploreData.ts:172-174`). Transitions: `sampleTransitions` over `loadWindows` for the same run ids.
4. **Classify each (token, condition):** `match`; `no_sample` (counted runs not linked to a sample: the page has no
   point for them, `app/lib/core/followup.ts:5-6`); `spans_samples` (counted runs linked to two samples);
   `sample_has_other_runs` (the sample has visible runs in that condition that are not counted for the token, for
   example an untokened movie); `mismatch` (none of these explain the difference).
5. **If the copy has no stored token** (the bridge not yet in use), the token check is vacuous and the script says so;
   it then runs the same comparison with each (sample, follow-up condition) as a pseudo-tube through
   `behaviourOfRuns`, to exercise the counting on real data.
6. **Output.** Standard output: only aggregate numbers (rows per class, rows omitted, groups mixed, seconds the
   computation took). Per-row detail goes to a file of mode 600 inside the `mktemp` directory, keyed by token and
   condition only (no subject or sample code). The script makes no network call and does not load the mailer.
   Nothing leaves the 4080: the person who runs it copies only the aggregate lines into the P2 report, then removes
   that directory.
7. **Pass criterion:** zero `mismatch` rows and zero privacy-sweep hits (9.1 case 19 run on the copy's export built
   in memory); the other classes are reported with their counts.

---

## 10. What does not change
v1.5 points 1 to 12 and every limit and fix list; `tube_status` and `meta`; the credit rule; sample linking; the
worker and the analysis; Nexo and the lipidomics path (`CONTEXT.md:20`, `:57`). No Atlas migration is needed:
both files are rebuilt from existing tables (`runs`, `tracks`, `track_windows`, `uploads`, `registry_expectations`,
`tube_assignments`, `atlas_versions`).

## 11. Open points (Default, pending Gerardo)
- **Cells per sample in the cell sheet: 400** per (token, follow-up condition), at regular intervals, no randomness
  (`CONTEXT.md:35`). Default, pending Gerardo.
- **Withdrawn visits** left out of new dataset versions, listed with the reason (R7). Default, pending Gerardo.
- **Pending patients** enter the dataset for levels 1 and 3, out of group plots (R9; the second half is decision 6).
  Default, pending Gerardo.
- **Mixed group in one tube** gives `Diagnosis pending` and is counted (section 1). Default, pending Gerardo.
- **Export rebuilt on every publication**, not only by the sync (section 5.4). Default, pending Gerardo.
- **Atlas background points** for the cell map (the grey cloud of `app/lib/server/patientData.ts:319-325`) are NOT in
  v1.6; Nexo would draw the patient's cells without it. Default, pending Gerardo.
- **Units of the 27 measures:** shown as "units not confirmed" (`CONTEXT.md:39`). Default, pending Gerardo.
- **`application_id` of the export** `0x42414558`. Default, pending Gerardo.

## 12. Questions for the coordinator
1. **Branch.** This checkout is branch `router/20261208-081310-28ef1e` at `3b272f1` (the commit that adds
   `CONTEXT.md`); no local `nexo-behaviour/base` exists here. Is `3b272f1` the intended base?
2. **Who runs the cross-check of 9.2?** It reads a copy of the production database, which `CONTEXT.md:55-56` forbids
   to agents. Proposed: Gerardo runs it on the 4080 and pastes only the aggregate lines.
3. **Write-lock budget.** The behaviour part runs inside `BEGIN IMMEDIATE`. What maximum is acceptable on the
   production copy (proposed: report the measured time; above 1 s, publish the export only from the sync unit)?
4. **Control pooling.** Sending controls only as `Control` matches the patient page and is needed for privacy (section
   1), but loses the distinction between, for example, `PBS` and the atlas reference condition when a tube has both.
   Acceptable for P3 to P5?
5. **Group per visit or per patient.** v1.6 sends a group per visit (token). If two visits of one patient carry
   different labels (a category added between D0 and D5), R12 takes the label of the visit the first-day rule picks.
   Confirm.
6. **LES side.** The Admin's bridge document (`docs/integration/admin-atlas-bridge.md`, LES, per `CONTEXT.md:82-83`)
   and its reader (`frontends/admin/src/lib/data/atlas-status.ts:32-63`, per `CONTEXT.md:82`) must take the R rules;
   which agent amends them, and in which phase (P3)?
7. **Possible v1.5 double count, not verified.** `credits()` joins runs to uploads with no atlas-version filter
   (`app/lib/server/registry.ts:284-285`). If a retrained version ever copied an Add-movies run with the same
   `experiment_id` and batch (allowed by `app/migrations/0010_runs_unique_per_version.sql:5-9`), `tube_status.positions`
   would count it twice. v1.6 is safe (it counts only visible runs). Should P2 add a v1.5 test for it?

## 13. Citations re-checked in this checkout (2026-12-08)
Brief and `CONTEXT.md` citations, re-read: `app/lib/core/followup.ts:15`, `:72`, `:228-242`, `:254`;
`app/lib/core/compare.ts:7`, `:53`, `:132-140`, `:143-145`, `:255`; `app/lib/core/samples.ts:75`, `:117-123`;
`app/lib/core/registry.ts:181`; `app/lib/server/registry.ts:587-589`, `:615`; `app/lib/core/transitions.ts:16-17`,
`:23-39`; `app/lib/core/tubeToken.ts:3-13`; `app/lib/core/measureInfo.ts:7`, `:9-38`; `app/lib/core/followupCsv.ts:13`;
`app/app/globals.css:13`; `app/app/api/explore/followup/route.ts` (exists); `CONTRACT.md:292`. All say what the brief
and `CONTEXT.md` say, with these corrections:
- `CONTEXT.md:99` cites `migrations/0002_atlas.sql:30-43`; under `projects/behaviour-atlas/` the file is
  `app/migrations/0002_atlas.sql` (`tracks` at `:32-43`, its comment at `:30-31`).
- `CONTEXT.md:100` and the brief cite `app/lib/server/patientData.ts:110-114` for the regular subsample; line 110 is
  `MAP_ATLAS_MAX`, and `evenSubsample` is at `:114-118`.
- The brief calls `app/lib/core/registry.ts:181` "the registry rule"; that line is the recording-day veto
  (`other_day`) of rule 7(b). The whole credit rule is `creditOf`, `app/lib/core/registry.ts:186-203`; v1.6 uses the
  whole rule.
