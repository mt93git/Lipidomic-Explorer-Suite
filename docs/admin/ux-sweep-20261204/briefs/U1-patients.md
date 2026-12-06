# Brief U1 · Patients reachable from the menu and from the client page

Read `docs/admin/ux-sweep-20261204/CONTEXT.md` first. Approved by the project owner on 2026-12-04.

## Problem
Patients (and their visits and tubes) exist in the Admin, but the only way to see them is Receive a tube → pick the client →
the side panel "Patients of <client>". Clients, the client page, Pipeline, Sample registry and the header search show nothing
about them, so a person who opens the Admin to look at what is loaded finds nothing.

## What to build (lab staff only; the client zone gains nothing)
1. **A Patients page, `/patients`**, with a sidebar entry "Patients" under "Clients", right after "Clients".
   - It follows the client scope chosen in the header. With one client: that client's patients. With "All clients": one
     section per client that has patients, in the order Clients uses.
   - Per client: the heading with the client's name and "N patients", then one row per patient with: the code (a link to the
     existing patient page, the same link the Receive a tube side panel uses), its visit days and tubes written exactly as
     that side panel writes them, and the clinical status exactly as the patient page words it. Same order as the side panel.
   - A single text field "Filter by patient code" above the list, shown when there are more than 20 patients in view; it
     filters as you type, ignores case, and says "No patient matches." when nothing is left.
   - `?client=<id>` selects one client's section (used by the link from the client page).
   - Empty state: "No patients yet. The first tube received creates one." with a link to Receive a tube.
2. **Client page (`clients/[id]`)**: a "Patients" panel placed with Users and Orders: "N patients", the first 8 codes as
   links, and "See all N patients" linking to `/patients?client=<id>`. With none: the same empty state as above.
3. **Clients list**: a "Patients" count column before "Open orders".
4. **Receive a tube**: its side panel heading gains a quiet "See all" link to `/patients?client=<id>`. Nothing else changes there.

## How
- Reuse the data the Receive a tube side panel already loads and the status the patient page already computes; find them
  from `src/components/receive-tube-panel.tsx`, `src/app/(workspace)/receive/page.tsx` and
  `src/app/(workspace)/patients/[pseudonym]/page.tsx`. If one function has to serve several clients at once, extend it in
  the same data module and in the demo store, so demo mode shows the same thing. No migration, no new SQL function.
- Guard the page exactly as the patient page is guarded (same roles, same redirect). A client-zone user must get what they
  get today on a lab page.
- Reuse existing list, panel and empty-state styles. No new colour or size. At 390 px the page must not scroll sideways.
- Files you may touch: the sidebar source, `src/app/(workspace)/patients/page.tsx` (new) and a small client component for
  the filter if needed (new), `src/app/(workspace)/clients/page.tsx`, `src/app/(workspace)/clients/[id]/page.tsx`,
  `src/components/receive-tube.tsx` (the heading link only), the data module and the demo store those pages use, and tests.

## Tests first (they must fail before the change)
- Patients page: one client in scope lists its patients with the right links, days, tubes and status; "All clients" shows
  one section per client with patients and none for a client without; the filter narrows and shows "No patient matches.";
  empty state with its link.
- Sidebar: "Patients" is there for lab staff and not for a client-zone user.
- Client page: the panel shows the count, eight links at most and "See all"; Clients shows the count column.
- A client-zone user asking for `/patients` gets what the patient page gives them today.

## Done when
`npx tsc --noEmit` and the whole `npx vitest run` pass in `frontends/admin` (paste the summary lines), and your final message
lists the files changed and anything you decided. Do not run Playwright or a dev server.
