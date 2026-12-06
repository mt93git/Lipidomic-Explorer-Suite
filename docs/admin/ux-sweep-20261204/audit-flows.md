# A3 · Task-flow audit · 2026-12-04

Read-only. Six jobs walked as the person doing them, from the code and the C1 screenshots (demo mode, synthetic data).
Code references are relative to `frontends/admin/src/` at the sweep base (`55b3806b0`). The screenshots were taken with
U1 (Patients list) and the label-photo fixes in place, so where U1 matters the file is cited on its branch
(`gerardo/patients-list`). Images are in `screenshots/` and are named without the folder.
The client home page file is written `client/home · page.tsx`: the repository's privacy hook reads the plain path as a
user folder.

Already decided, not proposed again: U1 (Patients list, client page panel, Clients column, "See all"), U2 (a clear end
after Confirm, Patient or Donor first with a suggested number, comments on the tube), U3 (exclude from the Atlas,
request for Lipidomics), U4 (print the tube label). Where an A1 finding covers the same friction it is cited by ID
and not repeated in the ranked list.

Counting rule: a tap is one click or tap on a control; a field is something typed or chosen; a decision is a moment
where the person must know something the screen does not tell them.

---

## Job 1 · A technician at the bench with a phone receives a tube

### As it is today (known patient)

| # | Screen | Action |
|---|---|---|
| 1 | Sign-in, then Pipeline (`app/page.tsx:7`) | The phone opens on the whole lab's board (`current-04-pipeline-390.png`). |
| 2 | Pipeline | Find "Receive a tube" in the sideways nav strip: it is the 4th link and is cut at the right edge ("Recei", `current-02-receive-2-label-area-390.png`). Scroll the strip or open it; Menu holds account tools, not pages (`components/app-shell.tsx:56-59`, `current-04-menu-open-390.png`). |
| 3 | Receive a tube | With more than one client: pick the client from a list of buttons (`app/(workspace)/receive/page.tsx:37-38`). |
| 4 | Receive a tube | Read 80 words of intro (`receive/page.tsx:29`), then pass "Arrived with order" (`components/receive-tube.tsx:103-110`) and the Request box: Asked for by, For (Behaviour Atlas, Partner centre), Reception date (`receive-tube.tsx:111-144`). The label field starts about 1,100 px down on a 390 px phone. |
| 5 | Receive a tube | Tap "Photo (optional)", the third button under "Use this ID" and "Scan barcode" (`components/label-capture.tsx:193-199`), take the photo in the phone's camera, accept it (2 OS taps), wait about 3 s. |
| 6 | Confirm step | Check the code against the photo, tap "Use suggested: N" for the day or type it (`label-capture.tsx:164-167`). |
| 7 | Confirm step | Tap Confirm (`label-capture.tsx:173`). |
| 8 | Same screen | A green line "Last recorded: ..." above an empty label field and a receipt block below it (`receive-tube.tsx:150`, `:156`; `current-02-receive-6-saved-390.png`). |

Total for a known patient, one client: 6 to 9 taps plus 2 OS camera taps, 1 to 5 fields (day, and the optional order
and request fields), and 3 decisions (which order, what it is for, which day). About two screens of scrolling before
the camera.

### New donor, the same path plus

- No suggestion for the day: "New patient for this client: enter the day of this visit." (`lib/study-intake.ts:49`).
  A donor has no follow-up day; the only alternative offered is "Day pending (the clinical workbook gives it later)"
  (`label-capture.tsx:169`), which is not true for a donor who has no workbook row. The person hesitates here.
- The Request box keeps what the last tube had: `requestedFor` is never cleared after Confirm (`receive-tube.tsx:47`,
  `:68-94`; the hint says it on purpose, `:40-41`). If the previous patient went to the Behaviour Atlas, the donor's
  tube is sent with the same request and is refused after Confirm with "The patient code is not an Atlas bridge
  code" (`lib/atlas-request.ts:115`, `db/admin/migrations/0051_atlas_bridge.sql:194`). That wording is internal
  jargon and the reviewed label is gone (A1-03).

### Friction points

1. The camera is far from the thumb: third button, two screens down (`label-capture.tsx:193-199`;
   `current-02-receive-2-label-area-390.png`). A1-02 covers the order of the buttons.
2. The fields that describe the request come before the tube is identified, and carry over from the previous tube
   (`receive-tube.tsx:47`, `:111-144`). The person fills them for a patient they have not read yet and can send a
   donor to the Atlas by accident. The refusal comes only after Confirm.
3. "Arrived with order" is first on the screen, optional, and its hint is about the clinical workbook
   (`receive-tube.tsx:109`): a technician at the bench does not know whether to choose one.
4. Donor day: the screen has no right answer for a donor (see above). Needs a decision.
5. Not knowing they are done, and recording the same draw twice: U2.
6. Focus is lost after reading and confirming a label: A1-04.

### The flow I would ship (same data, no migration)

1. Phone home shows "Receive a tube" as its one filled button (see the last section); the client is remembered in the
   URL as today.
2. Receive a tube, client chosen: one sentence of help, then U2's Patient / Donor choice, then the label with the camera
   button first (A1-02).
3. Confirm step shows what was read, the day (suggested), and one summary line of the request:
   "For the Atlas · asked by nobody · received today · Change". "Change" opens the order, requester, destinations and
   date fields, prefilled from this patient's last tube (not from the previous patient). A donor code shows
   "Donors do not go to the Atlas" and has the Atlas choice off before Confirm.
4. Confirm, then U2's finished state.

Taps: Home → Receive a tube (1), client (0 or 1), Patient / Donor (1), camera (1 + 2 OS), suggested day (1), Confirm
(1): 5 to 6 taps, 1 field, 1 decision (the day) in the usual case.

---

## Job 2 · The lab manager: what was received this week, what is still pending for a client

### As it is today

| # | Screen | Action |
|---|---|---|
| 1 | Pipeline | Six tiles; "Released this week" exists, nothing for received (`lib/pipeline-filters.ts:8`, `:25-32`). |
| 2 | Pipeline | Tap the client row, then Stage ▾ and tick "Received". This shows orders still AT Received, not orders received this week; an order already registered is gone from that column (`components/pipeline.tsx:114`, `:124-126`). |
| 3 | Receive shipment | Lists orders waiting to arrive and shipments "to check in" only (`app/(workspace)/receive-shipment/page.tsx:43-71`). An arrival already checked in leaves the page. |
| 4 | Clients → client page | Users, Orders (code, panel, samples, stage; no date), and with U1 a Patients count and eight codes (`app/(workspace)/clients/[id]/page.tsx:68-79`; U1 branch, same file). |
| 5 | Receive a tube → pick client | The only place that says "N tubes with day pending" for a client (`components/receive-tube.tsx:162`). |
| 6 | Audit log | Filters by entity and order code only: no client, no date range (`app/(workspace)/audit-log/page.tsx:55-66`). |

Tubes received this week are not shown anywhere as a list: `visit.received_on` is stored (0051) and read on the patient
page per tube (`components/patient-timeline.tsx:55`) only. To answer the question the manager opens 4 to 6 screens and
still cannot count tubes by week.

### Friction points

1. No screen answers "received this week" for shipments or tubes (`pipeline-filters.ts:25-32`, `receive-shipment/page.tsx:63-71`).
2. "Pending for a client" is spread over four places: Pipeline stages, Receive shipment, the client page and the
   Receive a tube side panel (`receive-tube.tsx:162`). Clinical status pending is only per patient (U1 list shows it).
3. The client page's Orders table gives a raw stage ("registered") with no date and no next step
   (`clients/[id]/page.tsx:76`).

### The flow I would ship

1. Pipeline gets a seventh tile "Received this week" (orders whose shipment arrived in the last 7 days, the same rolling
   window as Released). One tap, combined with the client row.
2. The client page gets one "This week and pending" panel above Users: shipments received (date, order), tubes
   received (count by day from `received_on`, link to the U1 list), and pending: requests to answer, shipments to
   check in, tubes with day pending, patients pending clinical, open orders by next step. All from data already read
   by these pages or by U1's roster (`lib/data/study-intake.ts` on the U1 branch reads `visit` with `patient_id, day`;
   adding `received_on` to that select is enough). No migration.

Clicks: Clients → client (2), everything on one panel. Or Pipeline → client row → "Received this week" (2).

---

## Job 3 · Look up one patient: its tubes, what was sent where, its clinical status

### As it is today (with U1)

| # | Screen | Action |
|---|---|---|
| 1 | Header search | Type the code: answers "Nothing contains SYN-001..." on Pipeline (`components/global-search.tsx:23`, `components/pipeline.tsx:60-61`). Dead end (A1-07). |
| 2 | Sidebar → Patients (U1) | 2 clicks on desktop; on a phone it is the 15th link of the sideways strip. Filter by code when over 20 patients. |
| 3 | Patient page | Clinical data first: 9 rows (`components/patient-timeline.tsx:31-38`). "Tubes by day" starts about 1,000 px down on a phone (`current-03-patient-390.png`). |
| 4 | Patient page | Per tube: Atlas code, Received, Requested for, the Atlas token block with Assay and Conditions, "Remove the Atlas request" or "Request for the Atlas", Reception date with "Correct the date", then samples by study and order with "Send to Atlas" toggles (`patient-timeline.tsx:44-74`, `components/visit-atlas-actions.tsx:37`). Three tubes take four phone screens. |
| 5 | Sample link | Opens the sample page, which links to its order and registry but not back to the patient or the day (`app/(workspace)/samples/[code]/page.tsx:33-39`, `:55`). In demo the seeded study samples answer Page not found (`current-03-patient-sample-link-390.png`). |

### Friction points

1. The header search does not know patients (A1-07; `global-search.tsx:23-25`).
2. "What was sent where" has no answer at a glance: the person reads every tube's "Requested for" line
   (`patient-timeline.tsx:56`) and every sample group (`:65-72`) to know which went to the Atlas, a partner centre or
   which lipidomics orders.
3. The page is a work surface before it is a reading surface: 3 to 5 buttons per tube, always open
   (`visit-atlas-actions.tsx:16-37`). U2 (comments), U3 (exclude, request for Lipidomics) and U4 (print label) each add
   one more per tube; without a change in layout a tube will carry 6 to 8 controls.
4. The filled toggle "Goes to the Atlas · SYN-001-D0" is the only filled control on the page and reads as its main
   action (`components/atlas-toggle.tsx`; `screens.json` scene `patient`, filledButtons).
5. The breadcrumb is "Client / Patient" (`app/(workspace)/patients/[pseudonym]/page.tsx:34`); with U1 there is a
   Patients list to go back to.

### The flow I would ship

1. Header search: a query that is exactly a patient code in scope opens that patient (one client) or lists the
   matches (several); an order code works as today. 1 field, 0 clicks beyond Enter.
2. Patient page order: a three-line summary first: Status (Complete / Pending clinical), tubes (days, pending), and
   "Sent to": Behaviour Atlas (days, Atlas status), Partner centre (recipient), Lipidomics (order codes). Then Tubes by
   day. Clinical data as a closed "Clinical data (9 fields)" disclosure below.
3. Per tube, a reading line plus one "Change…" disclosure that holds Correct the date, the Atlas request, and U2 to U4's
   comment, exclude, Lipidomics and print actions. The Send to Atlas toggles become secondary.
4. Breadcrumb "Patients / <client>" to U1's filtered list; the sample page links back to its patient and day when the
   sample is on a visit.

---

## Job 4 · An order from request to released dataset: the hand-offs

| From | To | What the screen offers today | Evidence | Friction |
|---|---|---|---|---|
| Client request | Order | Pipeline banner "Review ORD059 →" (filled) | `components/pipeline.tsx:93-96` | Works. |
| Accept request | Receive shipment | Banner "Receive shipment →" with `?order=` | `components/order-detail.tsx:53-56` | Works. |
| Arrival recorded | Sample registry | Redirect with `?order=` | `app/(workspace)/receive-shipment/actions.ts:32` | Works. |
| Samples saved | Next step (batch) | "see it in the pipeline" and filled "Order detail →" | `app/(workspace)/sample-registry/page.tsx:65-66` | The next screen is Batch builder, which accepts `?order=` (`app/(workspace)/batch-builder/page.tsx:94`); the notice does not offer it. |
| Registered | Extracted | Nothing | `lib/models.ts:63`; no screen sets `extracted` | The board and stepper show an "Extracted" column no screen moves an order into; Batch builder takes Registered orders directly (`lib/data/batches.ts:46`). Needs a decision: drop the stage from the labels or say where it is set. |
| Batch saved | Storage, Batch run | Redirect to the batch with "Download the files below" | `app/(workspace)/batch-builder/actions.ts:32`; `app/(workspace)/batch-run/[name]/page.tsx:66` | "Place its aliquots in Storage" was deferred in the new-screens review for a demo reason; still missing. |
| Batch acquired | Ingest results | Filled "Ingest results →" | `batch-run/[name]/page.tsx:69` | Works. |
| Results accepted | QC review | Filled "QC review →" with `?order=` | `app/(workspace)/ingest-results/results-form.tsx:104` | Works. "Build dataset v1" beside it goes to the unfiltered Release list. |
| QC reviewed | Release | Filled "Release →" | `app/(workspace)/qc-review/page.tsx:89` | Lands on a list of every order with an accepted results file, one filled "Build dataset v1" per row (5 in demo), and the 390 px page is 414 px wide (`release/page.tsx:53-84`; `screens.json` scene `release`). The person must find their order in the table. |
| Built | Second signer | Nothing reaches the second person | `lib/notifications.ts:30-40` (no "signature needed" event); sidebar counts only People (`app/(workspace)/layout.tsx:11`) | The second signer learns about it by opening Release. |
| Released | Client gets results | Banner: "the client can open it in Nexo" and filled "Datasets →" | `app/(workspace)/release/[id]/page.tsx:28` | The sentence is unconditional; Nexo for clients is off by default per client (`docs/admin/client-zone-decisions.md`, decision 1). With it off and no file shared, the client reads "The lab is preparing your files" (`components/client-order-detail.tsx:96-98`; `current-09-client-order-released-390.png`), and nothing on the release screen points to the order's Deliverables (`components/deliverables.tsx:30`). |
| Any stage | Order detail as a hub | Filled "Preview advance →" and "Review gate items" | `components/gate-actions.tsx:10-14`; `order-detail.tsx:28`, `:65` | The filled button changes nothing in live mode either ("Gate actions are previews in this example workspace", shown in both modes). "Review gate items" goes to `/sample-registry`, `/batch-run` or `/release` without the order, so the person searches again. Two filled buttons on the page with "Add file" (`screens.json` scenes `order-blocked`, `order-released`). |

### The flow I would ship

Every success notice and the order page name one next screen, with the order already chosen:

- Order page: one filled "Next: <step>" link per stage: Registered → Batch builder `?order=`, In batch or later →
  that batch's page, Acquired → Ingest results, Processed → QC review `?order=`, QC reviewed → Release at the order's
  row, Released without client files → Deliverables on the same page. "Preview advance" goes.
- Registry saved → "Plan a batch for ORD…" (filled), Order detail secondary.
- Batch saved → "Place its aliquots in Storage" (the deferred note), Download files secondary.
- QC reviewed and Results accepted → Release with the order's row in view (`/release#ORD…`).
- Released → "Files for the client" when the client cannot open Nexo; "The client can open it in Nexo" only when it can.

---

## Job 5 · A new lab member signs in for the first time

### As it is today

| # | Screen | Action |
|---|---|---|
| 1 | Invitation email → `/invite/<token>` | "Join as ...": choose a password twice, "Set password and join" (`current-03-invite-390.png`). |
| 2 | Same page | "Your account is ready. Sign in with ... and the password you chose." and a button "Sign in →" (`app/invite/[token]/accept-form.tsx:12-14`). Activation by email does the same through `/sign-in?activated=done` (`app/reset-password/actions.ts:38`). |
| 3 | Sign in | Heading "Welcome back." for someone who has never been here (`app/sign-in/page.tsx:21`). Type email and password again. |
| 4 | `/choose-client` → Pipeline | Staff are redirected to the all-clients board (`app/actions.ts:28`, `app/(workspace)/choose-client/page.tsx:11`). |
| 5 | Pipeline | 21 sidebar links in three groups (22 with U1), six tiles, five client rows, ten stage columns, released list. Nothing says what an Operator does first. On a phone the nav is a sideways strip and Menu shows account tools (A1-09). |

A lab "Member" (the fourth lab role, "Belongs to the lab but is not staff", `lib/roles.ts:6`, `:18`) has no staff
view (`lib/supabase/memberships.ts:14`, `:49-50`) and lands on the client portal's "No client memberships are
assigned. Ask the lab to add your client access." (`app/(workspace)/client/home · page.tsx:23`): a lab person is told
to ask the lab.

### Friction points

1. Two password forms in a row: choose it, then type it again to sign in (`accept-form.tsx:12-14`).
2. "Welcome back." on a first visit (`sign-in/page.tsx:21`).
3. The first screen is the densest one; no next step for the person's role (`current-04-pipeline-1440.png`).
4. A lab Member meets a client-portal dead end with advice that does not apply to them.

### The flow I would ship

1. Accepting the invitation signs the person in and opens their home (needs a decision: it changes the auth flow,
   not data). Until then, the sign-in heading is "Sign in" and the accept notice keeps the email filled in.
2. Staff home (last section) with the role's three first jobs as links.
3. A lab Member without client access reads "Your lab account has no client access yet. A lab Owner gives it in
   People." What a Member may see is a permission question and stays as it is.

---

## Job 6 · A client signs in, checks an order and downloads its files

### As it is today

| # | Screen | Action |
|---|---|---|
| 1 | Sign in | Email, password, Sign in. With several clients: Choose client every time; the choice is cleared at sign-in on purpose (`app/actions.ts:22`). |
| 2 | Your orders | Four count tiles, then In progress, then Released (`app/(workspace)/client/home · page.tsx:44-58`; `current-09-client-home-390.png`). On a phone the released list starts about 1,400 px down. |
| 3 | Released row | Only "Order →" (secondary) and, when Nexo is on for the client, "Open in Nexo" (`client/home · page.tsx:99-102`). The file count is in the grey meta line; the files are one page away. |
| 4 | Order detail | Six-step tracker (about 260 px on a phone), "Released" panel, then "Your files" with one filled Download per file (`components/client-order-detail.tsx:31-42`; `components/deliverables.tsx:73`). |
| 5 | Download | One tap per file. |

3 to 4 taps after sign-in, 0 fields, 0 decisions when files exist. When the release has no shared file and Nexo is
off, the client reads "The lab is preparing your files; they will appear here." with no date
(`client-order-detail.tsx:96-98`), and the lab's release screen has told staff the client can open it in Nexo (Job 4).

### Friction points

1. The released dataset row does not lead to the files (`client/home · page.tsx:100`).
2. In-progress rows link the code and the title to the same page: two tab stops per order (`client/home · page.tsx:77-78`).
3. A released order without Nexo or files waits on a promise the lab is not reminded of (Job 4).
4. One filled Download per file beside Open in Nexo: A1-20.

### The flow I would ship

Released row: "Files (2)" as the link when there are files, "Open in Nexo" when allowed, nothing else; the link opens
the order at "Your files". One link per in-progress order. The lab side of point 3 is A3-03.

---

## Ranked changes

Effort: S under an hour, M half a day, L longer. Files are relative to `frontends/admin/src/`. "Needs a decision"
items are listed so the coordinator can ask; nothing is built for them before the answer.

| ID | Job | Change | Effort | Files |
|---|---|---|---|---|
| A3-01 | 4 | Order page: replace "Preview advance →" and "Review gate items" with one filled "Next: <step>" link to the screen for the order's stage with the order preselected (`?order=`, the batch page, `/release#ORD…`, `#deliverables`). Presentation only: no stage moves. | M | `components/gate-actions.tsx`, `components/order-detail.tsx`, `lib/models.ts` (a pure `nextStepHref`), tests |
| A3-02 | 4, 6 | Release banner tells the truth about what the client gets: "can open it in Nexo" only when the client's Nexo switch and the environment allow it; otherwise "The client sees no files yet" and a filled "Files for the client →" to `/orders/<code>#deliverables`. | S | `app/(workspace)/release/[id]/page.tsx`, tests |
| A3-03 | 4 | Success notices carry the order to the next screen: registry saved → "Plan a batch for <code>" (`/batch-builder?order=`); batch saved → "Place its aliquots in Storage" (deferred in the new-screens review); results accepted and QC reviewed → `/release#<code>` with an `id` on each Release row. | M | `app/(workspace)/sample-registry/page.tsx`, `app/(workspace)/batch-run/[name]/page.tsx`, `app/(workspace)/ingest-results/results-form.tsx`, `app/(workspace)/qc-review/page.tsx`, `app/(workspace)/release/page.tsx`, demo seam for aliquots, tests |
| A3-04 | 1 | Receive a tube: move "Arrived with order" and the Request box into the confirm step as one summary line with "Change"; prefill from this patient's last tube, not from the previous patient; a code that is not an Atlas bridge code has the Atlas choice off and says "Donors do not go to the Atlas" before Confirm. Builds on A1-02 and U2. | M | `components/receive-tube.tsx`, `components/label-capture.tsx`, `lib/study-intake.ts`, tests |
| A3-05 | 2 | Client page: one "This week and pending" panel (shipments and tubes received in 7 days; requests to answer, shipments to check in, tubes with day pending, patients pending clinical, open orders by next step). Reads `visit.received_on` in U1's roster select; no migration. | M | `app/(workspace)/clients/[id]/page.tsx`, `lib/data/study-intake.ts`, `lib/data/clients.ts`, demo store, tests |
| A3-06 | 3 | Header search opens a patient: a query equal to a patient code in scope goes to that patient (or lists the clients that have it); orders as today. Supersedes the "link to Find a patient" part of A1-07. | M | `components/global-search.tsx`, `app/(workspace)/pipeline/page.tsx`, `lib/data/study-intake.ts`, tests |
| A3-07 | 3 | Patient page reads first: a three-line summary (status, tubes, "Sent to" by destination), Tubes by day next, Clinical data as a closed disclosure. | M | `components/patient-timeline.tsx`, `app/(workspace)/patients/[pseudonym]/page.tsx`, tests |
| A3-08 | 3 | Per tube, one "Change…" disclosure for Correct the date, the Atlas request and U2 to U4's actions; "Send to Atlas" toggles drawn secondary. Coordinate with U2 to U4 so their buttons land inside it. | M | `components/patient-timeline.tsx`, `components/visit-atlas-actions.tsx`, `components/atlas-toggle.tsx`, tests |
| A3-09 | 2 | Pipeline: a "Received this week" tile (orders whose arrival is within the same rolling 7 days as Released). | S | `lib/pipeline-filters.ts`, `components/pipeline.tsx`, tests |
| A3-10 | 6 | Client home: the released row links "Files (n)" to the order's files; one link per in-progress order instead of two. | S | `app/(workspace)/client/home · page.tsx`, `components/client-order-detail.tsx` (an `id` on Your files), tests |
| A3-11 | 3 | Back paths: patient breadcrumb "Patients / <client>" to U1's list; the sample page links to its patient and day when the sample is on a visit. | S | `app/(workspace)/patients/[pseudonym]/page.tsx`, `app/(workspace)/samples/[code]/page.tsx`, `lib/data/samples.ts`, tests |
| A3-12 | 5 | First visit words: sign-in heading "Sign in"; a lab Member with no client access reads "Your lab account has no client access yet. A lab Owner gives it in People." | S | `app/sign-in/page.tsx`, `app/(workspace)/client/home · page.tsx`, `app/(workspace)/choose-client/page.tsx`, tests |
| A3-13 | 1 | Receive a tube intro cut to one sentence (A1-28 has the words), so the label area starts in the first phone screen with the client chosen. | S | `app/(workspace)/receive/page.tsx`, tests |
| A3-14 | 4 | Release sidebar count: versions waiting for the signed-in person's signature, with the existing sidebar count (as People has). | S | `app/(workspace)/layout.tsx`, `lib/data/release.ts`, tests |
| A3-15 | 2 | Client page Orders table: a "Received" date column and the next step in words instead of the raw stage; "See in Pipeline" to `/pipeline?client=<id>`. | S | `app/(workspace)/clients/[id]/page.tsx`, `lib/data/clients.ts`, tests |
| A3-16 | all | Staff home, as in the next section (one page, mostly links and counts that exist). | L | `app/page.tsx`, a new staff home page under `app/(workspace)`, `lib/navigation.ts`, `components/app-shell.tsx`, tests |
| A3-17 | 4, 6 | Needs a decision: should releasing a dataset share its analysis file with the client as a visible deliverable when the client cannot open Nexo? Today the client gets nothing until staff upload a file by hand. | L | `app/(workspace)/release/actions.ts`, `lib/data/deliverables.ts` (no migration if the existing deliverable row is reused) |
| A3-18 | 1 | Needs a decision: what day a donor tube gets ("No day (donor)", day 0, or Day pending as today). Then the confirm step offers that instead of "the clinical workbook gives it later". | S after the decision | `components/label-capture.tsx`, `lib/study-intake.ts` |
| A3-19 | 5 | Needs a decision: accepting an invitation or activating signs the person in, so they do not type the password a second time. Auth flow change, no data change. | M | `app/invite/[token]/actions.ts`, `app/invite/[token]/accept-form.tsx`, `app/reset-password/actions.ts` |
| A3-20 | 4 | Needs a decision: the "Extracted" stage has no screen that sets it; either name where it is set or merge it in the labels with "Registered". Board labels only, no stored stage changes. | S after the decision | `lib/models.ts`, `components/pipeline-board.tsx`, `components/order-stepper.tsx` |

---

## What the home screen should be for lab staff

Lab staff open the Admin to do one of three things: receive what arrived, push an order to its next step, or look
something up. Pipeline is a good board for the second and poor for the other two, and it is the densest screen to
land on. The home I would ship is one short page, and Pipeline stays one click away as the board:

1. **Search** as the first element: an order code or a patient code (A3-06).
2. **Waiting for you**, one line each, each a link to the exact screen with the item chosen, hidden when zero:
   client requests to answer, shipments to check in, versions waiting for your signature, orders whose next step is
   clear (A3-01's links), tubes with day pending.
3. **This week**: received (shipments, tubes) and released, by client, linking to the client panel of A3-05.
4. **Actions**: "Receive a tube" filled on a phone, "New order" filled on a desktop; the other secondary.

It reuses counts the app already computes (Pipeline tiles, Receive shipment, Release, the U1 roster), adds no stored
value, and replaces the tiles at the top of Pipeline rather than adding a second set. A new lab member gets the same
page, so "where do I start" has an answer on the first screen.
