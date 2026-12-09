import type { Screen } from './model';
/** Per-screen tips. Data, Review and Canvas are copied verbatim from Team's reviewed guidance,
 *  www/team/js/companion_guidance_data.js (analyst branch, `tips`: data-metadata, review, canvas). Start keeps Team's
 *  title (data-choice) in Nexo's Home words (ui/entry/StartScreen.tsx: Continue, Open, Prepare): Team's text names its
 *  own "Open latest" and new matrix, which Nexo's Home does not have.
 *  Team has no Inspector entry: that tip and the welcome bubble are the approved prototype's text
 *  (docs/integration/nexo-companion/prototype.html). */
export const tips: Record<Screen, { title: string; text: string }> = {
  start: { title: 'Choose how to begin', text: 'Continue where you left off or open a project. To start a new one, prepare a released dataset.' },
  data: { title: 'Add sample labels', text: 'Check that each sample has the right group. If the same participant appears more than once, record it: repeated participants change which tests are valid.' },
  review: { title: 'Review your data', text: 'Move the detection slider to keep lipids measured in enough samples; the PCA updates. Click a point to inspect a sample before excluding it.' },
  canvas: { title: 'Arrange your plots', text: 'Select a card to style it, read its data, or ask me to explain it. Finished plots go into the figure page.' },
  inspector: { title: 'Statistics', text: 'Choose PC1, the groups and the test, then Plot on canvas to add the PCA score figure with its group table.' },
};
/** The tips of a behaviour dataset's screens (decision G7.3): what its Prepare, quality check, canvas and Stats tab do,
 *  with nothing about lipids or statistical tests. Start is shared by both kinds and keeps its tip. */
export const behaviourTips: Record<Screen, { title: string; text: string }> = {
  start: tips.start,
  data: { title: 'Check the behaviour dataset', text: 'Groups come from the Atlas diagnosis rule and each patient counts once in a condition. Draws without behaviour are listed with their reasons.' },
  review: { title: 'Check cells and minutes', text: 'Samples with few cells are marked low and kept in every median. The table lists every flagged sample.' },
  canvas: { title: 'Arrange your plots', text: 'Select a card to choose its behaviour, condition or patient, read its median and range, or export its data.' },
  inspector: { title: 'Median and range', text: 'Stats lists each group or day with its n, median and range (min to max), and what is counted apart.' },
};
/** The tips of a screen's dataset kind; a lipid screen keeps Team's. */
export const tipsFor = (behaviour: boolean) => behaviour ? behaviourTips : tips;
export const welcome = { title: "Hi, I'm your lab guide", text: "Open a saved board or upload a matrix to start. I'll stay nearby; click me any time." };
