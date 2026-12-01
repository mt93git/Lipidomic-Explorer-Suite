import { expect, it, vi } from 'vitest';
import { followUpChange, sessionCatalog } from './followUp';
import { request } from '../api';
import type { Session } from './types';
import { invalidateAnalysis } from '../analysisGeneration';

vi.mock('../api', () => ({request:vi.fn(),getCatalog:async()=>({outputs:[]})}));
it('gates the Library on availability and shares the exact change request across cards until analysis changes', async () => {
  const session = {sessionId:'follow/up'} as Session, route = '/sessions/follow%2Fup/followup';
  const query = {level:'class',reference:'BL',test:'wilcoxon'};
  const info = {available:true,reference:'BL',revision:'r1'};
  const change = {...query,correction:'BH',rows:[],provenance:{source:'nexo-api follow-up',revision:'r1',scale:'log2'}};
  vi.mocked(request).mockResolvedValueOnce(info).mockResolvedValueOnce(change);
  expect((await sessionCatalog(session)).outputs.map(o=>o.group)).toEqual(['Follow-up','Follow-up']);
  const [a,b] = await Promise.all([followUpChange(session,'class','wilcoxon'),followUpChange(session,'class','wilcoxon')]);
  expect(a.changes).toBe(change); expect(b.changes).toBe(change);
  expect(vi.mocked(request).mock.calls).toEqual([[route],[route+'/change',query]]);
  invalidateAnalysis(session.sessionId); vi.mocked(request).mockResolvedValueOnce({...info,available:false});
  expect((await sessionCatalog(session)).outputs).toEqual([]);
});
