# P3 review findings (Sol 6.2 and Astra), 2026-12-08

Reviewed: 1a1e8a98c and 0defbb186 on top of 553f8ea25. Coordinator decisions: G5 in P0-ANSWERS.md.

## SOL: cambios, 28 findings (14 BLOCKING)

- P3SOL-1 · BLOCKING · `behaviour-dataset-build.ts:293` · Duplicate conditions can reach release
- P3SOL-2 · BLOCKING · `behaviour-dataset-build.ts:306` · Cells can disagree with the Behaviours sheet
- P3SOL-3 · BLOCKING · `behaviour-dataset-build.ts:208` · G2's inclusive 1–10,000 range is rejected above 1,000
- P3SOL-4 · BLOCKING · `datasets.R:256` · Nexo never calls the four behaviour lookup RPCs
- P3SOL-5 · BLOCKING · `datasets.R:647` · A failed behaviour listing would also fail lipid listings
- P3SOL-6 · BLOCKING · `datasets.R:469` · Client checkpoint authorization only checks lipid datasets
- P3SOL-7 · IMPLEMENTATION · `StartScreen.tsx:107` · Nexo's staff list would label unsigned versions as released
- P3SOL-8 · BLOCKING · `behaviour-datasets.ts:193` · Behaviour omits linked sample terms when assigning pseudonyms
- P3SOL-9 · BLOCKING · `behaviour-datasets.ts:33` · The Admin sign action ignores configured signer eligibility
- P3SOL-10 · BLOCKING · `behaviour-datasets.ts:203` · Attestation lacks the required fresh full identifier scan
- P3SOL-11 · BLOCKING · `0066_behaviour_dataset.sql:363` · Publication and signing leave the client-wide collision check open to concurrent writes
- P3SOL-12 · BLOCKING · `0066_behaviour_dataset.sql:470` · Publishing can record a version whose Storage object is gone
- P3SOL-13 · BLOCKING · `behaviour-dataset-build.ts:269` · The bridge validator accepts missing or duplicate draw records
- P3SOL-14 · BLOCKING · `behaviour-dataset-build.ts:290` · A token-wide window-settings loss can leave an accepted matrix
- P3SOL-15 · BLOCKING · `behaviour-dataset-build.ts:295` · The builder coerces a malformed condition into a registered string
- P3SOL-16 · IMPLEMENTATION · `behaviour-dataset-build.ts:202` · The pair gate omits several bridge format checks
- P3SOL-17 · IMPLEMENTATION · `behaviour-dataset-build.ts:373` · Package and metadata are generated but never checked before Storage
- P3SOL-18 · IMPLEMENTATION · `0066_behaviour_dataset.sql:281` · Archived patients' visits are missing from the R7 notice
- P3SOL-19 · IMPLEMENTATION · `behaviour-datasets.ts:197` · Build notes never reach the lab
- P3SOL-20 · IMPLEMENTATION · `behaviour-atlas-groups.ts:21` · R8 reports an absent Atlas row as a diagnosis change
- P3SOL-21 · IMPLEMENTATION · `behaviour-datasets.ts:208` · Some build failures expose raw paths or unrecognised Atlas codes
- P3SOL-22 · IMPLEMENTATION · `study-dataset-panel.tsx:76` · Withdrawal is available through SQL only
- P3SOL-23 · IMPLEMENTATION · `0066_behaviour_dataset.sql:593` · Replay safety uses CREATE OR REPLACE for the new lookups
- P3SOL-24 · IMPLEMENTATION · `0066_behaviour_dataset.sql:572` · The Storage predicate adds an undocumented six-digit version limit
- P3SOL-25 · IMPLEMENTATION · `behaviour_dataset.test.js:200` · Several database tests pass without the behavior their titles claim
- P3SOL-26 · IMPLEMENTATION · `behaviour-dataset-build.test.ts:41` · The workbook tests leave important invariants unexercised
- P3SOL-27 · IMPLEMENTATION · `behaviour-dataset-panel.test.tsx:56` · The panel tests exercise seeded notices and demo transitions only
- P3SOL-28 · IMPLEMENTATION · `P0-ANSWERS.md:257` · G3 is absent from the reviewed decision record

## ASTRA: cambios, 24 findings (15 BLOCKING)

- P3ASTRA-1 · BLOCKING · `0066_behaviour_dataset.sql:700` · Applying P3 last drops other bridge keys and revives archived tubes
- P3ASTRA-2 · BLOCKING · `0066_behaviour_dataset.sql:686` · Staff can issue bearer links to unsigned or withdrawn workbooks
- P3ASTRA-3 · BLOCKING · `0066_behaviour_dataset.sql:537` · An eligible signer can release a version whose stored bytes were never verified at signing
- P3ASTRA-4 · BLOCKING · `behaviour-datasets.ts:203` · The full patient-identifier scan is missing at attestation and optional at signature
- P3ASTRA-5 · BLOCKING · `0066_behaviour_dataset.sql:363` · Signing can race a client-wide privacy change, study archive or signer revocation
- P3ASTRA-6 · BLOCKING · `datasets.R:256` · Nexo never calls the four new behaviour lookups
- P3ASTRA-7 · BLOCKING · `behaviour-datasets.ts:193` · The behaviour build can give one person a second permanent pseudonym
- P3ASTRA-8 · BLOCKING · `0066_behaviour_dataset.sql:755` · Installing the conditions projection changes the registry answer without advancing its revision
- P3ASTRA-9 · BLOCKING · `0066_behaviour_dataset.sql:766` · A nontransactional manual install temporarily exposes privileged definers
- P3ASTRA-10 · BLOCKING · `behaviour-dataset-build.ts:308` · The builder accepts workbooks that fail two mandatory scientific integrity checks
- P3ASTRA-11 · BLOCKING · `behaviour-dataset-build.ts:244` · Incomplete bridge tables and malformed registry revisions pass validation
- P3ASTRA-12 · BLOCKING · `behaviour-dataset-build.ts:208` · P3 still rejects valid G2 minimum-cell settings
- P3ASTRA-13 · BLOCKING · `atlas-behaviour.ts:44` · A stale, foreign or oversized SQLite file can exhaust the Admin process before rejection
- P3ASTRA-14 · BLOCKING · `behaviour-datasets.ts:33` · The Admin sign action rejects Operators explicitly authorized by the release policy
- P3ASTRA-15 · IMPLEMENTATION · `behaviour-dataset-build.ts:370` · A valid 1,000-sample Admin build also exceeds 1.5 GiB resident memory
- P3ASTRA-16 · IMPLEMENTATION · `atlas-behaviour.ts:96` · The distinct-file check compares path spellings instead of file identity
- P3ASTRA-17 · BLOCKING · `behaviour-dataset-build.ts:180` · Build errors return untrusted Atlas text and Storage paths to the staff panel
- P3ASTRA-18 · IMPLEMENTATION · `behaviour-atlas-groups.ts:21` · R8 reports group changes when Atlas supplied no current group
- P3ASTRA-19 · IMPLEMENTATION · `behaviour-datasets.ts:218` · The lab loses required build notices and incomplete R7 reasons
- P3ASTRA-20 · IMPLEMENTATION · `0066_behaviour_dataset.sql:190` · The general audit log duplicates the private draw mapping
- P3ASTRA-21 · IMPLEMENTATION · `actions.ts:51` · An eligible signer has no withdrawal action on the study page
- P3ASTRA-22 · IMPLEMENTATION · `page.tsx:34` · A behaviour query failure takes down the existing lipid study page
- P3ASTRA-23 · IMPLEMENTATION · `behaviour_dataset.test.js:511` · The G1 comparisons are real, but their trigger and result guarantees are narrower than claimed
- P3ASTRA-24 · IMPLEMENTATION · `0066_behaviour_dataset.sql:32` · The production rollout gate and selective rollback are unverified

