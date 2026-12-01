import { afterEach, expect, it, vi } from 'vitest';
import type { Session } from './types';

vi.mock('./adminToken', async importOriginal => ({
  ...await importOriginal<typeof import('./adminToken')>(), adminHeaders: async () => ({}),
}));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

it('sends the three follow-up requests with the contract methods and bodies, preserving nulls', async () => {
  vi.stubEnv('VITE_API_MOCK','0');
  const {followUpInfo, followUpChange, followUpTrajectories} = await import('./followUp');
  const provenance = {source:'nexo-api follow-up',revision:'r1',scale:'log2'};
  const replies = [{available:true,reference:'BL',revision:'r1'}, {rows:[{p:null,q:null}],provenance},
    {points:[{patient:'p.1',day:null,change:null}],provenance}];
  const calls: {path:string;method:string;body:unknown}[] = [];
  vi.stubGlobal('fetch', async (url:string,init:RequestInit) => {
    calls.push({path:url,method:init.method ?? 'GET',body:init.body ? JSON.parse(String(init.body)) : null});
    return new Response(JSON.stringify(replies[calls.length-1]),{headers:{'content-type':'application/json'}});
  });
  const session = {sessionId:'a/b'} as Session;
  expect(await followUpInfo(session)).toEqual(replies[0]);
  expect((await followUpChange(session,'subclass','wilcoxon')).changes).toEqual(replies[1]);
  expect((await followUpTrajectories(session,'lipid','PC 34:1')).trajectories).toEqual(replies[2]);
  const path = '/api/v1/sessions/a%2Fb/followup';
  expect(calls).toEqual([{path,method:'GET',body:null},
    {path:path+'/change',method:'POST',body:{level:'subclass',reference:'BL',test:'wilcoxon'}},
    {path:path+'/trajectories',method:'POST',body:{level:'lipid',feature:'PC 34:1'}}]);
});

it('refuses a result from another prepared revision and asks again on the next draw', async () => {
  vi.stubEnv('VITE_API_MOCK','0');
  const {followUpChange} = await import('./followUp');
  const info = {available:true,reference:'BL',revision:'r2'}, stale = {rows:[],provenance:{source:'nexo-api follow-up',revision:'r1',scale:'log2'}};
  const replies = [info, stale, info, {...stale,provenance:{...stale.provenance,revision:'r2'}}];
  let calls = 0;
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(replies[calls++]),{headers:{'content-type':'application/json'}}));
  const session = {sessionId:'s'} as Session;
  await expect(followUpChange(session,'class','t')).rejects.toThrow('The data changed. Reload this card.');
  expect((await followUpChange(session,'class','t')).changes.provenance.revision).toBe('r2');
  expect(calls).toBe(4);
});

it('does not post when the API says follow-up is unavailable', async () => {
  vi.stubEnv('VITE_API_MOCK','0');
  const {followUpChange} = await import('./followUp');
  let calls = 0;
  vi.stubGlobal('fetch', async () => { calls++; return new Response(JSON.stringify({available:false,reason:'No follow-up.',reference:null,revision:'r'}),
    {headers:{'content-type':'application/json'}}); });
  await expect(followUpChange({sessionId:'s'} as Session,'class','t')).rejects.toThrow('No follow-up.');
  expect(calls).toBe(1);
});
