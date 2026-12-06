# Before any client gets Nexo: privacy checklist

Items of the independent review of 2026-12-05 (third round, on migration 0058) that were deferred, and their closure.
All eight are closed in code with tests (migrations 0059 and 0060); a second independent check re-ran its own
synthetic reproductions and confirmed each one. The operational step at the end is in place too. Paths are relative to the repository root.

## Closed

- [x] **Review 1 — other metadata columns could carry a patient identifier.** One pre-attestation check shared by both
  builders reads every client-readable text cell for the client's patient codes and its own patient terms; each
  exception (FullName, pseudonym, day label) holds only in its own field; free-form terms are found inside longer text,
  including codes that contain a colon. A version whose attestation predates the scan cannot be signed or released.
  `frontends/admin/src/lib/identifier-check.ts`, `db/admin/migrations/0059_client_publication_checks.sql`.
- [x] **Review 2 — a checkpoint could expose a legacy source.** R records the source dataset with each checkpoint and
  enforces it on list, download, restore and every later request to a restored session; a checkpoint without a
  recorded source is staff-only; Collab uses R's recorded source when its SQLite row is gone.
  `frontends/nexo-api/storage.R`, `frontends/nexo-api/session.R`, `frontends/nexo-collab/src/versions.mjs`,
  `frontends/nexo-collab/src/projects.mjs`.
- [x] **Review 5 — releases and uploads could report success while clients saw nothing.** Pre-0058 builds cannot be
  signed or released ("Build a new version first"); the upload form makes staff choose between an order file and the
  current dataset version, and refuses a version that stopped being current. `frontends/admin/src/lib/data/release.ts`,
  `frontends/admin/src/lib/data/deliverables.ts`.
- [x] **Review 7 — one person could receive two pseudonyms.** The allocator records a sample term against its patient's
  number before numbering term-only entries and refuses conflicting associations. `admin.assign_client_pseudonyms`
  (0059), `frontends/admin/src/lib/data/pseudonyms.ts`.
- [x] **Review 9 — signature text and uploaded files sat outside validation.** Signature notes and retraction reasons
  are staff-only (column privilege, read through `admin.signature_notes`); clients see signatures only of versions they
  can see; a lab file attached to a dataset version needs its own staff confirmation that it carries no patient codes or
  client patient terms. 0059.
- [x] **Quick check 2 — staff could not rebuild a retired-source board.** `admin.nexo_dataset_reopen` (0060, audited,
  staff only, `nexo_reader` only) and a five-minute Storage window let lab staff reopen an existing board; Start opens it
  on the shared session; fresh loads and client members keep the released-only rule.
- [x] **Quick check 5 — concurrent intake could add a colliding term before attestation.** The attestation RPC receives
  the pseudonyms used and rechecks current codes and terms; order retries rescan.
- [x] **Quick check 6 — a cached staff allow could survive a downgrade.** Collab and R allow or cache an answer only if
  its user, view and client scope match the current caller.

## Operational step (done)

- [x] Run the client-facing Nexo API with `LIPIDOMIC_ADMIN_REQUIRE_USER=1` (scoped mode). Without it the public
  checkpoint routes keep shared mode and the per-caller checks above do not apply. Checked on 2026-12-05 on the lab
  server: the environment files of the production API (`lipidomic-api.service`) and the staging API
  (`nexo-admin-staging.service`) set it, and both running processes carry it. Keep it set in any new deployment.

## Known limits (accepted, fail closed)

- A very short client patient term (one letter) can match inside ordinary text and hold a build until it is renamed.
- When a patient's number is kept under a sample term key, a later stand-alone entry with the patient's code gets a new
  number; a build that brings both together is refused, so no second pseudonym is published silently.
- Study datasets have no signing step: an attestation recorded before 0059 for a not-yet-published study version is
  still accepted by `publish_study_dataset` (narrow window; none exists in production).
