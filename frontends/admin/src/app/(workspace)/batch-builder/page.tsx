import type { Metadata } from "next";
import Link from "@/components/app-link";
import { Spot } from "@/components/spot";
import { ErrorSummary } from "@/components/error-summary";
import { PlateMap } from "@/components/plate-map";
import { SequenceTable } from "@/components/sequence-table";
import { StatTiles } from "@/components/stat-tiles";
import styles from "@/components/batch-plan.module.css";
import { ATLAS_NOTE, ATLAS_UNCHECKED, atlasWarning, formatRunTime, parseBuilderForm, planBatch, planKey, PLATE, problemText, type BuilderErrors, type BuilderSample, type BuilderValues, type HeldSample } from "@/lib/batch-builder";
import { listBuilderChoices } from "@/lib/data/batches";
import { activeBuilderDefaults } from "@/lib/data/instrument-profiles";
import { listPanels } from "@/lib/data/orders";
import { LAB_TIME_ZONE } from "@/lib/lab-time";
import { endsAt } from "@/lib/visual-map";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { ActionForm } from "../release/action-form";
import { saveBatchAction } from "./actions";

export const metadata: Metadata = { title: "Batch builder" };
type Params = Record<string, string | string[] | undefined>;

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: LAB_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const labels: [keyof BuilderErrors, string, string][] = [["panelId", "Panel", "batch-panelId"], ["samples", "Samples", "batch-samples"], ["blanksAtStart", "Blanks at start", "batch-blanksAtStart"],
  ["blanksBetween", "Blanks between samples", "batch-blanksBetween"], ["blanksBetweenEvery", "After every (samples)", "batch-blanksBetweenEvery"],
  ["pooledQcEvery", "Pooled QC every", "batch-pooledQcEvery"], ["minutesPerInjection", "Minutes per injection", "batch-minutesPerInjection"]];

function searchOf(params: Params): URLSearchParams {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) for (const item of [value ?? []].flat()) search.append(name, item);
  return search;
}

// The same fields again, as hidden inputs, for the save form: the action reads them like the preview did.
function Carried({ values }: { values: BuilderValues }) {
  const fields: [string, string | number | boolean][] = [["panelId", values.panelId], ["blanksAtStart", values.blanksAtStart], ["pooledQcEvery", values.pooledQcEvery],
    ["blanksBetween", values.blanksBetween], ["blanksBetweenEvery", values.blanksBetweenEvery],
    ["minutesPerInjection", values.minutesPerInjection], ["seed", values.seed], ["plateOrder", values.plateOrder]];
  return <>
    {values.sampleIds.map(id => <input key={id} type="hidden" name="sample" value={id} />)}
    {fields.map(([name, value]) => <input key={name} type="hidden" name={name} value={String(value)} />)}
    {(["blankAfterQc", "qcAtEnd", "randomize"] as const).filter(name => values[name]).map(name => <input key={name} type="hidden" name={name} value="on" />)}
  </>;
}

function groupByOrder<T extends BuilderSample>(samples: T[]) {
  const groups = new Map<string, T[]>();
  for (const sample of samples) groups.set(sample.orderCode, [...(groups.get(sample.orderCode) ?? []), sample]);
  return [...groups];
}
// Risk 19 (0072): a sample a live batch holds is listed in its order with that batch, not hidden; it cannot be picked.
function HeldList({ held }: { held: HeldSample[] }) {
  return held.length ? <ul className={styles.pickList} aria-label="Held by a batch">{held.map(sample => <li key={sample.id}>
    <span><span className="mono">{sample.fullName}</span> <small className="muted">{sample.code}</small>
      {" "}<small className="muted">held by <Link className="mono" href={`/batch-run/${sample.heldBy}`}>{sample.heldBy}</Link></small></span>
  </li>)}</ul> : null;
}

// The query string is the whole plan (it keys the form, so a link to ?order=… resets the checkboxes): ?order=ORD042 preselects an order's samples; "Preview sequence" is a GET that adds
// the rules, so a preview can be reloaded or shared. Only "Save planned batch" writes (and plans again on the server).
export default async function BatchBuilderPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireWorkspace("staff");
  const search = searchOf(await searchParams);
  const [{ samples, held, atlasChecked }, panels, defaults] = await Promise.all([listBuilderChoices(), listPanels(), activeBuilderDefaults()]);
  const heldBy = new Map(groupByOrder(held));
  const heldOnly = groupByOrder(held).filter(([code]) => !samples.some(sample => sample.orderCode === code));
  const previewing = search.has("preview");
  const parsed = previewing ? parseBuilderForm(search, samples, defaults) : null;
  const plan = parsed?.ok ? planBatch(parsed.value, samples) : null;
  const errors = parsed && !parsed.ok ? parsed.errors : {};
  const orders = search.getAll("order");
  const picked = new Set(search.has("sample") || previewing ? search.getAll("sample") : samples.filter(sample => orders.includes(sample.orderCode)).map(sample => sample.id));
  const value = <K extends keyof typeof defaults>(name: K): string => search.get(name) ?? String(defaults[name]);
  const checked = (name: "blankAfterQc" | "qcAtEnd" | "randomize") => previewing ? search.has(name) : defaults[name];
  const byId = new Map(samples.map(sample => [sample.id, sample]));
  // Risk 30: a chosen sample also marked for the Behaviour Atlas is said above the save; nothing is blocked.
  const atlas = parsed?.ok ? atlasWarning(parsed.value.sampleIds, samples) : null;
  const counts = plan && (["Unknown", "Blank", "Quality Control"] as const).map(type => plan.injections.filter(row => row.sample_type === type).length);
  const problem = (field: keyof BuilderErrors) => errors[field] ? <small id={`batch-${field}-error`} className="field-error">{errors[field]}</small> : null;
  const describe = (field: keyof BuilderErrors) => errors[field] ? { "aria-invalid": true as const, "aria-describedby": `batch-${field}-error` } : {};

  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Lab work / <Link href="/batch-run">Batch run</Link> / Batch builder</div>
        <h1>Batch builder</h1>
        <p>Pick registered samples, set the blanks, pooled QC and seed, and preview the sequence and plate map. Saving plans the batch; the sequence is exported from the batch page.</p>
      </div>
      <div className="heading-actions">
        <Link className="button secondary" href="/batch-run">Batch run</Link>
        <Link className="button secondary" href="/pipeline">← Back to pipeline</Link>
      </div>
    </div>

    {!samples.length ? <div className="empty-state">
      <Spot name="empty" />
      <strong>No registered sample is waiting for a batch.</strong>
      <p>Samples appear here once their order is Registered. <Link href="/sample-registry">Open the sample registry</Link> or <Link href="/receive-shipment">receive a shipment</Link>.</p>
      {held.length > 0 && <HeldList held={held} />}
    </div> : <form key={search.toString()} method="get" className="record-form" aria-label="Batch plan">
      <ErrorSummary fields={labels.filter(([field]) => errors[field]).map(([, label, id]) => ({ id, label }))} />
      <section className="panel" aria-labelledby="pick-title">
        <div className="panel-heading"><div><div className="eyebrow">Samples</div><h2 id="pick-title">Choose the samples</h2></div>
          <Link className="button secondary" href={`/batch-builder?${groupByOrder(samples).map(([code]) => `order=${code}`).join("&")}`}>Select all</Link></div>
        {/* ASTR7: the Atlas marks could not be read; the builder and the save still work. */}
        {!atlasChecked && <p className="notice warning" role="status">⚠ {ATLAS_UNCHECKED}</p>}
        <div id="batch-samples" tabIndex={-1} aria-describedby={errors.samples ? "batch-samples-error" : undefined}>
          {groupByOrder(samples).map(([code, list]) => <fieldset key={code} className={styles.pickGroup}>
            <legend><span className="mono">{code}</span> · {list[0].clientName} · {plural(list.length, "sample")}</legend>
            <Link href={`/batch-builder?order=${code}`}>Select all of {code}</Link>
            <ul className={styles.pickList}>{list.map(sample => <li key={sample.id}><label>
              <input type="checkbox" name="sample" value={sample.id} defaultChecked={picked.has(sample.id)} />
              <span><span className="mono">{sample.fullName}</span> <small className="muted">{sample.code}</small>
                {sample.atlas && <small className={styles.atlasNote}>⚠ {ATLAS_NOTE}</small>}</span>
            </label></li>)}</ul>
            <HeldList held={heldBy.get(code) ?? []} />
          </fieldset>)}
          {heldOnly.map(([code, list]) => <fieldset key={code} className={styles.pickGroup}>
            <legend><span className="mono">{code}</span> · {list[0].clientName} · {plural(list.length, "sample")} held</legend>
            <HeldList held={list} />
          </fieldset>)}
          {problem("samples")}
        </div>
      </section>

      <section className="panel" aria-labelledby="rules-title">
        <div className="eyebrow">Rules</div>
        <h2 id="rules-title">Blanks, pooled QC and order</h2>
        <div className="form-row">
          <div className="field">
            <label className="field-label" htmlFor="batch-panelId">Panel</label>
            <select id="batch-panelId" name="panelId" required defaultValue={search.get("panelId") ?? ""} {...describe("panelId")}>
              <option value="">Choose a panel…</option>
              {panels.map(panel => <option key={panel.id} value={panel.id}>{panel.name}</option>)}
            </select>
            {problem("panelId")}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="batch-plateOrder">Plate order</label>
            <select id="batch-plateOrder" name="plateOrder" defaultValue={value("plateOrder")}>
              <option value="column-major">Down the columns (A1, B1 … H1, A2 …)</option>
              <option value="row-major">Along the rows (A1, A2 … A12, B1 …)</option>
            </select>
            <small className="field-hint">{PLATE}, 96 wells; blanks and QC take a well too.</small>
          </div>
        </div>
        <div className="form-row">
          <div className="field">
            <label className="field-label" htmlFor="batch-blanksAtStart">Blanks at start</label>
            <input id="batch-blanksAtStart" name="blanksAtStart" type="number" min={0} step={1} inputMode="numeric" defaultValue={value("blanksAtStart")} {...describe("blanksAtStart")} />
            {problem("blanksAtStart")}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="batch-pooledQcEvery">Pooled QC every</label>
            <input id="batch-pooledQcEvery" name="pooledQcEvery" type="number" min={0} step={1} inputMode="numeric" defaultValue={value("pooledQcEvery")} {...describe("pooledQcEvery")} />
            <small className="field-hint">Samples between QC injections; 0 means none.</small>
            {problem("pooledQcEvery")}
          </div>
        </div>
        <div className="form-row">
          <div className="field">
            <label className="field-label" htmlFor="batch-blanksBetween">Blanks between samples</label>
            <input id="batch-blanksBetween" name="blanksBetween" type="number" min={0} step={1} inputMode="numeric" defaultValue={value("blanksBetween")} {...describe("blanksBetween")} />
            <small className="field-hint">Blanks placed after every group of samples below; 0 means none.</small>
            {problem("blanksBetween")}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="batch-blanksBetweenEvery">After every (samples)</label>
            <input id="batch-blanksBetweenEvery" name="blanksBetweenEvery" type="number" min={0} step={1} inputMode="numeric" defaultValue={value("blanksBetweenEvery")} {...describe("blanksBetweenEvery")} />
            <small className="field-hint">Only between samples, never after the last one; 0 with 0 blanks.</small>
            {problem("blanksBetweenEvery")}
          </div>
        </div>
        <div className={styles.checks}>
          <label><input type="checkbox" name="qcAtEnd" defaultChecked={checked("qcAtEnd")} /> Pooled QC at the end</label>
          <label><input type="checkbox" name="blankAfterQc" defaultChecked={checked("blankAfterQc")} /> Blank after every QC</label>
          <label><input type="checkbox" name="randomize" defaultChecked={checked("randomize")} /> Randomize the sample order</label>
        </div>
        <div className="form-row">
          <div className="field">
            <label className="field-label" htmlFor="batch-seed">Seed</label>
            <input id="batch-seed" name="seed" className="mono" autoComplete="off" defaultValue={search.get("seed") ?? today()} />
            <small className="field-hint">The same samples and seed always give the same order; it is saved with the batch.</small>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="batch-minutesPerInjection">Minutes per injection</label>
            <input id="batch-minutesPerInjection" name="minutesPerInjection" type="number" min={0.1} step="any" inputMode="decimal" defaultValue={value("minutesPerInjection")} {...describe("minutesPerInjection")} />
            <small className="field-hint">Run time = injections × minutes; loading and equilibration are not counted.</small>
            {problem("minutesPerInjection")}
          </div>
        </div>
        <input type="hidden" name="preview" value="1" />
        <div className="form-actions"><button className={parsed?.ok && plan && plan.injections.length > 0 ? "button secondary" : "button"}>Preview sequence</button></div>
      </section>
    </form>}

    {parsed?.ok && plan && !plan.injections.length && <section className="panel" aria-labelledby="preview-title">
      <div className="eyebrow">Preview</div><h2 id="preview-title">The plan cannot be built</h2>
      <p className="error" role="alert">{problemText(plan)}</p>
    </section>}

    {parsed?.ok && plan && plan.injections.length > 0 && counts && <section className="panel" aria-labelledby="preview-title">
      <div className="panel-heading"><div><div className="eyebrow">Preview</div><h2 id="preview-title">{plural(plan.injections.length, "injection")} · {formatRunTime(plan.minutes)}</h2></div>
        <span className="pill pending">Not saved yet</span></div>
      <StatTiles label="Plan summary" tiles={[
        { value: plan.injections.length, label: "injections" }, { value: counts[0], label: "samples" },
        { value: counts[2], label: "pooled QC" }, { value: counts[1], label: "blanks" },
        { value: formatRunTime(plan.minutes), label: "run time" }, { value: endsAt(new Date(), plan.minutes), label: "ends if started now" },
      ]} />
      <p className="muted"><small>Seed <span className="mono">{parsed.value.seed || "(empty)"}</span> · {countLabel(groupByOrder(samples.filter(sample => parsed.value.sampleIds.includes(sample.id))).length, "order")} from {countLabel(new Set(samples.filter(sample => parsed.value.sampleIds.includes(sample.id)).map(sample => sample.clientId)).size, "client")}</small></p>
      <h3>Plate map</h3>
      <PlateMap injections={plan.injections} clients={new Map(samples.map(sample => [sample.orderCode, sample.clientName]))} />
      <h3>Sequence</h3>
      <SequenceTable label="Sequence preview" rows={plan.injections} detail={row => { const sample = row.aliquot_id ? byId.get(row.aliquot_id) : null; return sample ? `${sample.fullName} · ${sample.clientName}` : "—"; }} />
      {!atlasChecked ? <p className="notice warning" role="status">⚠ {ATLAS_UNCHECKED}</p> : atlas && <p className="notice warning" role="status">⚠ {atlas}</p>}
      <ActionForm action={saveBatchAction} submit="Save planned batch" pendingLabel="Saving…" className="form-actions">
        <Carried values={parsed.value} />
        <input type="hidden" name="plan" value={planKey(plan.injections)} />
      </ActionForm>
      <p className="muted"><small>Saving records version 1 as a planned batch and moves the orders to In batch. The sequence is frozen later, when you mark it exported.</small></p>
    </section>}
  </>;
}

function countLabel(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
