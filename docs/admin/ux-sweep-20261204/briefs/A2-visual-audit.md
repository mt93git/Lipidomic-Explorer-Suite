# Brief A2 · Visual audit of the screenshots (read-only)

Read `docs/admin/ux-sweep-20261204/CONTEXT.md` first (the bar has eight points), then `README.md` and `screens.json` in the
same folder, then LOOK at the images in `screenshots/` (`current-<group>-<scene>-<1440|390>.png`, demo mode, synthetic
data). Also read `audit-code.md`: do not repeat its findings; add what only the eye finds, and say where you disagree.

Look at every 390 px image and at least the 1440 px image of each scene's first state. Judge each screen against the bar:
1. Hierarchy: is there one primary action, is the most important thing the most visible, how many filled buttons.
2. Density and calm: crowded areas, competing borders and boxes, text walls, labels and help text that could go.
3. Consistency between screens: page headings, panels, tables, forms, empty states, notices, spacing rhythm.
4. Phone: sideways overflow, cramped controls, the menu, tables, what falls below the fold that should be above.
5. Typography and colour: sizes below 12 px, low contrast, colour used alone for meaning, too many type styles.
6. States: what a first-time person sees on an empty screen and whether the next step is obvious.

Output (your final message, nothing written to disk): a table of at most 30 findings ranked by impact, with `ID` (A2-01...),
`Screens` (file names), `What the eye meets`, `Change` (the smallest one, in words precise enough to implement),
`Effort` (S, M, L); then "Five changes that would most change how the app feels"; then "Disagreements with audit-code.md".
Only findings you saw in a named image. Plain English, short sentences.
