# Sample registry bridge: contract v1.7, behaviour (amendment to v1.5)

Status: DRAFT v1.7, **final fix after the round 3 reviews** (decisions F1 to F11 of `followup/nexo-behaviour/P0-ANSWERS.md`,
"P0 final fix"), campaign "Nexo for behaviour datasets", phase P0 (documents only; no product code). Amends
`CONTRACT.md` v1.5 (same folder); the Admin side of the bridge is already v1.6 (LES
`docs/integration/admin-atlas-bridge.md:1`), so this amendment is **1.7 on both sides**.
**The number 1.7 is provisional: if another bridge change lands first on either side, this amendment becomes 1.8.**

**Every rule of v1.5 stays in force**; this file only adds, and section 0 names each v1.5 line it extends. It implements
the round 2 decisions 8 to 20 and the final-fix decisions F1, F2, F3, F5, F6, F7 and F8 of
`followup/nexo-behaviour/P0-ANSWERS.md`, and the Atlas inputs of decisions 21 and 25; those decisions are not reopened
here. Shared context: `followup/nexo-behaviour/CONTEXT.md`.

**Single source of truth (F1).** This file alone defines both bridge files and the one key it adds to the Admin's
answer: every table, column, type, check constraint, reason code, failure code and value format (section 2.0). LES
documents, readers and fixtures cite its sections and never restate a schema.

Citations are `path:line`. Paths without a prefix are under `projects/behaviour-atlas/` and were re-read in this
checkout (`0390314`; the product code is identical to the round 2 base `9348ea1a`: `git diff --stat 9348ea1a 0390314 --
app worker ops` is empty). Paths marked LES were read, without changing anything, from Lipidomic Explorer Suite commit
`e6c14c7f` (the campaign's LES base, `CONTEXT.md:6`) with `git show` in a local read-only mirror. `~` is the home
directory of the Atlas host. Every example code, token and time below is synthetic.

**What 1.7 adds, in one paragraph.** The Atlas already publishes `registry_status.sqlite` with movie counts per tube
(v1.5 point 11). When the behaviour switch is on (section 5), v1.7 adds four tables to that same file: `behaviour_meta`
(one row: publication id, atlas version, low threshold, failure code), `behaviour_token` (one row per token of
`tube_status`: whether its behaviour crossed, its group label, how many conditions were filmed and exported),
`tube_behaviour` (cells in B1..B5 per token and condition, movies, positions, minutes, transition status) and
`behaviour_loss` (per-token reason codes for everything left out). It adds a second file beside it,
`behaviour_export.sqlite`, with the transition counts, a cell sheet of at most 400 cells per token and condition, and
2,000 grey atlas cells for the cell map. Both files are written by the one v1.5 writer under its publication lock and
are paired by a random `publication_id`. In the other direction it adds one key, `conditions`, to each row of the
Admin's `atlas_expectations()` answer: the conditions registered for that visit, the allow-list a non-control condition
must match to cross (F2; section 1.3). The Admin uses the files to build behaviour datasets (decision 1,
`CONTEXT.md:24-25`). Nothing here changes how a movie is credited, labelled, linked to a sample or analysed.

Terms: DDL = data definition language (the `CREATE TABLE` text); UMAP = the 2-D map of the atlas (`tracks.umap_x`,
`tracks.umap_y`, `app/migrations/0002_atlas.sql:37-38`); MRN = medical record number; ISO = ISO 8601.

---

## 0. Which v1.5 lines this amendment extends

| v1.5 line | v1.5 says | v1.7 |
|---|---|---|
| `CONTRACT.md:187` | the status file is "alone in its own directory" | The directory may hold exactly: the status file, `behaviour_export.sqlite`, the temporaries of each (`.<base>.<pid>.<12 hex>.tmp` and its `-journal`) and the sync lock. Nothing else (section 4.3). |
| `CONTRACT.md:187-191` | ONE function, inside `BEGIN IMMEDIATE`, temporary name, rename, commit | The same function (`publishStatusFile`, `app/lib/server/registry.ts:608-654`) writes both files inside the same `BEGIN IMMEDIATE`, the export first (section 4.4). |
| `CONTRACT.md:190-191` | `status_seq` is information only | Kept. The pair key is a new random `publication_id`, never `status_seq` and never a time (section 4.5). |
| `CONTRACT.md:191-195` | called by the sync unit after every run and by the app after each action | Unchanged callers; every caller takes the same publication lock (section 4.1). |
| `CONTRACT.md:195-198` | tables `tube_status` and `meta` | Both unchanged, column for column, including `meta.registry_read_at`. With the switch off the file is exactly v1.5; with it on, the four tables of section 2 are added. |
| `CONTRACT.md:198` | "No codes, labels, file names or notes." | Kept. One clinical item is added on purpose, the group label from a closed list of seven (decision 6; section 7). Condition labels cross only through the allow-list, the closed alphabet and the checks of section 1.3. |
| `CONTRACT.md:199-206` | the Admin reads only this file, read-only per request, uses a row only when token AND issue match | Kept. The same rule governs every new table; the Admin may also open `behaviour_export.sqlite` read-only while it builds a dataset (section 6). |
| `CONTRACT.md:202-203` | "Atlas status unavailable" when `written_at` is older than 2 hours | Same rule and the Admin's own timestamp validation for behaviour and for the build (section 6, R3). |
| `CONTRACT.md:97`, `:104-108` | each answer row has exactly `token, issue, label, received_on, state, reason` | A seventh key, `conditions` (section 1.3.1). It is sent only after the Atlas ignores unknown keys (gbarcia/behaviour-atlas#6; section 5, step 0). |
| `CONTRACT.md:112-123` | what the Atlas stores and when an answer is applied | One additive column `registry_expectations.conditions`; an invalid `conditions` value registers nothing for that token and never rejects the answer (section 1.3.1). |
| `CONTRACT.md:156-157` | credit does not depend on `state` | Kept: behaviour of a withdrawn visit still crosses; what the Admin does with it is LES side (R7). |
| `CONTRACT.md:237-238` | same Unix user: the status file is a boundary of configuration | Applies to the export too. |
| `CONTRACT.md:239` | status reaches the Admin up to 10 minutes late | Same for behaviour. |
| `CONTRACT.md:248` | stream B: no kept handle on the status file | Same for the export. |
| `CONTRACT.md:290-292` | out of this round: "any change to Nexo, to the analysis code or to how a movie is linked to a sample" | **Narrowed, not removed.** v1.7 still changes nothing in Nexo, in the analysis code (no behaviour is recomputed: the writer reads `tracks.state`, `track_windows.state` and `features_json` as the worker stored them) or in sample linking. Nexo and Admin changes are governed by the campaign phases (`CONTEXT.md`, "Phases"), not by this contract. |
| `CONTRACT.md:296-298` | A and C share only point 4, the token format and the file of point 11 | They also share `behaviour_export.sqlite` and the new tables of the status file. |

---

## 1. Definitions

### 1.1 Eligible run of a token
A run is **eligible** for token `t` when ALL of these hold:
1. it belongs to an upload CREDITED to `t` by the v1.5 rule, `creditOf` (`app/lib/core/registry.ts:186-203`): a hand
   assignment to a token that is not retired, or rule 7(b) with every veto passing (the recording-day veto is `:181`).
   The runs are the ones `credits()` joins to that upload (`app/lib/server/registry.ts:283-285`, `:304-335`). These are
   always Add-movies runs with a batch (`RUNS`, `:283-285`), so labels stored by the atlas importer
   (`app/scripts/import-atlas.ts:50-58`) never reach the bridge. **The credit rule is unchanged.**
2. its token is stored and not retired (`reason IS NOT 'not_in_registry'`), the set of `tube_status`
   (`app/lib/server/registry.ts:375-379`);
3. `runs.status = 'ready'` and the run is visible in the active atlas: `atlas_version_id` is the active version or
   NULL (`RUNS_OF`, `app/lib/exploreData.ts:58-61`; active version `:47-56`);
4. **its assay is Behaviour.** The upload's ORIGINAL file name parses with `parseLabFileName`
   (`app/lib/core/labNaming.ts:62-80`), which removes the token itself, once (`:64`); the writer never strips it before
   (`stripTubeToken` is not idempotent with two token parts, `app/lib/core/tubeToken.ts:36-37`; SOL3-10), and
   `isBehaviourAssay` holds (`:31-34`). Phago (`:28-29`; the Admin offers `Behaviour` or `Phago`, LES
   `docs/integration/admin-atlas-bridge.md:85-93`) is never eligible and is counted (`phago_runs`). If a run that
   passes 1 to 3 has a name whose assay cannot be read, the whole token is withheld (`assay_unknown`): the writer cannot
   promise "never Phago" for it. The file name is read inside the writer and never crosses.

Never eligible: runs `pending`, `excluded` (`app/lib/server/exclusions.ts:80`), `sent_back`, runs of a retired atlas
version (counted per token as `runs_not_visible`), Phago runs, and every upload that is to review (`CONTRACT.md:157-160`)
or has an unknown token.

### 1.2 One Atlas sample and one subject per token (decision 10)
The eligible runs of one token must all have the same subject (`runs.subject_code` equal as stored, and the same
`runs.subject_kind`) and the same Atlas sample (`runs.sample_id`), or all have no sample. Otherwise the token's behaviour
is **withheld** (no `tube_behaviour`, transitions or cells rows), with one reason: `subjects_differ`, `samples_differ`
(two or more samples) or `sample_partial` (some runs linked to a sample, some not). Why: a hand assignment is exempt
from the vetoes (`app/lib/core/registry.ts:198-199`) and name credit ignores case and the separator
(`:159-161`, `:175-179`), so one credited token can carry runs of two Atlas samples or two spellings of a subject, which
the patient page never pools (`app/lib/core/followup.ts:27-48`, `:59-60`). The credit rule and `tube_status` are not
changed by this: the same uploads stay credited and counted there.

### 1.3 Bridge condition (decision 11; F2)
Normalisation runs **before** any filtering to eligible runs (SOL-13), over the whole visible atlas:
1. The atlas reference is `baselineOf` (`app/lib/core/compare.ts:529-538`) over the conditions and declared baseline
   that `loadCompareData` gives on the same snapshot (all visible runs, `app/lib/compareData.ts:42-57`; condition list
   from `optionsOf`, `app/lib/core/explore.ts:329-338`; declared baseline `compareData.ts:57`). P2 extracts one pure
   helper used by both, so the writer never computes it from the token's runs only.
2. A condition is a **control** when, case ignored (`sameCondition`, `app/lib/core/compare.ts:527`), it is `Control`,
   `PBS`, `Vehicle`, the atlas reference, or a watcher control label (`CONTROL_LABELS`, `app/lib/watcher/labels.ts:22-28`).
   Every control crosses as the single label `Control`. This is `isFollowupControl` (`app/lib/core/followup.ts:139-143`)
   plus `Vehicle` always: the lab writes Control and PBS as Vehicle (`app/lib/core/labNaming.ts:7`) and the Admin's file
   names and tube labels use `Vehicle` (LES `docs/integration/admin-atlas-bridge.md:86-87`). The only difference from
   the patient page: when the atlas declares another reference, the patient page keeps `Vehicle` apart
   (`withFollowupControls`, `followup.ts:151-159`); the bridge does not. The raw control label never crosses: the
   watcher writes a patient's control as `Severe_Sepsis`, `Septic_Shock` or `Healthy Ctrl PBS` (`labels.ts:22-26`).
3. Every other condition is checked on its stored label, in the order of the table below; the first check that fails
   is the reason, and that condition of that token is withheld (its row, transitions and cells), never renamed or
   truncated. Write `L` for the stored label, `P1..Pk` for its **parts** (the pieces between `+` signs) and `J` for `L`
   with every `+` removed. A check "on every unit" runs on `L`, on `J` and on each part, and fails when any of them fails
   (so a code hidden in a composite such as `LTB4+Zz901` is caught; NEON3-6, SOL3-1).
4. A condition that passes every check crosses with the spelling of the condition registered for the visit that it
   matched (the first match in the registered order). The checks ignore case, so both spellings give the same result;
   runs of one token whose labels differ only in case pool into one row (section 1.4), and every crossing condition is
   one the Admin registered for that visit.

| Code | The condition is withheld when |
|---|---|
| `condition_alphabet` | `L` does not match `^[A-Za-z0-9+]{1,30}$`, the Admin's visit-condition alphabet (LES `db/admin/migrations/0065_visit_conditions.sql:22`), or a part is empty (`L` starts or ends with `+` or holds `++`). This alone refuses spaces, `_`, `.`, `-`, so file names (`Zz901.nd2`), hyphenated codes (`Zz-901`, `Zz-901-D5`), ISO dates and the token form `T-7K3QF`. Details accepts up to 60 characters (`app/lib/addData.ts:986`). |
| `condition_no_letter` | a part holds no ASCII letter (`100`, `10+50`, `IL8+10`). A bare number can be a client's numeric patient code, and the Admin's identifier check deliberately skips numeric-only keys (LES `frontends/admin/src/lib/identifier-check.ts:37-42`; NEON3-5, ASTRA3-10). |
| `condition_digits` | a unit holds a run of 6 or more digits (`J` catches `12+34567`). This covers record numbers (`looksLikeMrn`, seven or more digits, `app/lib/core/addMovies.ts:205-207`) and dates written as 6 or 8 digits, which `looksLikeMrn` deliberately masks (`maskStandaloneDates`, `:209-221`). |
| `condition_date` | a unit, lower-cased, CONTAINS a match of `[0-9]{1,2}(jan\|feb\|mar\|apr\|may\|jun\|jul\|aug\|sep\|oct\|nov\|dec)[a-z]*[0-9]{2,4}` or of `(jan\|…\|dec)[a-z]*[0-9]{3,6}` (for example `01Jan2099`, `A01Mar2099`, `Mar2099`, `Mar12099`). |
| `condition_token` | a PART, upper-cased, CONTAINS `T` followed by five characters of the token alphabet (`app/lib/core/tubeToken.ts:11`; for example `T7K3QF`, `LTB4+T7K3QF`, `LTB4T7K3QF`). Only parts are searched: `J` would manufacture a token from two harmless parts (`LTB4+fMLP` gives `LTB4FMLP`, which contains `TB4FML`), and a real token cannot span a `+`. `TL0259` and `LTB4` do not match (`0` and `1` are outside the alphabet; `LTB4` has two characters after `T`). |
| `condition_code` | for some unit `u`: `patientMatchKey(u)` (`app/lib/core/labNaming.ts:89-93`), or `patientMatchKey` of `u` without a trailing day `D<digits>` (the day part of a sample code, `app/lib/core/samples.ts:117`; catches `Zz901D5`), equals the `patientMatchKey` of any `runs.subject_code` or `samples.subject_code` of the Atlas database; or `u` lower-cased equals any of those codes lower-cased with every character outside `[a-z0-9]` removed (catches letter-only codes such as `DonorStudy`, for which `patientMatchKey` is null, SOL3-1); or `u` lower-cased contains a `samples.sample_code` lower-cased with its separators removed. |
| `condition_group_word` | a unit, lower-cased with spaces and `_` removed, equals one of the seven group labels (section 1.5) treated the same way (`SevereSepsis`, `SevereSepsis+LTB4`, `Severe+Sepsis` through `J`). |
| `condition_assay_word` | a unit, lower-cased, is an assay word of the lab convention: `behaviour`, `behavior`, `phago`, `phagocytosis` (`ASSAYS`, `app/lib/core/labNaming.ts:29`; SOL3-1). |
| `condition_not_registered` | `L` does not equal, ignoring case, any condition registered for the token's visit (section 1.3.1; F2). A token whose visit registered nothing, or whose `conditions` value was invalid or never received, sends only `Control`. |

The privacy guards run before the allow-list on purpose: a registered condition that looks like a code is still
withheld (defence in depth, F2). The checks run on the stored label, inside the writer; the label of a withheld
condition is never written anywhere (not in the files, logs, mails or the cross-check output). Every crossing condition
satisfies the condition grammar of section 2.0 (alphabet, no empty part, a letter in every part), so it is always valid
in the workbook's `condition` column (NEON3-5). `Control` passes every check and needs no registration; a control word
the Admin registered (`Vehicle`, `PBS`) is never looked up, because step 2 has already made the run's condition
`Control`.

#### 1.3.1 The `conditions` key of the Admin's answer (F2; Admin to Atlas)
- **Content.** Each row of `admin.atlas_expectations()` (LES `db/admin/migrations/0051_atlas_bridge.sql:644`) gains a
  seventh key, `conditions`: a JSON array of the visit's registered conditions exactly as stored in
  `admin.visit_condition.conditions` (LES `0065_visit_conditions.sql:15-23`: one to six per visit, each
  `^[A-Za-z0-9+]{1,30}$`, `:20-22`), in stored order; `[]` when the visit has none. Nothing else is added.
- **Revision.** The Admin transaction that writes a visit's conditions also advances `admin.atlas_registry_revision`,
  so v1.5's "equal revisions carry the same content" (`CONTRACT.md:98-103`) keeps holding (LES side, same release as
  the key).
- **Gate.** The key reaches production only after gbarcia/behaviour-atlas#6 (the Atlas reader ignores unknown keys) is
  deployed in BOTH trees of the Atlas host; today's reader rejects a row with any extra key and the whole answer with it
  (`exactKeys`, `app/lib/core/registry.ts:61-66`, used at `:86`). Rollout order in section 5, step 0 (SOL3-8).
- **Atlas reading (P2).** A valid value is an array of 0 to 6 strings, each matching `^[A-Za-z0-9+]{1,30}$`. Anything
  else (absent, `null`, not an array, more than six items, an item that is not such a string) registers nothing for
  that token and is counted by the sync (`conditions_withheld`, a count like `labelsWithheld`,
  `app/lib/core/registry.ts:84`, `:95`). The answer is still applied: this key never puts the v1.5 bridge in failure
  and never changes `tube_status`.
- **Storage.** One additive Atlas migration adds `registry_expectations.conditions TEXT` (the validated JSON array;
  NULL = never received), replaced on every applied answer like the label, date and state (`CONTRACT.md:112-123`;
  table at `app/migrations/0024_registry_bridge.sql:10-20`). Older trees ignore the column.
- **Before the Admin sends the key** every token registers nothing and only `Control` crosses: the fail-closed default
  of F2, not an error.
- **Privacy.** Registered conditions are lab-typed text the Admin already refuses when it looks like a record number
  (LES `0065_visit_conditions.sql:50`). They go Admin to Atlas only, to the Unix user that already receives the labels
  (`CONTRACT.md:237-238`), and come back only as the spelling of a matched condition.

### 1.4 Pooling
Within one token and one bridge condition, the cells of all eligible runs (positions) are added; two tokens are never
added. Same semantics as `patientSeries` (`app/lib/core/followup.ts:66-83`) over `runCounts`
(`app/lib/core/compare.ts:52-61`). A token is one draw (`CONTRACT.md:58-63`).

### 1.5 Group label (decision 12)
Exactly seven values, written literally in the DDL and in the Admin's reader: `Healthy donor`, `Hospitalized control`,
`Infection without sepsis`, `Severe sepsis`, `Septic shock`, `Flu A` (today's `DISEASES`,
`app/lib/core/atlasExport.ts:13-20`) and `Diagnosis pending` (`app/lib/core/diagnosis.ts:5`). Adding a label to
`DISEASES` is a contract change; a P2 test fails when the two lists differ.

For a token whose behaviour crosses, the label is the common `runs.disease` of its eligible runs, with three guards that
each give `Diagnosis pending` and a reason:
1. any eligible run's `runs.disease` is outside the seven: `group_not_in_contract`;
2. any eligible run's stored `runs.disease` differs from what `diagnosisOf` (`app/lib/core/samples.ts:66-77`) gives now
   for that run, computed read-only from the same inputs as `applyDiagnosisRule` (its linked sample's category, else its
   patient's category, kind from `kindForDiagnosis`; `app/lib/server/samples.ts:492-515`, `app/lib/core/samples.ts:79-87`):
   `group_not_rule_derived`. This is how the bridge guarantees decision 6 for labels that bypassed the rule, such as the
   `renamed-import` branch of Details (`app/lib/addData.ts:1003-1013`). The rule is recomputed on manual link and unlink
   (`app/lib/addData.ts:1128`, `:1141-1142`), on workbook sync (`app/lib/server/samples.ts:130`), on patient-category
   relabelling (`:320`), on automatic linking (`:479-482`) and by `apply-diagnosis-rule` (`:492-515`);
3. the eligible runs do not all carry the same value: `groups_mixed`.

`behaviour_token.group_label` is NULL when the token's behaviour does not cross.

### 1.6 Losses (decision 20; F3, F5): the closed list of reason codes
Every token, condition or field left out is reported **per token** in `behaviour_loss` with one of these 29 codes; the
DDL of section 2.1 lists exactly the same codes, and a new code is a contract change. `n` counts the unit in the third
column.

| Code | Level and effect | `n` counts |
|---|---|---|
| `assay_unknown`, `subjects_differ`, `samples_differ`, `sample_partial` | token withheld (sections 1.1, 1.2) | 1 |
| `conditions_over_limit` | token withheld: more than 99 filmed conditions (section 2.3); `conditions_filmed` and `conditions_exported` are written 0 | filmed conditions |
| `phago_runs` | Phago runs not counted (information) | runs |
| `runs_not_visible` | credited `ready` runs outside the active version, not counted (information) | runs |
| `groups_mixed`, `group_not_rule_derived`, `group_not_in_contract` | group set to `Diagnosis pending` | 1 |
| `condition_alphabet`, `condition_no_letter`, `condition_digits`, `condition_date`, `condition_token`, `condition_code`, `condition_group_word`, `condition_assay_word`, `condition_not_registered` | condition withheld (section 1.3) | conditions |
| `condition_pending` | filmed condition not exported: no eligible run, at least one run `pending` (section 2.3; F3) | conditions |
| `condition_not_eligible` | filmed condition not exported: no eligible run and none pending (every run excluded, sent back, of a retired version or Phago; section 2.3; F3) | conditions |
| `track_state_invalid` | condition withheld: a track state outside B1..B5 (section 2.4) | conditions |
| `zero_cells` | condition not exported: 0 cells (decision 17) | conditions |
| `window_settings_unknown`, `window_settings_differ` | condition exported with `transitions_status = 'missing'`: the token's runs have unknown, mixed or non-active window settings (section 3.3; F5) | conditions |
| `transitions_bad_state`, `transitions_no_windows` | condition exported with `transitions_status = 'missing'` (section 3.3) | conditions |
| `minutes_unknown`, `minutes_span_clock_groups` | condition exported with `minutes_since_first` NULL (section 2.4) | conditions |

**One reason per lost condition (F3).** For a token whose status is `exported` or `nothing`, every filmed condition
without a `tube_behaviour` row has exactly one reason, the first that applies in this order: a check of section 1.3;
`condition_pending`; `condition_not_eligible`; `track_state_invalid`; `zero_cells`. Hence, per token,
`conditions_filmed - conditions_exported` equals the sum of `n` over the codes from `condition_alphabet` to
`zero_cells` in the table above (the "lost-condition codes"); P2 asserts it and the Admin checks it (R13). A `withheld`
token writes its token-level reason only: no condition-level codes, no rows. Each exported row with
`transitions_status = 'missing'` has exactly one transitions code, the first that applies in the order
`window_settings_unknown`, `window_settings_differ`, `transitions_bad_state`, `transitions_no_windows`; each exported
row with NULL minutes has exactly one minutes code.

---

## 2. The schema of both files (F1) and the new tables of `registry_status.sqlite` (switch on only)

### 2.0 Value formats, in one place
Every value that crosses has exactly one format, stated here and enforced by the DDL of sections 2.1 and 3.2 wherever a
check constraint can express it; the rest is asserted by P2 tests and checked again by the Admin (R5). LES documents,
readers and the fixture's `bridge-input.json` follow this list and cite it; they define no column of their own.

| Item | Where | Format |
|---|---|---|
| `publication_id` | `behaviour_meta`, export `meta` | 32 lower-case hexadecimal characters (16 random bytes), no dashes; not a UUID (section 4.5). |
| `written_at` | export `meta` (and v1.5 `meta`) | ISO 8601 UTC with milliseconds, `YYYY-MM-DDTHH:MM:SS.sssZ`, a real calendar instant. |
| `token` | every table | `T-` and five characters of `BCDFGHJKLMNPQRSTVWXZ23456789` (`app/lib/core/tubeToken.ts:11-13`; `app/migrations/0024_registry_bridge.sql:11`). |
| `issue` | every table | as stored in `registry_expectations.issue`: 36 characters (`0024_registry_bridge.sql:12`; a lower-case UUID, `app/lib/core/registry.ts:27`, `:93`); compared ignoring case (R2). |
| `condition` | `tube_behaviour`, `transitions`, `cells` | `Control`, or a registered spelling that passed section 1.3: `^[A-Za-z0-9+]{1,30}$`, no empty `+`-part, an ASCII letter in every part. |
| `group_label` | `behaviour_token` | one of the seven of section 1.5, literally; NULL unless `status = 'exported'`. |
| `behaviour`, `from_behaviour`, `to_behaviour` | export | `B1` to `B5`. |
| `atlas_version` | `behaviour_meta`, export `meta` | the integer `atlas_versions.id` (>= 1), stored once per file, never per row; NULL in `behaviour_meta` only with a `failure`. |
| `min_cells` | `behaviour_meta` | integer 1 to 1,000 (F6); NULL only when `failure = 'behaviour_failed'` (F8). |
| `conditions_filmed`, `conditions_exported` | `behaviour_token` | integers, 0 <= exported <= filmed <= 99 (F6). |
| counts (`b1`..`b5`, `cells`, `movies`, `positions`, `count`, `n`) | status and export | integers >= 0 (`cells`, `movies`, `positions`, `n` >= 1). |
| `minutes_since_first` | `tube_behaviour` | integer >= 0, or NULL with exactly one minutes code (section 1.6). |
| `transitions_status` | `tube_behaviour` | `ok` or `missing`. |
| `window_frames` | export `meta` | odd integer 3 to 15 (`app/lib/settings/schema.json:27`; odd rule `window_odd`, `:50`). |
| `smoothing` | export `meta` | integer `0` (off) or `1` (on); any on/off text is a workbook encoding, LES side. |
| `measure_units` | export `meta` | `voxel_frame` or `um_min` (`app/lib/settings/schema.json:40`). |
| `missing_measures` | export `meta` | text holding a JSON array of measure names from the 27 keys of `MEASURE_INFO`, in `MEASURE_INFO` order (`app/lib/core/measureInfo.ts:9-38`), no duplicates; `[]` when none. |
| `background_status` | export `meta` | `ok`, `none` or `withheld` (section 3.5). |
| `umap_x`, `umap_y` | `cells` | finite numbers rounded to 3 decimals, BOTH present or BOTH NULL (F6); `atlas_background`: both always present. |
| 27 measures | `cells` | finite numbers rounded to 4 significant digits, or NULL. |
| `failure` | `behaviour_meta` | NULL or one of the six codes of the DDL below. |
| `reason` | `behaviour_loss` | one of the 29 codes of section 1.6. |
| `registry_revision` | export `meta` | integer >= 0, or NULL when the Atlas never applied an answer. |
| caps | export `meta` | `cells_cap = 400`, `background_cap = 2000`. |

**What does not exist on the bridge** (NEON3-2, NEON3-3, ASTRA3-14, ASTRA3-15). No `group_status` column: a token's
group is mixed exactly when `behaviour_loss` has `groups_mixed` for it (`Diagnosis pending` can also come from
`group_not_rule_derived`, `group_not_in_contract` or from the diagnosis rule itself). No `withheld` column: a whole draw
is refused only by `behaviour_token.status = 'withheld'`, never by the mere presence of a loss row; an `exported` token
with a lost condition keeps its other rows. No `atlas_version` per row. No reason `spans_samples` (the codes are
`samples_differ` and `sample_partial`). No `transition_window_frames` and no text smoothing in the files. No time other
than the three of R15.

### 2.1 DDL of the new tables

```sql
CREATE TABLE behaviour_meta (                      -- exactly one row, id = 1 (as registry_meta, 0024_registry_bridge.sql:28)
  id             INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  publication_id TEXT    NOT NULL CHECK (length(publication_id) = 32 AND publication_id NOT GLOB '*[^0-9a-f]*'),
  atlas_version  INTEGER CHECK (atlas_version IS NULL OR (typeof(atlas_version) = 'integer' AND atlas_version >= 1)),
  min_cells      INTEGER CHECK (min_cells IS NULL OR (typeof(min_cells) = 'integer' AND min_cells BETWEEN 1 AND 1000)),
  failure        TEXT    CHECK (failure IS NULL OR failure IN ('behaviour_failed', 'no_active_version',
                   'export_target_conflict', 'export_target_refused', 'export_cleanup_failed', 'export_write_failed')),
  CHECK (min_cells IS NOT NULL OR failure IS 'behaviour_failed'),          -- F8 (IS: NULL-safe)
  CHECK (atlas_version IS NOT NULL OR failure IS NOT NULL),
  CHECK (failure IS NOT 'no_active_version' OR atlas_version IS NULL)
);

CREATE TABLE behaviour_token (                     -- one row per token of tube_status
  token               TEXT    NOT NULL PRIMARY KEY CHECK (token GLOB 'T-[BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789]'),
  issue               TEXT    NOT NULL CHECK (length(issue) = 36),   -- equals tube_status.issue of the same token
  status              TEXT    NOT NULL CHECK (status IN ('exported', 'withheld', 'nothing')),
  group_label         TEXT    CHECK (group_label IN ('Healthy donor', 'Hospitalized control', 'Infection without sepsis',
                        'Severe sepsis', 'Septic shock', 'Flu A', 'Diagnosis pending')),
  conditions_filmed   INTEGER NOT NULL CHECK (typeof(conditions_filmed) = 'integer' AND conditions_filmed BETWEEN 0 AND 99),
  conditions_exported INTEGER NOT NULL CHECK (typeof(conditions_exported) = 'integer'
                        AND conditions_exported BETWEEN 0 AND conditions_filmed),
  UNIQUE (token, issue),
  CHECK ((status = 'exported') = (group_label IS NOT NULL)),
  CHECK ((status = 'exported') = (conditions_exported >= 1))
);

CREATE TABLE tube_behaviour (                      -- one row per exported (token, bridge condition)
  token               TEXT    NOT NULL,
  issue               TEXT    NOT NULL,
  condition           TEXT    NOT NULL CHECK (length(condition) BETWEEN 1 AND 30 AND condition NOT GLOB '*[^A-Za-z0-9+]*'
                        AND instr('+' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(condition, '0', ''), '1', ''), '2', ''), '3', ''), '4', ''), '5', ''), '6', ''), '7', ''), '8', ''), '9', '') || '+', '++') = 0),
  b1                  INTEGER NOT NULL CHECK (typeof(b1) = 'integer' AND b1 >= 0),
  b2                  INTEGER NOT NULL CHECK (typeof(b2) = 'integer' AND b2 >= 0),
  b3                  INTEGER NOT NULL CHECK (typeof(b3) = 'integer' AND b3 >= 0),
  b4                  INTEGER NOT NULL CHECK (typeof(b4) = 'integer' AND b4 >= 0),
  b5                  INTEGER NOT NULL CHECK (typeof(b5) = 'integer' AND b5 >= 0),
  cells               INTEGER NOT NULL CHECK (typeof(cells) = 'integer' AND cells >= 1),
  movies              INTEGER NOT NULL CHECK (typeof(movies) = 'integer' AND movies >= 1),
  positions           INTEGER NOT NULL CHECK (typeof(positions) = 'integer'),
  minutes_since_first INTEGER CHECK (minutes_since_first IS NULL
                        OR (typeof(minutes_since_first) = 'integer' AND minutes_since_first >= 0)),
  transitions_status  TEXT    NOT NULL CHECK (transitions_status IN ('ok', 'missing')),
  PRIMARY KEY (token, condition),
  FOREIGN KEY (token, issue) REFERENCES behaviour_token (token, issue),
  CHECK (cells = b1 + b2 + b3 + b4 + b5),
  CHECK (positions >= movies)
);

CREATE TABLE behaviour_loss (
  token  TEXT    NOT NULL,
  issue  TEXT    NOT NULL,
  reason TEXT    NOT NULL CHECK (reason IN (
    'assay_unknown', 'subjects_differ', 'samples_differ', 'sample_partial', 'conditions_over_limit', 'phago_runs',
    'runs_not_visible', 'groups_mixed', 'group_not_rule_derived', 'group_not_in_contract', 'condition_alphabet',
    'condition_no_letter', 'condition_digits', 'condition_date', 'condition_token', 'condition_code',
    'condition_group_word', 'condition_assay_word', 'condition_not_registered', 'condition_pending',
    'condition_not_eligible', 'track_state_invalid', 'zero_cells', 'window_settings_unknown',
    'window_settings_differ', 'transitions_bad_state', 'transitions_no_windows', 'minutes_unknown',
    'minutes_span_clock_groups')),
  n      INTEGER NOT NULL CHECK (typeof(n) = 'integer' AND n >= 1),
  PRIMARY KEY (token, reason),
  FOREIGN KEY (token, issue) REFERENCES behaviour_token (token, issue)
);
```

The condition check removes the digits and then looks for `++` in `'+' || rest || '+'`: an empty part or a part made of
digits only leaves one, so the check is exactly "alphabet, no empty part, a letter in every part" (section 2.0).
The writer builds the file with `PRAGMA foreign_keys = ON`, so a child row with another issue than its token's cannot
be written (SOL-19); the Admin checks it again (R2). `behaviour_token.issue` comes from the same
`registry_expectations` row as `tube_status.issue` (`app/lib/server/registry.ts:377`), and P2 asserts they are equal.
What a check constraint cannot express (one `behaviour_token` row per `tube_status` token, `conditions_exported` equal
to the token's `tube_behaviour` rows, the loss sums of section 1.6) is asserted by P2 on every built file and checked
by the Admin (R5, R13).

### 2.2 `behaviour_meta`
Always exactly one row when the switch is on. `publication_id` pairs the two files (section 4.5). `atlas_version` is
the integer id, the same in the export (decision 19; never a version label). `min_cells` is the setting
`followup.min_cells` read as the patient page reads it (`projectSettings`, `app/app/patient/[code]/page.tsx:32`;
setting at `app/lib/settings/schema.json:14`, default `MIN_CELLS = 30`, `app/lib/core/followup.ts:15`), so the Admin
marks "low" with the Atlas's threshold: low samples are marked, never dropped (`CONTEXT.md:50-51`; day medians keep
them, `app/lib/core/followup.ts:228-243`). The bridge carries 1 to 1,000 (F6); the Atlas setting allows up to 10,000
(`schema.json:14`). The writer reads it FIRST in step 3 of section 4.4; when the project file cannot be read or is
invalid (`projectSettings` throws, `app/lib/settings/server.ts:28-60`) or the value is outside 1 to 1,000, the row is
`failure = 'behaviour_failed'` with `min_cells` NULL (F8; SOL3-3), and v1.5 publication goes on, as it never reads
project settings (`app/lib/server/registry.ts:608-654`). When `failure` is not NULL, `behaviour_token`,
`tube_behaviour` and `behaviour_loss` are empty and the export was not replaced in this publication (section 4.6). One
rule, no exception (ASTRA-9).

### 2.3 `behaviour_token`
One row for every token of `tube_status`, so a missing behaviour row is always explained (SOL-22):
- `exported`: at least one `tube_behaviour` row; `group_label` set.
- `withheld`: a token-level reason in `behaviour_loss` (section 1.6); no rows, no group.
- `nothing`: no row; either no credited run at all (`conditions_filmed = 0`), or every filmed condition is lost, each
  with its reason (section 1.6).

**Filmed conditions (F3; SOL3-2).** `conditions_filmed` = the distinct bridge conditions, after the control
normalisation of section 1.3 step 2 and BEFORE any other filter, over ALL runs of the token's credited uploads, whatever
their status (`ready`, `pending`, `excluded`, `sent_back`), atlas version or assay: the very runs `tube_status.positions`
counts (`countsOf`, `app/lib/server/registry.ts:353-368`). Labels are compared ignoring case, as the pooling of section
1.3 step 4 does. `conditions_exported` = rows in `tube_behaviour`. A draw with a ready `Control` position and a pending
`LTB4` position is therefore filmed 2, exported 1, with `condition_pending` 1; a draw with two ready `Control` positions
is filmed 1, exported 1. A draw with a withheld condition (filmed 2, exported 1) is told apart from a single-condition
draw (filmed 1, exported 1) without naming the withheld label (decision 14). A token with more than 99 filmed
conditions is `withheld` with `conditions_over_limit` (its true count in `n`), filmed and exported written 0.

### 2.4 `tube_behaviour`
- `b1`..`b5`: `count(*)` of `tracks` of the eligible runs of that condition, grouped by `tracks.state`
  (`app/migrations/0002_atlas.sql:32-43`). Counts, not shares; the Admin divides by `cells` as `pooled` does
  (`app/lib/core/followup.ts:50-56`).
- `cells >= 1`. A condition whose eligible runs have 0 tracks is not exported (`zero_cells`), as `patientSeries` gives
  no point for it (`followup.ts:79`). No 0/0 can reach the workbook.
- A track state outside B1..B5 makes Explore fail (`app/lib/exploreData.ts:124-125`); the writer withholds that
  condition (`track_state_invalid`), never partial counts.
- `movies`: distinct credited uploads with an eligible run in this row. `positions`: eligible runs (one run = one
  recording position of an ND2). This is a count of **positions, not wells** (decision 13): two positions of one well
  count 2, and no well identity crosses. Note: `tube_status.positions` counts every run of the token's credited uploads
  (`app/lib/server/registry.ts:361-362`), so the two numbers differ by design.
- `minutes_since_first` (decision 18). For each eligible run of the row with a readable `acquired_at`
  (`uploads.inspect_json.acquired_at`, UTC, whole seconds, `worker/atlas_worker/inspect_nd2.py:67-76`), take the
  minutes Explore gives it: `recordingClock` (`app/lib/exploreData.ts:88-120`) over `minutesSinceFirst`
  (`app/lib/core/acquisitionTime.ts:22-40`), i.e. whole minutes after the earliest recording of the same subject code
  on the same calendar day in `America/New_York` (`acquisitionTime.ts:1`, key at `:31`), over every run of the active
  version or of origin `new` with a batch, whatever its status, except removed batches. The **clock group** of a run is
  that (subject code, lab day). If all timed runs of the row are in one clock group, the value is the minimum of their
  minutes; if they span two or more clock groups, NULL with `minutes_span_clock_groups` (a hand-assigned recording on
  another day can do this; SOL-7, ASTRA-19); if none is timed, NULL with `minutes_unknown`. All positions of one ND2
  share `acquired_at` (`app/lib/core/explore.ts:481`). The reference recording can be a movie of the same person that
  day that is not credited to this token: "first recording that day" is of the person, not of the tube. The patient
  page shows a different clock (per sample, leaves 0 unset, `app/lib/server/patientData.ts:207-220`); the bridge
  follows Explore's, which is defined per person and day.
- `transitions_status`: `ok` when the export carries the 25 counts of this row; `missing` when it carries none
  (section 3.3). Never zeros in place of missing counts (decision 15).
- The atlas version of every row is `behaviour_meta.atlas_version`; it is not repeated per row.

---

## 3. `behaviour_export.sqlite` (second file, beside the status file)

### 3.1 Why a second file
The Admin opens the status file read-only on every page request that shows Atlas status (`CONTRACT.md:199-200`).
Transitions, the cell sheet and the background are needed only when a lab member builds a dataset; keeping them out
keeps the per-request open small and the status file "counts plus one label".

### 3.2 DDL

```sql
PRAGMA application_id = 1111573848;   -- 0x42414558 "BAEX"; the status file keeps 0x42415253 "BARS" (app/lib/server/registry.ts:529-530)

CREATE TABLE meta (                   -- exactly one row, id = 1
  id                INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  publication_id    TEXT    NOT NULL CHECK (length(publication_id) = 32 AND publication_id NOT GLOB '*[^0-9a-f]*'),
                                        -- equals behaviour_meta.publication_id of the same publication
  written_at        TEXT    NOT NULL CHECK (written_at GLOB
                      '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
                      AND strftime('%Y-%m-%dT%H:%M:%fZ', written_at) IS written_at),   -- a real calendar instant
  atlas_version     INTEGER NOT NULL CHECK (typeof(atlas_version) = 'integer' AND atlas_version >= 1),
  registry_revision INTEGER CHECK (registry_revision IS NULL
                      OR (typeof(registry_revision) = 'integer' AND registry_revision >= 0)),   -- NULL: never read
  cells_cap         INTEGER NOT NULL CHECK (cells_cap = 400),
  background_cap    INTEGER NOT NULL CHECK (background_cap = 2000),
  background_status TEXT    NOT NULL CHECK (background_status IN ('ok', 'none', 'withheld')),
  window_frames     INTEGER NOT NULL CHECK (typeof(window_frames) = 'integer' AND window_frames BETWEEN 3 AND 15
                      AND window_frames % 2 = 1),
  smoothing         INTEGER NOT NULL CHECK (typeof(smoothing) = 'integer' AND smoothing IN (0, 1)),
  measure_units     TEXT    NOT NULL CHECK (measure_units IN ('voxel_frame', 'um_min')),
  missing_measures  TEXT    NOT NULL CHECK (json_valid(missing_measures) AND json_type(missing_measures) = 'array')
);

CREATE TABLE transitions (
  token          TEXT    NOT NULL CHECK (token GLOB 'T-[BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789]'),
  issue          TEXT    NOT NULL CHECK (length(issue) = 36),
  condition      TEXT    NOT NULL CHECK (length(condition) BETWEEN 1 AND 30 AND condition NOT GLOB '*[^A-Za-z0-9+]*'
              AND instr('+' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(condition, '0', ''), '1', ''), '2', ''), '3', ''), '4', ''), '5', ''), '6', ''), '7', ''), '8', ''), '9', '') || '+', '++') = 0),
  from_behaviour TEXT    NOT NULL CHECK (from_behaviour IN ('B1','B2','B3','B4','B5')),
  to_behaviour   TEXT    NOT NULL CHECK (to_behaviour   IN ('B1','B2','B3','B4','B5')),
  count          INTEGER NOT NULL CHECK (typeof(count) = 'integer' AND count >= 0),
  PRIMARY KEY (token, condition, from_behaviour, to_behaviour)
);

CREATE TABLE cells (
  token     TEXT    NOT NULL CHECK (token GLOB 'T-[BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789][BCDFGHJKLMNPQRSTVWXZ23456789]'),
  issue     TEXT    NOT NULL CHECK (length(issue) = 36),
  condition TEXT    NOT NULL CHECK (length(condition) BETWEEN 1 AND 30 AND condition NOT GLOB '*[^A-Za-z0-9+]*'
              AND instr('+' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(condition, '0', ''), '1', ''), '2', ''), '3', ''), '4', ''), '5', ''), '6', ''), '7', ''), '8', ''), '9', '') || '+', '++') = 0),
  seq       INTEGER NOT NULL CHECK (typeof(seq) = 'integer' AND seq BETWEEN 1 AND 400),
  behaviour TEXT    NOT NULL CHECK (behaviour IN ('B1','B2','B3','B4','B5')),
  umap_x    REAL    CHECK (umap_x IS NULL OR (typeof(umap_x) = 'real' AND abs(umap_x) <= 1.7976931348623157e308)),
  umap_y    REAL    CHECK (umap_y IS NULL OR (typeof(umap_y) = 'real' AND abs(umap_y) <= 1.7976931348623157e308)),
  TraveledDistance     REAL CHECK (TraveledDistance IS NULL OR (typeof(TraveledDistance) = 'real' AND abs(TraveledDistance) <= 1.7976931348623157e308)),
  MeanVelocity         REAL CHECK (MeanVelocity IS NULL OR (typeof(MeanVelocity) = 'real' AND abs(MeanVelocity) <= 1.7976931348623157e308)),
  StdVelocity          REAL CHECK (StdVelocity IS NULL OR (typeof(StdVelocity) = 'real' AND abs(StdVelocity) <= 1.7976931348623157e308)),
  MaxVelocity          REAL CHECK (MaxVelocity IS NULL OR (typeof(MaxVelocity) = 'real' AND abs(MaxVelocity) <= 1.7976931348623157e308)),
  MinVelocity          REAL CHECK (MinVelocity IS NULL OR (typeof(MinVelocity) = 'real' AND abs(MinVelocity) <= 1.7976931348623157e308)),
  CVvelocity           REAL CHECK (CVvelocity IS NULL OR (typeof(CVvelocity) = 'real' AND abs(CVvelocity) <= 1.7976931348623157e308)),
  LinearDistance       REAL CHECK (LinearDistance IS NULL OR (typeof(LinearDistance) = 'real' AND abs(LinearDistance) <= 1.7976931348623157e308)),
  Tortuosity           REAL CHECK (Tortuosity IS NULL OR (typeof(Tortuosity) = 'real' AND abs(Tortuosity) <= 1.7976931348623157e308)),
  MeanVolume           REAL CHECK (MeanVolume IS NULL OR (typeof(MeanVolume) = 'real' AND abs(MeanVolume) <= 1.7976931348623157e308)),
  MeanSurfaceArea      REAL CHECK (MeanSurfaceArea IS NULL OR (typeof(MeanSurfaceArea) = 'real' AND abs(MeanSurfaceArea) <= 1.7976931348623157e308)),
  MeanSphericity       REAL CHECK (MeanSphericity IS NULL OR (typeof(MeanSphericity) = 'real' AND abs(MeanSphericity) <= 1.7976931348623157e308)),
  MeanProlateEllipt    REAL CHECK (MeanProlateEllipt IS NULL OR (typeof(MeanProlateEllipt) = 'real' AND abs(MeanProlateEllipt) <= 1.7976931348623157e308)),
  MeanOblateEllipt     REAL CHECK (MeanOblateEllipt IS NULL OR (typeof(MeanOblateEllipt) = 'real' AND abs(MeanOblateEllipt) <= 1.7976931348623157e308)),
  MeanMajorAxis        REAL CHECK (MeanMajorAxis IS NULL OR (typeof(MeanMajorAxis) = 'real' AND abs(MeanMajorAxis) <= 1.7976931348623157e308)),
  MeanMidAxis          REAL CHECK (MeanMidAxis IS NULL OR (typeof(MeanMidAxis) = 'real' AND abs(MeanMidAxis) <= 1.7976931348623157e308)),
  MeanMinAxis          REAL CHECK (MeanMinAxis IS NULL OR (typeof(MeanMinAxis) = 'real' AND abs(MeanMinAxis) <= 1.7976931348623157e308)),
  MeanAR1              REAL CHECK (MeanAR1 IS NULL OR (typeof(MeanAR1) = 'real' AND abs(MeanAR1) <= 1.7976931348623157e308)),
  MeanAR2              REAL CHECK (MeanAR2 IS NULL OR (typeof(MeanAR2) = 'real' AND abs(MeanAR2) <= 1.7976931348623157e308)),
  MeanAR3              REAL CHECK (MeanAR3 IS NULL OR (typeof(MeanAR3) = 'real' AND abs(MeanAR3) <= 1.7976931348623157e308)),
  AngleOfDirection_Sum REAL CHECK (AngleOfDirection_Sum IS NULL OR (typeof(AngleOfDirection_Sum) = 'real' AND abs(AngleOfDirection_Sum) <= 1.7976931348623157e308)),
  StdVolume            REAL CHECK (StdVolume IS NULL OR (typeof(StdVolume) = 'real' AND abs(StdVolume) <= 1.7976931348623157e308)),
  StdSurfaceArea       REAL CHECK (StdSurfaceArea IS NULL OR (typeof(StdSurfaceArea) = 'real' AND abs(StdSurfaceArea) <= 1.7976931348623157e308)),
  StdSphericity        REAL CHECK (StdSphericity IS NULL OR (typeof(StdSphericity) = 'real' AND abs(StdSphericity) <= 1.7976931348623157e308)),
  StdMajorAxis         REAL CHECK (StdMajorAxis IS NULL OR (typeof(StdMajorAxis) = 'real' AND abs(StdMajorAxis) <= 1.7976931348623157e308)),
  StdMidAxis           REAL CHECK (StdMidAxis IS NULL OR (typeof(StdMidAxis) = 'real' AND abs(StdMidAxis) <= 1.7976931348623157e308)),
  StdMinAxis           REAL CHECK (StdMinAxis IS NULL OR (typeof(StdMinAxis) = 'real' AND abs(StdMinAxis) <= 1.7976931348623157e308)),
  AngleOfDirection_Std REAL CHECK (AngleOfDirection_Std IS NULL OR (typeof(AngleOfDirection_Std) = 'real' AND abs(AngleOfDirection_Std) <= 1.7976931348623157e308)),
  PRIMARY KEY (token, condition, seq),
  CHECK ((umap_x IS NULL) = (umap_y IS NULL))                     -- F6: both coordinates or neither
);

CREATE TABLE atlas_background (
  seq       INTEGER NOT NULL PRIMARY KEY CHECK (typeof(seq) = 'integer' AND seq BETWEEN 1 AND 2000),
  behaviour TEXT    NOT NULL CHECK (behaviour IN ('B1','B2','B3','B4','B5')),
  umap_x    REAL    NOT NULL CHECK (typeof(umap_x) = 'real' AND abs(umap_x) <= 1.7976931348623157e308),
  umap_y    REAL    NOT NULL CHECK (typeof(umap_y) = 'real' AND abs(umap_y) <= 1.7976931348623157e308)
);
```

`meta` has one key column, `id`, as `behaviour_meta`. `cells` has 34 columns: seven key, order and map columns plus
the 27 measures in `MEASURE_INFO` order (`app/lib/core/measureInfo.ts:9-38`; SOL-29). A REAL column stores an integer
value as a real, so `typeof` is `'real'` for every number the writer binds; `abs(x) <= 1.7976931348623157e308` refuses
the infinities (the writer writes NULL for a measure that is not finite, section 3.4). JSON functions in a check
constraint run only when a row is written; a reader that opens the file read-only never evaluates them. `from_behaviour` and
`to_behaviour` avoid the reserved words `FROM` and `TO`. The settings columns come from the active version's frozen
settings (`activeAtlasSettings`, `app/lib/settings/server.ts:63-67`): `window_frames` = `windows.size_frames`
(`app/lib/settings/schema.json:27`, odd by the rule at `:50`), `smoothing` = `windows.smoothing` (`:28`) as 0 or 1,
`measure_units` = `measures.units` (`:40`). `cells_cap` and `background_cap` are fixed by the project owner's decisions
(`CONTEXT.md:35`; P0-ANSWERS round 1, "atlas background"); a different value is a contract change.

### 3.3 Transitions (decisions 15 and 16)
For every `tube_behaviour` row with `transitions_status = 'ok'`, exactly 25 rows (zeros included): the counts of
consecutive pairs of window states over the tracks of that row's eligible runs, `sampleTransitions`
(`app/lib/core/followup.ts:250-256`) over `aggregateWindows` (`app/lib/core/transitions.ts:53-56`: windows ordered by
`track_id`, `window_index`, pairs only inside one track, `:41-51`). Windows are read as `loadWindows` reads them
(`app/lib/movieData.ts:406-414`, with its ready and version predicate at `:412`), restricted to the row's runs. For a
row with `transitions_status = 'missing'`, zero rows. The status is `missing` when (first match gives the code):
- **window settings (F5; ASTRA3-5, SOL3-4).** The writer records the effective window settings (`windows.size_frames`,
  `windows.smoothing`) of every eligible run of the TOKEN: the frozen settings of the version in
  `runs.atlas_version_id`, which is the version whose meta the worker analysed the run with (the worker reads its
  settings from that meta, `worker/atlas_worker/pipeline/__init__.py:72-74`, and `persist` stores that version's id,
  `worker/atlas_worker/pipeline/persist.py:40-48`, `:122`). A run with `atlas_version_id` NULL has unknown settings.
  If any eligible run of the token has unknown settings, every exported row of the token is `missing` with
  `window_settings_unknown`; otherwise, if the runs' settings differ from each other or from the active version's
  (`activeAtlasSettings`, `app/lib/settings/server.ts:63-67`), every exported row is `missing` with
  `window_settings_differ`. Counts and cells still cross. Since eligible runs carry the active version or NULL
  (section 1.1, item 3), `window_settings_differ` cannot arise from today's data; it stays in the closed list so that a
  later change of eligibility can never mislabel a matrix. The export's `window_frames` and `smoothing` are the active
  version's settings, so they describe every matrix with `transitions_status = 'ok'`;
- any loaded window state of the row's runs is not exactly one of B1..B5, **including NULL** (`track_windows.state`
  is nullable, `app/migrations/0002_atlas.sql:60`) **and the state of a track's only window**: `transitionMatrix` looks
  at states only while visiting pairs from index 1 (`app/lib/core/transitions.ts:27-31`), so a singleton `B7` would
  otherwise give 25 zeros (SOL-14). The writer validates every loaded state before aggregating: `transitions_bad_state`;
- an eligible run of the row has at least one track and no window at all: `transitions_no_windows` (counts from part
  of the positions would be presented as the whole draw).
A valid matrix of 25 zeros (every track has a single window) stays `ok`: zeros there are measured, not missing.

Only counts cross. The bridge prescribes no probabilities: how Nexo turns counts into row shares (only where the row
sum is above 0, otherwise "no windows") is decision 15, LES side. A window state is not a track state
(`windowNote`, `app/lib/core/transitions.ts:11-17`); the worker stores unsmoothed states when smoothing is off
(`worker/atlas_worker/pipeline/transitions.py:205-213`; smoothing filter `:189-202`), which is why `window_frames` and
`smoothing` travel. The worker passes both settings to the window step when it analyses a run
(`worker/atlas_worker/pipeline/__init__.py:148-150`).

### 3.4 Cells (decision 25)
For every `tube_behaviour` row: the tracks of its eligible runs **ordered by `tracks.id`** (Explore's order,
`app/lib/exploreData.ts:159-164`), reduced to `min(cells, 400)` with `evenSubsample`
(`app/lib/server/patientData.ts:114-118`: index `floor(i * n / max)` for `i = 0 .. max - 1`, the first always in, no
randomness). `seq` is the 1-based position in that subsample (`seq = i + 1`), never a track id; the workbook's
`cell_seq` equals `seq`. `behaviour` = `tracks.state`. `umap_x`, `umap_y` = `tracks.umap_x`, `tracks.umap_y` as stored
(atlas coordinates, not the page's box). A map position is both coordinates or neither (F6; NEON3-7, ASTRA3-7): when
either stored coordinate is NULL (new movies, `app/migrations/0002_atlas.sql:30-31`) or not finite, the writer writes
BOTH as NULL, and the DDL refuses a lone coordinate. The 27 measure columns are the keys of `MEASURE_INFO` in its order (`app/lib/core/measureInfo.ts:9-38`);
each value is taken from `features_json` BY NAME at the index the active version declares (`realFeatureIndex`,
`app/lib/core/explore.ts:86-93`, used at `app/lib/exploreData.ts:142-146`); filler features never cross. A measure the
version does not declare is NULL in every row and listed in `meta.missing_measures`; a value that is not a finite
number is NULL. The row count is exactly `min(cells, 400)` (R5 checks it). Counts always come from `tube_behaviour`; the
cell sheet is a sample for plots, never used to recompute shares.

### 3.5 Atlas background (decision 25)
Once per export, no subject information: the population the patient page draws in grey
(`app/lib/server/patientData.ts:319-325`): tracks of the visible runs whose origin is `atlas`, both coordinates
present, `ORDER BY tracks.id` (`:288-289`). The export additionally drops non-finite coordinates **before** sampling,
then applies `evenSubsample` to at most 2,000 (`MAP_ATLAS_MAX`, `:109-110`; a cap, not a required count). `seq` is
1-based; `behaviour` = `tracks.state`; coordinates are the stored ones on the same scale as `cells.umap_x/umap_y` (the
patient page transforms them to its box, `:296`; the export does not). `background_status`: `ok`; `none` when the
population is empty (zero rows); `withheld` (zero rows) when any track of the population has a state outside B1..B5,
never a silent drop. If a stored coordinate is infinite the export's selection can differ from the page's, which keeps
it; the cross-check counts such tracks.

### 3.6 Rounding (P0-ANSWERS round 1, workbook point 6)
The writer rounds before writing, so the Admin copies values unchanged: map coordinates (cells and background) to 3
decimals with the semantics of ECMAScript `Number.prototype.toFixed(3)`, measures to 4 significant digits with
`Number.prototype.toPrecision(4)`, each parsed back to a number. Both round the exact binary value with ties away from
zero (so `0.0625` gives `0.063`); a result of `-0` is written as `0`. The LES fixture generator uses the same functions.

---

## 4. Writing

### 4.1 The publication lock, for every caller (SOL-18)
The **publication lock** is the Atlas database's write lock taken by `BEGIN IMMEDIATE` inside `publishStatusFile`
(`app/lib/server/registry.ts:623-647`). `publishStatusFile` stays the only writer of both files, so every caller holds
that lock while both files are replaced:
- the sync pass (`app/lib/server/registry.ts:1086`, run by `app/scripts/registry-sync.ts`);
- the audited reset and reinstate (`app/lib/server/registry.ts:203`, `:253`, run by `app/scripts/registry-admin.ts`);
- `publishAfterAction` (`app/lib/server/tubeCheck.ts:232-245`) and `afterAssignment` (`:248`), called by the web app's
  actions (`app/app/add/actions.ts:34`, `app/app/explore/actions.ts:22`, `app/app/add/expected/actions.ts:26`, through
  `app/lib/server/registryApp.ts:36-42`), the upload server (`app/lib/server/tus.ts:56`), the movie watcher
  (`app/scripts/movie-watcher.ts:105`, `:129`; `app/lib/watcher/batch.ts:40`) and the patient-workbook sync
  (`app/lib/watcher/patientDb.ts:172`).
The sync lock beside the status file (`syncLockPath`, `app/lib/server/registry.ts:892-895`, name built at `:894`)
only serialises sync passes and is skipped when it cannot be created (`:985-995`, `:1016`); it is **not** the
publication lock and nothing in this contract relies on it.

### 4.2 The behaviour switch
`ATLAS_BEHAVIOUR_EXPORT` in `~/behaviour-atlas/atlas.env`, the `EnvironmentFile` of every unit that publishes
(`ops/systemd/behaviour-atlas.service:14`, `atlas-registry-sync.service:19`, `behaviour-atlas-movie-watcher.service:15`,
`behaviour-atlas-patient-db.service:17`; `ops/RUNBOOK.md:486-499`); `registry-admin.ts` must be run with the same file.
Unset or anything but `1` = **off**: the status file is exactly v1.5 (no new tables)
and the export is neither written nor removed. `1` = **on**: both files as in this contract. Only the owner edits
`atlas.env`; agents never do (`CONTEXT.md:56-57`).

### 4.3 Targets (extends `CONTRACT.md:187`; SOL-5)
Export path: `<directory of the status file>/behaviour_export.sqlite` (no new path setting; `statusFilePath`,
`app/lib/server/registry.ts:515-518`, decides the directory). `targetProblem` (`:560-579`) today refuses when the
directory holds anything but the status file, its temporaries and the sync lock (`:576-577`, `directory_not_alone`).
P2 extends the allowed names, **whatever the switch**, to: the status base and its temporaries, the export base and its
temporaries (`isTmp` with each base, `:520-528`), and the lock. Export target checks, with the switch on:
- **distinct targets**: if the status path resolves to the export path, or its base name is
  `behaviour_export.sqlite` (possible with `ATLAS_STATUS_PATH`, `:517`), no export is written:
  `export_target_conflict`;
- the export target must not be a symbolic link, must be a regular file if it exists, and must carry
  `application_id = 0x42414558` (checked as `isStatusFile` checks `STATUS_APP_ID`, `:540-552`): else
  `export_target_refused`.

### 4.4 Steps inside one `BEGIN IMMEDIATE` (extends `CONTRACT.md:187-191`)
Before the transaction, as today: the status target check (`:621-622`). Then, inside it:
1. increment `registry_meta.status_seq`, read the meta, compute the `tube_status` rows (as today, `:624-627`); draw a
   fresh `publication_id` (16 random bytes from `crypto.randomBytes`, lower-case hex) and take one `now`;
2. remove dead status temporaries and check the status target again (as today, `:630-634`); a refusal here aborts the
   whole publication, as today;
3. with the switch on, read `min_cells` first (section 2.2), then compute every behaviour row from the same snapshot
   (sections 1 to 3). An exception, or `min_cells` unreadable or outside 1 to 1,000, is caught: behaviour failure
   `behaviour_failed` (no active version: `no_active_version`), and step 4 is skipped;
4. with the switch on and no failure so far: check the export target (section 4.3), remove dead export temporaries,
   build the export under a unique temporary name (`journal_mode = DELETE`, closed, `fsync`ed, as `buildStatusFile`,
   `:581-606`), rename it over the old export, sync the directory. Any failure here is caught, the export temporary and
   its journal are removed, and the behaviour failure is `export_target_conflict`, `export_target_refused`,
   `export_cleanup_failed` or `export_write_failed`. Each removal in that catch is itself caught: a removal that fails
   only makes the code `export_cleanup_failed` and never escapes to the v1.5 `write_failed` handler (SOL3-5);
5. build the status temporary: `tube_status` and `meta` exactly as today (`:587-589`, `:595`), plus, with the switch
   on, the behaviour tables: full when steps 3 and 4 succeeded; only the `behaviour_meta` row with its `failure` code
   otherwise. The behaviour rows go in under their own savepoint: if one is refused (a writer defect, since every value
   was validated against section 2.0), the savepoint is rolled back and only `behaviour_meta` with
   `failure = 'behaviour_failed'` and `min_cells` NULL is written, so a behaviour table can never stop the v1.5 status
   file (ASTRA3-17). Rename it over the status file, sync the directory (`:636-644`), commit.

Because the export is published (step 4) **before** the status temporary is built (step 5), the status file always
states the true outcome of its own export: no fallback needs to rewrite an already built temporary (SOL-3, ASTRA-9).

### 4.5 Pair key (decision 8; SOL-2, ASTRA-5)
The Admin treats the export as part of the status file only when `meta.publication_id` of the export equals
`behaviour_meta.publication_id` of the status file. The id is random per call of `publishStatusFile`, drawn inside the
lock, never derived from `status_seq` or a clock. So a publication that renamed its files and then rolled back (`status_seq`
returns to its old value, `:623-647`, `CONTRACT.md:190-191`), followed by one that reuses the same sequence and even
the same supplied `now` (`PublishOptions.now`, `:513`; the sync pass passes its own clock, `:1086`), can never produce a
matching mixed pair. `written_at` keeps its v1.5 role, **freshness only**, in one canonical format on both sides: ISO
8601 UTC with milliseconds, `YYYY-MM-DDTHH:MM:SS.sssZ`, as `toISOString` writes it (`iso`, `:25`). The export's
`meta.written_at` equals the status file's `meta.written_at` of the same publication; the Admin does not use it to pair.

### 4.6 What stops publication and what falls back to status-only (SOL-3, SOL-5, ASTRA-9)
| Failure | Stops the whole publication? | Status file after it | Export after it | What the Admin can tell |
|---|---|---|---|---|
| status target refused before or inside the lock (`target_is_database`, `target_in_database_dir`, `target_not_status_file`, `directory_not_alone`) | **yes**, as v1.5 | old | untouched | v1.5 freshness; the last good pair if still fresh |
| a foreign file in the directory | **yes** (`directory_not_alone`) | old | untouched | same |
| behaviour computation throws, or no active version | no | new; `failure` = `behaviour_failed` / `no_active_version` | old (old `publication_id`) | status as today; "Behaviour data unavailable"; build blocked |
| export target conflict or refused, export temporary not removable, export build or rename fails | no | new; `failure` = the code | old | same |
| a behaviour row refused while the status temporary is built (step 5) | no | new; `failure` = `behaviour_failed`, `min_cells` NULL | new | ids match but `failure` is set: build blocked (R5) |
| status build or rename fails (`write_failed`) | **yes**, as v1.5 | old | **new** if step 4 succeeded, else old | new export, old status: ids differ, build blocked; status as of the old file |
| crash between the export rename and the status rename | yes (process gone) | old | new | ids differ, build blocked until the next publication |
| crash after the status rename, before the commit | — | new | new, same id | a correct pair; `status_seq` is reused next time, the id is not |
| everything succeeds | — | new, `failure` NULL | new, same id | everything |

Shared directory failures (the first two lines and `write_failed`) stop publication, because v1.5 already stops on
them; every failure that concerns only the export or the behaviour computation takes the status-only path, so
**behaviour never stops the v1.5 status file**. After a failed status write, the previous pair (old status, old export)
can still match: the Admin then builds from the last successful publication, which R3 and R14 bound in age and in
registry revision.

### 4.7 Durability (SOL-18)
Each temporary is `fsync`ed before its rename (`app/lib/server/registry.ts:600-605`; the same for the export). The
directory `fsync` after each rename is best effort: `syncDir` ignores the error where the system does not allow it
(`:663-675`). Rename is atomic for readers on one file system, so a reader never sees a torn file. After a power cut,
a rename whose directory sync failed may be lost: each file is then, independently, its previous complete version or,
for a first export, absent (SOL3-9). A mixed pair is possible and is caught by `publication_id`; a missing export is
caught by R5.
Recovery is the next successful publication. The timer retries every 10 minutes (`ops/systemd/atlas-registry-sync.timer:6`),
but nothing guarantees that the retry succeeds: a writer that keeps failing is covered by R3's two-hour rule and the
failed-unit mail (`ops/systemd/atlas-registry-sync.service:12`).

### 4.8 Freshness and cost
Written after every sync and every publishing action, as today; the export is rebuilt on every publication (accepted
default, P0-ANSWERS round 1). The behaviour part runs while the publication lock is held; target under 2 seconds added
(P0-ANSWERS round 1, bridge point 3). P2 measures it on the copy of section 9.2 and reports it.

---

## 5. Rollout and rollback of the writer entry points with the second file (decision 9; SOL-4)

All entry points of section 4.1 run from one tree, `~/behaviour-atlas/app`: the web app
(`ops/systemd/behaviour-atlas.service:12`), the sync unit (`atlas-registry-sync.service:18`), the movie watcher
(`behaviour-atlas-movie-watcher.service:14`) and the patient-workbook sync (`behaviour-atlas-patient-db.service:16`);
`registry-admin.ts` lives in the same tree (it shares the sync lock, `ops/RUNBOOK.md:498`). A deploy swaps the whole
tree with `mv` and restarts the app (`ops/deploy.sh:24`, `:414-430`); a rollback swaps `app/` and `app-prev/` (`ops/rollback.sh:2-9`). A writer that predates
P2 refuses the export as a foreign file (`directory_not_alone`, `app/lib/server/registry.ts:576-577`), stops publishing,
and the Admin shows "Atlas status unavailable" after 2 hours. Hence:

0. **Gate on the Admin's new key (SOL3-8; the gate recorded at `followup/nexo-behaviour/P0-ANSWERS.md:141-146`).** The
   Atlas reader today rejects an answer row with any key beyond the six (`exactKeys`, `app/lib/core/registry.ts:61-66`,
   `:86`), so the whole answer fails, the sync stays in failure and `registry_read_at` ages while `written_at` stays
   fresh. Order: (a) gbarcia/behaviour-atlas#6 (unknown keys ignored, the six still required, all-or-nothing unchanged)
   is deployed and present in BOTH `app/` and `app-prev/` (`ops/rollback.sh:2-9` can swap them); (b) only then may the
   Admin release that adds `conditions` (section 1.3.1) reach production; (c) the P2 release that reads and stores the
   key follows the tolerant-release steps below. While the Admin sends the key, the Atlas is never rolled back to a tree
   without #6; if that is unavoidable, the Admin's key is withdrawn first. Before (b), every non-control condition is
   `condition_not_registered`: turning the switch on early exports `Control` only, which is safe.
1. **Tolerant release.** P2 is deployed with the switch off. It already tolerates the export and its temporaries in the
   directory (section 4.3) and writes nothing new: the status file stays exactly v1.5.
2. **Turn on only when both trees tolerate the file.** The owner sets `ATLAS_BEHAVIOUR_EXPORT=1` only when `app/` AND
   `app-prev/` both contain the tolerant writer (in practice after the next deploy that follows step 1; the release
   record `~/behaviour-atlas/DEPLOYED.txt` and `deploy-history.log`, `ops/RUNBOOK.md:29-30`, show both), then restarts
   the app unit. Oneshot units read the file at their next start. While some processes run with the switch off and
   others with it on, statuses still publish; the export pair simply fails to match until an "on" publication, which
   blocks only the behaviour build.
3. **Rollback between tolerant releases:** nothing to do.
4. **Rollback to a tree without the tolerant writer** (only reachable by rolling back past step 1): first set the switch
   off and restart, then remove `behaviour_export.sqlite` and its temporaries from the status directory, then roll back.
   P2 adds to `ops/rollback.sh` a refusal when the export exists and `app-prev/` lacks the tolerant writer (P2 defines
   the marker), and a RUNBOOK entry: "Atlas status unavailable after a rollback: remove the export file".
5. **Switching off** leaves the export on disk, stale; the Admin then finds no `behaviour_meta` and blocks the build.

---

## 6. Reading rules for the Admin
The Admin-side text and reader are LES work (P0-ANSWERS round 1, bridge point 6; reader in P3). These rules are what
the Atlas promises them.

- **R1. Files.** Open `registry_status.sqlite` read-only per request and close it (`CONTRACT.md:199-200`, LES
  `frontends/admin/src/lib/data/atlas-status.ts:32-58`). Open `behaviour_export.sqlite` read-only only while building
  a dataset, once, and close it. Never keep a handle (`CONTRACT.md:248`), never write either file, never open the
  Atlas database.
- **R2. Token and issue.** A row of `behaviour_token`, `tube_behaviour`, `behaviour_loss`, `transitions` or `cells` is
  used only when its `token` is the visit's `tube_token` and its `issue` matches the visit's `tube_issue` with the same
  comparison the v1.6 reader uses (case ignored, LES `data/atlas-status.ts:35`, `:49`). A behaviour row whose issue
  differs from its `behaviour_token` or from `tube_status` of the same token means the pair is corrupt: the whole build
  is blocked and nothing is published (the same outcome as the Admin's reader; NEON3-13).
- **R3. Freshness and timestamp validation (SOL-21).** Behaviour is shown and built only from a status file whose
  `meta.written_at` passes the Admin's existing predicate: present, ISO 8601 with a zone, a real calendar instant, not
  in the future, at most 2 hours old (LES `frontends/admin/src/lib/atlas-status.ts:17-51`; pattern `:20`, `stale`
  `:43-50`). Otherwise "Atlas status unavailable" covers it.
- **R4. Absent or failed.** No `behaviour_meta` table: "Behaviour not published by the Atlas" (switch off).
  `failure` not NULL: "Behaviour data unavailable in the Atlas" with the code, which is from the closed list of
  section 2 and never holds a path, a state or an id. `tube_status` keeps working as today in both cases.
- **R5. Build preconditions.** A dataset is built only when: R3 holds; `behaviour_meta` has one row with `failure`
  NULL; the export exists with `application_id = 0x42414558`; its `meta.publication_id` equals
  `behaviour_meta.publication_id`; `atlas_version` is equal in both; and, for **every** `(token, condition)` the build
  uses: its token is `exported` in `behaviour_token`, there are exactly 25 transition rows when `transitions_status` is
  `ok` and none when `missing`, and exactly `min(cells, cells_cap)` cell rows with `seq` 1 to that number (SOL-8);
  every value has the format of section 2.0 (the Admin re-checks it, as a file can be written by another program);
  `meta.background_status` is one of the three values and agrees with the background rows: `ok` with 1 to 2,000 rows
  whose `seq` runs 1 to their count, `none` and `withheld` with no row (F7; NEON3-4).
  Otherwise "Behaviour export not ready; try again in a few minutes", nothing built. Everything frozen into a version
  comes from that one pair. `background_status` is frozen with it and travels to the workbook's Provenance (LES side):
  when it is not `ok`, Nexo draws the cell map without the grey atlas and says why; `withheld` is never shown as
  `none`.
- **R6. Unknown token.** A row whose token is no visit's `tube_token` is ignored and counted (never listed in a mail).
- **R7. Withdrawn visit.** Its rows still arrive (credit does not depend on state, `CONTRACT.md:156-157`). Accepted
  default: new versions leave it out with the reason; released versions are never edited. When eligibility is checked
  again (at signature) is LES side (decision 3).
- **R8. Changes after release.** Group, counts or `atlas_version` of a released draw can change in later files; how a
  version records and reports this per opaque draw id is LES side (decision 7). A released version is never edited.
- **R9. Pending group.** `Diagnosis pending` rows enter the dataset for the one-patient and over-visits levels and stay
  out of group plots (decision 6, `CONTEXT.md:30-31`; accepted default for the first half).
- **R10. Group values.** Exact membership in the seven labels of section 1.5, on read as on write; any other value
  means a corrupt file: the whole build is blocked (SOL-9; NEON3-13). Never mapped to the Admin's clinical workbook (decision 6).
- **R11. Counts and low.** Shares are `bN / cells`, `cells >= 1`. `cells < min_cells` is marked low, never dropped.
  Counts come only from `tube_behaviour`.
- **R12. Order and day between groups.** The bridge sends no date and no Atlas order. The Admin orders a patient's
  draws by its own opaque `draw_order` (decision 21) and applies the day rules of decisions 22 to 24. Not equal to the
  Atlas's Between diseases view, which fixes one disease per subject from the first sample (with a vote when its runs
  disagree) before choosing the draw (`app/lib/core/compare.ts:402-414`, `:426-438`); the behaviour dataset uses the
  label of the draw it picks (decision 5). The cross-check does not compare with that view (SOL-12).
- **R13. Losses.** `behaviour_loss` and `conditions_filmed` / `conditions_exported` reach the workbook per draw
  (decision 20; representation LES side, the Draws sheet of F4). The Admin checks, per token, the identities of section
  1.6: for `exported` and `nothing`, `conditions_filmed - conditions_exported` equals the sum of `n` of the lost-condition
  codes; every `missing` row and every NULL minutes value has its code; a failed identity blocks the build. A draw that
  lost every filmed condition is `nothing` with `conditions_filmed >= 1` and its reasons: it is not "no behaviour yet"
  (`conditions_filmed = 0`; ASTRA3-4). Missing transitions and empty minutes are never filled.
- **R14. Registry freshness.** The export's `registry_revision` is the Admin registry revision the Atlas had applied
  when it wrote the pair (the status file carries the same value in `meta`, `app/lib/server/registry.ts:589`, `:595`).
  The comparison with the Admin's revision for the visits of a build is LES side (decision 6).
- **R15. Times.** The only times in the bridge are `meta.written_at`, `meta.registry_read_at` (both v1.5, both kept;
  the Admin's registry notice uses the second, LES `atlas-status.ts:70-77`) and the export's `meta.written_at`.

---

## 7. Privacy

**Crosses Atlas to Admin (v1.7 adds):** token and issue (already crossing, `CONTRACT.md:195-196`); bridge condition
labels that passed section 1.3 (always a spelling the Admin registered for that visit, or `Control`); integer counts (cells, movies, positions, transitions, conditions filmed and exported,
loss counts); reason codes from a closed list; `minutes_since_first` (a duration, not a time of day or a date);
behaviour states; UMAP coordinates and the 27 measures of at most 400 cells per token and condition; 2,000 atlas cells
with state and coordinates only; `atlas_version` (an integer id); `registry_revision`; `min_cells`, the caps, the
window settings, `measure_units`, `missing_measures`; `publication_id` (random); `written_at`; and the group label.

**Never crosses:** subject codes, sample codes, the visit label (Admin to Atlas only, `CONTRACT.md:107-108`), names,
any date or time other than the three of R15 (no collection, acquisition or reception date, no `acquired_at`), file
names, assay words, experiment ids, run, track, upload, batch or sample ids, `cell_id`, notes, withheld condition
labels, raw control labels, clinical fields other than the group label, version labels, exception messages.

**Guards in the writer.** Section 1.3 for conditions, section 1.5 for groups, the closed reason and failure codes.
Logs and mails of the writer carry codes and counts only, as v1.5 (`CONTRACT.md:122-123`); the existing writer already
returns codes, never file-system messages (`app/lib/server/registry.ts:649-653`).

**The group label under decision 6.** It is the only clinical item, Atlas to Admin only. Decision 6 requires it
(`CONTEXT.md:30-31`). It identifies no one the Admin does not already hold: the Admin is the registry of record for
patients and visits (`CONTRACT.md:11`) and the label is keyed only by the opaque token of a visit the Admin issued. It
is one of seven fixed values, checked on both sides. Published datasets keep `PX-NN` pseudonyms and day numbers only
(`CONTEXT.md:52-54`). Admin to Atlas adds one item: the visit's registered conditions (section 1.3.1), lab-typed text
already checked by the Admin for record numbers; the reception day stays the only date (`CONTRACT.md:15-17`).

**Accepted limit.** A condition crosses only when the Admin registered it for that visit (F2), so a label typed in the
Atlas alone never crosses. The guards of section 1.3 catch the shapes of record numbers, dates, file names, tokens,
stored subject and sample codes, group and assay words, in every part of a composite; they do not read meaning (a
serum named after a person, registered as such in the Admin, would cross). Same exposure as the Admin's own tube label
(LES `0065_visit_conditions.sql:1-3`).

---

## 8. Failure modes

| # | Failure | Detection | Effect | Recovery |
|---|---|---|---|---|
| F1 | Behaviour computation throws | caught in step 3 | `failure = 'behaviour_failed'`; behaviour tables empty; export old | next publication; Atlas admins see the code |
| F2 | Track state outside B1..B5 | per condition | condition withheld, `track_state_invalid` | fix the data; next publication |
| F3 | Window settings unknown or not the active ones, window state outside B1..B5 or NULL, or a run without windows | per token (settings) or per condition | `transitions_status = 'missing'`, no transition rows, reason | as F2 |
| F4 | Condition fails section 1.3 (including `condition_not_registered`) | per condition | condition withheld, its code | correct the condition in Details, or register it for the visit in the Admin |
| F5 | Group guard (mixed, not rule-derived, not in contract) | per token | `Diagnosis pending`, reason | fix links or categories; `apply-diagnosis-rule`; contract change for a new label |
| F6 | Token spans samples or subjects, or assay unreadable | per token | token withheld, reason | fix the links or the assignment |
| F7 | Export target conflict, refused, cleanup or write fails | step 4 | status published; `failure` code; export old | fix the target or the directory; next publication |
| F8 | Status file write fails | as v1.5 (`write_failed`) | old status, export possibly new: ids differ | next publication (v1.5) |
| F9 | Crash between the two renames | ids differ | build blocked | next publication |
| F10 | No active atlas version | step 3 | `failure = 'no_active_version'` | activate a version |
| F11 | Active version changes (retraining) | `atlas_version` | counts and states may change | R8 |
| F12 | Admin restored (tokens lost) | R6 | rows ignored | v1.5 reset and reinstate (`CONTRACT.md:124-137`) |
| F13 | A foreign file in the directory | `directory_not_alone` | NOTHING is published (v1.5) | remove it; RUNBOOK |
| F14 | Rollback to a writer that predates P2 with the export present | `directory_not_alone` | status stops after the rollback | section 5, step 4 |
| F15 | Lock held too long | P2 timing | worker and app writes wait | section 4.8 |
| F16 | Files older than 2 hours or with an invalid or future time | R3 | status unavailable; build blocked | v1.5 alarms |
| F17 | The Admin sends `conditions` to an Atlas tree without gbarcia/behaviour-atlas#6 | v1.5 `bad_field` failure and mail | no answer applied; `registry_read_at` ages | section 5, step 0: deploy #6 in both trees, or withdraw the key |
| F18 | `min_cells` unreadable or outside 1 to 1,000 | step 3 | `failure = 'behaviour_failed'`, `min_cells` NULL; v1.5 status published | fix the project file or the setting |
| F19 | A behaviour row refused while the status temporary is built | step 5 savepoint | `failure = 'behaviour_failed'`; v1.5 status published | P2 defect: fix the writer |
| F20 | Filmed conditions not all explained (identity of section 1.6 fails) | P2 test; R13 | build blocked | P2 defect: fix the writer |

---

## 9. Test plan for phase P2

### 9.1 Synthetic fixtures (temporary databases; no real patient, code or record number)
Built like the follow-up fixture (`app/lib/fixture/followupFixture.ts:39-44`, `:76-88`) and the v1.5 registry tests,
with invented codes (for example `Zz-901`), the token form of `CONTRACT.md:69-71` (for example `T-7K3QF`) and invented
times in the year 2099. Each case asserts exact rows of both files:
1. One token, two positions of `Vehicle` and one of `LTB4`: rows `Control` (positions 2) and `LTB4` (positions 1);
   `movies` 1; counts equal the sum over positions.
2. Two tokens of one patient (D0, D5), same condition: two rows, never added.
3. Same token with `PBS`, `Vehicle` and `Severe_Sepsis`: one `Control` row with all runs pooled; no raw label in either
   file. Atlas declares reference `PBS` while `Vehicle` exists: `Vehicle` still crosses as `Control`.
4. Normalisation before filtering: the atlas reference exists only in runs of other subjects; a token's run with that
   condition still crosses as `Control`.
5. Excluded, pending, sent-back runs; a retired-version run (`runs_not_visible`); a Phago upload (`phago_runs`): not
   counted; `tube_status` unchanged.
6. A hand-assigned upload with a name whose assay cannot be read: token withheld, `assay_unknown`.
7. Token whose eligible runs link to two samples (`samples_differ`), to a sample and none (`sample_partial`), or carry
   `Zz-901` and `zz901` (`subjects_differ`): no rows, `status = 'withheld'`, group NULL.
8. Upload to review (every reason of `CONTRACT.md:157-160`), unknown token, retired token: no behaviour rows;
   `behaviour_token` exists only for `tube_status` tokens.
9. Minutes: first recording of the person that day is an uncredited movie (reference = that movie); a row whose only
   run has no `acquired_at` (`minutes_unknown`); a removed batch never sets the clock; a row with a recording at minute
   25 of one lab day and one at minute 5 of the next (`minutes_span_clock_groups`, value NULL, never 5); recordings
   across midnight in `America/New_York`.
10. Group: sample category; patient category; donor with no category (`Healthy donor`); patient with none
    (`Diagnosis pending`); runs that disagree (`groups_mixed`); a stored label that differs from `diagnosisOf`
    (`group_not_rule_derived`); a stored label outside the seven (`group_not_in_contract`). A test asserts that
    `DISEASES` plus `Diagnosis pending` equals the seven literals of the DDL.
11. Conditions: each of `Zz-901`, `Zz-901-D5`, `2099-03-01`, `20990301`, `990301`, `Zz901.nd2`, `Severe Sepsis`,
    `SevereSepsis`, `01Jan2099`, `T7K3QF`, `T-7K3QF`, `Zz901`, `1234567`, `12+34567`, `Drug-A`, `IL-8`, a 31-character
    label, and a bare number equal to a synthetic numeric patient: withheld with the expected code; the label appears
    in no output. Round 3 cases, each registered for the visit so that only the guard can refuse it: `LTB4+T7K3QF`,
    `LTB4T7K3QF` (`condition_token`); `LTB4+Zz901`, `Zz901D5`, `DonorStudy` stored as a subject code (`condition_code`);
    `SevereSepsis+LTB4`, `Severe+Sepsis` (`condition_group_word`); `Behaviour`, `Phago`, `LTB4+phago`
    (`condition_assay_word`); `100`, `10+50`, `IL8+10` (`condition_no_letter`); `+LTB4`, `LTB4++fMLP`
    (`condition_alphabet`); `A01Mar2099`, `Mar2099` (`condition_date`). With `LTB4`, `fMLP`, `TL0259`, `LPS+Vehicle`
    registered, they and `LTB4+fMLP` cross with the registered spelling; a run labelled `ltb4` with `LTB4` registered crosses as `LTB4`
    and pools with `LTB4` runs; `IL8` filmed but not registered is `condition_not_registered`; with no `conditions`
    received (or an invalid value) only `Control` crosses.
12. `cells = 0` (runs without tracks): not exported, `zero_cells`; a token with only that condition is `nothing`.
13. Track state `B6`: condition withheld. Window state `B7` in a track with several windows, a track whose ONLY window
    is `B7`, a NULL window state, an eligible run with tracks and no windows: row exported, `transitions_status =
    'missing'`, zero transition rows, the right reason. A token whose tracks all have one valid window: `ok` with 25
    zeros.
14. Cell cap: 399, 400, 401 and 1001 tracks with interleaved track ids across two positions: the chosen tracks equal
    `evenSubsample` of the ids in `tracks.id` order; `seq` 1..k; two runs give identical rows.
15. Measures: a version without one of the 27 names (NULL, listed in `missing_measures`); a filler feature never
    appears; `null` and infinite values give NULL; rounding of `0.0625`, `-0.0004`, `123456.7`.
16. Background: fewer than 2,000 atlas cells (all kept); 5,000 (2,000 by `evenSubsample`); NULL and infinite
    coordinates dropped before sampling; a `B6` track gives `withheld`; no atlas-origin runs give `none`.
17. Pair key: rollback after both renames (the existing `afterRename` hook, `app/lib/server/registry.ts:513`, `:645`,
    plus one between the two renames) followed by a retry with the SAME supplied `now`: the ids differ and R5 refuses
    the mix (SOL-2).
18. Failure paths, one per line of section 4.6: injected behaviour exception; export target conflict via
    `ATLAS_STATUS_PATH`; export target a symbolic link; a non-export file at the export path; an unremovable export
    temporary; export rename failure; status rename failure after a successful export rename. Each asserts the status
    file and export of the table, and that `tube_status` and `meta` are intact whenever the status file is published.
19. Directory: a foreign file blocks both; old temporaries of both bases are removed; a writer built without the
    tolerance (the v1.5 `targetProblem`) refuses a directory holding the export (documents section 5).
20. Privacy sweep: every text cell of both files is either a fixed vocabulary value, a code of the closed lists, a
    token or issue, a bridge condition, `publication_id`, or one of the three times of R15 in exactly its column; no
    cell matches a fixture subject code, sample code, visit label, file name, assay word, date or `looksLikeMrn`. The
    two legacy times are allowed only in `meta.written_at` and `meta.registry_read_at` (SOL-17, ASTRA-27);
    `missing_measures` is allowed as a JSON array of measure names, `[]` included (SOL3-16).
21. v1.5 guard (SOL-24): with the switch off, the status file's schema is byte-identical to v1.5 and its query results
    equal v1.5's for fixed inputs (fixed `now`, fixed `status_seq`), with no extra table. With the switch on and no
    stored token: the same `tube_status` and `meta`, `behaviour_meta` with one row (asserted explicitly), the other new
    tables empty.
22. Lock time measured on a large synthetic database.
23. Possible v1.5 double count (P0-ANSWERS round 1, bridge point 7): a retrained version that copies an Add-movies run
    with the same `experiment_id` and batch (allowed by `app/migrations/0010_runs_unique_per_version.sql:5-9`): the
    test records what `tube_status.positions` gives; 1.5 is not changed now.
24. Filmed conditions (F3; SOL3-2): one ready `Control` position and one pending `LTB4` position: filmed 2, exported 1,
    `condition_pending` 1; two ready `Control` positions: filmed 1, exported 1, no loss; an `LTB4` run that is only
    excluded or sent back: `condition_not_eligible`; a token whose two filmed conditions are both lost: `nothing`,
    filmed 2, exported 0, two reasons; 100 filmed conditions: `withheld`, `conditions_over_limit` with `n = 100`. For
    every fixture token the identity of section 1.6 holds.
25. Window settings (F5): a token with one eligible run whose `atlas_version_id` is NULL and one of the active version:
    every row `missing`, `window_settings_unknown`, counts and cells present; all runs of the active version: `ok`.
26. Bounds (F6, F8): `min_cells` 0, 1,000, 1,001 and an unreadable project file: 1,000 is written; the others give
    `behaviour_failed` with `min_cells` NULL and an intact `tube_status`. A track with `umap_x` finite and `umap_y` NULL
    or infinite: both written NULL.
27. Background status (F7): `ok`, `none` and `withheld` files each pass R5 only with the matching background rows.
28. The `conditions` key (section 1.3.1): an answer whose rows carry `conditions` is applied by a reader with #6 and
    refused whole by today's reader (`exactKeys`); an invalid value (a number, seven items, an item with `_`) registers
    nothing and increments `conditions_withheld`, and the answer is still applied.
29. Schema: the DDL of sections 2.1 and 3.2 refuses a second meta row, a lone coordinate, out-of-range bounds,
    non-integer counts, an impossible `written_at` and a reason outside section 1.6; its reason list equals the table of
    section 1.6 (the P0 run of this check is in section 14).

### 9.2 Read-only cross-check on a copy of production
Purpose: show on real data that every exported field is right. P2 writes the script
(`app/scripts/behaviour-crosscheck.ts`); the coordinator runs it on the Atlas host on a copy, with the owner's yes at
that time, and only totals leave the machine (P0-ANSWERS round 1, bridge point 2). Agents never touch production data
(`CONTEXT.md:56-57`).

Prerequisite in P2: the rows come from pure read-only functions (as `tubeStatusRows`,
`app/lib/server/registry.ts:375-379`), separate from `publishStatusFile`, so the script calls them on a read-only
connection.

1. **Input.** The latest daily backup (`~/behaviour-atlas/data/backups/daily/`, each with a `.sha256`,
   `ops/RUNBOOK.md:22`), checked against its `.sha256` and copied into a new `mktemp -d` directory (mode 700). The script
   refuses a path that resolves to the production database (`~/behaviour-atlas/data/atlas.sqlite`, `ops/RUNBOOK.md:21`)
   or to `ATLAS_DB`, opens the copy with `readonly: true, fileMustExist: true` and `PRAGMA query_only = ON`, writes
   nothing to it and publishes nothing. Both files are built in memory.
2. **Exception boundary (SOL-16).** The script's entry point catches every exception and prints only one of these
   fixed codes, then exits non-zero: `copy_path_refused`, `copy_checksum_mismatch`, `copy_open_failed`,
   `no_active_version`, `bridge_compute_failed`, `explore_load_failed`, `compare_load_failed`, `windows_load_failed`,
   `patient_page_failed`, `detail_write_failed`, `internal_error`. It never prints an exception message or stack:
   Explore's loader puts a run id and a raw state in its message (`app/lib/exploreData.ts:125`), `transitionMatrix` two
   raw window states (`app/lib/core/transitions.ts:31`), the patient map a sample code
   (`app/lib/server/patientData.ts:308`).
3. **Check A, every exported value against an independent computation (SOL-23).** Written in the script with its own
   SQL, not by calling the writer's helpers:
   - `tube_status` issue equals `behaviour_token.issue` for every token; `status`, `conditions_filmed`,
     `conditions_exported` and every `behaviour_loss` row re-derived from the eligibility, boundary, assay and condition
     rules;
   - `b1..b5`, `cells` by `count(*)` over the eligible run ids; `movies` = distinct upload ids and `positions` = distinct
     run ids of the joined credited runs;
   - group label and its reasons, against `runs.disease` and a fresh `diagnosisOf`;
   - minutes, against `minutesSinceFirst` over its own clock query, with the clock-group rule;
   - transitions, by its own ordered scan of `track_windows`, including the validation of every state;
   - cells: the selected track ids (own `ORDER BY id` and the `floor(i * n / max)` formula), features by name, rounding;
   - background: its own population query, drop rule, selection and rounding;
   - `atlas_version`, `registry_revision`, window settings, `measure_units`, `missing_measures`.
4. **Check B, agreement with the patient page where the grain is the same.** `loadExploreData`
   (`app/lib/exploreData.ts:131`), `loadCompareData` (`app/lib/compareData.ts:12`), `withFollowupControls`, then for
   each exported row of a token linked to one sample: `patientSeries` (`app/lib/core/followup.ts:72`) for `n` and shares
   (counts = `share * n`, exact) and `sampleTransitions` for the same run ids. Each difference is classified:
   `sample_has_other_runs` (the sample has visible runs in that condition not credited to the token),
   `vehicle_rule` (section 1.3, step 2 differs from the patient page), `assay_rule` (Phago or unreadable assay), or
   `mismatch`. Tokens with no sample (no patient-page point, `followup.ts:5-6`) are counted, not compared.
5. **No stored token in the copy** (bridge not yet in use): the script says so and runs checks A and B with each
   (sample, bridge condition) as a pseudo-token through the same pure functions.
6. **Output.** Standard output: only totals (rows per class, losses per reason, tokens per status, seconds the
   computation took). Per-row detail goes to a mode 600 file inside the `mktemp` directory, keyed by token and bridge
   condition only (never a subject code, sample code, run id or raw state). No network call, no mailer. The person who
   runs it copies only the totals into the P2 report and removes the directory.
7. **Pass criterion:** zero differences in check A; zero `mismatch` in check B; zero privacy-sweep hits (9.1 case 20
   on the in-memory files); the other classes reported with their counts.

---

## 10. What does not change
v1.5 points 1 to 12 and every limit and fix list; `tube_status` and `meta` (with the switch off, the whole file); the
credit rule; sample linking; the worker and the analysis; Nexo and the lipidomics path, byte for byte (`CONTEXT.md:20`,
`:58`). One additive Atlas migration only: `registry_expectations.conditions` (section 1.3.1). Both files are rebuilt
from existing tables (`runs`, `tracks`, `track_windows`, `uploads`, `batches`, `samples`, `registry_expectations`,
`registry_meta`, `tube_assignments`, `atlas_versions`).

## 11. Settled defaults and what remains open
Accepted in P0-ANSWERS round 1 and kept: 400 cells per token and condition; withdrawn visits leave new versions (R7);
pending patients in the dataset, out of group plots (R9); mixed groups give `Diagnosis pending`; export rebuilt on every
publication; units "not confirmed" (`app/lib/core/measureInfo.ts:7`, `CONTEXT.md:40`); the atlas background (section
3.5). Kept from the draft with no objection: `application_id = 0x42414558`.

Settled since round 2 (`P0-ANSWERS.md`, answers to the Atlas agent and "P0 final fix"): an unreadable assay withholds
the token (`assay_unknown`); tokens with no Atlas sample and exactly one subject are exported; window settings of runs
analysed under another version are F5 (section 3.3); conditions cross only from the Admin's per-visit allow-list (F2).

Open (also listed in the report):
1. **The rollback marker** of section 5, step 4, is defined in P2.
2. **`min_cells` above 1,000.** The Atlas setting allows up to 10,000 (`app/lib/settings/schema.json:14`); the bridge
   carries 1 to 1,000 (F6), so a larger setting stops behaviour publication (`behaviour_failed`). Whether P2 also lowers
   the setting's maximum to 1,000 is the owner's call.
3. **Crossing spelling.** A matched condition crosses with the Admin's registered spelling, not the Atlas's (section
   1.3, step 4), so case variants pool. Confirm.

## 12. Citations re-checked in this checkout
Every ATLAS `path:line` above was re-read in this checkout (`0390314`); every LES one at `e6c14c7f`. Corrections
against earlier drafts and the shared documents that still apply:
- `looksLikeMrn` is `app/lib/core/addMovies.ts:205-207` (its doc comment `:201-204`), and the date exception is
  `maskStandaloneDates`, `:209-221`; `CONTRACT.md:45` cites `:202` and does not mention the exception (SOL-26).
- The lab convention "Control and PBS are written Vehicle" is `app/lib/core/labNaming.ts:7` (`P0-ANSWERS.md:162-163`
  records it).
- `syncLockPath` builds the name at `app/lib/server/registry.ts:894` (`:892-893` is its comment and signature);
  `measures.units` is defined at `app/lib/settings/schema.json:40` and the active-version settings come from
  `app/lib/settings/server.ts:63-67`; `app/lib/queries.ts:100` only consumes it (SOL-29).
- `loadWindows` is `app/lib/movieData.ts:406-414`, ready and version predicate at `:412` (SOL-14).
- `app/lib/core/compare.ts:255` is the default threshold of a warning; the page still shows smaller groups (`:257-262`).
  `app/lib/core/samples.ts:117-123` reads the day number from a sample code; the day-zero convention is
  `app/lib/core/followup.ts:1-4`. `app/lib/core/transitions.ts:23-39` counts whatever states it is given; they are
  smoothed only when `windows.smoothing` is on (SOL-28).
- The diagnosis is recomputed at the places listed in section 1.5; `app/lib/server/samples.ts:320` is the
  patient-category relabelling, and the manual link and unlink are `app/lib/addData.ts:1128`, `:1141-1142` (SOL3-14);
  `app/lib/core/samples.ts:79-87` only gives the kind (SOL-11).
- The patient page's grey atlas selection is `app/lib/server/patientData.ts:319-325` and returns transformed x and y
  only (SOL-15).
- The round 1 draft's "one reader of the hospital workbook" (`CONTRACT.md:15`) was a design default; the workbook is
  still read twice (`CONTRACT.md:239`). The privacy argument rests on `CONTRACT.md:11` only (SOL-25).
- `CONTEXT.md` is current on every point earlier drafts corrected: the LES reader `:83` (`atlas-status.ts:32-58`), the
  phases `:119`, `:124-126` (contract 1.7, positions) and storage `:41` (own table; the reuse call is withdrawn). The
  round 2 remarks on those lines are dropped (SOL3-14).

---

## 13. Disposition of the round 1 findings
SOL findings were checked against this repository; NEON and ASTRA findings are listed when they concern the bridge, and
the others are marked "LES side" (the Admin documents are revised in parallel in the LES repository).

| Finding | Disposition |
|---|---|
| SOL-1 | accepted: closed alphabet plus digit, date, token, code and group-word checks, per-token codes, labels never written (1.3); test 11 uses the review's counterexamples. |
| SOL-2 | accepted: random `publication_id` per attempt; `written_at` freshness only (4.5); test 17. |
| SOL-3 | changed: the export is renamed before the status temporary is built, so every catch has one defined status file; table 4.6. |
| SOL-4 | accepted: tolerant release first, switch on only when `app/` and `app-prev/` tolerate the file, rollback procedure and `rollback.sh` guard (5). |
| SOL-5 | accepted: shared failures stop publication as v1.5; export failures take the status-only path; distinct-target check (4.3, 4.6). |
| SOL-6 | accepted: one sample and one subject per token, else withheld with a reason; credit rule unchanged (1.2). |
| SOL-7 | accepted: minutes per clock group, NULL when a row spans groups (2.4); test 9. |
| SOL-8 | accepted: `transitions_status`, completeness check per used key in R5 (3.3, R5). |
| SOL-9 | accepted: exactly seven literals in the DDL and in R10; a new label is a contract change; test 10. |
| SOL-10 | changed: no Atlas order or date crosses by design; the Admin's opaque `draw_order` (decision 21) breaks ties (R12). |
| SOL-11 | accepted: citations corrected; `group_not_rule_derived` guard recomputes `diagnosisOf` read-only (1.5). |
| SOL-12 | accepted: the difference from Between diseases is documented (R12). |
| SOL-13 | accepted: normalisation over the whole visible atlas before filtering (1.3); test 4. |
| SOL-14 | accepted: every loaded state validated, including singletons and NULL; citation extended to `:412` (3.3); test 13. |
| SOL-15 | accepted: background population, raw coordinates on the cell scale, cap not count, validation before sampling (3.5). |
| SOL-16 | accepted: entry-point catch with fixed codes, no messages (9.2 step 2); R4 codes from a closed list. |
| SOL-17 | accepted: `registry_read_at` kept and allowed in its exact column (R15; test 20). |
| SOL-18 | accepted: publication lock named for every caller; sync lock not relied on; durability stated (4.1, 4.7). |
| SOL-19 | accepted: parent `behaviour_token (token PK, issue)` with foreign keys; reader keeps case-insensitive issue matching (2, R2). |
| SOL-20 | accepted: one shared vocabulary, the Admin's alphabet (1.3). |
| SOL-21 | accepted: R3 references the Admin's predicate (LES `atlas-status.ts:17-51`). |
| SOL-22 | accepted: `behaviour_token` row for every `tube_status` token plus `runs_not_visible` (2.3, 1.6). |
| SOL-23 | accepted: check A recomputes every exported field independently; grain differences are check B (9.2). |
| SOL-24 | accepted: golden test compares schema and query results with fixed inputs; `behaviour_meta` asserted (test 21). |
| SOL-25 | accepted: single-reader claim removed (7; 12). |
| SOL-26 | accepted: `addMovies.ts:205-207` and the date exception `:209-221` cited; the guard no longer relies on `looksLikeMrn` alone (1.3, 12). |
| SOL-27 | accepted: `CONTEXT.md` and LES reader lines corrected (12). |
| SOL-28 | accepted: obsolete corrections dropped; three references restated (12). |
| SOL-29 | accepted: 34 columns; lock name `:894`; settings sources (3.2, 12). |
| NEON-1 | accepted: `window_frames` and `smoothing` in the export meta (3.2). |
| NEON-2 | accepted: missing transitions are an explicit status with no rows, never zeros (3.3). |
| NEON-3 | accepted (bridge part): the bridge uses `^[A-Za-z0-9+]{1,30}$`; workbook side LES. |
| NEON-4 | LES side (decision 24). |
| NEON-5 | LES side (decisions 22, 23); the bridge sends no order (R12). |
| NEON-6 | LES side (decision 27); the Atlas cross-check follows the same rule (9.2 step 2). |
| NEON-7 | accepted (bridge part): tokens, file names, subject and sample codes are refused by 1.3; workbook scan LES side (decision 28). |
| NEON-8 | accepted: zero-cell conditions not exported, `cells >= 1` (2.4). |
| NEON-9 | accepted: `Vehicle` crosses as `Control` always (1.3). |
| NEON-10 | LES side (decision 26). |
| NEON-11 | accepted: closed seven on both sides (1.5, R10). |
| NEON-12 | accepted (bridge part): integer id; workbook encoding LES side (decision 19). |
| NEON-13 | accepted (bridge part): ISO 8601 UTC with milliseconds (4.5); workbook side LES. |
| NEON-14 | accepted: per-token losses and filmed/exported counts; `movies` and `missing_measures` still exported (1.6, 2.3); carrying them in the workbook is LES side. |
| NEON-15 | accepted (bridge part): the bridge no longer prescribes probabilities (3.3); Nexo's rule is decision 15, LES side. |
| NEON-16 | LES side (decision 28). |
| NEON-17 | LES side (decision 21). |
| NEON-18 | accepted: `tracks.id` order, 1-based `seq`, background edge cases and rounding (3.4 to 3.6); workbook sheet LES side. |
| NEON-19 | accepted: `CHECK (min_cells >= 1)`, `cells_cap = 400`, `background_cap = 2000` (2, 3.2). |
| ASTRA-1 | LES side (decision 5). |
| ASTRA-2 | LES side (decision 2). |
| ASTRA-3 | LES side (decision 2). |
| ASTRA-4 | LES side (decision 1). |
| ASTRA-5 | accepted: random id unique across failed attempts; test with a repeated clock (4.5, test 17). |
| ASTRA-6 | accepted (Atlas input): `registry_revision` in the export, `registry_read_at` kept (R14, R15); the comparison is LES side (decision 6). |
| ASTRA-7 | LES side (decision 3). |
| ASTRA-8 | LES side (decision 7). |
| ASTRA-9 | changed: one failure rule (behaviour tables empty whenever `failure` is set) and a table of observable results, including the intact older pair (2.2, 4.6). |
| ASTRA-10 | accepted: one issue per token enforced; `conditions_filmed` / `conditions_exported`; per-token reasons; missing transitions distinct from zeros (2, 3.3). |
| ASTRA-11 | accepted: Behaviour assay only; one sample and subject per token (1.1, 1.2). |
| ASTRA-12 | accepted: one observed-condition grammar shared with the Admin; incompatible labels withheld with a code, never renamed (1.3). |
| ASTRA-13 | accepted: the column is `positions` (2.4). |
| ASTRA-14 | accepted: settings exported; their workbook encoding is LES side (3.2). |
| ASTRA-15 | LES side (decision 21). |
| ASTRA-16 | accepted: one pre-sampling order, `cell_seq = seq`, background order, rounding tie rule (3.4 to 3.6). |
| ASTRA-17 | LES side (decision 22). |
| ASTRA-18 | LES side (decision 29); the bridge sends counts only (3.3). |
| ASTRA-19 | accepted: per clock group (2.4). |
| ASTRA-20 | accepted (bridge part): integer id, canonical time, caps checked by the DDL; workbook encodings LES side. |
| ASTRA-21 | LES side (decision 26). |
| ASTRA-22 | accepted (bridge part): writer refuses file names, tokens, codes, dates and short numeric codes (1.3); workbook checks LES side. |
| ASTRA-23 | LES side (decision 28). |
| ASTRA-24 | LES side (decision 4). |
| ASTRA-25 | LES side (decision 31). |
| ASTRA-26 | LES side (decision 30). |
| ASTRA-27 | accepted: legacy timestamps allowed in their exact fields (test 20). |
| ASTRA-28 | LES side. |
| ASTRA-29 | LES side (P3 build test from a synthetic bridge pair; the Atlas side can supply the pair from 9.1 fixtures). |

---

## 14. Round 3 BLOCKING findings
Every BLOCKING finding of `followup/nexo-behaviour/reviews/round3/INDEX.md` and the section that now settles it. The
DDL of sections 2.1 and 3.2 was run in an in-memory SQLite 3.54.0 with synthetic rows (87 cases, all as intended,
every refusal raised by the intended check), and a prototype of the section 1.3 guards gave the stated code for all 45
example labels of test 11 (P0 report of this fix).

| Finding | Settled in |
|---|---|
| SOL3-1 | 1.3: guards on every part, on `J` and on the whole label; letter-only subject codes; assay words; per-visit allow-list (`condition_not_registered`), 1.3.1. Test 11. |
| SOL3-2 | 2.3 "Filmed conditions" (all credited runs, before the ready or pending filter); 1.6 (`condition_pending`, `condition_not_eligible`, one reason per lost condition, the identity). Test 24. |
| SOL3-3 | 2.2 (setting read first; unreadable or out of range gives `behaviour_failed`); 2.1 DDL (`min_cells` NULL only then); 4.4 step 3. Test 26. |
| SOL3-4 | 1.6 and the 2.1 DDL list `window_settings_differ` and `window_settings_unknown`; 3.3. Tests 25, 29. |
| NEON3-1 | 2.0: `publication_id` is 32 lower-case hex, not a UUID; checked in 2.1 and 3.2. The LES documents and fixture follow 2.0 (F1). |
| NEON3-2 | 2.0 (every column and code in one place; "what does not exist": no `group_status`, no `withheld` column, no per-row `atlas_version`, no `spans_samples`); 2.1; 2.3; R13. |
| NEON3-3 | 2.0 and 3.2: `window_frames` integer, `smoothing` integer 0 or 1, `registry_revision`, `missing_measures` a JSON array in `MEASURE_INFO` order. |
| NEON3-4 | 3.5 and R5: `background_status` checked against the background rows, frozen with the version, carried to Provenance, never shown as `none` when `withheld`. Test 27. |
| NEON3-5 | 1.3 (`condition_no_letter`); 2.0 and the 2.1/3.2 DDL (a letter in every part). |
| NEON3-6 | 1.3 (every unit; `Zz901D5` through the day suffix; tokens inside a part); 1.3.1 (allow-list). |
| NEON3-7 | 3.4 (writer clears both) and the 3.2 DDL (`(umap_x IS NULL) = (umap_y IS NULL)`). Test 26. |
| NEON3-8, NEON3-9 | LES side (F9: publishing and signing recompute eligibility and the client-wide collision check over the frozen manifest). Not a bridge change. |
| ASTRA3-1, ASTRA3-2, ASTRA3-3 | LES side (F9). Not a bridge change. |
| ASTRA3-4 | Bridge part: 2.3 and R13 (a draw that lost every filmed condition is `nothing` with `conditions_filmed >= 1` and its reasons, never "no behaviour yet"). The Draws sheet is LES side (F4). |
| ASTRA3-5 | 3.3 (effective settings per token from `runs.atlas_version_id`; `window_settings_unknown` or `window_settings_differ`; export settings then describe every `ok` matrix). |
| ASTRA3-6 | LES side (F10); `bridge-input.json` follows 2.0. |
| ASTRA3-7 | 2.0 and the 2.1 DDL (`min_cells` 1 to 1,000, `conditions_filmed` 0 to 99); 3.4 and the 3.2 DDL (both coordinates or neither). |

## 15. Round 3 IMPLEMENTATION findings
Settled in this fix as well: SOL3-5 (4.4 step 4), SOL3-8 (5, step 0), SOL3-9 (4.7), SOL3-10 (1.1), SOL3-14 (1.5, 12),
SOL3-15 and SOL3-16 (2.1 and 3.2 DDL: one meta row, integer and real types, bounds, JSON array, calendar time; the
cross-table rules are P2 assertions and R5, R13), NEON3-13 (R2, R10: a corrupt pair blocks the build), NEON3-14 and
ASTRA3-15 (bridge side, 2.0), ASTRA3-10 (1.3), ASTRA3-14 (2.0, "what does not exist"), ASTRA3-17 (4.4 step 5).

Left for phase P2:
- SOL3-6: the rollback stops in-flight oneshot writers and removes every export name (file, temporaries, journals) before the older tree runs; the `rollback.sh` guard checks all of them.
- SOL3-7: the deploy trial (`start_trial`, `ops/deploy.sh:84-96`) keeps the live status path; P2 points it elsewhere or runs the trial with publishing off.
- SOL3-11: P2 extracts a helper that returns the clock-group key with the minutes, so the writer can test "one clock group".
- SOL3-12, ASTRA3-26: cross-check B compares integer tallies (or `Math.round(share * n)`) and adds an expected class for rows missing by rule.
- SOL3-13: test 4 uses a reference condition absent from the token's own runs.
- ASTRA3-16: the clock groups by subject code across clients; P2 decides whether the reference recording must be of the same client's subject.

The LES-side IMPLEMENTATION findings (NEON3-10, -11, -12, -15; ASTRA3-8, -9, -11, -12, -13, -18 to -25, -27) go to the LES
phase briefs.
