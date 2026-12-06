# Brief U3 · Patient page: exclude a tube from the Atlas with a reason, and request it for Lipidomics

Read `docs/admin/ux-sweep-20261204/CONTEXT.md` first. Asked for by the people using the patient page ("Tubes by day") on
2026-12-04. Base: the branch that already has U2 (comments). Investigate first, then build the Admin side.

## Investigate (answer these in your final message, with `path:line`)
1. How a tube's requests are stored ("Requested for": Behaviour Atlas, Partner centre): table, allowed values, who can
   change them, what "Remove the Atlas request" does to the row and to the Atlas token.
2. What the Atlas reads from the Admin about a tube (`admin.atlas_expectations` and the migration that defines it), and
   what happens on that side when a request is removed after a file was already named with the token.
3. How a tube becomes samples of an order today ("not split yet", Sample registry, studies), and whether anything already
   marks a tube as wanted for a lipidomics order.

## Build
**A. "Exclude from the Atlas"** on a tube that has an Atlas request.
- It asks for a justification before doing anything: a short list of reasons (Sample not usable · Wrong tube or label ·
  Protocol not followed · Withdrawn · Other) and a required note of at least 10 characters, refused by the existing
  record-number check. Second step to confirm.
- The exclusion is recorded, never deleted: reason, note, who, when. The tube then shows "Excluded from the Atlas: <reason>"
  with the note, who and when, and "Include again" (which asks for a note too and keeps both in the history).
- Decided by the project owner (2026-12-04): the exclusion is a mark in the Admin only. The token is kept and what the
  Atlas reads (`admin.atlas_expectations`) does not change at all: no new field, no changed row. Do not touch that
  function or the Atlas app. The mark is for the people reading the patient page.
- One control, not two: decide from what you found whether "Remove the Atlas request" should stay for a request made by
  mistake before any file exists, and "Exclude" for everything else, or whether one of them is enough. Say what you chose.

**B. "Request for Lipidomics"** on a tube.
- A tube can be requested for Lipidomics after it was received, from the patient page, by the roles that can receive a
  tube, with who and when; and at reception, as a third choice under "For". It shows in "Requested for".
- It only records the request. Registering the derived samples in an order stays where it is (Sample registry). If the
  investigation shows a tube is tied to orders in another way, follow that way and say so.
- If the allowed values live in the database, add them in a NEW migration with its test.

## Rules
Tests first for A and B (vitest and Testing Library; `db/admin` vitest for migrations). Demo store and live path behave the
same. Every UPDATE and DELETE has a WHERE. Reuse existing styles; one filled button per state; nothing scrolls sideways at
390 px. Files: the patient page and its components and actions, `src/components/receive-tube.tsx` (the third choice under
"For" only), the data module and demo store they use, new migrations and tests. Nothing under the Atlas, Nexo or deploy.

## Done when
`npx tsc --noEmit` and `npx vitest run` pass in `frontends/admin`, `npx vitest run --maxWorkers=2` passes in `db/admin`,
and your final message has the three investigation answers, the files, the summary lines and your decisions.
