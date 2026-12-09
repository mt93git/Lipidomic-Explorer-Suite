import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { openSession, openDatasetSession, confirmDesign, uploadCheckpoint, AdminSignInRequired, knownAdminView, type DatasetSession, type DatasetSettings, type OutlierDecision, type PreparationChoices, type Session } from './api';
import { adminDisplayName, adminHeaders, adminUserId } from './api/adminToken';
import { knownMembersPrepare, listDatasets } from './api/datasetsList';
import type { BoardDecision } from './api/decisions';
import { App } from './ui/App';
import { strings as s, datasetStrings as d, labPreparesStrings as w } from './ui/strings';
import { datasetTitle } from './ui/datasetPrepare';
import { findDatasetUpdate } from './ui/reopenDatasetVersion';
import type { DatasetUpdate } from './ui/datasetVersion';
import { savedDataset } from './state/savedDataset';
import { timepointOrder, withVisitSamples } from './ui/followUp';
import { validateSavedDesign, withSavedDesign } from './state/nexo';
import { followUpIndex } from './followUpView/model';
import type { CanvasFollowUp } from './followUpView/preference';
import { EntryBar } from './ui/entry/EntryBar';
import { SignInScreen } from './ui/entry/SignInScreen';
import { StartScreen } from './ui/entry/StartScreen';
import { PrepareScreen } from './ui/entry/PrepareScreen';
import { CheckScreen, boardSettings } from './ui/entry/CheckScreen';
import { BoardNotice, decideSettings, noticeStrings } from './ui/entry/BoardNotice';
import { JoinCard } from './ui/entry/JoinCard';
import { WaitingForLab } from './ui/entry/WaitingForLab';
import { isLabPrepares, labPreparesError, projectRefusal, readableRefusal } from './api/labPrepares';
import { BehaviourCheckScreen, BehaviourPrepareScreen } from './ui/entry/BehaviourScreens';
import { isBehaviourSession } from './behaviour/session';
import { behaviourFollowUp, behaviourSettings, datasetRoute } from './behaviour/shell';
import { mountUpdateBar } from './ui/UpdateBar';
import { liveMember, unpackCharts } from './followUpCharts/checkpoint';
import { fromCanvasV1 } from './state/serialize';
import { initReadOnly, isReadOnly } from './state/readonly';
import { collab, initCollab, opensOnSharedBoard } from './collab/mode';
import { starterOpen, type StarterOpen } from './ui/starterCanvas';
import { currentRole, subscribeRole } from './collab/roles';
import './tokens.css';
import './ui/shell.css';
import './ui/entry/entry.css';
type Failed = { kind: 'checkpoint' | 'dataset'; id: string };
// One screen at a time before the board (nexo-entry-build.md "Flow"): signin → start → prepare → check → board. `status` is the
// card that says what is opening, or what failed with Try again.
// `row`: the released dataset's order code and version, Prepare's title ("Prepare ORD041 · v1"); an upload has none.
type Row = { orderCode: string; version: number };
type Check = { name: 'check'; id: string; choices: PreparationChoices; row?: Row; settings: DatasetSettings; session: DatasetSession };
// waiting: a client member whose client does not prepare, on a dataset the lab has not prepared (F1, 403 lab_prepares);
// `behaviour`: its released row is a behaviour dataset, whose screens never say "Lipidomic" (G7.3).
type Screen = { name: 'signin' | 'start' | 'status' } | { name: 'waiting'; id: string; row?: Row; behaviour?: boolean } | { name: 'prepare'; id: string; choices: PreparationChoices; row?: Row; /** Back from the check: what Prepare confirmed, asked again prefilled. */ saved?: DatasetSettings } | Check
  // A behaviour dataset (phase P5b): its read-only Prepare, then its quality check, on the session the API opened.
  | { name: 'behaviour-prepare' | 'behaviour-check'; id: string; session: DatasetSession };
// The dataset choices endpoint exposes the workbook's mapped metadata on joins and reopens as well as on Prepare.
async function datasetChoices(id: string, signal: AbortSignal) {
  const result = await openDatasetSession(id, undefined, signal).catch(() => undefined);
  return result?.status === 'choices' ? result.choices : undefined;
}
// W4e review ASTR6: what the follow-up needs of the choices, the sample map by field.
type SampleMap = Pick<PreparationChoices, 'sampleFields' | 'version'> & Partial<Pick<PreparationChoices, 'availableSamples' | 'sampleGroups'>>;
// The sample map a restored or joined session names itself (nexo-api api_session_sample_answer): read first, so a board
// opened without a preparation (a client whose client does not prepare is refused the choices) keeps Day and Patient.
// W4e second review (ASTR15): only the samples the session's preparation applied (preparedSamples, which the board then
// follows), each with its group (sampleGroups) for the trajectories' colours.
function sessionSampleMap(session: unknown): SampleMap | undefined {
  const answer = session as { sampleFields?: Record<string, Record<string, string>> | null; sampleGroups?: Record<string, string> | null; preparedSamples?: unknown } | null;
  const fields = answer?.sampleFields;
  if (!fields || !Object.keys(fields).length) return undefined;
  const applied = Array.isArray(answer.preparedSamples) ? answer.preparedSamples.filter((x): x is string => typeof x === 'string') : undefined;
  const only = <T,>(map: Record<string, T>) => applied ? Object.fromEntries(Object.entries(map).filter(([sample]) => applied.includes(sample))) : map;
  return { sampleFields: Object.fromEntries(Object.entries(fields).map(([field, map]) => [field, only(map)])),
    ...(answer.sampleGroups && { sampleGroups: only(answer.sampleGroups) }), ...(applied && { availableSamples: applied }) };
}
function canvasFollowUp(id: string, version: number, design: import('./state/nexo').FollowUp, choices?: SampleMap, settings?: DatasetSettings): CanvasFollowUp | undefined {
  if (!choices?.sampleFields && !design.samples) return;
  const treatments = settings?.outlierTreatments as Record<string, string> | undefined;
  const samples = (settings?.samples ?? choices?.availableSamples ?? Object.keys(design.samples ?? {})).filter(sample => treatments?.[sample] !== 'remove');
  const scope = collab()?.project ?? id;
  return { index: followUpIndex(design, choices?.sampleFields ?? {}, samples, choices?.sampleGroups), key: `nexo.follow-up:${scope}:${version}` };
}
function Boot() {
  const [session, setSession] = useState<Session | null>(null), [screen, setScreen] = useState<Screen>({ name: 'status' });
  const [datasetUpdate, setDatasetUpdate] = useState<DatasetUpdate>();
  const [message, setMessage] = useState<string>(s.loading), [error, setError] = useState(false), [failed, setFailed] = useState<Failed | null>(null);
  const generation = useRef(0), opening = useRef<AbortController | null>(null);
  const [stalled, setStalled] = useState(false);
  // The opened dataset session's title, and its preparation settings for the board's notice (BoardNotice).
  const [followUp, setFollowUp] = useState<CanvasFollowUp>();
  const [title, setTitle] = useState<string | undefined>(), [prepared, setPrepared] = useState<DatasetSettings | undefined>();
  // The board's dataset, and whether its client lets members prepare (the released dataset's row, or for an uploaded
  // workbook the list's own answer); with the person's role on the project this says who decides a flagged sample.
  const [board, setBoard] = useState<{ id: string; membersPrepare: boolean } | undefined>();
  const [, setRoleSeen] = useState(0), following = useRef<(() => void) | null>(null);
  // The linked project exists but has no preparation settings (lost to a restore before PR #76): Prepare fills them.
  const unprepared = useRef(false);
  // W4e review ASTR4: the sidecar could not say whether the dataset has a project (an answer other than 404, or none).
  const lookupFailed = useRef(false);
  // A new project's first Canvas after Data and Review gets its starter cards (ui/starterCanvas.ts); a board prepared
  // again for a decision on it is not new.
  const [starter, setStarter] = useState<StarterOpen>('none'), reprepared = useRef(false);
  useEffect(() => subscribeRole(() => setRoleSeen(n => n + 1)), []);
  // Who prepared the board ("Prepared by X"): the project's creator for a joiner, whose board loads behind the join card.
  const [preparedBy, setPreparedBy] = useState<string | undefined>(), [joining, setJoining] = useState<{ settings: DatasetSettings; by: string } | undefined>();
  // Who prepared a behaviour board the lab handed over (CANDASTRA-5): named on the board, without the lipid settings card.
  const [behaviourBy, setBehaviourBy] = useState<string | undefined>();
  // One way in for every session, from a checkpoint or a dataset: a v1 canvas becomes the live document before the shell mounts.
  function show(opened: Session) {
    const receipt = savedDataset(opened.dataset ?? opened.nexo?.dataset);
    if (receipt) {
      opened.dataset ??= receipt;
      opened.nexo = { version: 1, nodes: {}, ...opened.nexo, dataset: receipt };
    }
    opened.canvas ??= { version: '1', libraryHidden: false, nodes: [] };
    // Follow-up cards come back from Nexo's member onto the canvas; the live member then holds no saved copy.
    if (opened.canvas.version === '1') {
      // A behaviour board reopens with behaviour cards only, a lipid board without any (G7.5: kinds never mix).
      opened.canvas = fromCanvasV1(unpackCharts(opened.canvas as import('./state/document').CanvasState,opened.nexo,isBehaviourSession(opened) ? 'behaviour' : 'lipidomics'));
      opened.nexo = liveMember(opened.nexo);
    }
    setSession(opened);
  }
  // Signed out of Admin (admin-identity.md): the sign-in screen; any other failure: the status card with its sentence.
  function fail(e: unknown) { e = readableRefusal(e); setError(true); setMessage(e instanceof Error ? e.message : String(e)); setScreen({ name: e instanceof AdminSignInRequired ? 'signin' : 'status' }); }
  // A refused call on a link (a board being opened) signs in and goes back to it; a bare page just signs in.
  const signedOutFrom = () => failed ? s.yourBoard : undefined;
  function begin(target: Failed, text: string) {
    const ticket = ++generation.current; opening.current?.abort(); const controller = new AbortController(); opening.current = controller; setStalled(false);
    const timeout = window.setTimeout(() => { if (ticket === generation.current) setStalled(true); }, 15000);
    setError(false); setFailed(target); setMessage(text); setScreen({ name: 'status' });
    return { controller, current: () => ticket === generation.current, done: () => clearTimeout(timeout) };
  }
  // The sidecar's projects route (VITE_COLLAB_URL over HTTP).
  function projects(base: string, id?: string) {
    const endpoint = new URL(base, location.href); endpoint.protocol = endpoint.protocol === 'wss:' ? 'https:' : endpoint.protocol === 'ws:' ? 'http:' : endpoint.protocol;
    endpoint.pathname = `${endpoint.pathname.replace(/\/$/, '')}/projects${id ? `/${encodeURIComponent(id)}` : ''}`;
    return endpoint;
  }
  // A dataset link that names its project joins it with the preparation its first open chose (FIX-G10); a bare Admin
  // link joins the dataset's project the same way once the sidecar names it (FIX-G12); none: ask.
  type Project = { settings?: DatasetSettings; createdBy?: { displayName: string | null } };
  // The creator's name as Start says it, "the lab" when the sidecar has none.
  const creatorName = (project: Project | undefined) => project && (project.createdBy?.displayName ?? noticeStrings.theLab);
  async function projectSettings(dataset: string): Promise<Project | undefined> {
    const base = import.meta.env.VITE_COLLAB_URL as string | undefined, params = new URLSearchParams(location.search), id = params.get('project');
    lookupFailed.current = false;
    if (!base || params.get('collab') === '0') return undefined;
    if (!id) return datasetProject(base, dataset);
    const response = await fetch(projects(base, id).href, { headers: await adminHeaders(undefined, true) });
    if (response.status === 401) throw new AdminSignInRequired();
    if (!response.ok) return undefined;
    const value = (await response.json()) as Project & { origin?: Failed | null };
    // W4e second review (ASTR16): a link whose project is of another origin lends neither its settings nor its session:
    // the link loses that project and this dataset's own project is looked up, as for a bare link.
    if (value.origin?.kind !== 'dataset' || value.origin.id !== dataset) {
      const url = new URL(location.href); url.searchParams.delete('project'); history.replaceState(null, '', url); initCollab();
      return datasetProject(base, dataset);
    }
    return value;
  }
  // 404 is a first open (Prepare, as before); any other failure also opens as before, never blocked on the sidecar. W4e
  // review ASTR4: that failure is remembered (lookupFailed), so a client who waits for the lab is told the sidecar could
  // not answer, never that nothing is prepared.
  async function datasetProject(base: string, dataset: string): Promise<Project | undefined> {
    try {
      const endpoint = projects(base); endpoint.searchParams.set('dataset', dataset);
      const response = await fetch(endpoint.href, { headers: await adminHeaders(undefined, true) });
      if (!response.ok) { lookupFailed.current = response.status !== 404; return undefined; }
      const value = (await response.json()) as Project & { projectId: string };
      const url = new URL(location.href); url.searchParams.set('project', value.projectId); history.replaceState(null, '', url); initCollab();
      return value;
    } catch { lookupFailed.current = true; return undefined; }
  }
  // Start's row for this dataset, for the bare link too (the 422 does not name it); none when the list cannot load.
  async function releasedRow(id: string): Promise<Row | undefined> {
    return (await releasedEntry(id))?.row;
  }
  // The same row with whether it is a behaviour dataset (the waiting screen's top bar, G7.3).
  async function releasedEntry(id: string): Promise<{ row: Row; behaviour: boolean } | undefined> {
    try { const row = (await listDatasets()).find(r => r.adminDatasetId === id); return row && { row: { orderCode: row.orderCode, version: row.version }, behaviour: row.datasetKind === 'behaviour' }; } catch { return undefined; }
  }
  async function project(origin: Failed, opened: Session, signal: AbortSignal, settings?: DatasetSettings) {
    const base = import.meta.env.VITE_COLLAB_URL as string | undefined;
    const params = new URLSearchParams(location.search);
    // A link that already names a project joins it; only a first open creates one. A joined project without settings
    // takes the ones Prepare chose (the sidecar keeps any already there); a failure only means Prepare asks again next time.
    if (!base || params.get('collab') === '0') return false;
    const joined = params.get('project');
    if (joined) {
      if (origin.kind === 'dataset' && settings && unprepared.current) {
        const response = await fetch(`${projects(base, joined).href}/settings`, { method: 'PUT', signal,
          headers: { 'Content-Type': 'application/json', ...await adminHeaders(signal, true) }, body: JSON.stringify({ settings }) }).catch(() => undefined);
        // W4e review ASTR5: the sidecar's refusal (lab_prepares: the client no longer prepares) stops the open. Second
        // review (ASTR5-E): so does any other failure (signed out, no project, a server error, no answer); the settings
        // count as saved only once the sidecar took them, so Try again writes them again.
        if (response?.status === 401) throw new AdminSignInRequired();
        if (response?.status === 403 && isLabPrepares(((await response.json().catch(() => null)) as { error?: string } | null)?.error)) throw labPreparesError();
        if (!response?.ok) throw new Error(w.notSaved);
        unprepared.current = false;
      }
      return false;
    }
    const response = await fetch(projects(base).href, { method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', ...await adminHeaders(signal, true) },
      // A dataset's project lives in its client's workspace, whoever opens it (plan D3, 2026-11-10).
      body: JSON.stringify({ origin, workspace: opened.projectWorkspace ?? opened.workspace, ...(settings && { settings }) }) });
    if (response.status === 401) throw new AdminSignInRequired();
    const value = await response.json();
    if (!response.ok) throw projectRefusal(value);
    if (signal.aborted) return true;
    // The origin stays in the link so the next person opens the same content and joins this project.
    const url = new URL(location.href); url.searchParams.set(origin.kind, origin.id); url.searchParams.set('project', value.projectId);
    history.replaceState(null, '', url); initCollab(); return true;
  }
  // A behaviour board always opens alone (G7.5): R refuses it in a shared project, so a link that still names one drops
  // it before the canvas mounts; the board then never joins that project and keeps its own autosave.
  function alone(url: URL) { url.searchParams.delete('project'); history.replaceState(null, '', url); initCollab(); }
  // CANDASTRA-5 (decision G8.4): the lab's preparation reaches the client as on the lipid side, through the dataset's
  // project in the client's workspace (the lipid first open's POST, settings in meta.origin.settings), which Start lists
  // as prepared by the lab. A behaviour board never joins it (G7.5): this only registers it. A refusal (403 lab_prepares)
  // or any other failure never blocks the board, which is already open alone.
  async function registerBehaviour(id: string, opened: Session) {
    const base = import.meta.env.VITE_COLLAB_URL as string | undefined;
    if (!base || new URLSearchParams(location.search).get('collab') === '0') return;
    try {
      await fetch(projects(base).href, { method: 'POST', headers: { 'Content-Type': 'application/json', ...await adminHeaders(undefined, true) },
        body: JSON.stringify({ origin: { kind: 'dataset', id }, workspace: opened.projectWorkspace ?? opened.workspace, settings: behaviourSettings(opened) }) });
    } catch { /* the board stays open alone */ }
  }
  async function open(id: string) {
    const attempt = begin({ kind: 'checkpoint', id }, s.opening);
    try {
      const opened = await openSession(id, attempt.controller.signal);
      if (!attempt.current()) return;
      // A behaviour checkpoint (phase P5b) opens its board alone: R refuses it in a shared project (kind_not_supported),
      // it has no lipid preparation or dataset update to look up, and its lenses come from the API's summary.
      if (isBehaviourSession(opened)) {
        const url = new URL(location.href); url.searchParams.set('checkpoint', id); alone(url);
        setFollowUp(behaviourFollowUp(opened)); setPrepared(undefined); setStarter('none'); show(opened);
        const name = datasetTitle(opened); if (name) document.title = name; setTitle(name);
        return;
      }
      const url = new URL(location.href), saved = savedDataset(opened.dataset ?? opened.nexo?.dataset);
      const lookup = saved && findDatasetUpdate(saved, url.searchParams.get('dataset'), attempt.controller.signal).catch(() => undefined);
      // A loose checkpoint can open on either release. Keep its original engine until the person chooses,
      // before binding a new collaborative project permanently to its checkpoint.
      const createsProject = import.meta.env.VITE_COLLAB_URL && !url.searchParams.has('project') && url.searchParams.get('collab') !== '0';
      const update = createsProject && lookup ? await lookup : undefined;
      if (!attempt.current()) return;
      const shared = !update && await project({ kind: 'checkpoint', id }, opened, attempt.controller.signal);
      if (!attempt.current()) return;
      if (lookup) void lookup.then(next => { if (attempt.current()) setDatasetUpdate(next); });
      // A checkpoint opened alone names its dataset only in its Nexo member (show() merges it the same way).
      const dataset = (opened as Partial<DatasetSession>).dataset ?? saved;
      const datasetId = dataset?.adminDatasetId ?? url.searchParams.get('dataset');
      const confirmed = validateSavedDesign(opened.nexo?.design)?.followUp;
      // W4e second review (ASTR6-E): the session's own sample map first, also for a checkpoint saved without a receipt.
      const metadata = confirmed ? sessionSampleMap(opened) ?? (datasetId ? await datasetChoices(datasetId, attempt.controller.signal) : undefined) : undefined;
      if (!attempt.current()) return;
      setFollowUp(confirmed ? canvasFollowUp(datasetId ?? id, dataset?.version ?? metadata?.version ?? 1, confirmed, metadata, dataset?.settings) : undefined);
      setPrepared(undefined); setStarter('none'); show(opened);
      // The board's title is its dataset ("ORD058 · v1"), as a dataset open says it; App puts a checkpoint's own name first.
      const name = datasetTitle(opened); if (name) document.title = name; setTitle(name);
      if (!shared) { url.searchParams.set('checkpoint', id); history.replaceState(null, '', url); }
    }
    catch (e) { if (attempt.current()) fail(e); }
    finally { attempt.done(); }
  }
  // Without settings the API answers with the choices to ask (422): the Prepare screen. With them it opens the prepared session
  // (or takes the one Prepare already opened), creates the project on a first open and shows the board. Failures are thrown.
  // `by`: a joiner's board, prepared by that person (the join card while it opens). `labPrepared`: the open goes through the
  // dataset's project, which holds its preparation settings (a behaviour board opens it alone on the canvas, CANDASTRA-5).
  async function requestDataset(id: string, settings?: DatasetSettings, opened?: DatasetSession, by?: string, choices?: SampleMap, labPrepared = false) {
    const attempt = begin({ kind: 'dataset', id }, settings && !opened ? d.preparing : d.opening);
    // A behaviour project keeps no lipid preparation (its settings are `{}`): no lipid join card with Team's facts.
    setJoining(by && settings && Object.keys(settings).length ? { settings, by } : undefined);
    try {
      // An existing board does not depend on the released-only open (review U12, item 6): lab staff whose board's source
      // was retired open it on the project's shared session; a fresh load and a client member keep the refusal.
      const result = opened ? { status: 'ready' as const, session: opened } : await openDatasetSession(id, settings, attempt.controller.signal).catch(async (error: unknown) => {
        if (!attempt.current() || !opensOnSharedBoard({ board: collab(), view: knownAdminView(), error, prepared: !unprepared.current })) throw error;
        return { status: 'ready' as const, session: await import('./collab/session').then(m => m.openSharedBoard(collab()!, attempt.controller.signal)) };
      }); if (!attempt.current()) return;
      if (result.status === 'choices') {
        const { orderCode, version } = result.choices;
        setScreen({ name: 'prepare', id, choices: result.choices, ...(orderCode && version !== undefined && { row: { orderCode, version } }) });
        void releasedRow(id).then(row => { if (row && attempt.current()) setScreen(now => now.name === 'prepare' && now.id === id ? { ...now, row } : now); });
        return;
      }
      // A behaviour session (phase P5b): its own Prepare and check first, then the board alone (no shared project: R
      // refuses behaviour there), with the Day and Patient lenses from its summary. A lipid session goes on as before.
      // The lab preparation handoff (CANDASTRA-5, G8.4): a project the lab prepared opens on the canvas, the lab having
      // passed Prepare and check. Without one, a client member whose members do not prepare never gets here: the API
      // refuses their preparation with lab/main's 403 lab_prepares, and the catch below waits for the lab (F1).
      const route = datasetRoute(result.session, !!opened, { labPrepared });
      if (route === 'behaviour-prepare') { setJoining(undefined); setScreen({ name: 'behaviour-prepare', id, session: result.session }); return; }
      if (route === 'canvas') {
        // A link that named a project before Prepare (one without settings) is never registered again, as a lipid join.
        const url = new URL(location.href), named = url.searchParams.has('project');
        alone(url); setStarter('none'); setFollowUp(behaviourFollowUp(result.session));
        const name = datasetTitle(result.session); if (name) document.title = name; setTitle(name); setPrepared(undefined);
        setBehaviourBy(labPrepared ? by ?? noticeStrings.theLab : undefined);
        setJoining(undefined); setBoard(undefined); show(result.session);
        if (opened && !labPrepared && !named) void registerBehaviour(id, result.session);
        return;
      }
      const design = validateSavedDesign(settings?.design), saved = validateSavedDesign(result.session.nexo?.design) ?? design;
      const confirmed = saved?.type === 'paired' ? saved.followUp : undefined;
      let followUp = confirmed;
      if (saved && confirmed) {
        choices ??= sessionSampleMap(result.session) ?? await datasetChoices(id, attempt.controller.signal);
        if (!attempt.current()) return;
        if (!confirmed.samples && choices?.sampleFields && settings) followUp = withVisitSamples(confirmed, choices.sampleFields, settings.samples);
        result.session.nexo = withSavedDesign(result.session.nexo ?? undefined, { ...saved, followUp });
        if (settings && design?.followUp) settings = { ...settings, design: { ...design, confirmed: true, followUp } };
      }
      // The sidecar confirms from the same settings when it opens the shared engine.
      const currentDesign = result.session.design;
      if (design && !collab() && (!currentDesign?.confirmed || followUp && JSON.stringify(currentDesign.followUp) !== JSON.stringify(followUp))) {
        const { sessionId } = result.session;
        result.session.design = await (followUp
          ? confirmDesign(sessionId, design.unit, design.type, timepointOrder(followUp), followUp)
          : confirmDesign(sessionId, design.unit, design.type)).catch(() => currentDesign);
      }
      if (!attempt.current()) return;
      const created = await project({ kind: 'dataset', id }, result.session, attempt.controller.signal, settings); if (!attempt.current()) return;
      setStarter(starterOpen({ kind: 'dataset', collaborating: created || !!collab(), created, reprepared: reprepared.current })); reprepared.current = false;
      // W4e second review (ASTR14): a restored shared session may name no dataset; the version is then the verified
      // origin's own (the choices' or Admin's released row for this dataset).
      const version = followUp ? result.session.dataset?.version ?? choices?.version ?? (await releasedRow(id))?.version ?? 1 : 1;
      if (!attempt.current()) return;
      setFollowUp(followUp ? canvasFollowUp(id, version, followUp, choices, settings) : undefined);
      const name = datasetTitle(result.session); if (name) document.title = name; setTitle(name); setPrepared(settings);
      setPreparedBy(by ?? adminDisplayName() ?? noticeStrings.theLab); setJoining(undefined); show(result.session);
      setBoard({ id, membersPrepare: false });
      if (knownAdminView() === 'client') void listDatasets().then(rows => { if (attempt.current()) setBoard({ id, membersPrepare: rows.some(r => r.adminDatasetId === id && r.membersPrepare) || (id.startsWith('upload-') && knownMembersPrepare()) }); }, () => {});
      // A shared board's settings follow the project document (meta.origin.settings): a decision reaches every page.
      if (collab()) void import('./collab/session').then(m => { following.current?.(); following.current = m.followSettings(next => { if (next) setPrepared(next); }); });
    } catch (e) {
      // W4e review ASTR4: when the sidecar could not say whether the lab prepared it, a transient error with Try again.
      if (attempt.current()) { if (isLabPrepares(e)) { if (lookupFailed.current) throw new Error(w.unavailable); return waitForLab(id, (e as { datasetKind?: unknown }).datasetKind === 'behaviour'); } throw e; }
    }
    finally { attempt.done(); }
  }
  // F1: Start's "Waiting for the lab" for this dataset, named by its released row once the list answers (a behaviour
  // dataset's too: its API refuses the same preparation with the same 403 lab_prepares, which names its kind).
  function waitForLab(id: string, behaviour = false) {
    setError(false); setJoining(undefined); setScreen({ name: 'waiting', id, ...(behaviour && { behaviour: true }) });
    void releasedEntry(id).then(entry => { if (entry) setScreen(now => now.name === 'waiting' && now.id === id ? { ...now, row: entry.row, ...(entry.behaviour && { behaviour: true }) } : now); });
  }
  async function openDataset(id: string) { try { const project = await projectSettings(id); unprepared.current = !!project && !project.settings; await requestDataset(id, project?.settings, undefined, creatorName(project), undefined, !!project?.settings); } catch (e) { fail(e); } }
  // "Open the Canvas": the decisions travel in the project's settings (C3); an exclusion was prepared again on the check
  // (CheckScreen rerun), whose session the board opens on.
  function openCanvas(check: Check, decisions: OutlierDecision[], session?: DatasetSession) {
    lookupFailed.current = false;
    const opened = session ?? check.session, settings = boardSettings(check.settings, decisions, session);
    if (opened.dataset) opened.dataset = { ...opened.dataset, settings, availableSamples: check.choices.availableSamples };
    void requestDataset(check.id, settings, opened, undefined, check.choices).catch(fail);
  }
  // Who decides a flagged sample on the board (ENTRY-8's rule, the sidecar's PUT decisions checks the same): lab staff, or
  // a client member whose client prepares, with an editor or owner role on a shared board.
  const role = currentRole()?.role;
  // Deciding re-prepares the board for everyone, so a view-only board (phone layout, ?mode=view; D13) never offers it.
  const canDecide = !isReadOnly() && (knownAdminView() !== 'client' || (!!board?.membersPrepare && (!collab() || role === 'editor' || role === 'owner')));
  // Alone (no sidecar) the board keeps a decision itself, with the settings the sidecar would write; a change of what
  // Team excludes prepares the board again with them, as on the check.
  const removed = (settings: DatasetSettings) => Object.keys(settings.outlierTreatments ?? {}).sort().join();
  async function save(decision: BoardDecision) {
    const next = decideSettings(prepared!, decision, { by: adminUserId() ?? undefined, displayName: adminDisplayName() ?? undefined });
    if (removed(next) === removed(prepared!)) { setPrepared(next); return; }
    setSession(null); reprepared.current = true; await requestDataset(board!.id, next).catch(fail);
  }
  // A project link without its origin (?project=, or Start's Open): the sidecar names the origin and its settings, the link
  // then carries both, and the open joins the project.
  async function openProject(id: string) {
    const base = import.meta.env.VITE_COLLAB_URL as string | undefined;
    lookupFailed.current = false;
    if (!base) return picker();
    try {
      const response = await fetch(projects(base, id).href, { headers: await adminHeaders(undefined, true) });
      if (response.status === 401) throw new AdminSignInRequired();
      const value = (await response.json()) as Project & { origin?: Failed | null; error?: string };
      if (!response.ok || !value.origin) throw new Error(value.error ?? 'Could not open project.');
      const url = new URL(location.href); url.searchParams.delete('checkpoint'); url.searchParams.delete('dataset');
      url.searchParams.set(value.origin.kind, value.origin.id); url.searchParams.set('project', id); history.replaceState(null, '', url); initCollab();
      // W4e second review (ASTR4-E): whether this board still waits for its settings is this project's, not the last one's.
      unprepared.current = value.origin.kind === 'dataset' && !value.settings;
      if (value.origin.kind === 'checkpoint') await open(value.origin.id); else await requestDataset(value.origin.id, value.settings, undefined, creatorName(value), undefined, !!value.settings);
    } catch (e) { fail(e); }
  }
  // Start's Prepare: the page's link becomes the dataset's, as Admin's link would be.
  function prepareDataset(id: string) {
    const url = new URL(location.href); url.searchParams.delete('checkpoint'); url.searchParams.delete('project'); url.searchParams.set('dataset', id);
    history.replaceState(null, '', url); initCollab(); void openDataset(id);
  }
  // Import a Team checkpoint (.zip): the browser's file chooser, then the upload opens as a checkpoint.
  function importCheckpoint() {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.zip' });
    input.onchange = () => {
      const file = input.files?.[0]; if (!file) return;
      ++generation.current; opening.current?.abort(); setFailed(null); setStalled(false); setError(false); setMessage(s.opening); setScreen({ name: 'status' });
      void uploadCheckpoint(file, file.name.replace(/\.zip$/i, '').slice(0,80)).then(record => open(record.id), fail);
    };
    input.click();
  }
  // Start: only once Admin says the person is signed in (or there is no Admin here); signed out, the sign-in screen.
  async function picker() {
    const ticket = ++generation.current; opening.current?.abort(); setFailed(null); setStalled(false); setError(false); setMessage(s.loading); setScreen({ name: 'status' });
    try { await adminHeaders(undefined, true); if (ticket === generation.current) setScreen({ name: 'start' }); } catch (e) { if (ticket === generation.current) fail(e); }
  }
  // W4e review ASTR7: Back to Start leaves the dataset's link, so a reload opens Start, not the wait again.
  function backToStart() {
    const url = new URL(location.href); url.searchParams.delete('dataset'); url.searchParams.delete('project'); url.searchParams.delete('checkpoint');
    history.replaceState(null, '', url); initCollab(); void picker();
  }
  const retry = () => failed ? failed.kind === 'checkpoint' ? open(failed.id) : openDataset(failed.id) : picker();
  useEffect(() => { const params = new URLSearchParams(location.search), id = params.get('checkpoint'), dataset = params.get('dataset'), shared = params.get('project'); if (id) void open(id); else if (dataset) void openDataset(dataset); else if (shared) void openProject(shared); else void picker(); }, []);
  if (session) return <App session={session} datasetUpdate={datasetUpdate} followUp={followUp} title={title} starter={starter} notice={prepared ? <BoardNotice settings={prepared} preparedBy={preparedBy ?? noticeStrings.theLab}
    projectId={collab()?.project} canDecide={canDecide} save={collab() ? undefined : save}/>
    : behaviourBy && isBehaviourSession(session) ? <span className="board-notice-by">{noticeStrings.title(behaviourBy)}</span> : undefined}/>;
  // The sign-in page is a whole page with its own bar (ENTRY-5).
  if (screen.name === 'signin') return <SignInScreen onSignedIn={() => void retry()} signedOutFrom={signedOutFrom()}/>;
  const step = screen.name === 'prepare' || screen.name === 'check' || screen.name === 'behaviour-prepare' || screen.name === 'behaviour-check' ? 'review' : 'data';
  const behaviourStep = screen.name === 'behaviour-prepare' || screen.name === 'behaviour-check' || screen.name === 'waiting' && !!screen.behaviour;
  return <div className="entry-page"><EntryBar step={step} account={adminDisplayName()} companion={screen.name === 'prepare' || screen.name === 'behaviour-prepare' ? 'data' : screen.name === 'check' || screen.name === 'behaviour-check' ? 'review' : 'start'}
    diagnostics={!behaviourStep} behaviour={behaviourStep}/>{
    screen.name === 'start' ? <StartScreen view={knownAdminView()} onOpenProject={id => void openProject(id)} onPrepareDataset={prepareDataset} onImportCheckpoint={importCheckpoint}/>
    : screen.name === 'prepare' ? <PrepareScreen dataset={{ adminDatasetId: screen.id, ...screen.row }} choices={screen.choices} saved={screen.saved} onCancel={() => { setError(false); setScreen({ name: 'start' }); }}
        onPrepared={(settings, _sessionId, opened) => setScreen({ name: 'check', id: screen.id, choices: screen.choices, row: screen.row, settings, session: opened })}/>
    : screen.name === 'check' ? <CheckScreen sessionId={screen.session.sessionId} settings={screen.settings} adminDatasetId={screen.id} name={datasetTitle(screen.session)} onOpenCanvas={(decisions, session) => openCanvas(screen, decisions, session)}
        onBack={() => setScreen({ name: 'prepare', id: screen.id, choices: screen.choices, row: screen.row, saved: screen.settings })}/>
    : screen.name === 'waiting' ? <WaitingForLab name={screen.row && d.projectTitle(screen.row.orderCode, screen.row.version)} onStart={backToStart}/>
    : screen.name === 'behaviour-prepare' ? <BehaviourPrepareScreen session={screen.session} onCancel={() => { setError(false); setScreen({ name: 'start' }); }}
        onContinue={() => setScreen({ name: 'behaviour-check', id: screen.id, session: screen.session })}/>
    : screen.name === 'behaviour-check' ? <BehaviourCheckScreen session={screen.session} onBack={() => setScreen({ name: 'behaviour-prepare', id: screen.id, session: screen.session })}
        onOpenCanvas={() => void requestDataset(screen.id, undefined, screen.session).catch(fail)}/>
    : joining && !error ? <JoinCard settings={joining.settings} preparedBy={joining.by}/>
    : <div className="entry entry-art-matrix"><section className="picker"><h1>{s.app}</h1><p role={error ? 'alert' : 'status'}>{message}</p>
        {(error || stalled) && failed && <button onClick={() => void retry()}>{s.tryAgain}</button>}{(error || stalled) && <button onClick={() => void picker()}>{s.choose}</button>}</section></div>
  }</div>;
}
initReadOnly(); initCollab(); document.documentElement.classList.toggle('read-only', isReadOnly());
mountUpdateBar();
createRoot(document.getElementById('app')!).render(<Boot/>);
