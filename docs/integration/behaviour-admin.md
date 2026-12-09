# Behaviour datasets in the Admin: the contract for phase P3 (campaign "Nexo for behaviour datasets", P0 final fix)

What the Admin adds in phase P3 to build, sign and publish a **behaviour dataset** of a study, and how Nexo finds it.
It implements P0-ANSWERS decisions 1 to 7 and 20 and the final-fix decisions F9 and F11
(`docs/integration/nexo-behaviour/P0-ANSWERS.md`, "decision N" and "FN" below). The file itself is
`docs/integration/behaviour-dataset.md` ("the workbook contract"); the Admin's reading rules for the bridge are
`docs/integration/admin-atlas-bridge.md`, section "v1.7 behaviour" (rules A1 to A12); the bridge files are defined only
by the Atlas contract 1.7 (`docs/integration/nexo-behaviour/atlas-CONTRACT-1.7-behaviour.md`, "Atlas n"; F1). Round 1
dispositions: section 11; round 3 BLOCKING findings: section 12. Nothing here is built in P0; P3 writes one new
migration (the next free number after `0065_visit_conditions.sql`; existing migrations are never edited) with its
PGlite tests, and the app code.

Citations are LES paths re-read on this branch (`nexo-behaviour/p0-final`).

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
  `admin.required_signatures` (`0005:55-65`), `admin.assign_client_pseudonyms` (0058, 0059) and
  `admin.bump_atlas_registry_revision` (`0052_atlas_revision_where.sql:12-17`).
- The Nexo lookups and their ACLs, exactly as after 0065 (P0-ANSWERS G1; section 6): `admin.nexo_dataset`
  (`0057_nexo_dataset_client.sql:13-31`), `admin.nexo_dataset_for_caller` (`0058:471-508`),
  `admin.nexo_datasets_for_caller` (`0058:511-525`), `admin.nexo_dataset_reopen` (`0060_nexo_staff_reopen.sql:22-51`)
  and the two boolean predicates of the Storage policies, `admin.is_nexo_object` (`0048:182-187`) and
  `admin.is_nexo_reopen_object` (`0060:54-64`).
- App code: the lipid study build and lookups (`frontends/admin/src/lib/study-dataset-build.ts`,
  `frontends/admin/src/lib/data/study-datasets.ts`, including the lookup by study and version at `:301-306`), the study
  panel (`frontends/admin/src/components/study-dataset-panel.tsx`) and the status reader
  (`frontends/admin/src/lib/data/atlas-status.ts`, `frontends/admin/src/lib/atlas-status.ts`).

**New** (sections 2 to 7): tables `admin.behaviour_dataset`, `admin.behaviour_draw`, `admin.behaviour_change`,
`admin.behaviour_signature`, `admin.checked_behaviour_workbook`; functions `admin.behaviour_dataset_path`,
`admin.behaviour_build_snapshot`, `admin.behaviour_recheck`, `admin.record_checked_behaviour_workbook`,
`admin.publish_behaviour_dataset`, `admin.sign_behaviour_dataset`, `admin.withdraw_behaviour_dataset`,
`admin.is_behaviour_files_path`, `admin.is_referenced_behaviour_file`; storage policies for the behaviour folder; the
behaviour Nexo lookups of section 6 (`admin.nexo_behaviour_dataset`, `admin.nexo_behaviour_dataset_for_caller`,
`admin.nexo_behaviour_datasets_for_caller`, `admin.nexo_behaviour_dataset_reopen`, `admin.is_nexo_behaviour_object`,
`admin.is_nexo_behaviour_reopen_object`). Replay-safe (G5.7): CREATE OR REPLACE and DROP POLICY IF EXISTS name only the
objects the behaviour migration itself creates (and the two bridge functions below); no lipid object is ever named by a
CREATE OR REPLACE, a DROP or an ALTER (G1). The migration runs in one transaction (lab/main's deploy applies a deploy's
migrations in one; by hand, `psql -1 -v ON_ERROR_STOP=1`); run outside one, its first statements turn the session
read-only and nothing is installed, so no privileged function is ever visible half-installed.
P3 fix (G5): `admin.checked_behaviour_bytes` and `admin.record_checked_behaviour_bytes` (the server's read-back of the
stored bytes before a signature), `admin.behaviour_unit_keys` (the full identifier scan in SQL), the lock helpers, and a
restrictive Storage policy on the behaviour folder (section 2).

**Changed**: no lipid function. The bridge's Admin-to-Atlas side gains the `conditions` key of `admin.atlas_expectations()`
(on lab/main 0066's definition, every key and rule of it kept: an archived visit stays withdrawn, G5.1) and a
registry-revision bump when a visit's conditions are written (`admin-atlas-bridge.md`, "Admin to Atlas", F2), in the
release that its gate allows; installing the projection advances the revision once (G5.7).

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
| `draw_count`, `sample_count` | int >= 1 | Draws and Samples rows of the workbook. |
| `attestation_id` | uuid | FK → `admin.checked_behaviour_workbook`: the service attestation this version was published from (section 3). |
| `manifest_sha256` | text | `^[0-9a-f]{64}$`: the digest of the frozen draw-to-visit manifest the attestation bound (section 3). |
| `bridge_publication_id` | **text** | `^[0-9a-f]{32}$`: the pair the build read, exactly as Atlas 2.0 writes it (never the type `uuid`, which would print dashes). |
| `bridge_written_at` | text | The pair's `written_at`, in the Atlas 2.0 form. |
| `atlas_version` | int >= 1 | |
| `bridge_registry_revision` | bigint NOT NULL | The pair's `registry_revision` (status and export `meta`, equal; NULL blocks the build; A4). Lab-only, never in the workbook (workbook contract 3.0). |
| `admin_registry_revision` | bigint | `admin.atlas_registry_revision.revision` in the build's snapshot (section 5). |
| `built_by`, `built_at` | | The lab writer for whom the server built and attested it. |
| `status` | text | `built` (staff may open), `released` (signed: client members may open), `withdrawn`. |
| `released_at`, `released_by` | | Set only by `admin.sign_behaviour_dataset`, together with `status = 'released'`. |

Every value of a version except `id`, the times and `status` is copied by the publisher from the attestation row,
never taken from the caller (section 3).

Triggers as `admin.study_dataset` has them (`0048:49-73`): a freeze trigger that allows only `built → released` (with
`released_at`, `released_by`), `built → withdrawn` and `released → withdrawn` (with `archived_at`, `archived_reason`);
`refuse_delete`, `refuse_truncate`, `zz_audit`. RLS: lab staff of the client read it (as `0048:70-71`); client members
read nothing (Nexo answers them through the definer functions of section 6). No direct writes.

Every behaviour version is built with pseudonyms (the workbook has no other patient column), so it needs no
`admin.dataset_privacy` row and `admin.is_pseudonymised_version` is not used for it; its client gate is the signature.

`admin.behaviour_draw` (lab-only; decision 7, ASTRA-8): the **frozen manifest**, one row per Draws row of a version:
`behaviour_dataset_id`, `draw_id` (`DR001` ...), `visit_id`, `tube_issue`, `patient_id`, `pseudonym`, `day`,
`received_on`, `draw_order`, `status`, `group`, `conditions` (text[], the exported conditions of the draw) and
`values_sha256`: the sha256 of the draw's values in canonical JSON (its Draws columns other than `draw_id` and
`draw_order`, and its Samples, Behaviours, Transitions and Cells values keyed by condition and `cell_seq`, without
`sample_id` or `draw_id`), so that renumbering alone never changes it (ASTRA3-18). Never in the workbook; frozen and
insert-only like `admin.checked_workbook` (`0058:237-245`).

`admin.behaviour_change` (lab-only): per version, `change` in (`added`, `removed`, `group_changed`, `values_changed`),
`draw_id` (this version's) and `previous_draw_id` (the previous version's). Section 7.

Storage policies for `admin-files` mirror `0048:241-245` for the behaviour folder: lab writers upload
`<client>/<STDnnn>/behaviour-datasets/<sha256>/behaviour-dataset-v<N>.xlsx` of a live study of that client
(`admin.is_behaviour_files_path`) and remove such an object while no behaviour version records it
(`admin.is_referenced_behaviour_file`). No link (G5.6): a restrictive policy on `storage.objects` for signed-in users,
beside 0006's staff read (unchanged), takes away every signed URL (`storage.object.sign`, `storage.object.sign_many`)
and listing of a behaviour object, and every read of an object whose versions are all withdrawn or of an archived
study; the server's authenticated read-back of a fresh upload or of a built or released version stays. Clients and staff
open versions through Nexo (`nexo_reader`; a withdrawn one only by an audited staff reopen).

## 3. The build, the attestation and publishing (P3, server side, in the Admin)

**Inputs, read once:** the Admin snapshot of the study (one call to `admin.behaviour_build_snapshot(p_study_id)`,
`LANGUAGE sql`, one statement, `SECURITY DEFINER`, lab writers only: it returns the included visits of the rule below
with `visit_id`, `patient_id`, `day`, `received_on`, `tube_token`, `tube_issue`, their registered conditions
(`admin.visit_condition`), their eligibility fields, the client's pseudonyms, and the current
`admin.atlas_registry_revision.revision`, a table nobody else can read, `0051:86`) and the bridge pair (the status file
and the export, read-only, once; `admin-atlas-bridge.md` A1 to A12).

**Study inclusion (decision 5; round 2 LES answer 5).** The Admin's own study relations, as the study overview reads
them (`frontends/admin/src/lib/data/studies.ts:286-315`), restricted to live orders:
- the study's live orders: `order.study_id = S` (`studies.ts:286`) and `order.archived_at IS NULL` (the overview does not
  filter archived orders; the behaviour build does);
- a visit belongs to S when it is live (`visit.archived_at IS NULL`) and either `visit.order_id` is one of those orders
  (`studies.ts:292`), or a live sample of one of those orders points at it (`sample.order_id` in the orders,
  `sample.archived_at IS NULL`, `sample.visit_id = visit.id`; `studies.ts:291`, `:298-302`); a visit reached only through
  an archived order or an archived sample is left out;
- its patient is live (`studies.ts:304-305`) and of the study's client (`visit (patient_id, client_id)` FK, `0043:77`).
- A tube received without an order and not split yet is tied to no study (`frontends/admin/src/lib/study-view.ts:130-132`):
  the overview shows it beside the matrix (`withUnsplitTubes`, `study-view.ts:133-140`), the behaviour build **never**
  includes it.
- One Draws row per **distinct** eligible visit: a visit reached through several derived samples or orders of S counts
  once (a set of visit ids, never a join that multiplies rows).
- The patient is `visit.patient_id` and the workbook's `patient` is that patient's `admin.client_pseudonym` for the
  study's client (assigned by `admin.assign_client_pseudonyms` when missing, as the lipid build does,
  `0058:19-30`); the day is `visit.day` (decision 5).

**Eligibility** of an included visit: it has a token; its Atlas request stands (`behaviour_atlas` in `requested_for`)
and neither its patient nor its client is archived (the `expected` state, `0064_legacy_donor_atlas_label.sql:191-194`);
its current `admin.visit_atlas_exclusion` mark (the highest `seq`, `0055:73-76`) is not `excluded`. A withdrawn or
excluded visit is left out of a new version and listed for the lab with its reason (Atlas R7).

**Pairing with the bridge and the Draws rows.** As `admin-atlas-bridge.md` A5 and A6: every eligible visit is one Draws
row (workbook contract 3.2); its status, counts, group and losses come from the `behaviour_token` and `behaviour_loss`
rows with the visit's token and issue; a visit with no such row is `nothing` with `conditions_filmed = 0` and is listed
for the lab ("not seen by the Atlas" or "Atlas rows for another issuance"); a token the Admin does not know is ignored and
counted (Atlas R6).

**Draw order, ids, rows:** workbook contract section 8 (`draw_order` over every Draws row by day, reception date, token;
numeric patient order; `Control` first). **Blockers:** workbook contract section 6 (conditions: registered spelling,
grammar, guards, the client's codes and terms; pseudonym collisions; package and metadata; every invariant; size under
80 MiB) and section 3.2 (the identities), plus: any rule of `admin-atlas-bridge.md` A2 to A10 fails, including the
registry gate of section 5; any included visit's draw would break "one draw per patient and numbered day"; a draw's
window-settings losses (`window_settings_unknown`, `window_settings_differ`) do not account for every exported condition
of the draw, exactly as the Nexo reader refuses it (`losses_identity`, G8.6); the dataset's total of cells exceeds
9,007,199,254,740,991 (2^53 - 1, summed exactly; the reader refuses it at Samples `cells`, G8.6). The build never
stores or publishes while a blocker stands, and its messages name sheets, rows and draws for the lab by pseudonym and
day only (a visit without a pseudonym is counted), never a condition text, a patient code or term, a reception date, a
token, a path or a file name (G5.8, G8.5).

**The frozen manifest.** While it builds, the server writes the manifest: one entry per Draws row with exactly the
fields of `admin.behaviour_draw` (section 2), in Draws order, as canonical JSON, and its sha256 (`manifest_sha256`). It
is the only statement of which visit each opaque draw id stands for.

**Attestation (F9).** After it uploads the workbook and reads it back with the same sha256 (as the lipid build does,
`0058:34-36`), the server records `admin.record_checked_behaviour_workbook(p_user, p_study_id, p_version, p_sha256,
p_size_bytes, p_manifest jsonb, p_bridge jsonb)` (service role only, as `admin.record_checked_workbook`, `0059:411-412`)
in **its own table** `admin.checked_behaviour_workbook`, with the `storage.objects` id of the object at the version's path
(it refuses when there is none; publishing and signing accept only that same object, locked, G5.4). The row binds, for that study, version and caller, the workbook's
sha256 **and** the frozen manifest (stored whole, with its recomputed `manifest_sha256`), the draw and sample counts, and
the bridge facts (`publication_id`, `written_at`, `atlas_version`, both registry revisions). Before it inserts, it runs
`admin.behaviour_recheck` (below) over that manifest. A behaviour attestation is never a row of `admin.checked_workbook`,
which `admin.publish_study_dataset` consults (`0058:454-458`), and a lipid attestation never satisfies the behaviour
publisher (ASTRA-3).

**The re-check, one function for attestation, publishing and signing (F9).** `admin.behaviour_recheck(p_manifest jsonb,
p_study_id uuid)` returns the list of problems (codes and draw ids, never a text of the client), empty when none. Over
**every entry of the frozen manifest**, from the current rows:
1. **Visit eligibility:** the visit is live, still belongs to the study by the inclusion rule above (live order or live
   sample of a live order of the study), its request stands (not withdrawn), its patient and client are not archived,
   and its current `admin.visit_atlas_exclusion` mark is not `excluded`.
2. **Same facts:** `tube_issue`, `patient_id`, `day` and `received_on` equal the manifest's (a changed day or reception
   date would change the workbook's `day` or `draw_order`).
3. **Pseudonyms:** the patient's current `admin.client_pseudonym` for the client equals the manifest's `pseudonym`.
4. **The client-wide collision check of 0059:** none of the manifest's pseudonyms is spelled by one of the client's
   patient codes or sample patient terms, by the same SQL as `0059:378-404` (through `admin.pseudonym_number_in`,
   unchanged), read now, client-wide.
5. **Conditions against the client's codes and terms:** no unit of a manifest condition (the condition, the condition
   without `+`, each part; workbook contract section 6) has the `admin.person_key` (`0061_patient_rule_in_database.sql:74`)
   of one of the client's patient codes or sample patient terms, or equals one of them lower-cased with every character
   outside `[a-z0-9]` removed, or is the person of a tube label read in the unit (`P31D7` is patient 31:
   `admin.behaviour_unit_keys`), which makes it the server's full `carriesCode` scan for a condition unit (G5.5; the
   parity cases are pinned in both test suites). And (G8.5) no condition other than `Control` embeds one of those codes
   or terms, read as the Atlas export check reads a known code (P0-ANSWERS G4.1): after folding both sides (NFKC, ASCII
   letters and digits only, lower case; the condition without its `+` signs), the condition contains the identifier, or
   one of a patient's or donor's Atlas spellings (`p<n>`, `patient<n>`, `donor<n>`), literally or with every run of
   digits zero-normalised; no minimum length; a number alone, empty or NA is no person
   (`admin.behaviour_condition_embeds`; the server's `conditionEmbedsIdentifier`; parity cases pinned in both test
   suites). The server runs the same scan again on codes and terms read fresh right before the attestation and before
   it calls the signature, so a code or term assigned after the build and embedded in a condition blocks the signature.
Nothing in it reads or compares `admin.atlas_registry_revision`: these checks hold whether or not the revision advanced,
because exclusions, sample and order archiving and pseudonym changes do not advance it (`0055:130-131` locks the visit
and never updates it). The registry revision is a **build-time freshness gate only** (section 5). A visit that became
eligible after the build does not block: it is in the next version.

**Publish (built, not yet visible to clients).** `admin.publish_behaviour_dataset(p_study_id uuid, p_expected_version
int, p_sha256 text)`, lab writers (`admin.require_lab_writer`), locks the study row (as `0058:414`) and refuses: an
archived study; a version other than the next behaviour version (PT409, as `0058:418-420`); no
`checked_behaviour_workbook` row for this study, version, sha256 and caller; **any problem** returned by
`admin.behaviour_recheck` over that attestation's manifest, unconditionally (NEON3-8). The caller passes no manifest, no
bridge facts and no counts: the function copies them from the attestation row (ASTRA3-1). It computes the path with
`admin.behaviour_dataset_path`, inserts the version as `built`, its `behaviour_draw` rows from the manifest, and its
change list (section 7). Any problem: "the study changed since this version was built; build it again".

## 4. The one lab signature (decisions 2 and 3; F9, F11)

`admin.sign_behaviour_dataset(p_behaviour_dataset_id uuid, p_sha256 text, p_note text)`, `SECURITY DEFINER`,
EXECUTE to `authenticated`:
0. First it locks what the checks read (G5.4): `admin.patient` and `admin.sample` in SHARE mode (no client code or term
   appears or changes until it commits), the live release policy and the signer's staff row, then the version, the
   study (FOR SHARE) and the manifest's rows; publishing takes the same table locks before its study lock.
1. The caller is an eligible release signer under the current policy, `admin.is_release_signer(auth.uid())`
   (`0005_wave2.sql:60-65`): the same people who sign lipid datasets, Operators the policy lists included; the Admin's
   Sign action uses the same rule (`frontends/admin/src/lib/release.ts` `isEligibleSigner`). The lipid minimum (`required_signatures`, `>= 2`,
   `0005:38`, `:55-57`) is not read and not changed: a behaviour version needs exactly one signature.
2. It locks the version (`FOR UPDATE`); the version is `built` and its study is live.
3. `p_sha256` equals the row's `sha256`, and the server's read-back is recorded: within the last ten minutes, for this
   signer, `admin.record_checked_behaviour_bytes` (service role) found the version's sha256 in the stored object, and that
   object is still the attested one (G5.4). A direct call without the Admin's read-back is refused.
4. **Re-check over the frozen manifest (decision 3 as F9 refines it).** It runs `admin.behaviour_recheck` over the
   version's `behaviour_draw` rows, which are the attested manifest (their digest equals `manifest_sha256`): visit
   eligibility, the same facts, the pseudonyms, the client-wide collision check of 0059 and the conditions against the
   client's codes and terms, all read now. Any problem refuses the signature ("the study changed since this version
   was built; build it again"). It does **not** compare `admin.atlas_registry_revision` with the build's: a newer
   revision alone never refuses a signature, and an unchanged revision never excuses a problem (ASTRA3-3). What the
   Atlas credited was fixed at build time by the freshness gate of section 5; later Atlas changes are reported per
   draw, never edited into a released version (section 7; Atlas R8).
5. In the same transaction: insert one `admin.behaviour_signature` row (`behaviour_dataset_id`, `user_id`, `sha256`,
   `manifest_sha256`, `version`, `note`, `signed_at`; insert-only, a FK to `admin.behaviour_dataset`, never to
   `admin.dataset`), and set the version `released`, `released_at = now()`, `released_by = auth.uid()`. Client
   visibility is `status = 'released'` (section 6), so the signature and the visibility take effect atomically; there
   is no signed-but-hidden or visible-but-unsigned state.

**Builder and signer (F11).** Recorded apart (`built_by`, `released_by`). Default: **the builder may sign** (one
signature, decision 2; round 2 LES answer 6). **Pending Gerardo**: if he decides they must differ, step 1 adds
`auth.uid() <> built_by`. `admin.withdraw_behaviour_dataset(id, reason)`: an eligible release signer, a reason, `built`
or `released` → `withdrawn`, as `admin.withdraw_study_dataset` (`0048:141-153`). Lab staff may open `built` versions in
Nexo, marked "not signed" (decision 2; round 2 LES answer 8); client members only `released` ones.

## 5. Registry freshness and the bridge pair (decision 6): a build-time gate

The build reads the bridge only when, at the moment of its snapshot, every rule of `admin-atlas-bridge.md` A2, A3 and A4
holds: the status file is fresh by the existing predicate (`frontends/admin/src/lib/atlas-status.ts:17-51`) and in the
canonical form; `behaviour_meta.failure` is null; the export pairs with it by `publication_id` (Atlas R5, 4.5); and:

**Registry comparison, exact:** the status file's `meta.registry_revision` and the export's `meta.registry_revision`
are equal and not NULL (Atlas R14), and `bridge_registry_revision >= admin_registry_revision`, as integers, where
`admin_registry_revision` is `admin.atlas_registry_revision.revision` read in the same snapshot as the visits
(`admin.behaviour_build_snapshot`). Why this is enough at build time: the revision rises in the same transaction as
every insert, update or delete of a visit and every change of a patient's code, client or archived state or of a
client's archived state, and the row lock makes revisions follow commit order (`admin-atlas-bridge.md:65-68`;
`0051:526-545`, `0052:12-17`); from the release of the `conditions` key, writing a visit's conditions raises it too
(`admin-atlas-bridge.md`, "Admin to Atlas"). The Atlas reads the revision with the rows in one snapshot (`0064:184-203`,
one statement). So a bridge revision at least the build's means the Atlas computed its credits from a registry that
contains every change committed before the build's snapshot. The comparison is global, hence conservative: a change to
any visit holds the build until the Atlas's next read (every 10 minutes; accepted, round 2 LES answer 7); the message is
"The Atlas has not read the latest registry yet; try again in a few minutes". `registry_read_at` is not checked here: the
existing notice keeps using it (`frontends/admin/src/lib/atlas-status.ts:70-77`).

The build stores both revisions on the attestation and the version, for the lab. **They are never compared again**:
publishing and signing re-check the Admin's facts over the frozen manifest (sections 3 and 4), which the registry
revision does not cover (NEON3-8, ASTRA3-3). The reader of the pair is new server-only code (for example
`frontends/admin/src/lib/data/atlas-behaviour.ts`); `frontends/admin/src/lib/data/atlas-status.ts` is not changed.

## 6. Nexo: lookups and the client listing (decision 4)

The four lipid lookups (`admin.nexo_dataset`, `admin.nexo_dataset_for_caller`, `admin.nexo_datasets_for_caller`,
`admin.nexo_dataset_reopen`), the two boolean predicates of the Storage policies (`admin.is_nexo_object`,
`admin.is_nexo_reopen_object`) and all their ACLs stay byte-identical, exactly as after 0065: never recreated, never
replaced, no column and no branch added (P0-ANSWERS G1; section 1). Phase P1 has no migration. Behaviour datasets get
their own lookups in P3, created with CREATE only beside `admin.behaviour_dataset` in P3's migration, never a DROP or a
`CREATE OR REPLACE` of a lipid function. Their access rules are those of the lipid lookups:

| New function (P3) | Lipid counterpart (unchanged) | Rows |
|---|---|---|
| `admin.nexo_behaviour_dataset(uuid)` (EXECUTE `nexo_reader` only, as `0057:30-31`) | `admin.nexo_dataset` (`0057:13-31`) | A version with `status IN ('built','released')`: id, study code as `order_code`, version, path, sha256, client, the same columns as the lipid one. Who may see it is decided by the caller functions. |
| `admin.nexo_behaviour_dataset_for_caller(uuid)` (EXECUTE `authenticated`, as `0024:80-81`) | `admin.nexo_dataset_for_caller` (`0058:471-508`) | Staff (`admin.is_lab_staff`): `built` or `released`. Client member: `released` only (signed, section 4) and pseudonymised, with `c.nexo_access` and `admin.is_client_member` as the study branch (`0058:498-507`). Study live. `members_prepare` = `c.nexo_access AND c.members_prepare` (`0024:13-14`). |
| `admin.nexo_behaviour_datasets_for_caller()` (EXECUTE `authenticated`) | `admin.nexo_datasets_for_caller` (`0058:511-525`) | By study code and version: staff see `built` (marked "not signed") and `released` versions; a client member sees `released` (signed, pseudonymised) versions of its clients with `nexo_access` on, each carrying the effective `members_prepare`. `released_at` is null for `built`. |
| `admin.nexo_behaviour_dataset_reopen(uuid, uuid)` (EXECUTE `nexo_reader`) | `admin.nexo_dataset_reopen` (`0060:22-51`) | Any version ever built (`built`, `released`, `withdrawn`), staff actor only; audited like 0060: one `nexo_staff_reopen` audit event per reopen (`0060:45-47`) with `kind` = `behaviour`. |
| `admin.is_nexo_behaviour_object(text)` (returns `boolean`) | `admin.is_nexo_object` (`0048:182-187`) | A behaviour path with `status IN ('built','released')`; used by the Storage policy of the behaviour folder. |
| `admin.is_nexo_behaviour_reopen_object(text)` (returns `boolean`) | `admin.is_nexo_reopen_object` (`0060:54-64`) | A behaviour path with a staff reopen audited in the last five minutes, as `0060:54-64`. |

**Nexo API.** `datasetKind` (decision 31; workbook contract section 12) comes from which lookup answered: a row from a
lipid lookup is `lipidomics`, a row from a behaviour lookup is `behaviour`; no SQL function returns a kind column.
`GET /datasets` calls both list functions and merges the two lists, lipid rows first in today's order, each read under
its own size cap; the request to the lipid lookup and its response are byte-identical to today.

Why the listing matters: today a client's list has order datasets only (`0058:515-525`), and Nexo derives a client's
`membersPrepare` for an open dataset by finding its id in that list (`frontends/nexo/src/main.tsx:233-234`), so a study
dataset reached by link would never let the client prepare (ASTRA-24). With the behaviour rows in the merged list, a signed
behaviour version appears in the client's Nexo list and carries the client's effective `members_prepare`, exactly as an
order dataset does (decision 4). Lipid study datasets are not added to the list by this change.

Callers of the lipid lookups today, untouched because those lookups are: the Nexo API
(`frontends/nexo-api/datasets.R:352`, `:436`, `:597`) and the collaboration sidecar
(`frontends/nexo-collab/src/auth.mjs:130`). Until P4, the API answers 422 `kind_not_supported` for a dataset that a
behaviour lookup answered (CONTEXT.md "Dataset kind").

## 7. What changed between versions (decision 7)

At publish, the function compares the new version's `behaviour_draw` rows with those of the study's previous
behaviour version (the highest lower version number, whatever its status), keyed by `visit_id`, and writes
`admin.behaviour_change` rows: `added` (a visit only in the new version), `removed` (only in the previous one, with its
`previous_draw_id`), `group_changed` (same visit, another `group` or `status`), `values_changed` (same visit, same group
and status, another `values_sha256`, for example after a retrained atlas; never from renumbering alone, section 2). The
study panel shows them by opaque draw id ("DR007 added; DR003 group changed"), never with a date, a token or a code; the
visit behind a draw id is shown only on the lab's own visit pages. The same mapping lets the panel say, for a released
version, "The Atlas group changed for N draws since this version" when the current status file disagrees with
`behaviour_draw.group` (Atlas R8).

## 8. Size

The build blocks a workbook of 80 MiB or more (workbook contract section 9); `size_bytes < 83886080` is also a CHECK on
the row, so nothing larger than Nexo's 90 MiB download cap (`frontends/nexo-api/datasets.R:259`, `:333`) is ever
published (decision 26).

## 9. Tests P3 writes first (PGlite and vitest, synthetic only)

PGlite:
- Versions count per study within behaviour; a lipid publish after a behaviour one still gets the next lipid version
  and vice versa; `publish_study_dataset` refuses a behaviour attestation and `publish_behaviour_dataset` a lipid one;
  the freeze trigger; `bridge_publication_id` keeps 32 hex characters on read-back.
- **F9, publishing:** after the attestation, each of these refuses the publish **while `admin.atlas_registry_revision`
  stays unchanged** (assert it): an exclusion recorded for a manifest visit; its sample archived or unlinked; its order
  archived or moved to another study; the patient's pseudonym changed; a new patient code or sample term of the client
  that spells a manifest pseudonym; a new patient code or sample term whose person key equals a manifest condition. And,
  with the revision advanced: a withdrawn request, an archived patient or client, a changed day or reception date. The
  caller cannot pass a manifest, bridge facts or counts (the function has no such parameters).
- **F9, signing:** the same list refuses the signature; non-signer refused; wrong sha256 refused; a visit that became
  eligible after the build does not refuse it; a revision that advanced and came back to the same facts (a reception
  date changed and restored) does not refuse it; signing sets `released` in the same transaction (a failure after the
  insert leaves neither); with the default of F11, the builder may sign.
- Behaviour Nexo lookups: a client member gets no row for a `built` version and gets the `released` one with the
  effective `members_prepare`; lab staff get both; a client without Nexo access, or a member of another client, gets
  nothing; a reopen writes its audit event as 0060 does. The behaviour predicates accept behaviour paths only.
- Lipid lookups untouched: after P3's migration, the definitions and ACLs of the four lipid lookups
  (`nexo_dataset`, `nexo_dataset_for_caller`, `nexo_datasets_for_caller`, `nexo_dataset_reopen`) and of the two boolean
  predicates (`is_nexo_object`, `is_nexo_reopen_object`) equal those after 0065 (same `pg_get_functiondef` and grants);
  they return byte-for-byte today's rows (golden results) and today's decision for every lipid path (golden decisions);
  no behaviour row or path reaches them; no lipid table gains a column (ASTRA3-27).
- The change list for added, removed, group-changed and values-changed draws, and none for a renumbered draw.

Vitest: the build from `tests/fixtures/behaviour-dataset-v1/bridge-input.json` gives the fixture's sha256 and its
manifest; inclusion leaves out the unsplit tube, the other study's visit, the visit reached only through an archived
order, the withdrawn and the excluded visit, and the unknown token, and makes the older issuance a `nothing` draw; the
registry comparison at equal, older and newer revisions, a NULL revision and two files whose revisions differ; each rule
of `admin-atlas-bridge.md` A3 to A10 on a broken copy of the input; the blockers and their messages carry no condition
text. The fixture has no clock: the test supplies its "now" for the freshness predicate.

## 10. Open questions

1. **Builder and signer** (F11): default, the builder may sign; pending Gerardo (section 4).

Answered since round 2 (`P0-ANSWERS.md:165-178`): the dataset kind without a lipid column (answer 1, now carried out by
the own behaviour lookups of P0-ANSWERS G1, section 6); visits
reached only through an archived order are left out (answer 5, section 3); the global registry revision is accepted
(answer 7, section 5); staff see unsigned versions marked "not signed" (answer 8, section 6).

## 11. Disposition of the round 1 findings

"Atlas contract": the finding belongs to the Atlas's contract 1.7; `workbook` = `docs/integration/behaviour-dataset.md`;
`bridge v1.7` = `docs/integration/admin-atlas-bridge.md`, section "v1.7 behaviour". Names are those of this final fix.

| Finding | Disposition |
|---|---|
| NEON-1 | Accepted in the workbook (3.0, 3.1) and bridge v1.7 A10 (the Admin copies window size and maps smoothing); the field is Atlas contract. |
| NEON-2 | Accepted in the workbook (`transitions_status`); bridge v1.7 A3 checks completeness per row; Atlas contract for the writer. |
| NEON-3 | Accepted: one grammar; the build blocks any other condition (section 3, workbook 6). |
| NEON-4 | Accepted: the build blocks a second draw of a patient on a numbered day (section 3; workbook 4). |
| NEON-5 | Accepted in the workbook (sections 4 and 11). |
| NEON-6 | Accepted: build and reader messages carry no cell value (section 3; workbook 7). |
| NEON-7 | Changed: the Admin's own checks on conditions and metadata replace the regex list (workbook 6). |
| NEON-8 | Accepted: `cells >= 1` (workbook 3.3); a 0-cell condition is `zero_cells` in Draws. |
| NEON-9 | Accepted: `Control` is the only control spelling (workbook 3.3, 6). |
| NEON-10 | Accepted: `size_bytes < 80 MiB` CHECK and blocker (section 8). |
| NEON-11 | Accepted: the seven labels exactly (workbook 3.2; bridge v1.7 A7). |
| NEON-12 | Accepted: `atlas_version` integer on the row and in the file (section 2). |
| NEON-13 | Accepted: canonical millisecond instant checked before the build (section 5). |
| NEON-14 | Accepted: per-token losses reach the workbook's Draws sheet (workbook 3.2, F4) and the lab's build list (section 3). |
| NEON-15 | Accepted in the workbook (3.5, 11). |
| NEON-16 | Accepted: identifier checks run on condition texts only (section 3; workbook 6). |
| NEON-17 | Accepted: `draw_order` with a total tie-break (workbook 8). |
| NEON-18 | Accepted in the workbook (3.6, 3.7); the Admin copies the Atlas's selection by `seq`. |
| NEON-19 | Accepted: cap 400 and `min_cells` 1 to 10,000 checked before the build (bridge v1.7 A3; G2 replaces F6's 1 to 1,000). |
| ASTRA-1 | Accepted: the inclusion rule of section 3, cited from `studies.ts:286-315` and `study-view.ts:130-140`, live orders only, one Draws row per distinct eligible visit. |
| ASTRA-2 | Accepted: `admin.sign_behaviour_dataset` with its own signature table, bound to version, sha256 and manifest, atomic with visibility; `sign_dataset` and the lipid minimum untouched (section 4). |
| ASTRA-3 | Accepted: `admin.checked_behaviour_workbook`, its own table and recorder; the lipid publisher cannot consume it; privacy re-checked at attestation, publishing and signing (sections 3, 4). |
| ASTRA-4 | Accepted: own table; behaviour versions, paths, history and lookups never touch lipid ones (sections 1, 2). |
| ASTRA-5 | Accepted: the pair key is `publication_id`, stored as 32-hex text (sections 2, 5). |
| ASTRA-6 | Accepted: equal pair revisions, `bridge_registry_revision >= admin_registry_revision` in one snapshot, plus the existing timestamp predicate; a build-time gate (section 5). |
| ASTRA-7 | Accepted: `admin.behaviour_recheck` over the frozen manifest at attestation, publishing and signing (sections 3, 4; F9). |
| ASTRA-8 | Accepted: lab-only `behaviour_draw` manifest and `behaviour_change` list by opaque draw id (sections 2, 7). |
| ASTRA-9 | Atlas contract (writer failure points); bridge v1.7 A2, A3 say what the Admin accepts from each outcome. |
| ASTRA-10 | Accepted: Draws carries `conditions_filmed`, `conditions_exported` and losses (workbook 3.2). |
| ASTRA-11 | Atlas contract (eligible runs); a withheld token is a Draws row with its reason (workbook 3.2) and listed for the lab. |
| ASTRA-12 | Accepted: no Admin-side mapping of labels; an incompatible label is withheld by the Atlas and blocks the build if it ever arrives (section 3). |
| ASTRA-13 | Accepted: `positions` (workbook 3.3). |
| ASTRA-14 | Accepted: window size copied and smoothing mapped from the export meta (bridge v1.7 A10; workbook 3.1, 3.5). |
| ASTRA-15 | Accepted: `draw_order` uses reception date then token, both read by the build (section 3; workbook 8). |
| ASTRA-16 | Accepted in the workbook (3.6); the selection and rounding are Atlas contract. |
| ASTRA-17 | Accepted in the workbook (section 4). |
| ASTRA-18 | Accepted in the workbook (section 11). |
| ASTRA-19 | Accepted in the workbook (minutes empty with their code); the computation is Atlas contract. |
| ASTRA-20 | Accepted: integer version, canonical instant, cap checked equal to 400 (section 5; workbook 3.1). |
| ASTRA-21 | Accepted: CHECK and blocker under 80 MiB (section 8). |
| ASTRA-22 | Accepted: condition checks of the workbook (section 6) run at build, and their SQL part again at publish and sign; the lipid builder's `study_samples` is not reused. |
| ASTRA-23 | Accepted: package parts and metadata fixed and checked before attestation (workbook 2, 6). |
| ASTRA-24 | Accepted: behaviour rows in `admin.nexo_behaviour_datasets_for_caller`, merged by the Nexo API into the client's list, with the effective `members_prepare`; `nexo_behaviour_dataset_for_caller` answers clients for `released` only (section 6, G1). |
| ASTRA-25 | Accepted: `datasetKind` in the API and app, derived from which lookup answered (no SQL kind column, G1); the reopen audit `kind` keeps its meaning (section 6; workbook 12). |
| ASTRA-26 | Accepted in the workbook (section 8): entry dates set per entry. |
| ASTRA-27 | Atlas contract; bridge v1.7 A3 keeps the Admin's existing reading of `registry_read_at`. |
| ASTRA-28 | Accepted in the workbook (section 7). |
| ASTRA-29 | Accepted: P3's vitest builds from `bridge-input.json` (Atlas 1.7 tables) to the fixture's sha256 (section 9). |
| SOL-2 | Accepted: `publication_id` pairs the files; `written_at` is freshness only (section 5). |
| SOL-4 | Accepted on the Admin side: the existing status reader selects only its known columns and stays unchanged (section 5; bridge v1.7 A1); rollout is Atlas contract. |
| SOL-17 | Accepted: `registry_read_at` keeps its meaning and notice (section 5). |
| SOL-19 | Accepted on the Admin side: rows are matched on token and issue, ignoring case; a corrupt pair blocks the build (bridge v1.7 A5). |
| SOL-21 | Accepted: the existing timestamp predicate (missing, malformed, unzoned, future, stale) applies before a build (section 5). |

## 12. Round 3 BLOCKING findings

Each LES-side BLOCKING finding of `docs/integration/nexo-behaviour/reviews/round3/INDEX.md` and the section that now
settles it (here, or in the document named).

| Finding | Settled in |
|---|---|
| NEON3-1 | Section 2: `bridge_publication_id` is text `^[0-9a-f]{32}$`, never `uuid`; workbook 3.1. |
| NEON3-2, NEON3-3 | `admin-atlas-bridge.md` v1.7 (no restated schema; A6 to A10); workbook 3.0 and 3.2. |
| NEON3-4 | Workbook 3.1 and 3.7; `admin-atlas-bridge.md` A3. |
| NEON3-5, NEON3-6 | Section 3 blockers (workbook 6); the `conditions` key (section 1; `admin-atlas-bridge.md`, "Admin to Atlas"). |
| NEON3-7, ASTRA3-7 | Workbook 3.0, 3.1, 3.2, 3.6 (bounds of F6, copied, never clamped). |
| NEON3-8 | Section 3: `admin.publish_behaviour_dataset` refuses on any problem of `admin.behaviour_recheck`, unconditionally, never gated on `atlas_registry_revision`; section 9 tests it with the revision unchanged. |
| NEON3-9 | Section 4 step 4: signing runs the client-wide collision check of 0059 over the manifest's pseudonyms, read now. |
| ASTRA3-1 | Sections 2 and 3: the service attestation binds the frozen draw-to-visit manifest and its sha256 with the workbook's sha256; the publisher copies it and takes no manifest from the caller; signing re-checks that same manifest. |
| ASTRA3-2 | Sections 3 and 4: publishing and signing re-run the privacy checks on the attested version's actual values (pseudonyms against the 0059 check, conditions against the client's codes and terms). |
| ASTRA3-3 | Sections 4 and 5: the registry revision is a build-time gate only; signing compares the Admin's facts over the manifest and never the revision, so both histories of the finding have one outcome. |
| ASTRA3-4 | Workbook 3.2 (Draws); section 3 (every eligible visit is a Draws row). |
| ASTRA3-5 | Workbook 3.5 (window settings per token). |
| ASTRA3-6 | Section 9 (the P3 test builds from the 1.7 input); workbook 8 and 13. |

IMPLEMENTATION findings of this document, settled here: ASTRA3-18 (section 2: `values_sha256` ignores draw and sample
ids), ASTRA3-27 (sections 6 and 9: the boolean predicates keep their type; the golden test compares decisions). Left for
phase P3:
- NEON3-15: `admin.nexo_behaviour_dataset`, `admin.nexo_behaviour_datasets_for_caller` and
  `admin.is_nexo_behaviour_object` get the live-study check that `admin.nexo_behaviour_dataset_for_caller` applies (the
  lipid lookups stay as they are, G1).
- ASTRA3-8: signing and publishing take the locks that serialise them with a concurrent exclusion, archive or pseudonym
  change of a manifest visit (for example the patient-then-visit locks every visit writer takes, `0055:130-131`), with a
  PGlite test of the race.
- ASTRA3-9: the build gets pseudonyms without writing a protected table from the snapshot call (assign first, through
  `admin.assign_client_pseudonyms`, then snapshot), and the snapshot returns every input the allocator needs.
- ASTRA3-19: the snapshot tells a token of another study from a token no visit holds (`admin-atlas-bridge.md` A5, R6).
- ASTRA3-20: the P3 test exercises the real study joins (direct order, derived sample, several paths to one visit,
  archived-only paths) and passes an explicit "now" to the freshness gate.
- ASTRA3-21: listing and opening agree on archived studies and on the `released_at` of unsigned versions.
