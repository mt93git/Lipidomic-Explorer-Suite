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
