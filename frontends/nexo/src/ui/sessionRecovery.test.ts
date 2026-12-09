import { describe, expect, it, vi, beforeEach } from 'vitest';
const api = vi.hoisted(() => ({
  openSession: vi.fn(), openDatasetSession: vi.fn(), confirmDesign: vi.fn(async () => ({})), createCard: vi.fn(async () => ({})), updateCard: vi.fn(async () => ({})), replayHeldEdits: vi.fn(async () => {}),
  replayActions: vi.fn(async (..._args: unknown[]) => ({replayed:['runAnalysis'], failed:[] as string[], pressed:['runAnalysis'], settled:true})),
}));
vi.mock('../api', async () => { const s = await import('../api/session'); return { ...api, isSessionLost: s.isSessionLost, SessionLostError: s.SessionLostError }; });
import { reopenSession, changedInputs } from './sessionRecovery';
import { SessionLostError } from '../api/session';
const plot = (id: string, instance?: {id?: string; instanceId?: string; source: string; inputs?: Record<string, unknown>}) => ({kind:'plot', id, label:id, x:0, y:0, width:1, height:1, instance}) as never;
describe('reopenSession', () => {
  beforeEach(() => Object.values(api).forEach(f => f.mockClear()));
  it('reopens the checkpoint, confirms the design again, replays held edits and puts every card back', async () => {
    api.openSession.mockResolvedValue({sessionId:'s2', canvas:{nodes:[plot('n1',{id:'tcinstance_a', source:'src_a', inputs:{x:1, y:2}})]}});
    const next = await reopenSession('s1', {checkpoint:'ck', design:{allowed:true, unit:'Sample', type:'independent', confirmed:true, timepointOrder:['BL', 'D7', 'Day 28']},
      nodes:[plot('n1',{id:'tcinstance_a', source:'src_a', inputs:{x:1, y:3}}), plot('n2',{instanceId:'tcinstance_b', source:'src_b', inputs:{z:4}}), plot('results_dashboard-plot_pca')],
      nexoInputs:id => id === 'n2' ? {customCol_Control:'#aa3300'} : id === 'results_dashboard-plot_pca' ? {top_n:10} : undefined});
    expect(next).toBe('s2');
    expect(api.openSession).toHaveBeenCalledWith('ck');
    expect(api.confirmDesign).toHaveBeenCalledWith('s2', 'Sample', 'independent');
    expect(api.replayHeldEdits).toHaveBeenCalledWith('s1', 's2');
    expect(api.updateCard).toHaveBeenCalledWith('s2', 'tcinstance_a', {y:3});
    expect(api.createCard).toHaveBeenCalledWith('s2', 'src_b', {z:4}, 'tcinstance_b');
    expect(api.updateCard).toHaveBeenCalledWith('s2', 'tcinstance_b', {customCol_Control:'#aa3300'});
    expect(api.updateCard).toHaveBeenCalledWith('s2', 'tcinstance_v0_pca', {top_n:10});
    expect(api.createCard).toHaveBeenCalledTimes(1);
  });
  it('confirms the design again with its time point order (patient follow-up)', async () => {
    api.openSession.mockResolvedValue({sessionId:'s2', canvas:{nodes:[]}});
    await reopenSession('s1', {checkpoint:'ck', design:{allowed:true, unit:'Human', type:'paired', confirmed:true, timepointOrder:['BL', 'D7', 'D28']}, nodes:[], nexoInputs:() => undefined});
    expect(api.confirmDesign).toHaveBeenCalledWith('s2', 'Human', 'paired', ['BL', 'D7', 'D28']);
  });
  it('does not confirm an unconfirmed design; a card error is not fatal, a new loss is', async () => {
    api.openSession.mockResolvedValue({sessionId:'s2', canvas:{nodes:[]}});
    api.createCard.mockRejectedValueOnce(new Error('Unknown source'));
    await expect(reopenSession('s1', {checkpoint:'ck', design:{allowed:false, unit:null, type:null, confirmed:false}, nodes:[plot('n1',{instanceId:'i1', source:'bad'})], nexoInputs:() => undefined})).resolves.toBe('s2');
    expect(api.confirmDesign).not.toHaveBeenCalled();
    api.createCard.mockRejectedValueOnce(new SessionLostError());
    await expect(reopenSession('s1', {checkpoint:'ck', design:undefined, nodes:[plot('n1',{instanceId:'i1', source:'a'})], nexoInputs:() => undefined})).rejects.toBeInstanceOf(SessionLostError);
  });
  it('replays the recorded module presses on the reopened session, after the card and its member inputs (b07 F3)', async () => {
    const order: string[] = [];
    api.openSession.mockResolvedValue({sessionId:'s2', canvas:{nodes:[]}});
    api.createCard.mockImplementationOnce(async () => { order.push('create'); return {}; });
    api.updateCard.mockImplementationOnce(async () => { order.push('member'); return {}; });
    api.replayActions.mockImplementationOnce(async (...args: unknown[]) => { order.push('replay'); expect(args).toEqual(['s2', 'tcinstance_s', ['runAnalysis']]); return {replayed:['runAnalysis'], failed:[], pressed:['runAnalysis'], settled:true}; });
    await reopenSession('s1', {checkpoint:'ck', design:undefined, nodes:[plot('n1',{instanceId:'tcinstance_s', source:'structural_tab-summaryPlot'}), plot('n2',{instanceId:'tcinstance_t', source:'x'})],
      nexoInputs:id => id === 'n1' ? {gridLog2fcThresh:1} : undefined, nexoActions:id => id === 'n1' ? ['runAnalysis'] : []});
    expect(order).toEqual(['create', 'member', 'replay']);
    expect(api.replayActions).toHaveBeenCalledTimes(1);
    api.replayActions.mockRejectedValueOnce(new SessionLostError());
    await expect(reopenSession('s1', {checkpoint:'ck', design:undefined, nodes:[plot('n1',{instanceId:'tcinstance_s', source:'a'})], nexoInputs:() => undefined, nexoActions:() => ['runAnalysis']})).rejects.toBeInstanceOf(SessionLostError);
  });
  it('reopens a dataset with its saved settings and replays edits', async () => {
    const dataset = {adminDatasetId:'dataset', settings:{samples:['A']}};
    api.openDatasetSession.mockResolvedValue({status:'ready', session:{sessionId:'s2', canvas:{nodes:[]}}});
    expect(await reopenSession('s1', {checkpoint:null, dataset, design:undefined, nodes:[plot('n1',{instanceId:'i1', source:'source'})], nexoInputs:() => undefined})).toBe('s2');
    expect(api.openDatasetSession).toHaveBeenCalledWith('dataset', {samples:['A']});
    expect(api.replayHeldEdits).toHaveBeenCalledWith('s1','s2');
    expect(api.createCard).toHaveBeenCalledWith('s2','source',{},'i1');
  });
  // P5b review fix (P5BNEON-13, decision G7.5): a behaviour session has no lipid preparation settings; an evicted one
  // reopens from its dataset alone, and its cards (local behaviour cards) are never sent to Team.
  it('reopens an evicted behaviour dataset session without preparation settings', async () => {
    api.openDatasetSession.mockResolvedValue({status:'ready', session:{sessionId:'b2', datasetKind:'behaviour', canvas:{nodes:[]}}});
    const card = plot('tcinstance_ab-group-dots', {instanceId:'tcinstance_ab', source:'nexo_behaviour-group-dots', inputs:{behaviour:'B2'}});
    expect(await reopenSession('b1', {checkpoint:null, behaviour:true, dataset:{adminDatasetId:'synthetic-behaviour'}, design:undefined, nodes:[card], nexoInputs:() => undefined})).toBe('b2');
    expect(api.openDatasetSession).toHaveBeenCalledWith('synthetic-behaviour', undefined);
    expect(api.replayHeldEdits).toHaveBeenCalledWith('b1', 'b2');
    expect(api.createCard).not.toHaveBeenCalled();
    expect(api.updateCard).not.toHaveBeenCalled();
    // A lipid dataset without its settings still cannot reopen (unchanged).
    await expect(reopenSession('s1', {checkpoint:null, dataset:{adminDatasetId:'dataset'}, design:undefined, nodes:[], nexoInputs:() => undefined})).rejects.toBeInstanceOf(SessionLostError);
  });
  it('fails without a checkpoint to reopen', async () => {
    await expect(reopenSession('s1', {checkpoint:null, design:undefined, nodes:[], nexoInputs:() => undefined})).rejects.toBeInstanceOf(SessionLostError);
    expect(changedInputs({a:1, b:[1]}, {a:1, b:[2]})).toEqual({b:[1]});
  });
});
