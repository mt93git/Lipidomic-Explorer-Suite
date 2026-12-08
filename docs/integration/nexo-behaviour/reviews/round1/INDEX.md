# P0 round 1 reviews: index of findings

Full findings (file, line, class, severity, evidence) are in the JSON files beside this index. Every finding gets a disposition in round 2.

## NEON (verdict: cambios, 19 findings)

- NEON-1 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:173` · Bridge does not export transition window size or smoothing flag required by P0-ANSWERS.md for workbook Provenance
- NEON-2 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:219` · Bridge F3 omits 25 transition rows while keeping the sample, contradicting workbook's strict 25-row Transitions invariant
- NEON-3 · BLOCKING · alta · `behaviour-dataset.md:77` · condition character set and max length directly contradict between Bridge and Workbook
- NEON-4 · BLOCKING · alta · `behaviour-dataset.md:144` · Workbook contract and check.mjs do not enforce UNIQUE (patient, day) for non-empty days
- NEON-5 · BLOCKING · alta · `behaviour-dataset.md:146` · Statistical selection rules are undefined for empty-day draws and multi-visit paired condition responses
- NEON-6 · BLOCKING · alta · `check.mjs:125` · Validation errors echo raw offending cell values before the privacy scan, risking PII/token leakage in 422 responses
- NEON-7 · BLOCKING · alta · `check.mjs:46` · Privacy scan LEAKS misses MRNs, underscore-delimited dates, slash/dot dates, and lowercase/4-digit sample codes; bridge guard misses tokens, filenames, and subject/sample codes
- NEON-8 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:117` · Bridge contract still exports and tests cells = 0 rows, contradicting P0-ANSWERS.md
- NEON-9 · BLOCKING · media · `atlas-CONTRACT-1.6-behaviour.md:61` · Mapping of Admin's 'Vehicle' condition to 'Control' is unspecified and ambiguous in Bridge contract
- NEON-10 · BLOCKING · media · `behaviour-dataset.md:241` · Workbook 200 MB size limit exceeds Nexo API's hard 90 MiB download limit
- NEON-11 · BLOCKING · media · `atlas-CONTRACT-1.6-behaviour.md:108` · Group label extensibility contradicts between Bridge R10 (open letters+spaces) and Workbook/P0-ANSWERS (closed 7-label list)
- NEON-12 · BLOCKING · media · `behaviour-dataset.md:57` · atlas_version type and meaning mismatch between Bridge (integer id, labels forbidden) and Workbook (text string)
- NEON-13 · BLOCKING · media · `behaviour-dataset.md:61` · built_at forbids fractional seconds whereas Bridge meta.written_at uses general ISO 8601 UTC
- NEON-14 · BLOCKING · media · `atlas-CONTRACT-1.6-behaviour.md:179` · Workbook silently drops bridge fields missing_measures, movies, rows_omitted, and groups_mixed; unkeyed global counters hide per-study data loss
- NEON-15 · IMPLEMENTATION · media · `atlas-CONTRACT-1.6-behaviour.md:217` · Mapping row_sum = 0 transition rows to probability 0 biases Level 2 medians and produces non-unit rows
- NEON-16 · IMPLEMENTATION · media · `behaviour-dataset.md:195` · Running identifierHits unmodified on behaviour sheets false-positive blocks clients with valid bridge codes S-001, B-1..B-5, or DR-001
- NEON-17 · IMPLEMENTATION · media · `behaviour-dataset.md:232` · Deterministic Samples ordering is circular for multiple empty-day draws per patient, and generate.mjs uses localeCompare
- NEON-18 · IMPLEMENTATION · media · `atlas-CONTRACT-1.6-behaviour.md:196` · Cell subsample ordering, 0-based vs 1-based seq, and atlas_background edge cases are misaligned or unspecified
- NEON-19 · IMPLEMENTATION · baja · `atlas-CONTRACT-1.6-behaviour.md:145` · Bridge DDL lacks CHECK (>= 1) on min_cells and cells_cap required by the Workbook

## ASTRA (verdict: cambios, 29 findings)

- ASTRA-1 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:295` · A token identifies a visit, but does not establish membership in the selected study
- ASTRA-2 · BLOCKING · alta · `behaviour-dataset.md:63` · The existing release functions cannot enforce the behaviour signature
- ASTRA-3 · BLOCKING · alta · `0058_client_pseudonym.sql:454` · A workbook privacy attestation does not identify which publisher may consume it
- ASTRA-4 · BLOCKING · alta · `behaviour-dataset.md:256` · Behaviour publication changes lipid version history under the current study keys
- ASTRA-5 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:265` · A rolled-back sequence and a repeated timestamp can authenticate a mixed pair
- ASTRA-6 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:302` · Freshly written files can contain credits from an obsolete Admin registry
- ASTRA-7 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:310` · Visit eligibility can change between workbook build and signature
- ASTRA-8 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:314` · The released version cannot identify which visit’s diagnosis changed
- ASTRA-9 · BLOCKING · media · `atlas-CONTRACT-1.6-behaviour.md:278` · The partial-write rules require incompatible status files
- ASTRA-10 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:113` · A partial draw can look like a legitimate single-condition draw
- ASTRA-11 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:45` · Run eligibility can pool different assays or different Atlas samples
- ASTRA-12 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:349` · Legal non-control conditions have no lossless workbook mapping
- ASTRA-13 · BLOCKING · media · `atlas-CONTRACT-1.6-behaviour.md:97` · The bridge counts recording positions while the workbook reports physical wells
- ASTRA-14 · BLOCKING · alta · `atlas-CONTRACT-1.6-behaviour.md:173` · P3 has no source for the transition settings it must publish
- ASTRA-15 · BLOCKING · alta · `behaviour-dataset.md:232` · Draw numbering is circular for two undated visits
- ASTRA-16 · BLOCKING · media · `behaviour-dataset.md:135` · The two cell-order rules can select different tracks at the cap
- ASTRA-17 · BLOCKING · alta · `behaviour-dataset.md:265` · The first-day rule has no result for some healthy donors
- ASTRA-18 · IMPLEMENTATION · media · `behaviour-dataset.md:267` · P4 can return different numerical results from the same valid workbook
- ASTRA-19 · IMPLEMENTATION · media · `atlas-CONTRACT-1.6-behaviour.md:129` · The minimum elapsed time can come from a later recording day
- ASTRA-20 · IMPLEMENTATION · media · `behaviour-dataset.md:57` · Bridge provenance needs canonical encodings and checked bounds
- ASTRA-21 · BLOCKING · alta · `behaviour-dataset.md:241` · Admin may publish a valid workbook larger than Nexo can download
- ASTRA-22 · BLOCKING · alta · `behaviour-dataset.md:195` · Free-text conditions can carry identifiers through the stated privacy checks
- ASTRA-23 · IMPLEMENTATION · alta · `check.mjs:203` · The validator ignores workbook metadata that can contain codes, dates, filenames or tokens
- ASTRA-24 · BLOCKING · media · `0058_client_pseudonym.sql:511` · An eligible client has no documented route to discover or prepare the signed study dataset
- ASTRA-25 · IMPLEMENTATION · alta · `CONTEXT.md:115` · Nexo already uses session kind for collaboration authorization
- ASTRA-26 · IMPLEMENTATION · alta · `generate.mjs:194` · Freezing the process-wide clock is unsafe for concurrent Admin builds
- ASTRA-27 · IMPLEMENTATION · media · `atlas-CONTRACT-1.6-behaviour.md:432` · The P2 privacy acceptance test rejects required legacy metadata
- ASTRA-28 · IMPLEMENTATION · baja · `behaviour-dataset.md:215` · Format dispatch and error precedence are unspecified
- ASTRA-29 · IMPLEMENTATION · media · `check.mjs:231` · The fixture reproduces byte-for-byte, but the test starts after the disputed joins and ordering

## SOL (verdict: cambios, 29 findings)

- SOL-1 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:349` · The condition guard allows identifiers, dates and filenames
- SOL-2 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:265` · The proposed pair key can accept files from different publications
- SOL-3 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:257` · The export I/O fallback is undefined and contradicts the status schema
- SOL-4 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:243` · The second file can make legacy Admin status go stale during rollout or rollback
- SOL-5 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:259` · Export-target failures can suppress publication of the legacy status
- SOL-6 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:68` · A credited token does not establish an Atlas sample or subject boundary
- SOL-7 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:122` · A minimum across independent acquisition clocks can select the wrong recording
- SOL-8 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:212` · The reader can accept a pair whose required transition matrix is missing
- SOL-9 · BLOCKING · alta · `CONTRACT-1.6-behaviour.md:323` · Group validation admits arbitrary words and silently expands the bridge vocabulary
- SOL-10 · BLOCKING · media · `CONTRACT-1.6-behaviour.md:330` · The exported grain cannot reproduce Compare's first-sample ordering in a tie
- SOL-11 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:73` · The diagnosis citation overstates the provenance of stored run labels
- SOL-12 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:331` · Compare's disease view applies a separate filter before choosing a condition's draw
- SOL-13 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:60` · Control normalization needs the full Atlas condition set
- SOL-14 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:219` · The transition helper does not validate a singleton window
- SOL-15 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:490` · The patient map supplies the background selection, but its return value lacks behaviour
- SOL-16 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:466` · The cross-check has no safe boundary for exceptions
- SOL-17 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:344` · The privacy sweep would flag the legacy registry read timestamp
- SOL-18 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:253` · The contract conflates publication locking with the registry sync lock
- SOL-19 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:113` · The unique constraint permits different issues on different conditions of the same token
- SOL-20 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:369` · The bridge and workbook accept different condition names
- SOL-21 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:298` · The freshness rule needs the Admin's timestamp validation
- SOL-22 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:58` · The legacy row does not report every category excluded from behaviour
- SOL-23 · IMPLEMENTATION · media · `CONTRACT-1.6-behaviour.md:454` · The cross-check does not verify every exported field and can skip real mismatches
- SOL-24 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:434` · The zero-token golden test contradicts the required metadata row
- SOL-25 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:360` · The cited single-reader policy is not the existing workbook topology
- SOL-26 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:349` · The MRN citation omits the predicate and its date exception
- SOL-27 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:236` · Several campaign context citations are stale
- SOL-28 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:517` · The citation inventory repeats obsolete corrections and overstates three code references
- SOL-29 · IMPLEMENTATION · baja · `CONTRACT-1.6-behaviour.md:163` · The cell column count and two source pointers need correction
