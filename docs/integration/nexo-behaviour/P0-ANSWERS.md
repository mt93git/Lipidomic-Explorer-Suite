# P0 round 1: coordinator answers (2026-12-08)

Answers to the questions of the first P0 deliveries. Each one checked against the code; they bind the next rounds.

## Workbook contract (LES `docs/integration/behaviour-dataset.md`, task t-20261208-081249-6f3e)

1. **Measure names and units.** The 27 names and their order are confirmed at ATLAS `origin/main` `b8540e39`,
   `projects/behaviour-atlas/app/lib/core/measureInfo.ts:9-38` (TraveledDistance … AngleOfDirection_Std; the five
   Std* shape columns are real measures in this list). Provenance carries `measure_units` with the Atlas setting
   (`voxel_frame`, the default, or `um_min`; `measureInfo.ts:40-60`). Gerardo decided "no units": Nexo shows the
   Atlas's own description text for that setting and never adds units of its own; volume and shape measures show
   "units not confirmed".
2. **Group labels.** The fixed list is the Atlas's `DISEASES` (`app/lib/core/atlasExport.ts:13-20`): Healthy donor,
   Hospitalized control, Infection without sepsis, Severe sepsis, Septic shock, Flu A; plus "Diagnosis pending"
   (`app/lib/core/diagnosis.ts:5`). The group is per draw, as in the Atlas; group plots use the group of the draw
   that the day rule picks (first draw with the condition; the first sample also fixes the disease, `compare.ts:402-414`).
3. **Minutes since first recording.** Minutes from the subject's first recording that day to the first recording of
   this condition, as the Atlas's `min_since_first` (`app/lib/core/explore.ts:574-582`); empty when the acquisition
   time is unknown.
4. **`draw_id`.** Keep it: it pairs the two conditions of one blood draw even when the day is empty, which is the
   Atlas's pairing rule (same sample, `compare.ts:143-145`).
5. **`bridge_revision` and `built_at` from the bridge export, not the clock.** Agreed.
6. **Size.** The Atlas export (P2) rounds: map coordinates to 3 decimals, measures to 4 significant digits. Regenerate
   the fixture with rounded values and keep it under about 1.5 MB (fewer samples above the cap is fine).
7. **Edge cases.** A map position or a measure may be empty (empty cell, never 0). A condition with 0 cells is not
   exported (the Atlas gives no point for n = 0, `followup.ts:68-70`). States outside B1..B5 cannot occur (the Atlas
   throws, `app/lib/exploreData.ts:124-125`).
8. **Cell plots in v1.** Level 1 only (one patient at one visit); no group-level cell plots.
9. **Reader errors.** `dataset_invalid` plus a `check` field, as proposed.
10. **Transition window.** Provenance carries the window size and whether smoothing was on (`windows.*`, `transitions.ts:18-19`).

Corrections accepted: `publish_study_dataset` starts at `0048_study_dataset.sql:89`; the Admin side of the bridge is
already contract **v1.6** (`docs/integration/admin-atlas-bridge.md:1`, migration 0064), so the behaviour amendment is
**contract 1.7**, on both sides.

## Bridge contract (ATLAS `followup/proposals/sample-registry/CONTRACT-1.6-behaviour.md`, task t-20261208-081259-8237)

Rename it **contract 1.7** (file `CONTRACT-1.7-behaviour.md`): the Admin side is already v1.6.

1. **Base.** `3b272f1` plus `0cedd99` (Gerardo's decisions of 2026-12-08) is the base.
2. **The cross-check on the 4080.** No agent touches a production database. In P2 the coordinator runs the read-only
   script on a copy on the 4080, with Gerardo's yes at that time, and only totals leave the machine.
3. **Lock time.** Target: the behaviour part adds under 2 seconds to the writer's lock; P2 measures it and reports.
4. **Controls.** Accepted: every control-like condition crosses as `Control`, exactly as `withFollowupControls`
   (`app/lib/core/followup.ts:132-159`). Raw watcher labels such as `Severe_Sepsis` never cross. In the workbook the
   reference condition is therefore `Control`, not `Vehicle`.
5. **Group.** Per draw (visit), as in the workbook answer 2.
6. **LES side.** In the P0 fix round an LES agent adds the matching "v1.7 behaviour" section to
   `docs/integration/admin-atlas-bridge.md`; the Admin reader is P3.
7. **Possible double count after a retrained version.** Add a P2 test that would catch it; do not change 1.5 now.

Defaults in the draft: accepted as written (400 cells per tube and condition, which is Gerardo's "per sample";
withdrawn visits leave new versions; pending patients stay in the dataset but out of group plots; a tube with mixed
groups is "Diagnosis pending"; the export is rebuilt on each publish; units "not confirmed"), **except the atlas
background**: the cell map draws the patient's cells over the atlas in grey, as the patient page does. Export
`atlas_background(seq, behaviour, umap_x, umap_y)`, 2,000 cells of the active atlas taken with `evenSubsample`
(`app/lib/server/patientData.ts:110-118`), once per export, with no subject information; the workbook gets a matching
sheet. Corrections accepted: `app/migrations/0002_atlas.sql`; `evenSubsample` at `patientData.ts:114-118`; the full
credit rule is `creditOf` (`app/lib/core/registry.ts:186-203`); the writer must allow a second file in the folder
(`registry.ts:576-577`).

# P0 round 2: coordinator decisions after the round 1 reviews (2026-12-08)

Round 1 reviews: `reviews/round1/` beside this file (INDEX.md numbers every finding: NEON-n, ASTRA-n, SOL-n).
These decisions bind round 2. Every finding must get a disposition (accepted and how, changed, or rejected with
evidence) in a table at the end of each revised document.

## Storage, versions, signature and client access (Admin side)
1. **Own table.** Behaviour datasets get their own table (for example `admin.behaviour_dataset`), not rows of
   `admin.study_dataset`: lipid study versions, sources, history and lookups stay untouched (ASTRA-4). This replaces the
   earlier "reuse `study_dataset` with `kind`" call. Versions count per study within behaviour only.
2. **Signature.** A behaviour version is visible to client members only after one signature by a lab release signer
   (Gerardo's decision), recorded against that exact version and sha256, applied atomically with client visibility;
   the lipid order-signature rules and minimum are not touched (ASTRA-2, ASTRA-3). Staff can open unsigned versions.
3. **Eligibility at signing.** Signing re-checks what the build checked (visits still eligible, registry not newer than
   the build's, same sha256); if anything changed, the version cannot be signed and must be rebuilt (ASTRA-7).
4. **Client entry point.** Signed behaviour versions appear in the client's Nexo list and carry the client's effective
   `members_prepare` flag the way order datasets do (ASTRA-24). Specify the listing function change.
5. **Study inclusion.** A visit belongs to the dataset of study S only through the Admin's own study relations (the ones
   `frontends/admin/src/lib/data/studies.ts:286-315` and `study-view.ts:130-140` use); one row per distinct eligible visit
   and bridge condition; patient from `visit.patient_id` and the client's pseudonym, day from `visit.day` (ASTRA-1).
6. **Registry freshness.** The build uses bridge files only if their registry revision is not older than the Admin's
   revision for the visits it includes (ASTRA-6); define the exact comparison.
7. **What changed between versions.** Each version lists, by opaque draw id, the draws added, removed or whose group
   changed since the previous behaviour version (ASTRA-8), without dates or codes.

## Bridge content (Atlas side)
8. **Pair key.** Both Atlas files carry a unique `publication_id` per write attempt; `written_at` stays for freshness
   only (SOL-2, ASTRA-5). One canonical time format on both sides: ISO 8601 UTC with milliseconds (NEON-13).
9. **Writer safety.** Specify rollout and rollback of both writer entry points with the second file (SOL-4), distinct
   targets, which failures stop publication and which fall back to status-only (SOL-3, SOL-5, ASTRA-9), and the
   publication lock for every caller (SOL-18).
10. **Eligible runs.** Behaviour assay only, never Phago; one Atlas sample and one subject per token, otherwise that token's
    behaviour rows are withheld with a counted, per-token reason, while the 1.5 credit rule is unchanged (SOL-6, ASTRA-11).
11. **Conditions.** Closed vocabulary: the Admin's visit-condition alphabet `^[A-Za-z0-9+]{1,30}$`
    (`db/admin/migrations/0065_visit_conditions.sql:20-22`). Controls first: `Vehicle`, `PBS`, `Control`, the atlas
    reference and the watcher control labels all cross as `Control` (lab convention: Control and PBS are written Vehicle,
    ATLAS `app/lib/core/labNaming.ts:5`). Any other label that does not fit the alphabet, looks like a record number,
    date, file name, token or subject or sample code is withheld with a counted per-token reason and never crosses
    (SOL-1, SOL-20, NEON-3, NEON-9, ASTRA-12, ASTRA-22).
12. **Groups.** Exactly the seven labels on both sides (six `DISEASES` plus "Diagnosis pending"); a new label is a
    contract change (SOL-9, NEON-11).
13. **Positions, not wells.** The bridge counts recording positions; the workbook column is `positions` (ASTRA-13).
14. **Expected versus exported conditions.** Per token, the bridge says which conditions were filmed and which were
    exported, so a withheld condition is distinguishable from a single-condition draw (ASTRA-10).
15. **Transitions.** If a sample's transitions cannot be computed, the workbook says so per sample
    (`transitions_status = missing`) and carries no rows for it; never zeros (NEON-2, SOL-8). Nexo shows row shares only
    where the row sum is above 0, otherwise "no windows" (NEON-15).
16. **Transition settings.** The bridge carries window size and smoothing on/off (NEON-1, ASTRA-14).
17. **Zero cells.** A condition with 0 cells is not exported (NEON-8).
18. **Minutes.** Per clock group (subject and lab day); if a row spans clock groups, minutes are empty (SOL-7, ASTRA-19).
19. **Atlas version.** The integer id on both sides (NEON-12).
20. **Per-token losses.** Omitted rows, withheld conditions, missing transitions and mixed groups are reported per token,
    not only as global counters, and reach the workbook's Provenance or Samples (NEON-14).

## Workbook and readers
21. **Draw order.** The Admin build gives each patient's draws an opaque ordinal `draw_order` (by day, then reception
    date, then token), exported without any date; Nexo uses it for "first day with the condition" ties and undated
    draws (SOL-10, NEON-17, ASTRA-15).
22. **Undated draws.** Healthy donors and pending-day patients can have undated draws. Groups: each subject's first
    draw with the condition by `draw_order` (so a donor with no day still counts once). Over visits: only numbered days
    (D0, D2, D5); undated draws are listed apart, never placed on the day axis (NEON-5, ASTRA-17).
23. **Pairs.** "Response to the condition": per patient, the first draw by `draw_order` that has both conditions.
24. **Uniqueness.** One draw per patient and numbered day (NEON-4).
25. **Cell order.** One rule on both sides: tracks ordered by track id, `evenSubsample` to 400, `seq` 1-based (NEON-18,
    ASTRA-16). Background: 2,000 atlas cells, same rule, non-finite coordinates dropped first.
26. **Size.** The workbook must stay under 80 MiB; the build blocks above it (Nexo's API caps downloads at 90 MiB,
    `frontends/nexo-api/datasets.R:259,333,512`) (NEON-10, ASTRA-21).
27. **Reader errors never echo cell values**, only sheet, row, column and check code (NEON-6).
28. **Privacy checks.** Admin's record-number and identifier checks on free-text cells (conditions, and xlsx document
    metadata), not on fixed-vocabulary columns (B1..B5, groups, `PX-NN`), so that a client patient coded `B-1` cannot
    collide with behaviour names (NEON-7, NEON-16, ASTRA-23).
29. **Statistics in Nexo.** Medians and ranges are defined once (same percentile rule, same handling of low samples)
    so P4 gives one answer per valid workbook (ASTRA-18).
30. **Determinism of the build.** Fix zip entry dates explicitly; never freeze the process clock (ASTRA-26).
31. **Naming in the Nexo API.** The session field `kind` already means legacy or collab: the dataset's kind travels as
    `datasetKind` everywhere in the API and the app (ASTRA-25).

Lipidomics must stay byte-for-byte unchanged by every item above.

# Gate recorded on 2026-12-08 (for round 3 and the phases)

The Atlas reader rejected an `atlas_expectations` row with an extra key (`exactKeys`), which would stop the whole bridge.
gbarcia/behaviour-atlas#6 makes it ignore extra keys (the six keys stay required, all-or-nothing unchanged). No Admin
change that adds a key to `atlas_expectations` (for example an assay key for decision 10) reaches production before that
PR is deployed in the Atlas. The 1.7 contract states this rollout order.

# P0 round 2: answers to the Atlas agent's open questions (2026-12-08)

The bridge draft is now `projects/behaviour-atlas/followup/proposals/sample-registry/CONTRACT-1.7-behaviour.md`
(ATLAS); earlier mentions of `CONTRACT-1.6-behaviour.md` refer to its round 1 text.

1. **Unreadable assay.** Accepted: a token with any run whose assay cannot be read is withheld whole (`assay_unknown`).
   "Never Phago" wins over completeness.
2. **Tokens with no Atlas sample.** Accepted as exported when they have exactly one subject (healthy-donor runs may have
   no Atlas sample); one sample at most, one subject exactly. Two samples or two subjects: withheld.
3. **Window settings of older runs.** P2 checks whether a token mixes runs analysed with different window settings; if so
   that token's transitions are `missing` with reason `window_settings_differ`. Counts and cells still cross.
4. **Rollback marker.** Left to P2, as proposed.
5. **Additions.** Accepted: the `condition_group_word` check and the reason codes for empty minutes and `runs_not_visible`.

Corrections accepted: "Control and PBS are written Vehicle" is at ATLAS `app/lib/core/labNaming.ts:7` (decision 11 cited
`:5`); the LES reader `frontends/admin/src/lib/data/atlas-status.ts` ends at `:58`.

# P0 round 2: answers to the LES agent's open questions (2026-12-08)

1. **P1.** No column on lipid tables; the four functions return `dataset_kind`, constant `lipidomics` for orders and
   studies. `dataset_kind` is the SQL name; `datasetKind` in JSON.
2. **Publication id.** As the Atlas contract 1.7 fixes it: 32 lower-case hex characters (16 random bytes), no dashes
   (ATLAS `CONTRACT-1.7-behaviour.md:165,432`). The workbook's `bridge_publication_id` uses the same format.
3. **Undated draws in `draw_order`.** Accepted: after every numbered day, as the Atlas orders unknown days last.
4. **Few subjects.** Match the Atlas: a median and range are shown from 2 subjects (the Atlas day-median rule,
   `followup.ts:228-242`); below 3 subjects the plot carries the Atlas's "too small" note (`compare.ts:255-263`); one
   subject shows the point only.
5. **Archived orders.** Leave out visits reached only through an archived order.
6. **Builder and signer.** Default: the builder may sign (one signature, Gerardo's decision); marked "pending Gerardo".
7. **Registry check.** The global revision is accepted (a build may wait up to one bridge cycle); no per-visit revision now.
8. **Staff list.** Lab staff see unsigned versions in Nexo, marked "not signed"; clients never do.

# P0 final fix: coordinator decisions after the round 3 reviews (2026-12-08)

Round 3 reviews: `reviews/round3/` beside this file (NEON3-n, ASTRA3-n, SOL3-n). There is no round 4 review: this fix
closes every BLOCKING finding; IMPLEMENTATION findings move to the phase briefs. Each document ends with a short table
"Round 3 BLOCKING findings" giving, for each one, the section that now settles it.

F1. **One source of truth for the bridge files.** ATLAS `CONTRACT-1.7-behaviour.md` alone defines the bridge files
    (tables, columns, types, check constraints, reason codes, publication id format: 32 lower-case hex). The LES documents
    cite its sections and never restate a schema; the "v1.7 behaviour" section of `admin-atlas-bridge.md` keeps only the
    Admin's reading rules. The fixture's `bridge-input.json` follows 1.7 exactly (NEON3-1, NEON3-2, NEON3-3, ASTRA3-13, ASTRA3-15).
F2. **Conditions: allow-list per visit.** A non-control condition crosses only if it equals, ignoring case, a condition
    registered for that visit in the Admin (`admin.visit_condition`, 0065); `Control` always crosses. The Admin sends a
    visit's registered conditions to the Atlas as a new key of the `atlas_expectations` rows; that key reaches production
    only after gbarcia/behaviour-atlas#6 is deployed (the recorded gate). Anything else is withheld with reason
    `condition_not_registered`. The existing guards (alphabet, at least one letter, digits, dates, tokens, codes, group and
    assay words, checked on every '+'-separated part as well as the whole label) stay as defence in depth on both sides
    (SOL3-1, NEON3-5, NEON3-6, ASTRA3-10).
F3. **Filmed conditions** are counted from all credited runs of the token, after control normalisation and before the
    ready or pending filter; a filmed condition with no exported row always has a loss reason (SOL3-2).
F4. **A Draws sheet.** The workbook gets a seventh sheet, Draws: one row per eligible visit of the study (draw id,
    patient, group, day, draw order, status `exported` | `withheld` | `nothing`, conditions filmed and exported, loss
    reason codes). Samples keeps exported conditions only. Per-draw losses therefore reach Nexo without dates or codes
    (ASTRA3-4, NEON-14).
F5. **Window settings per token.** The Atlas records the effective window settings of each token's runs. A token whose
    runs used settings different from the active atlas settings, mixed settings, or unknown settings (runs with no atlas
    version) gets `transitions_status = missing` with reason `window_settings_differ` or `window_settings_unknown`, both in
    the closed list. Counts and cells still cross; Provenance describes the active settings, which then match every
    exported transition (ASTRA3-5, SOL3-4).
F6. **Bounds and pairs aligned.** `min_cells` 1 to 1,000 on both sides; `conditions_filmed` 0 to 99 on both sides; a map
    position is both coordinates or neither, enforced by a check in the Atlas DDL (the writer clears both when either is
    missing or non-finite) (ASTRA3-7, NEON3-7).
F7. **Background status.** The workbook Provenance carries `background_status` (`ok` | `none` | `withheld`); the Admin's
    reader checks it; Nexo draws the cell map without the grey atlas and says so when it is not `ok` (NEON3-4).
F8. **Fallback row.** In a `behaviour_failed` metadata row, `min_cells` may be empty (SOL3-3).
F9. **Signing re-checks everything the build checked, over a frozen manifest.** The service attestation binds the
    frozen draw-to-visit manifest and the sha256. Publishing and signing both recompute, over that manifest: visit
    eligibility (exclusions in `visit_atlas_exclusion`, study membership, archived orders and samples, withdrawn
    requests), the pseudonyms, and the client-wide collision check of 0059 (patient codes and sample terms). Any
    difference: the version cannot be published or signed and must be rebuilt. These checks never depend on
    `atlas_registry_revision` advancing; the registry revision is a build-time freshness gate only (NEON3-8, NEON3-9,
    ASTRA3-1, ASTRA3-2, ASTRA3-3).
F10. **The fixture is derivable from its input.** `bridge-input.json` carries everything P3 reads, cell coordinates and
    measures included; the generator never invents a value after reading it, and `check.mjs` re-derives every cell value
    (ASTRA3-6).
F11. **Builder and signer.** Still a default (the builder may sign), pending Gerardo.

# P0 final fix: answers to the Atlas agent (2026-12-08)

1. **`min_cells` above 1,000.** The contract keeps 1 to 1,000; phase P2 lowers the Atlas setting's maximum
   (`app/lib/settings/schema.json:14`, today 10,000) to 1,000, so a publication can never fail on it.
2. **Spelling.** Accepted: a matching condition crosses with the spelling the Admin registered.
3. **Rollback marker.** Phase P2.
4. **LES side.** The LES documents now cite the Atlas contract's section 2.0 for every bridge value and never restate the schema.

# Gate status (2026-12-08, about 12:30)

gbarcia/behaviour-atlas#6 (and #5) are merged; Atlas `main` = `4418e4b`, where the reader requires the six row keys
and ignores any other (`app/lib/core/registry.ts`, `ROW_KEYS`). Deployed and confirmed on the production machine: the app's `DEPLOYED.txt` reads `sha=4418e4b…`
(build `nogit-mxeyocm0`, 2026-12-08 12:18); the worker is still at `31df68f`. Contract number 1.7 is still free.

# G1: lipid lookups are never recreated (coordinator decision, 2026-12-08, after the P1 round 2 review)

Recreating the four lipid lookups to add `dataset_kind` forced DROP + CREATE of SECURITY DEFINER functions and an ACL
capture and restore that Astra broke four ways (a concurrent revocation undone, a delegated grant blocking autodeploy, a
guard that plain psql skips, a database-first rollback that breaks lipid lists). So:

- The four lipid lookups (`nexo_dataset`, `nexo_dataset_for_caller`, `nexo_datasets_for_caller`, `nexo_dataset_reopen`)
  and their ACLs stay exactly as after 0065. **Phase 1 has no migration.**
- Behaviour datasets get their OWN lookups in phase P3, created with CREATE only beside the behaviour table (for
  example `nexo_behaviour_dataset_for_caller`, `nexo_behaviour_datasets_for_caller`, `nexo_behaviour_dataset_reopen`),
  with the same access rules (staff, client switch, pseudonymised and signed versions only for clients).
- The Nexo API derives `datasetKind` from which lookup answered: a row from a lipid lookup is `lipidomics`; a row from a
  behaviour lookup is `behaviour`. `GET /datasets` merges the two lists, each read under its own size cap; the lipid
  list's request and response are byte-identical to today.
- This replaces "the six Nexo lookups gain a behaviour branch plus a constant `dataset_kind` column" in
  `docs/integration/behaviour-admin.md`, and the P1 design in CONTEXT.md.

# Notes for the phase briefs (from the P1 rework, 2026-12-08)

- P3: `api_admin_dataset_allowed` (checkpoint scope, `frontends/nexo-api/datasets.R` and `storage.R:39`) must also ask
  the behaviour lookups. Optional: the Admin's "Open in Nexo" link may carry a kind hint to avoid the extra lookup on
  behaviour opens; the lookup that answers still decides.
- P4: the collaboration sidecar treats any error from `/datasets/sessions`, the 422 included, as a generic failure
  (`frontends/nexo-collab/src/engine.mjs:102`); handle `kind_not_supported` and, from P4 on, behaviour sessions.
- P3: behaviour files need their own Storage predicates and policies (`admin.is_nexo_behaviour_object`,
  `admin.is_nexo_behaviour_reopen_object`), because the lipid predicates stay unchanged. Accepted as named in
  `behaviour-admin.md` section 6.
- P4: the collaboration sidecar authorises only through `nexo_dataset_for_caller` (`frontends/nexo-collab/src/auth.mjs:130`);
  it must also ask the behaviour lookup for behaviour projects.
- Round 2 answer 1 ("the four functions return `dataset_kind`") is superseded by G1.
- P3: in `GET /datasets`, a failing behaviour list must not hide the lipid list: skip the failing non-lipid list, keep
  the lipid rows, and report the gap; a failing lipid list fails the route as today. The API's internal 422 message
  ("not a lipidomics dataset") is never shown to people (Nexo shows its own plain sentence); leave it or neutralise it in P4.

# G2: the minimum-cells bound follows the Atlas setting (coordinator, 2026-12-08, after the P2 review)

Lowering the Atlas setting `followup.min_cells` to a maximum of 1,000 would invalidate stored and frozen settings that
are valid today (up to 10,000; Astra P2ASTRA-11). So: the Atlas setting schema stays as it is (revert that change in
P2), and `min_cells` is 1 to 10,000 on both sides: the Atlas contract's DDL and section 2.0, and the workbook contract
and its checker. This replaces the "1 to 1,000" of F6 and the P2 instruction to lower the setting. Contract number: the
behaviour amendment becomes **1.8** if the other campaign's bridge change (W3, `admin_exclusion`) lands first as 1.7.
- G2 consequence for LES: the workbook contract (`behaviour-dataset.md`), its checker (`check.mjs`), the P3 build and
  the P4 reader accept `min_cells` 1 to 10,000. To be applied in the next LES fix round of each phase.

# G3: the Nexo API must read the largest allowed workbook within its memory budget (coordinator, 2026-12-08)

A valid 160-sample workbook took 3.5 GiB in the P4 reader (P4ASTRA-7); the contract allows 1,000 samples. The reader
must stream the sheets into typed column vectors (never dense character matrices), check row and size limits before
allocating, and load the Cells and Background sheets lazily, only when a cell route is first called. Target: the
largest workbook the contract allows stays under 1.5 GiB resident in the API process. If that cannot be met at 1,000
samples, the P4 fix reports the largest sample count that meets it; the coordinator then lowers the workbook limit in
`behaviour-dataset.md` (and the Admin build refuses above it).

# G4: P2 decisions after the second Sol and Astra reviews (coordinator, 2026-12-08)

Round 2 of P2 (fix commits 4f4ba41, 1b68c38, 685bd1d): Sol 25 closed, 8 partly, 10 new BLOCKING; Astra 19 closed,
14 partly, 17 new BLOCKING (`reviews/p2/round2/`). These decisions answer the fix report's open questions and close
the design points the reviewers disagreed on. They bind the P2 fix 3 and the contract text.

1. **Code guard, fail-closed at every length (question a).** No minimum code length. A registered condition is
   withheld when, after Unicode case folding, it contains a known subject or sample code as a literal substring, OR
   its zero-normalised form contains the zero-normalised code. Check both forms; normalise both sides the same way
   (Astra round 2: `P0` inside `SerumP01` escaped because stripping zeros erased the literal match). The same rule in
   the writer, the validator and the cross-check.
2. **Tokens the Admin stops sending (question b).** Follow R7 and make the contract tell the cases apart:
   (i) a visit the Admin marks withdrawn is still sent and keeps exporting Control and its registered conditions at
   its revision; (ii) a token sent without registered conditions exports eligible Control only; (iii) a live token
   omitted from an answer rejects the answer (`missing_token`) and keeps the previous revision and rows; (iv) an
   audited reset retires it. A condition list is used only when its stored revision equals the applied revision; two
   missing revisions (NULL and NULL) never authorise a list.
3. **Migration (question c).** Keep `0028_registry_conditions_revision.sql` as written (the runner records applied
   file names, so editing 0027 would skip the column on a database that already ran it). Section 10 names both
   migrations.
4. **Validation order (question d).** Validate the export completely BEFORE renaming it into place: every invariant
   of `assertPublication`, condition eligibility and the privacy guards on every value that will be serialised. A
   failed export validation publishes the legacy status with `behaviour_failed` and leaves no new export readable.
   The status validation and R5's failure check stay. Sections 2.2, 4.4 and 4.6 are rewritten so they agree.
5. **Rollback that the previous tree cannot tolerate (question e): quarantine, never FAILED_APP_KEPT.**
   - `rollback.sh` and the automatic rollback in `deploy.sh` first take the publication lock (or stop every unit that
     can publish: timer, app, watcher actions) and hold it until the swap is done, so nothing publishes between the
     check and the swap.
   - If the previous tree does not tolerate the export, the export artefacts are MOVED into a dated quarantine folder
     next to them (mode 700), then the rollback proceeds normally, so today's Admin keeps a fresh legacy status.
     Artefacts are only: files whose full SQLite header carries the BAEX application_id, plus their exact journal,
     -wal, -shm and temporary names. Never the configured status file. Nothing is deleted; the RUNBOOK says where the
     quarantine folder is and when it may be removed. `FAILED_APP_KEPT` and the "keep the failed tree live" path go.
   - A status path whose name equals an export name, journal, -wal, -shm or temporary (Unicode case folding,
     including aliases such as the long s) is refused when a unit starts and by the guard.
   - The guard resolves paths exactly like the units do (quoted values, relative to each unit's working directory,
     last assignment wins, atlas.env then watcher.env) and checks the directories of both the outgoing and the
     incoming tree.
   - A failed app move during deploy never writes a deployment record that names a tree not present in `app/`.
6. **Cross-check script.** It stays a rollout aid the coordinator runs on a copy. It prints fixed codes only (also for
   malformed counts and SQLite exceptions), leaves nothing on disk after a FAIL except a mode-600 detail file of fixed
   codes and pseudo-keys (no condition text), covers its checksum sidecar with the same identity check as the
   database, treats old backups (0024 to 0026 layouts) as "nothing registered", never invents pseudo-tokens when all
   stored tokens are retired, and fails when pseudo-token coverage falls to zero.
7. **Timing.** The reported behaviour time includes the status commit and fsync done under the lock. Informational.

Contract number: stays **1.7**. The other bridge change (`admin_exclusion`, Atlas PR 6, migration 0026) is on main
without renumbering the contract, which still says v1.5.

# G5: P3 decisions after the Sol and Astra reviews (coordinator, 2026-12-08)

P3 review (`reviews/p3/`): Sol 28 findings (14 BLOCKING), Astra 24 (15 BLOCKING). These decisions bind the P3 fix.

1. **Base and number.** The fix works on `nexo-behaviour/p3-1610`: lab/main 8082b4352 (with the other campaign's
   migrations 0066 to 0068, one draw one visit, and the one-transaction deploy) merged under the campaign, and P3
   merged on top with its migration renamed `0069_behaviour_dataset.sql`. Every reference to the behaviour migration
   as "0066" in the P3 tests and comments becomes 0069; lab/main's own 0066 to 0068 keep theirs.
   `admin.atlas_expectations()` in 0069 starts from lab/main 0066's definition and adds only the `conditions` key
   (decision F2); every key it already has stays. `admin.set_visit_conditions` starts from 0065.
2. **Scope.** db/admin, frontends/admin, docs/integration/behaviour-admin.md, docs/integration/behaviour-dataset.md
   and tests/fixtures/behaviour-dataset-v1 (G2 only). Review items in frontends/nexo-api (the behaviour lookups in
   datasets.R, listing isolation, checkpoint authorisation) and frontends/nexo (StartScreen labels) belong to P4 and
   P5; leave them and list them in the report.
3. **G2 everywhere on this side.** `min_cells` 1 to 10,000 in the build, behaviour-dataset.md (sections 3.1 and 17)
   and check.mjs; the fixture bytes do not change. The "empty" check stays until the P4 round 2 review says otherwise.
4. **Signing.** One lab release signer. The builder may sign (F11 default, pending Gerardo). Who may sign is exactly
   the release policy's eligibility (Operators it authorises included), checked in the database function and in the
   server action alike. Signing re-checks the stored bytes (sha256 of the Storage object) against the attested
   manifest, and the client-wide pseudonym collision check, client privacy changes, study archive and signer
   revocation are serialised with signing (lock the rows they read).
5. **Attestation.** The full patient-identifier scan runs fresh at attestation and again at signature; it is not
   optional. Pseudonyms come from the same rule as the lipid side, including linked sample terms: one person never
   gets a second pseudonym.
6. **Links and withdrawal.** No link, bearer or otherwise, to an unsigned, unpublished or withdrawn version. The panel
   gets a Withdraw action for staff who may sign. Visits of archived patients appear in the R7 list as "patient
   archived". R8 says nothing when the Atlas supplies no current group for a draw.
7. **Replay safety.** Applying 0069 twice stays safe: CREATE OR REPLACE and DROP POLICY IF EXISTS are allowed only for
   the objects 0069 itself creates (G1 still forbids replacing, dropping or altering any lipid object); behaviour-
   admin.md says so instead of "CREATE only". 0069 runs inside one transaction (lab/main's deploy now applies a
   deploy's migrations in one transaction); no privileged function is ever exposed half-installed. Installing the
   conditions projection advances the registry revision so the Atlas re-reads the answer.
8. **Build integrity.** Duplicate conditions, cells that disagree with the Behaviours sheet, missing or duplicate draw
   records, a token-wide window-settings loss with an accepted matrix, malformed conditions and malformed registry
   revisions are blockers. The package and its metadata are checked before Storage. Build errors shown to staff use
   fixed codes, never Atlas text or Storage paths.
9. **Memory (G3 applies to the build).** The build of the largest allowed workbook (1,000 samples, 400 cells each)
   stays within 1.5 GiB resident; measure and report it. The Atlas export reader rejects a stale, foreign or oversized
   SQLite file before reading it into memory, and compares file identity, not path spelling.
10. **Lipid page safe.** A failing behaviour query never takes down the lipid study page.

# G6: P4 decisions after the second Sol and Astra reviews (coordinator, 2026-12-08)

Round 2 of P4 (fix 2: c204046d6 to 2f4717c03): Sol 27 closed, 9 partly, 15 findings (5 alta); Astra 24 closed,
12 partly, 24 findings (17 BLOCKING) (`reviews/p4/round2/`). This is the LAST fix round for P4 (Gerardo's campaign
rule: at most two Astra rounds per branch; only serious findings block, the rest goes to a list he decides on).

1. **Scope.** Fix every finding of severity "alta" and every "media" finding that puts data, privacy, access control,
   unsaved work or a correct number at risk, plus the "partly" round 1 findings in those categories. List every other
   finding in `docs/integration/nexo-behaviour/FOLLOWUPS-P4.md`, one line each (id, what, why it can wait, effort
   S/M/L).
2. **Opening a workbook never blocks the API.** Validation of an uploaded or Admin workbook and the first load of Cells
   and Background run outside the shared request lock, in a separate bounded R process when the production
   environment has a package for it (check `callr` or `processx` in the image the API runs on, and say which). The
   lock is taken only to install the ready session. One open at a time per user; a second open while one runs answers a
   fixed 503 "busy, retry". If no background-process package is available in production, stop and report: do not
   lower the 1,000-sample limit on your own.
3. **Memory guard.** The soft eviction after a request never discards a dirty or leased session, lipid or behaviour,
   including after a refused open (the same protection as the strict admission).
4. **Exact integers on the wire.** Counts are integers in the workbook contract: serialise them exactly (no 15
   significant digit rounding) in every route; singleton transition cells are arrays, never scalars.
5. **Errors.** Malformed JSON syntax answers a fixed 400; a decoded value that fails validation a fixed 422; no parser
   diagnostic or workbook text ever reaches a log, including from UTF-16 or other encodings and unhandled errors.
6. **Listings.** A failing behaviour lookup or listing never hides or fails the lipid list (R and sidecar alike). A
   sidecar 5xx from the behaviour lookup stays "Admin unavailable" (fail closed); a 404 is not cached as a definitive
   denial. Client checkpoint authorisation also asks the behaviour lookup (P3 review P3SOL-6), behind the same
   setting.
7. **Workbook conformance.** A workbook with no sample is valid under the workbook contract (the "at least one sample"
   rule is the P3 publication gate). Remove the reader's empty check if any remains; the coordinator aligns
   `check.mjs` and `behaviour-dataset.md` (G2 and the empty check) in one place, so do not edit those two files.
   Ceilings implied by sections 3.4 and 3.5 answer their own row codes (`behaviours_rows`, `transitions_rows`), not
   `size`.
8. **Tests.** The repository's static dependency check must pass: every optional package used by a test is guarded
   (`requireNamespace` with SKIP and `quit(status = 0)`), including plumber in the new behaviour tests. Every fixed
   failure gets a test that fails before the fix.

# G7: P5b decisions after the Sol and Neon reviews (coordinator, 2026-12-08)

P5b review (`reviews/p5b/`): Sol 18 findings (5 alta), Neon 21 (8 alta). One fix round for P5b (interface phase;
Gerardo's campaign rule: only serious findings block, the rest goes to a list he decides on). Scope: frontends/nexo
only. Items in frontends/nexo-api (behaviour lookups off by default, client checkpoint authorisation, referenceGroup
in the summary) are handled by P4 fix 3 and at integration; leave them and list them in the report.

1. **Scope.** Fix every "alta" finding and every "media" finding that misleads a reader, shows a wrong number, mixes
   the two dataset kinds, exposes a lipid or Team workflow on a behaviour board, or loses work. List every other
   finding in `docs/integration/nexo-behaviour/FOLLOWUPS-P5.md`, one line each (id, what, why it can wait, effort
   S/M/L).
2. **Which draw a group uses (the agent's question 1).** As `behaviour-dataset.md` section 11 says (lines 264 to 275):
   every group plot takes, for each patient, the first exported draw with the selected condition; that draw's group
   is the patient's group in that plot. Prepare shows unique patient counts per group for a named condition with the
   same selection, so a patient is counted once; a whole-dataset inventory across draws may show labels per draw only
   if it says plainly that those counts overlap. Diagnosis pending is counted and shown (as "n pending, not in groups")
   in every group plot and in Prepare.
3. **A behaviour board shows no lipid or Team workflow.** No Style controls that recolour B1 to B5 or add ellipses; no
   lipid Export menu entries, Export dialog modes, Figure page, Report or publication export; copying or duplicating
   cards never calls Team's catalogue; tips and branding say nothing about lipids or statistical tests.
4. **Honest statistics.** A null median or range stays empty with "not enough data", never 0 %. No pooled "All
   patients" median across groups. The Stats tab shows n, low samples, Diagnosis pending and the "units not
   confirmed" note where the API gives it. Change from D0 leaves out Diagnosis pending pairs from groups and its n
   matches what is drawn.
5. **Kinds never mix.** Checkpoint save and reopen refuse cards of the other dataset kind. The unsupported shared-board
   status unmounts the canvas (nothing interactive behind the message). An evicted behaviour session recovers
   without lipid settings.
6. **Start screen.** Behaviour versions are marked as behaviour; an unsigned version is never labelled released.
7. **Small screens and keyboard.** At 390 px the canvas opens at a readable zoom (text at least 11 px); the quality
   check is keyboard-reachable and lists the flagged samples (low cells, missing minutes).
8. **Screenshots.** Do not commit PNGs (the hook refuses them). The coordinator regenerates the six screens at six
   widths with `tests/dual-ui/capture_nexo_behaviour.cjs` after the fix; keep that script working.

# G8: integration decisions after the Astra review of the whole candidate (coordinator, 2026-12-08)

Candidate `nexo-behaviour/candidate` (60dd8ff2d = lab/main 8082b4352 + P1 + P3 final + P4 + P5b). Its one Astra
review of the whole (`reviews/candidate/`) found 19 seam findings, 17 BLOCKING (4 alta). The full suite of the
candidate is green apart from the known environment failure `test_api_dataset_http`. This is the one integration fix;
after it the coordinator re-runs the full suite once and there is no further review round (Gerardo's campaign rule).

1. **Scope.** Fix every BLOCKING finding (each is alta, or media with risk to data, privacy, access control, a correct
   number or a lipid user). List the two IMPLEMENTATION findings in `docs/integration/nexo-behaviour/FOLLOWUPS-CANDIDATE.md`
   unless the fix of a BLOCKING one closes them anyway.
2. **One switch.** The API and the sidecar read the same setting to decide whether behaviour is enabled
   (`LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS`), with the same default (off). With it off, nothing behaviour-related is
   reachable and every lipid path is exactly as on lab/main. Turning it on is only valid once 0069 is applied; say so in
   the deploy notes.
3. **Signed, published and not withdrawn, at every open.** Listing, opening, reopening a checkpoint (shared mode and
   staff included) and the end of an in-flight background open all re-check the Admin lookup: a withdrawn, unsigned or
   unpublished version is refused to clients at that moment, whatever a cache or a stored checkpoint says. Staff-only
   checkpoints are never offered in shared mode.
4. **Lab preparation.** A client whose datasets the lab prepares (`members_prepare`) gets the same handoff as on the
   lipid side: the client opens the board the lab prepared; there is no dead end. Follow the lipid behaviour exactly.
5. **Privacy at the seams.** No patient code, sample code, reception or draw date, upload file name or token reaches
   an Admin build error, an API response, a checkpoint export or a log. Registered conditions are re-checked against
   the current patient identifiers at signing (a newly assigned identifier embedded in a condition blocks signing).
6. **Numbers end to end.** Change from D0 never counts a Diagnosis pending patient in a named group; transition
   exports carry the right patient count and keep singleton observations; missing measurements stay missing from the
   workbook to the canvas (never zero, never dropped); the Admin refuses a workbook whose dataset-wide cell count
   exceeds 2^53 - 1; the Admin build and the Nexo reader apply the same draw-wide window-settings loss rule.
7. **Lipid users never pay for behaviour.** A failing, slow or missing behaviour lookup or download never hides lipid
   checkpoints, never blocks a staff lipid reopen, never evicts a lipid session and never stalls a lipid request.
8. **0069.** It is committed in the candidate and the migration hook refuses changes to committed migrations. Do not
   use LAB_ALLOW_MIGRATION or --no-verify: commit any 0069 change as the patch file
   `docs/integration/nexo-behaviour/patches/0069-fix-2.patch` (git diff of that file against HEAD), restore 0069 to
   HEAD before your last commit; the coordinator folds it in.
