// The catalogue a copy to another tab (or a duplicated tab) needs to recreate Team cards on the API. A behaviour board has
// no Team card (its cards are local nodes, behaviour/catalog.ts), so it never asks Team's /catalog (decision G7.3); a lipid
// board asks exactly as before.
import type { CatalogEntry, Session } from '../api/types';
import { isBehaviourSession } from '../behaviour/session';

export async function copyCatalog(session: Pick<Session, 'dataset'>, load: () => Promise<{ outputs: CatalogEntry[] }>): Promise<CatalogEntry[]> {
  if (isBehaviourSession(session)) return [];
  return (await load()).outputs;
}
