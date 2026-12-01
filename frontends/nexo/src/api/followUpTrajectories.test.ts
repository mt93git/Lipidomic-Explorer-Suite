import { afterEach, expect, it, vi } from 'vitest';
import type { Session } from './types';

vi.mock('./adminToken', async importOriginal => ({
  ...await importOriginal<typeof import('./adminToken')>(), adminHeaders: async () => ({}),
}));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

it('sends the three follow-up requests with the contract methods and bodies, preserving nulls', async () => {
  vi.stubEnv('VITE_API_MOCK','0');
  const {getFollowUp, getFollowUpChange} = await import('./followUp');
  const {getTrajectories} = await import('./followUpTrajectories');
  const replies = [{available:true}, {rows:[{p:null,q:null}]}, {points:[{patient:'p.1',day:null,change:null}]}];
  const calls: {path:string;method:string;body:unknown}[] = [];
  vi.stubGlobal('fetch', async (url:string,init:RequestInit) => {
    calls.push({path:url,method:init.method ?? 'GET',body:init.body ? JSON.parse(String(init.body)) : null});
    return new Response(JSON.stringify(replies[calls.length-1]),{headers:{'content-type':'application/json'}});
  });
  const session = {sessionId:'a/b'} as Session;
  const change = {level:'subclass',reference:'BL',test:'wilcoxon'} as const;
  const trajectory = {level:'lipid',feature:'PC 34:1'} as const;
  expect(await getFollowUp(session)).toEqual(replies[0]);
  expect(await getFollowUpChange(session,change)).toEqual(replies[1]);
  expect(await getTrajectories(session,trajectory)).toEqual(replies[2]);
  const path = '/api/v1/sessions/a%2Fb/followup';
  expect(calls).toEqual([{path,method:'GET',body:null},{path:path+'/change',method:'POST',body:change},
    {path:path+'/trajectories',method:'POST',body:trajectory}]);
});
