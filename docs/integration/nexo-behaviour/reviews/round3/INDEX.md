# P0 round 3 reviews: index of findings

Full findings are in the JSON files beside this index. Only BLOCKING findings go to the final fix; IMPLEMENTATION findings go to the phase briefs.

## NEON (verdict: cambios, 15 findings)

- NEON3-1 · BLOCKING · alta · `behaviour-dataset.md:74` · bridge_publication_id format and Admin SQL uuid type contradict Atlas 1.7's 32-hex publication_id and break the fixture
- NEON3-2 · BLOCKING · alta · `admin-atlas-bridge.md:143` · Status-file schema and per-token loss model (NEON-14) contradict between Atlas 1.7 and Admin/Workbook/Fixture
- NEON3-3 · BLOCKING · alta · `admin-atlas-bridge.md:149` · behaviour_export.sqlite meta contradicts on smoothing type, column names, and missing_measures ordering (NEON-1)
- NEON3-4 · BLOCKING · media · `atlas-CONTRACT-1.7-behaviour.md:288` · background_status = 'withheld' is ignored by R5, Admin, and Workbook, turning non-B1..B5 background corruption into a silent drop (NEON-18)
- NEON3-5 · BLOCKING · alta · `atlas-CONTRACT-1.7-behaviour.md:108` · Atlas 1.7 omits the 'at least one letter' condition rule required by Workbook and Admin, breaking NEON-3
- NEON3-6 · BLOCKING · alta · `atlas-CONTRACT-1.7-behaviour.md:111` · Bridge condition privacy guards check whole-string equality only, allowing '+'-combined subject codes, subject+day codes, and tokens to cross (NEON-7)
- NEON3-7 · BLOCKING · media · `atlas-CONTRACT-1.7-behaviour.md:363` · Atlas cells allows a single NULL/non-finite UMAP coordinate while Workbook strictly requires both or neither (NEON-18)
- NEON3-8 · BLOCKING · alta · `behaviour-admin.md:144` · publish_behaviour_dataset gates eligibility-digest verification on atlas_registry_revision advancing, letting excluded or study-removed visits publish
- NEON3-9 · BLOCKING · alta · `behaviour-admin.md:159` · Deferred sign_behaviour_dataset omits the client-wide pseudonym collision re-check before releasing to clients
- NEON3-10 · IMPLEMENTATION · media · `check.mjs:68` · Workbook section 5/6 and check.mjs omit raw-control refusal (NEON-9), hyphenless tokens, 6-digit dates, and group words, and narrow MONTH_DATE (NEON-7)
- NEON3-11 · IMPLEMENTATION · media · `check.mjs:120` · Reference validator echoes untrusted core.xml tag names (NEON-6) and leaves XML metadata leak paths unchecked
- NEON3-12 · IMPLEMENTATION · media · `behaviour-dataset.md:354` · Level 3 day-median grouping/Diagnosis-pending exclusion and Level 1 single-cell measure summaries are undefined, and section 11 still states the reversed n = 2 rule
- NEON3-13 · IMPLEMENTATION · media · `atlas-CONTRACT-1.7-behaviour.md:531` · Atlas R2/R10 ('refuse the token') contradicts Admin bridge v1.7 ('build is blocked, nothing is published') on invalid group or issue mismatch
- NEON3-14 · IMPLEMENTATION · baja · `behaviour-dataset.md:78` · min_cells_default (<= 400) and conditions_filmed (<= 99) upper bounds contradict Atlas 1.7 DDL (NEON-19)
- NEON3-15 · IMPLEMENTATION · baja · `behaviour-admin.md:214` · admin.nexo_dataset, admin.nexo_datasets_for_caller, and admin.is_nexo_object omit the live-study check enforced by nexo_dataset_for_caller

## ASTRA (verdict: cambios, 27 findings)

- ASTRA3-1 · BLOCKING · alta · `behaviour-admin.md:141` · ASTRA-7. The signature can validate a different set of visits from the workbook
- ASTRA3-2 · BLOCKING · alta · `behaviour-admin.md:159` · ASTRA-3 and ASTRA-22. Deferred signing can release a workbook that now fails its privacy checks
- ASTRA3-3 · BLOCKING · alta · `behaviour-admin.md:164` · ASTRA-6 and ASTRA-7. Equal eligibility digests do not establish registry freshness at signature
- ASTRA3-4 · BLOCKING · alta · `behaviour-dataset.md:83` · ASTRA-10. A draw that loses every filmed condition disappears from the workbook
- ASTRA3-5 · BLOCKING · alta · `atlas-CONTRACT-1.7-behaviour.md:330` · ASTRA-14. A valid transition matrix can carry the wrong window settings
- ASTRA3-6 · BLOCKING · alta · `generate.mjs:301` · ASTRA-29. The fixture is deterministic, but its stated P3 inputs cannot produce its workbook
- ASTRA3-7 · BLOCKING · media · `behaviour-dataset.md:148` · Three legal Atlas values have no lossless workbook representation
- ASTRA3-8 · IMPLEMENTATION · alta · `behaviour-admin.md:155` · ASTRA-7. The signing lock does not serialize a concurrent exclusion
- ASTRA3-9 · IMPLEMENTATION · alta · `behaviour-admin.md:113` · The shared pseudonym allocator writes a protected table and needs inputs missing from the snapshot
- ASTRA3-10 · IMPLEMENTATION · alta · `atlas-CONTRACT-1.7-behaviour.md:112` · ASTRA-12 and ASTRA-22. The condition guards disagree and miss numeric identifiers inside composites
- ASTRA3-11 · IMPLEMENTATION · alta · `check.mjs:126` · ASTRA-23. Client-readable text outside worksheet cells escapes the package privacy check
- ASTRA3-12 · IMPLEMENTATION · alta · `behaviour-dataset.md:376` · P4 must retain the originating Admin version on sessions and checkpoints to enforce client access
- ASTRA3-13 · IMPLEMENTATION · alta · `check.mjs:168` · Every conforming bridge publication ID fails the executable workbook check
- ASTRA3-14 · IMPLEMENTATION · alta · `admin-atlas-bridge.md:169` · The Admin reader can discard a valid partial draw by treating any loss as a whole-token refusal
- ASTRA3-15 · IMPLEMENTATION · media · `admin-atlas-bridge.md:149` · The documented metadata reader does not match the SQLite export
- ASTRA3-16 · IMPLEMENTATION · media · `atlas-CONTRACT-1.7-behaviour.md:252` · ASTRA-19. The elapsed-time clock can include another client’s patient
- ASTRA3-17 · IMPLEMENTATION · media · `atlas-CONTRACT-1.7-behaviour.md:442` · ASTRA-9. A failure writing a behaviour-only status table can still stop legacy publication
- ASTRA3-18 · IMPLEMENTATION · media · `behaviour-admin.md:81` · ASTRA-8. Renumbering alone marks unchanged draws as values_changed
- ASTRA3-19 · IMPLEMENTATION · media · `behaviour-admin.md:125` · The study snapshot cannot distinguish an unknown token from a known off-study token
- ASTRA3-20 · IMPLEMENTATION · media · `check.mjs:335` · ASTRA-29. The fixture starts after the study join and skips the build’s freshness gate
- ASTRA3-21 · IMPLEMENTATION · media · `behaviour-admin.md:216` · ASTRA-24. Listing and opening disagree on archived studies and on unsigned release dates
- ASTRA3-22 · IMPLEMENTATION · media · `datasets.R:601` · Appending behaviour history can make the entire client dataset list unavailable
- ASTRA3-23 · IMPLEMENTATION · media · `behaviour-dataset.md:373` · ASTRA-25. P4 has no specified behaviour preview path
- ASTRA3-24 · IMPLEMENTATION · media · `behaviour-dataset.md:364` · P4 cell-measure summaries have no rule for partially or entirely missing values
- ASTRA3-25 · IMPLEMENTATION · media · `check.mjs:169` · ASTRA-28. The reference checker can throw before returning the prescribed validation error
- ASTRA3-26 · IMPLEMENTATION · media · `atlas-CONTRACT-1.7-behaviour.md:729` · The P2 cross-check can fail on mathematically correct counts
- ASTRA3-27 · IMPLEMENTATION · baja · `behaviour-admin.md:256` · The proposed regression test expects a dataset-kind column on two boolean functions

## SOL (verdict: cambios, 16 findings)

- SOL3-1 · BLOCKING · alta · `CONTRACT-1.7-behaviour.md:111` · SOL-1: The specified condition guard still exports subject codes and tokens
- SOL3-2 · BLOCKING · media · `CONTRACT-1.7-behaviour.md:233` · SOL-22: A filmed condition disappears before the filmed-condition count
- SOL3-3 · BLOCKING · alta · `CONTRACT-1.7-behaviour.md:221` · The fallback requires a setting that may have caused the failure
- SOL3-4 · BLOCKING · media · `CONTRACT-1.7-behaviour.md:208` · The closed loss schema cannot encode one required transition outcome
- SOL3-5 · IMPLEMENTATION · alta · `CONTRACT-1.7-behaviour.md:439` · SOL-3 and SOL-5: Export cleanup can escape the status-only fallback
- SOL3-6 · IMPLEMENTATION · alta · `CONTRACT-1.7-behaviour.md:512` · SOL-4: Rollback can leave or recreate files the older writer refuses
- SOL3-7 · IMPLEMENTATION · alta · `CONTRACT-1.7-behaviour.md:394` · SOL-18: The deploy trial can publish to the same destination under a different database lock
- SOL3-8 · IMPLEMENTATION · alta · `CONTRACT-1.7-behaviour.md:503` · The rollout section omits the registry-response compatibility gate
- SOL3-9 · IMPLEMENTATION · media · `CONTRACT-1.7-behaviour.md:480` · SOL-18: The power-loss guarantee exceeds the directory sync guarantee
- SOL3-10 · IMPLEMENTATION · media · `CONTRACT-1.7-behaviour.md:67` · The assay instructions can strip the tube suffix twice
- SOL3-11 · IMPLEMENTATION · media · `CONTRACT-1.7-behaviour.md:251` · SOL-7: The named clock helpers do not return clock-group identity
- SOL3-12 · IMPLEMENTATION · media · `CONTRACT-1.7-behaviour.md:729` · SOL-23: The cross-check can reject correct counts and intentionally missing matrices
- SOL3-13 · IMPLEMENTATION · baja · `CONTRACT-1.7-behaviour.md:637` · SOL-13: The normalization fixture cannot detect token-local normalization
- SOL3-14 · IMPLEMENTATION · baja · `CONTRACT-1.7-behaviour.md:137` · SOL-11 and SOL-27: The citation inventory retains stale references
- SOL3-15 · IMPLEMENTATION · media · `CONTRACT-1.7-behaviour.md:208` · The in-memory status DDL accepts rows outside the stated status schema
- SOL3-16 · IMPLEMENTATION · alta · `CONTRACT-1.7-behaviour.md:280` · The in-memory export DDL accepts arbitrary text in provenance and numeric fields
