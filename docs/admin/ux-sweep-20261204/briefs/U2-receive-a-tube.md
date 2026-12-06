# Brief U2 · Receive a tube: a clear end, kind first with a suggested number, and a note

Read `docs/admin/ux-sweep-20261204/CONTEXT.md` first. This comes from the first real use of the screen (2026-12-04): the
person recorded a tube, saw no way to finish, used the label again and recorded a second reception of the same draw.

## 1. A clear end after recording
After Confirm the screen shows "Last recorded", the Atlas token with Assay and Conditions and the file name, but nothing
says "you are done" and no button closes the step.
- Show the result as its own finished state: a heading "Tube recorded", what was recorded (patient or donor, day,
  reception date, requested for), and the Atlas block when there is one.
- Whatever is typed in Assay and Conditions must have an explicit button to save it ("Save") with a visible "Saved"
  confirmation; read how it is stored today and keep that storage.
- Two buttons end the step: "Receive another tube" (primary; clears the label area and moves focus to the first field)
  and "Open <code>" (secondary; the patient page). While the finished state is shown, the label field and its buttons are
  not shown, so a second reception cannot be recorded by accident.
- A second reception of the same draw stays possible, but only on purpose: when the label read matches a draw already
  received today, the confirm step says so before Confirm ("Already received today: this records a second tube of the
  same draw") instead of after.

## 2. Kind first, then a suggested number
- Before the label, one choice: "Patient" or "Donor" (two options, no default until the client has history; then the kind
  of the last reception of that client is preselected).
- With the kind chosen, suggest the next code as one click, like the day suggestion: "Use suggested: Donor-25". The
  suggestion is the prefix most used for that kind in this client, with the highest number recorded plus one, keeping the
  client's zero padding. No history for that kind: no suggestion, the placeholder shows the pattern.
- Typing, scanning and the photo keep working exactly as today and always win over the suggestion. Every path still goes
  through the same confirm step. A code whose prefix contradicts the chosen kind is not refused: the confirm step shows
  what was read and the person decides.
- Find out from the code whether the app stores a kind for a patient. If it does, use it. If it does not, derive it from
  the code's prefix ("Donor" in any case = donor, anything else = patient), add no column for it, and say so in your
  final message.

## 3. Comments, on the patient page
The people using it asked for comments where the tube is looked at afterwards: the patient page, "Tubes by day".
- Each tube there gets "Comments": an optional text (one line growing to three, 280 characters) with the hint "No names
  or record numbers." and its own "Save" button, shown under the tube's line with who wrote it and when. The roles that can
  receive a tube can edit it. It is refused with the app's existing record-number check, without repeating what was typed.
- Receive a tube offers the same field once, in the finished state ("Add a comment"), so something noticed on arrival can
  be written without leaving; it is the same stored text.
- If the tube has no column for it, add ONE new migration in `db/admin/migrations/` (next number, existing files
  untouched): nullable text with a length check, plus who and when, under the access rules the row already has, with its
  test in `db/admin/test/`. Check every UPDATE and DELETE you write has a WHERE: the API role refuses statements without
  one, also inside functions. Tell the coordinator the migration exists: it is rehearsed before any deploy.

## Rules
Tests first for each of the three parts (vitest and Testing Library; `db/admin` vitest for the migration). The demo store
must behave the same as the live path. Reuse existing styles; one filled button per state; at 390 px nothing scrolls
sideways. Files you may touch: `src/components/receive-tube.tsx`, `src/components/label-capture.tsx`,
`src/components/receive-tube-panel.tsx`, `src/app/(workspace)/receive/` (page and actions), the patient page for showing
and editing the note, the data module and demo store they use, the new migration and tests.

## Done when
`npx tsc --noEmit` and `npx vitest run` pass in `frontends/admin`, `npx vitest run --maxWorkers=2` passes in `db/admin`
if you added a migration, and your final message lists files, summary lines and decisions. No Playwright, no dev server.
