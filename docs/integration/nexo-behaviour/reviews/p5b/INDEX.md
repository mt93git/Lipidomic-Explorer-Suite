# P5b review findings (Sol 6.2 and Neon), 2026-12-08

Reviewed: 4fc907418 to 0e4ac7356 on top of 8fe37e073. Coordinator decisions: G7 in P0-ANSWERS.md.

## SOL: cambios, 18 findings (11 BLOCKING)

- P5BSOL-1 · BLOCKING · alta · `datasets.R:256` · Real Start and Admin links cannot open behaviour datasets on this branch
- P5BSOL-2 · BLOCKING · alta · `datasets.R:474` · Client membership checks hide saved behaviour checkpoints
- P5BSOL-3 · BLOCKING · media · `App.tsx:396` · Copying behaviour cards across tabs fetches the Team catalogue
- P5BSOL-4 · BLOCKING · media · `ExportDialog.tsx:172` · Behaviour boards expose Team’s publication export
- P5BSOL-5 · BLOCKING · alta · `checkpoint.ts:41` · Checkpoint save and reopen accept cards from the other dataset kind
- P5BSOL-6 · BLOCKING · alta · `App.tsx:445` · Unsupported shared-board status leaves the canvas mounted and interactive
- P5BSOL-7 · BLOCKING · media · `behaviour.R:615` · The real summary omits referenceGroup
- P5BSOL-8 · BLOCKING · alta · `transitions.ts:131` · Group transition heatmaps turn undefined statistics into zero
- P5BSOL-9 · BLOCKING · media · `groups.ts:100` · Several plots omit the count of patients with Diagnosis pending
- P5BSOL-10 · IMPLEMENTATION · media · `groups.ts:103` · Donor difference loses comparison notes and low-sample flags
- P5BSOL-11 · BLOCKING · media · `shell.ts:65` · Prepare counts the same patient in multiple diagnosis buckets
- P5BSOL-12 · BLOCKING · media · `StartScreen.tsx:107` · Unsigned behaviour versions are presented as released to staff
- P5BSOL-13 · IMPLEMENTATION · media · `cards.ts:136` · Visit plots lose undated draws and mislabel withheld visits
- P5BSOL-14 · IMPLEMENTATION · media · `cards.ts:126` · CSV exports can differ from the displayed plot
- P5BSOL-15 · IMPLEMENTATION · media · `datasetVersion.ts:8` · A behaviour release can mask a newer lipid version on reopen
- P5BSOL-16 · IMPLEMENTATION · media · `transitions.ts:57` · Transition layouts can reverse the axes for long follow-ups
- P5BSOL-17 · IMPLEMENTATION · media · `shell.test.ts:70` · The unsupported-board test passes without any unsupported page
- P5BSOL-18 · IMPLEMENTATION · media · `test_nexo_behaviour.cjs:57` · Browser passes leave key claims untested

## NEON: cambios, 21 findings (13 BLOCKING)

- P5BNEON-1 · BLOCKING · alta · `transitions.ts:131` · switchesByGroup turns n = 1 null medians and ranges into 0.0 %
- P5BNEON-2 · BLOCKING · alta · `visits.ts:163` · changeFromD0 plots Diagnosis pending pairs while its subtitle reports n without them
- P5BNEON-3 · BLOCKING · alta · `cards.ts:153` · Response to a condition Stats tab reintroduces a pooled All patients median across groups (P5a regression)
- P5BNEON-4 · BLOCKING · alta · `BehaviourTabs.tsx:55` · Inspector Stats table truncates group names and cuts off Range bounds
- P5BNEON-5 · BLOCKING · alta · `AppearanceTab.tsx:51` · Style tab on behaviour cards exposes Team/lipid controls that overwrite Max's B1..B5 colours and add 95 % ellipses
- P5BNEON-6 · BLOCKING · alta · `Toolbar.tsx:63` · Export menu, Export dialog, Figure page and Report export expose lipid/Team workflows and print 0 lipids
- P5BNEON-7 · BLOCKING · alta · `overview.ts:16` · Fit zooms to ~29 % at 390 px, freezing cards and shrinking text to ~3 px because boardCamera anchors at (0, 0)
- P5BNEON-8 · BLOCKING · alta · `BehaviourScreens.tsx:85` · Quality check offers no keyboard reach or sample table to identify flagged low samples or missing-minutes samples
- P5BNEON-9 · BLOCKING · media · `shell.ts:62` · Prepare and Quality check hide unexported draws (withheld / nothing) and their reasons while counting them in Draws
- P5BNEON-10 · BLOCKING · media · `cards.ts:65` · Measures by behaviour defaults to PX-01 and immediately errors in the mock; response and Day-lens defaults are uninformative
- P5BNEON-11 · BLOCKING · media · `BehaviourTabs.tsx:47` · Inspector Stats tab omits low-sample markings, Diagnosis pending counts, and unconfirmed-units notes (P5a carry-over gap)
- P5BNEON-12 · BLOCKING · media · `tips.ts:10` · App branding stays 'Lipidomic Explorer' and Companion tips give lipidomics/statistical-test instructions on behaviour screens
- P5BNEON-13 · BLOCKING · media · `sessionRecovery.ts:32` · Evicted behaviour dataset sessions cannot recover because reopenSession requires dataset.settings
- P5BNEON-14 · IMPLEMENTATION · media · `cards.ts:126` · Cells per sample CSV ignores the active condition filter, and donors CSV omits donor differences
- P5BNEON-15 · IMPLEMENTATION · media · `cards.ts:95` · mix-sample title omits what it shows, and card headers/CSV names stay generic catalog labels
- P5BNEON-16 · IMPLEMENTATION · media · `StartScreen.tsx:108` · Start screen does not distinguish behaviour datasets and blocks opening them on phone/read-only view
- P5BNEON-17 · IMPLEMENTATION · media · `App.tsx:396` · Copying cards to a tab or duplicating a tab on a behaviour board calls Team's getCatalog()
- P5BNEON-18 · IMPLEMENTATION · baja · `shell.ts:65` · Prepare group counts and Diagnosis pending can sum above Subjects without explanation
- P5BNEON-19 · IMPLEMENTATION · baja · `canvas.ts:816` · Automatic nexo-card-min-height resizing adds an extra Undo step and dirties clean boards
- P5BNEON-20 · IMPLEMENTATION · baja · `style.ts:132` · Dense B1 light-yellow dots drop to 55 % opacity on white in Measures by behaviour
- P5BNEON-21 · IMPLEMENTATION · baja · `icons-map.json:18` · Behaviour cards and groups are absent from icons-map.json

