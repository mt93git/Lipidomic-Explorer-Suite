// The study designs Nexo's design route knows (nexo-api POST /design `type`), in the words every screen shows: Prepare,
// the Design dialog and Analysis settings. The raw values go on the wire only.
export type Relationship = 'independent' | 'paired';
export const relationshipLabels: Record<Relationship, string> = { independent: 'Independent experimental units', paired: 'Matched or repeated measurements' };
/** followUp: a patient follow-up goes with the design (Prepare): paired then reads as the same patient over time. */
export const relationshipLabel = (value: string, followUp = false) =>
  value === 'paired' && followUp ? 'Paired (same patient over time)' : relationshipLabels[value as Relationship] ?? value;
