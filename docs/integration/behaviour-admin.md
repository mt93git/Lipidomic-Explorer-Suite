# Behaviour datasets in the Admin: the contract for phase P3 (campaign "Nexo for behaviour datasets", P0 round 2)

What the Admin adds in phase P3 to build, sign and publish a **behaviour dataset** of a study, and how Nexo finds it.
It implements P0-ANSWERS decisions 1 to 7 and 20 (`docs/integration/nexo-behaviour/P0-ANSWERS.md`, "decision N"
below). The file itself is `docs/integration/behaviour-dataset.md` ("the workbook contract"); the bridge as the Admin
reads it is `docs/integration/admin-atlas-bridge.md`, section "v1.7 behaviour". The disposition of every round 1 finding
is the table at the end (section 11). Nothing here is built in P0; P3 writes one new migration (the next free number
after `0065_visit_conditions.sql`; existing migrations are never edited) with its PGlite tests, and the app code.

Citations are LES paths re-read on this branch (`768a7fb3`).

## 1. What stays byte-identical, and what changes

**Lipidomics does not change by a byte** (decision 1 and CONTEXT.md "Rules"). Not recreated, not altered, not given a
column, row or trigger:
- Tables `admin.dataset` (`db/admin/migrations/0001_tables.sql:279-298`), `admin.signature` (`0001_tables.sql:300-313`),
  `admin.release_policy` (`0005_wave2.sql:32-42`), `admin.study_dataset` (`0048_study_dataset.sql:25-47`),
  `admin.checked_workbook` (`0058_client_pseudonym.sql:219-235`), `admin.dataset_privacy` (`0058:277-285`),
  `admin.study`, `admin.patient`, `admin.visit` (`0043_followup_study.sql:25-79`), `admin.client_pseudonym` (0058),
  `admin.atlas_registry_revision` (`0051_atlas_bridge.sql:80-89`), `admin.visit_atlas_exclusion`
  (`0055_tube_exclusion_lipidomics.sql:69-89`), `admin.visit_condition` (`0065_visit_conditions.sql:15-30`).
- Functions: `admin.publish_study_dataset` (0058's form, `0058:408-465`), `admin.withdraw_study_dataset`
  (`0048:141-153`), `admin.study_current_sources` (`0048:83-87`), `admin.study_dataset_path` (`0048:78-80`),
  `admin.freeze_study_dataset` (`0048:50-64`), `admin.is_open_study_dataset` (`0048:158-162`),
  `admin.is_study_files_path` and `admin.is_referenced_study_file` (`0048:230-239`), `admin.record_checked_workbook`
  (0059's form, `0059_client_publication_checks.sql:355-412`), `admin.is_pseudonymised_version` (`0058:306-311`),
  `admin.sign_dataset` (0059's form, `0059:64-93`), the release functions, `admin.is_release_signer` and
  `admin.required_signatures` (`0005:55-65`), `admin.assign_client_pseudonyms` (0058, 0059), `admin.atlas_expectations`
  (`0064_legacy_donor_atlas_label.sql:184-203`) and `admin.bump_atlas_registry_revision` (`0052_atlas_revision_where.sql:12-17`).
- App code: the lipid study build and lookups (`frontends/admin/src/lib/study-dataset-build.ts`,
  `frontends/admin/src/lib/data/study-datasets.ts`, including the lookup by study and version at `:301-306`), the study
  panel (`frontends/admin/src/components/study-dataset-panel.tsx`) and the status reader
  (`frontends/admin/src/lib/data/atlas-status.ts`, `frontends/admin/src/lib/atlas-status.ts`).

**New** (section 2 to 7): tables `admin.behaviour_dataset`, `admin.behaviour_draw`, `admin.behaviour_change`,
`admin.behaviour_signature`, `admin.checked_behaviour_workbook`; functions `admin.behaviour_dataset_path`,
`admin.behaviour_build_snapshot`, `admin.behaviour_eligibility_digest`, `admin.record_checked_behaviour_workbook`,
`admin.publish_behaviour_dataset`, `admin.sign_behaviour_dataset`, `admin.withdraw_behaviour_dataset`,
`admin.is_behaviour_files_path`, `admin.is_referenced_behaviour_file`; storage policies for the behaviour folder.

**Changed** (section 6): only the Nexo lookups, each gaining a behaviour branch while its lipid branches keep their
text, rows and order: `admin.nexo_dataset` (`0057_nexo_dataset_client.sql:13-31`), `admin.nexo_dataset_for_caller`
(`0058:471-508`), `admin.nexo_datasets_for_caller` (`0058:511-525`), `admin.nexo_dataset_reopen`
(`0060_nexo_staff_reopen.sql:22-51`), `admin.is_nexo_object` (`0048:182-187`) and `admin.is_nexo_reopen_object`
(`0060:54-64`).

## 2. Storage: an own table, versions counted within behaviour (decision 1)

`admin.behaviour_dataset`, one row per version of one study's behaviour dataset:

| Column | Type | Rule |
|---|---|---|
| `id` | uuid PK | |
| `created_at`, `archived_at`, `archived_reason` | | As every Admin table; archived = withdrawn. |
| `client_id`, `study_id` | uuid | FK (`study_id`, `client_id`) → `admin.study (id, client_id)` (`0043:35`). |
| `version` | int > 0 | `UNIQUE (study_id, version)` **within this table**: the next version is `max(version) + 1` over the study's behaviour rows only. Lipid versions (`0048:41`, `0058:417`) are never read or consumed. |
| `storage_path` | text UNIQUE | `admin.behaviour_dataset_path(client, study code, sha256, version)` = `<client_id>/<STDnnn>/behaviour-datasets/<sha256>/behaviour-dataset-v<N>.xlsx`: its own folder, so the lipid path rule (`0048:230-235`) and lookup (`study-datasets.ts:301-306`) never see it. |
| `sha256` | text | `^[0-9a-f]{64}$`; the workbook's digest. |
| `size_bytes` | int | `< 83886080` (80 MiB, workbook contract section 9). |
| `sample_count`, `draw_count` | int >= 1 | From the workbook. |
| `bridge_publication_id` | uuid | The pair the build read (decision 8). |
| `bridge_written_at` | timestamptz | |
| `atlas_version` | int >= 1 | |
| `bridge_registry_revision` | bigint | `meta.registry_revision` of the status file read (section 5). |
| `admin_registry_revision` | bigint | `admin.atlas_registry_revision.revision` in the build's snapshot (section 5). |
| `eligibility_digest` | text | sha256 of the version's visits' eligibility (section 4). Lab-only. |
| `built_by`, `built_at` | | The lab writer for whom the server built and attested it. |
| `status` | text | `built` (staff may open), `released` (signed: client members may open), `withdrawn`. |
| `released_at`, `released_by` | | Set only by `admin.sign_behaviour_dataset`, together with `status = 'released'`. |

Triggers as `admin.study_dataset` has them (`0048:49-73`): a freeze trigger that allows only `built → released` (with
`released_at`, `released_by`), `built → withdrawn` and `released → withdrawn` (with `archived_at`, `archived_reason`);
`refuse_delete`, `refuse_truncate`, `zz_audit`. RLS: lab staff of the client read it (as `0048:70-71`); client members
read nothing (Nexo answers them through the definer functions of section 6). No direct writes.

Every behaviour version is built with pseudonyms (the workbook has no other patient column), so it needs no
`admin.dataset_privacy` row and `admin.is_pseudonymised_version` is not used for it; its client gate is the signature.

`admin.behaviour_draw` (lab-only; decision 7, ASTRA-8): one row per draw of a version: `behaviour_dataset_id`,
`draw_id` (`DR001` ...), `visit_id`, `tube_issue`, `patient_id`, `day`, `draw_order`, `group`, `group_status`,
`conditions` (text[]), `values_sha256` (sha256 of the draw's Samples, Behaviours and Transitions rows, canonical JSON).
Never in the workbook; frozen and insert-only like `admin.checked_workbook` (`0058:237-245`).

`admin.behaviour_change` (lab-only): per version, `change` in (`added`, `removed`, `group_changed`, `values_changed`),
`draw_id` (this version's) and `previous_draw_id` (the previous version's). Section 7.

Storage policies for `admin-files` mirror `0048:241-245` for the behaviour folder: lab writers upload
`<client>/<STDnnn>/behaviour-datasets/<sha256>/behaviour-dataset-v<N>.xlsx` of a live study of that client
(`admin.is_behaviour_files_path`) and remove such an object while no behaviour version records it
(`admin.is_referenced_behaviour_file`).

## 3. The build (P3, server side, in the Admin)

**Inputs, read once:** the Admin snapshot of the study (one call to `admin.behaviour_build_snapshot(p_study_id)`,
`LANGUAGE sql`, one statement, `SECURITY DEFINER`, lab writers only: it returns the included visits of the rule below
with `visit_id`, `patient_id`, `day`, `received_on`, `tube_token`, `tube_issue`, the eligibility fields of section 4 and
the current `admin.atlas_registry_revision.revision`, a table nobody else can read, `0051:86`) and the bridge pair (the
status file and the export, read-only, once; `admin-atlas-bridge.md` v1.7).

**Study inclusion (decision 5).** The Admin's own study relations, as the study overview reads them
(`frontends/admin/src/lib/data/studies.ts:286-315`):
- the study's orders: `order.study_id = S` (`studies.ts:286`);
- a visit belongs to S when it is live (`visit.archived_at IS NULL`) and either `visit.order_id` is one of those orders
  (`studies.ts:292`), or a live sample of one of those orders points at it (`sample.order_id` in the orders,
  `sample.archived_at IS NULL`, `sample.visit_id = visit.id`; `studies.ts:291`, `:298-302`);
- its patient is live (`studies.ts:304-305`) and of the study's client (`visit (patient_id, client_id)` FK, `0043:77`).
- A tube received without an order and not split yet is tied to no study (`frontends/admin/src/lib/study-view.ts:130-132`):
  the overview shows it beside the matrix (`withUnsplitTubes`, `study-view.ts:133-140`), the behaviour build **never**
  includes it.
- One row per **distinct** eligible visit and bridge condition: a visit reached through several derived samples or
  orders of S counts once (a set of visit ids, never a join that multiplies rows).
- The patient is `visit.patient_id` and the workbook's `patient` is that patient's `admin.client_pseudonym` for the
  study's client (assigned by `admin.assign_client_pseudonyms` when missing, as the lipid build does,
  `0058:19-30`); the day is `visit.day` (decision 5).

**Eligibility** of an included visit: it has a token; its Atlas request stands (`behaviour_atlas` in `requested_for`)
and neither its patient nor its client is archived (the `expected` state of `0064:191-194`); its current
`admin.visit_atlas_exclusion` mark (the highest `seq`, `0055:73-76`) is not `excluded`. A withdrawn or excluded visit is
left out of a new version and listed for the lab with its reason (Atlas draft R7).

**Pairing with the bridge.** A bridge row or per-token fact is used only when its `token` equals the visit's
`tube_token` and its `issue` equals `tube_issue`, ignoring case, as the status reader matches them
(`frontends/admin/src/lib/data/atlas-status.ts:35`, `:49`). A visit with no row is listed "no behaviour yet"; a token the
bridge withheld as a whole is counted in `draws_withheld` and listed with its reason code (decision 20); a row of a
token the Admin does not know is ignored and counted (Atlas draft R6).

**Draw order, ids, rows:** workbook contract section 8 (`draw_order` by day, reception date, token; numeric patient
order; `Control` first). **Blockers:** workbook contract section 6 (conditions, pseudonym collisions, package and
metadata, every invariant, size under 80 MiB), plus: the bridge pair or the registry check of section 5 fails; any
included visit's draw would break "one draw per patient and numbered day". The build never stores or publishes while
a blocker stands, and its messages name sheets, rows and visits for the lab, never condition texts.

**Attestation.** After it uploads the workbook and reads it back with the same sha256 (as the lipid build does,
`0058:34-36`), the server records `admin.record_checked_behaviour_workbook(p_user, p_study_id, p_version, p_sha256,
p_pseudonyms)` (service role only) in **its own table** `admin.checked_behaviour_workbook`. It re-runs, in SQL, the
pseudonym collision check of `0059:378-404` (through `admin.pseudonym_number_in`, unchanged). A behaviour attestation is
therefore never a row of `admin.checked_workbook`, which `admin.publish_study_dataset` consults (`0058:454-458`), and a
lipid attestation never satisfies the behaviour publisher (ASTRA-3).

**Publish (built, not yet visible to clients).** `admin.publish_behaviour_dataset(p_study_id, p_expected_version,
p_storage_path, p_sha256, p_size_bytes, p_sample_count, p_draws jsonb, p_bridge jsonb, p_admin_registry_revision,
p_eligibility_digest)`, lab writers (`admin.require_lab_writer`), locks the study row (as `0058:414`), refuses: an
archived study; a version other than the next behaviour version (PT409, as `0058:418-420`); a path other than
`admin.behaviour_dataset_path`; no `checked_behaviour_workbook` row for this study, version, sha256 and caller; a
`p_admin_registry_revision` older than the current revision when the visits' eligibility digest no longer matches
(section 4). It inserts the version as `built`, its `behaviour_draw` rows and its change list (section 7).

## 4. The one lab signature (decisions 2 and 3)

`admin.sign_behaviour_dataset(p_behaviour_dataset_id uuid, p_sha256 text, p_note text)`, `SECURITY DEFINER`,
EXECUTE to `authenticated`:
1. The caller is an eligible release signer under the current policy, `admin.is_release_signer(auth.uid())`
   (`0005_wave2.sql:60-65`): the same people who sign lipid datasets. The lipid minimum (`required_signatures`, `>= 2`,
   `0005:38`, `:55-57`) is not read and not changed: a behaviour version needs exactly one signature.
2. It locks the version (`FOR UPDATE`); the version is `built` and its study is live.
3. `p_sha256` equals the row's `sha256`: the signer signs the bytes the server re-read from Storage and showed (the
   server compares the stored object's digest before it calls, as `frontends/admin/src/lib/data/study-datasets.ts:305-306`
   does for lipid downloads).
4. **Re-check (decision 3).** It recomputes `admin.behaviour_eligibility_digest(version)` over the version's
   `behaviour_draw` visits, from the current rows: each visit still included in the study (section 3), still eligible,
   same `tube_token`, `tube_issue`, `patient_id`, `day` and `received_on`, same patient code and client pseudonym. These
   are every Admin input of the registry answer for those visits (`admin.atlas_expectations`, `0064:184-203`: token,
   issue, label from code and day, reception date, state from the request and the archive flags) plus inclusion,
   exclusion and pseudonym. If the digest differs from the one stored at build, the registry is newer than the build's
   for this version: the signature is refused ("the study changed since this version was built; build it again"). A
   visit that became eligible after the build does not block: it is in the next version.
5. In the same transaction: insert one `admin.behaviour_signature` row (`behaviour_dataset_id`, `user_id`, `sha256`,
   `version`, `note`, `signed_at`; insert-only, a FK to `admin.behaviour_dataset`, never to `admin.dataset`), and set the
   version `released`, `released_at = now()`, `released_by = auth.uid()`. Client visibility is `status = 'released'`
   (section 6), so the signature and the visibility take effect atomically; there is no signed-but-hidden or
   visible-but-unsigned state.

Builder and signer are recorded apart (`built_by`, `released_by`). Whether they must be different people is open
(question 3). `admin.withdraw_behaviour_dataset(id, reason)`: an eligible release signer, a reason, `built` or
`released` → `withdrawn`, as `admin.withdraw_study_dataset` (`0048:141-153`). Lab staff may open `built` versions in
Nexo (decision 2); client members only `released` ones.

## 5. Registry freshness and the bridge pair (decision 6)

The build reads the bridge only when, at the moment of its snapshot:
1. The status file is readable, its `written_at` is a valid zoned instant, not in the future and at most 2 hours old
   (the existing predicate, `frontends/admin/src/lib/atlas-status.ts:43-51`), and in the canonical form
   `YYYY-MM-DDTHH:MM:SS.sssZ` (decision 8); `behaviour_meta.failure` is null.
2. The export file exists, and its `publication_id`, `written_at` and `atlas_version` equal the status file's
   (`admin-atlas-bridge.md` v1.7). `written_at` decides freshness only; `publication_id` decides the pair.
3. **Registry comparison, exact:** `bridge_registry_revision >= admin_registry_revision`, as integers, where
   `bridge_registry_revision` is the status file's `meta.registry_revision` (`admin-atlas-bridge.md:76`) and
   `admin_registry_revision` is `admin.atlas_registry_revision.revision` read in the same snapshot as the visits
   (`admin.behaviour_build_snapshot`). Why this is enough: the revision rises in the same transaction as every insert,
   update or delete of a visit and every change of a patient's code, client or archived state or of a client's archived
   state, and the row lock makes revisions follow commit order (`admin-atlas-bridge.md:65-68`; `0051:526-545`,
   `0052:12-17`); the Atlas reads the revision with the rows in one snapshot (`0064:184-203`, one statement). So a bridge
   revision at least the build's means the Atlas computed its credits from a registry that contains every change
   committed before the build's snapshot, for the included visits among them. The comparison is global, hence
   conservative: a change to any visit holds the build until the Atlas's next read (every 10 minutes); the message is
   "The Atlas has not read the latest registry yet; try again in a few minutes".
4. The status file's `registry_read_at` is not checked here: the existing notice keeps using it
   (`frontends/admin/src/lib/atlas-status.ts:70-77`).

The build stores both revisions and the eligibility digest on the version; the signature re-checks the digest
(section 4). The reader of the pair is new server-only code (for example `frontends/admin/src/lib/data/atlas-behaviour.ts`);
`frontends/admin/src/lib/data/atlas-status.ts` is not changed.

## 6. Nexo: lookups and the client listing (decision 4)

P1 gives the four Nexo functions a last column for the dataset kind. This contract names it **`dataset_kind`** (the
API and app call it `datasetKind`, decision 31; workbook contract section 12). Since behaviour has its own table, the
lipid branches return the constant `'lipidomics'`; they need no `kind` column on `admin.dataset` or
`admin.study_dataset` (question 1). P1 recreates the functions (a new result type needs DROP + CREATE, as
`0057:8-10` did) with the same grants; P3 then adds the behaviour branches with `CREATE OR REPLACE` (same signature).

| Function | Lipid branches | Behaviour branch (P3) |
|---|---|---|
| `admin.nexo_dataset(uuid)` (`0057:13-31`; EXECUTE `nexo_reader`) | Unchanged rows; `'lipidomics'` last. | A version with `status IN ('built','released')`: id, study code as `order_code`, version, path, sha256, client, `'behaviour'`. Who may see it is decided by the caller functions. |
| `admin.nexo_dataset_for_caller(uuid)` (`0058:471-508`; EXECUTE `authenticated`, `0024:80-81`) | Unchanged rows; `'lipidomics'` last. | Staff (`admin.is_lab_staff`): `built` or `released`. Client member: `released` only, with `c.nexo_access` and `admin.is_client_member` as the study branch (`0058:498-507`). Study live. `members_prepare` = `c.nexo_access AND c.members_prepare` (`0024:13-14`). |
| `admin.nexo_datasets_for_caller()` (`0058:511-525`; EXECUTE `authenticated`) | Unchanged rows, still first and in today's order (`o.code, d.version`). | Appended after them, by study code and version: staff see `built` and `released` versions; a client member sees `released` versions of its clients with `nexo_access` on, each carrying the effective `members_prepare`. `released_at` is null for `built`. |
| `admin.nexo_dataset_reopen(uuid, uuid)` (`0060:22-51`; EXECUTE `nexo_reader`) | Unchanged; the audit event keeps `kind` = `order` or `study`. | Any version ever built (`built`, `released`, `withdrawn`), staff actor only; audit `kind` = `behaviour`; `'behaviour'` last. |
| `admin.is_nexo_object(text)` (`0048:182-187`) | Unchanged. | `OR` a behaviour path with `status IN ('built','released')`. |
| `admin.is_nexo_reopen_object(text)` (`0060:54-64`) | Unchanged. | Behaviour paths join the union. |

Why the listing matters: today a client's list has order datasets only (`0058:515-525`), and Nexo derives a client's
`membersPrepare` for an open dataset by finding its id in that list (`frontends/nexo/src/main.tsx:233-234`), so a study
dataset reached by link would never let the client prepare (ASTRA-24). With the behaviour rows in the list, a signed
behaviour version appears in the client's Nexo list and carries the client's effective `members_prepare`, exactly as an
order dataset does (decision 4). Lipid study datasets are not added to the list by this change.

Callers today, which ignore an extra column: the Nexo API (`frontends/nexo-api/datasets.R:352`, `:436`, `:597`) and the
collaboration sidecar (`frontends/nexo-collab/src/auth.mjs:130`). Until P4, the API answers 422 `kind_not_supported` for
`dataset_kind = 'behaviour'` (CONTEXT.md "Dataset kind").

## 7. What changed between versions (decision 7)

At publish, the function compares the new version's `behaviour_draw` rows with those of the study's previous
behaviour version (the highest lower version number, whatever its status), keyed by `visit_id`, and writes
`admin.behaviour_change` rows: `added` (a visit only in the new version), `removed` (only in the previous one, with its
`previous_draw_id`), `group_changed` (same visit, another `group` or `group_status`), `values_changed` (same visit, same
group, another `values_sha256`, for example after a retrained atlas). The study panel shows them by opaque draw id
("DR007 added; DR003 group changed"), never with a date, a token or a code; the visit behind a draw id is shown only on
the lab's own visit pages. The same mapping lets the panel say, for a released version, "The Atlas group changed for N
draws since this version" when the current status file disagrees with `behaviour_draw.group` (Atlas draft R8).

## 8. Size

The build blocks a workbook of 80 MiB or more (workbook contract section 9); `size_bytes < 83886080` is also a CHECK on
the row, so nothing larger than Nexo's 90 MiB download cap (`frontends/nexo-api/datasets.R:259`, `:333`) is ever
published (decision 26).

## 9. Tests P3 writes first (PGlite and vitest, synthetic only)

PGlite: versions count per study within behaviour, a lipid publish after a behaviour one still gets the next lipid
version and vice versa; `publish_study_dataset` refuses a behaviour attestation and `publish_behaviour_dataset` a lipid
one; the freeze trigger; the signature: non-signer refused, wrong sha256 refused, a visit withdrawn, excluded, re-dated,
moved to another order or another pseudonym after the build refuses it, a new eligible visit does not; signing sets
`released` in the same transaction (a failure after the insert leaves neither); a client member gets no row for a
`built` version and gets the `released` one with the effective `members_prepare`, lab staff get both; every lipid row
of the six Nexo functions is byte-for-byte what 0058/0060 answer today (golden results), plus `'lipidomics'`; the change
list for added, removed, group-changed and values-changed draws. Vitest: the build from
`tests/fixtures/behaviour-dataset-v1/bridge-input.json` gives the fixture's sha256; inclusion leaves out the unsplit
tube, the other study's visit, the withdrawn and the excluded visit, the older issuance and the unknown token; the
registry comparison at equal, older and newer revisions; the blockers and their messages carry no condition text.

## 10. Open questions (not decided here)

1. Whether P1 still adds a `kind` column to `admin.dataset` and `admin.study_dataset` (CONTEXT.md "Dataset kind"), now
   that the lipid branches can return the constant `'lipidomics'`; and the SQL column name `dataset_kind`.
2. Study inclusion follows `studies.ts:286`, which does not filter archived orders; should a behaviour build also leave
   out visits reached only through an archived order?
3. May the lab writer who built a version also sign it (decision 2 asks for one signature; it does not say by whom)?
4. The registry comparison is global (section 5): a busy reception day can hold a build for up to one Atlas read
   (10 minutes). A per-visit revision would avoid it but changes the bridge's trigger function; not proposed.
5. Should lab staff see `built` versions in their Nexo list (proposed: yes, marked "not signed"), or only by link?

## 11. Disposition of the round 1 findings

"Atlas contract": the finding belongs to the Atlas's contract 1.7; `workbook` = `docs/integration/behaviour-dataset.md`;
`bridge v1.7` = `docs/integration/admin-atlas-bridge.md`, section "v1.7 behaviour".

| Finding | Disposition |
|---|---|
| NEON-1 | Accepted in the workbook (3.1) and bridge v1.7 (the Admin reads window size and smoothing); the field is Atlas contract. |
| NEON-2 | Accepted in the workbook (`transitions_status`); bridge v1.7 reads the per-sample status; Atlas contract for the writer. |
| NEON-3 | Accepted: one alphabet; the build blocks any other condition (section 3, workbook 6). |
| NEON-4 | Accepted: the build blocks a second draw of a patient on a numbered day (section 3; workbook 4). |
| NEON-5 | Accepted in the workbook (sections 4 and 11). |
| NEON-6 | Accepted: build and reader messages carry no cell value (section 3; workbook 7). |
| NEON-7 | Changed: the Admin's own checks on conditions and metadata replace the regex list (workbook 6). |
| NEON-8 | Accepted: `cells >= 1` (workbook 3.2); bridge v1.7 refuses a 0-cell row. |
| NEON-9 | Accepted: the build accepts `Control` only as the reference, never `Vehicle` (workbook 3.2; bridge v1.7). |
| NEON-10 | Accepted: `size_bytes < 80 MiB` CHECK and blocker (section 8). |
| NEON-11 | Accepted: the seven labels exactly (workbook 3.2; bridge v1.7). |
| NEON-12 | Accepted: `atlas_version` integer on the row and in the file (section 2). |
| NEON-13 | Accepted: canonical millisecond instant checked before the build (section 5). |
| NEON-14 | Accepted: per-token losses become `draws_withheld`, `conditions_filmed`, `group_status`, `transitions_status` and the lab's build list (section 3). |
| NEON-15 | Accepted in the workbook (3.4, 11). |
| NEON-16 | Accepted: identifier checks run on condition texts only (section 3; workbook 6). |
| NEON-17 | Accepted: `draw_order` with a total tie-break (workbook 8). |
| NEON-18 | Accepted in the workbook (3.5, 3.6); bridge v1.7 reads `seq` 1-based. |
| NEON-19 | Atlas contract; the Admin checks the cap is 400 before the build (bridge v1.7). |
| ASTRA-1 | Accepted: the inclusion rule of section 3, cited from `studies.ts:286-315` and `study-view.ts:130-140`, one row per distinct visit and condition. |
| ASTRA-2 | Accepted: `admin.sign_behaviour_dataset` with its own signature table, bound to version and sha256, atomic with visibility; `sign_dataset` and the lipid minimum untouched (section 4). |
| ASTRA-3 | Accepted: `admin.checked_behaviour_workbook`, its own table and recorder; the lipid publisher cannot consume it; builder and signer recorded apart; pseudonyms re-checked at attestation (sections 3, 4). |
| ASTRA-4 | Accepted: own table; behaviour versions, paths, history and lookups never touch lipid ones (sections 1, 2). |
| ASTRA-5 | Accepted: the pair key is `publication_id` (section 5; bridge v1.7); its generation is Atlas contract. |
| ASTRA-6 | Accepted: `bridge_registry_revision >= admin_registry_revision` in one snapshot, plus the existing timestamp predicate (section 5). |
| ASTRA-7 | Accepted: the signature re-checks inclusion, eligibility (withdrawal, exclusion, archive), token, issue, day and pseudonym through the eligibility digest (section 4). |
| ASTRA-8 | Accepted: lab-only `behaviour_draw` mapping and `behaviour_change` list by opaque draw id (sections 2, 7). |
| ASTRA-9 | Atlas contract (writer failure points); bridge v1.7 says what the Admin accepts from each outcome. |
| ASTRA-10 | Accepted: `conditions_filmed` per token (workbook 3.2; bridge v1.7); the field is Atlas contract. |
| ASTRA-11 | Atlas contract (eligible runs); the Admin counts a withheld token in `draws_withheld` and lists its reason (section 3). |
| ASTRA-12 | Accepted: no Admin-side mapping of labels; an incompatible label is withheld by the Atlas and blocks the build if it ever arrives (section 3). |
| ASTRA-13 | Accepted: `positions` (workbook 3.2). |
| ASTRA-14 | Accepted: window size and smoothing from the export meta (bridge v1.7; workbook 3.1). |
| ASTRA-15 | Accepted: `draw_order` uses reception date then token, both read by the build (section 3; workbook 8). |
| ASTRA-16 | Accepted in the workbook (3.5); the rounding tie rule is Atlas contract. |
| ASTRA-17 | Accepted in the workbook (section 4). |
| ASTRA-18 | Accepted in the workbook (section 11). |
| ASTRA-19 | Accepted in the workbook (minutes empty across clock groups); the computation is Atlas contract. |
| ASTRA-20 | Accepted: integer version, canonical instant, cap checked equal to 400 (section 5; workbook 3.1). |
| ASTRA-21 | Accepted: CHECK and blocker under 80 MiB (section 8). |
| ASTRA-22 | Accepted: condition checks of the workbook (section 6) run at build; the lipid builder's `study_samples` is not reused (no FullName or SampleCode in behaviour). |
| ASTRA-23 | Accepted: package parts and metadata fixed and checked before attestation (workbook 2, 6). |
| ASTRA-24 | Accepted: behaviour rows in `admin.nexo_datasets_for_caller` with the effective `members_prepare`; `nexo_dataset_for_caller` answers clients for `released` only (section 6). |
| ASTRA-25 | Accepted: `dataset_kind` in SQL, `datasetKind` in the API and app; the reopen audit `kind` keeps its meaning (section 6; workbook 12). |
| ASTRA-26 | Accepted in the workbook (section 8): entry dates set per entry. |
| ASTRA-27 | Atlas contract; bridge v1.7 states that the Admin keeps reading `registry_read_at`. |
| ASTRA-28 | Accepted in the workbook (section 7). |
| ASTRA-29 | Accepted: P3's vitest builds from `bridge-input.json` to the fixture's sha256 (section 9); `check.mjs` already re-derives the joins. |
| SOL-2 | Accepted: `publication_id` pairs the files; `written_at` is freshness only (section 5). |
| SOL-4 | Accepted on the Admin side: the existing status reader selects only its known columns and stays unchanged, so the added tables and file do not disturb it (section 5); rollout is Atlas contract. |
| SOL-17 | Accepted: `registry_read_at` keeps its meaning and notice (section 5). |
| SOL-19 | Accepted on the Admin side: rows are matched on token and issue, ignoring case (section 3); the one-issue-per-token invariant is Atlas contract. |
| SOL-21 | Accepted: the existing timestamp predicate (missing, malformed, unzoned, future, stale) applies before a build (section 5). |
