// Nexo's own cards (local nodes): the follow-up cards (followUpCharts/model.ts) and the behaviour cards
// (behaviour/catalog.ts). The canvas places them itself, never asks Team for them, and keeps them in Nexo's checkpoint
// member (followUpCharts/checkpoint.ts). For any other source this answers false, exactly as chartKind did before.
import { chartKind } from './followUpCharts/model';
import { behaviourKind } from './behaviour/catalog';

export const isLocalChart = (source?: string) => !!chartKind(source) || !!behaviourKind(source);
