import { useEffect, useRef, useState } from 'react';
import { changeUploadChoice, mergeUploadChoices, uploadDataset, uploadReadSummary, withDetected, type UploadAnswers, type UploadChoice } from '../../api/datasetUpload';
import './UploadDataset.css';
export function UploadDataset({ onUploaded, onCancel, workspace }: { onUploaded(adminDatasetId: string): void; onCancel(): void; workspace?: string }) {
 const dialog = useRef<HTMLDialogElement>(null);
 useEffect(() => {
  const previous = document.activeElement as HTMLElement | null;
  dialog.current?.showModal();
  return () => { dialog.current?.close(); previous?.focus(); };
 }, []);
 const [file, setFile] = useState<File>();
 const [metadataFile, setMetadataFile] = useState<File>();
 const [choices, setChoices] = useState<UploadAnswers>({});
 const [missing, setMissing] = useState<UploadChoice[]>([]);
 const [changing, setChanging] = useState(false);
 const [busy, setBusy] = useState(false), [error, setError] = useState('');
 async function submit() {
  if (!file || busy) return;
  setBusy(true); setError('');
  try {
   const result = await uploadDataset(file, choices, workspace, metadataFile);
   if (result.status === 'ready') onUploaded(result.adminDatasetId);
   else {
    setMissing(mergeUploadChoices(missing, result.missing, choices));
    setChoices(withDetected(choices, result.missing));
    setChanging(false);
   }
  } catch (e) { setError((e as Error).message); }
  finally { setBusy(false); }
 }
 return <dialog ref={dialog} onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }} className="upload-dataset" role="dialog" aria-modal="true" aria-labelledby="upload-dataset-title">
  <h2 id="upload-dataset-title">Upload an Excel workbook</h2>
  <p>Add an extra dataset, then prepare it with Team’s settings.</p>
  <form onSubmit={e => { e.preventDefault(); void submit(); }}>
   <label>Excel workbook<input type="file" accept=".xlsx,.xls" disabled={busy} required onChange={e => { setFile(e.target.files?.[0]); setChoices({}); setMissing([]); setChanging(false); setError(''); }} /></label>
   <label>Sample labels (optional)<input type="file" accept=".csv,.tsv,.txt,.xlsx" disabled={busy} onChange={e => { setMetadataFile(e.target.files?.[0]); setChoices({}); setMissing([]); setChanging(false); setError(''); }} /></label>
   <UploadChoices missing={missing} choices={choices} changing={changing} busy={busy} onChange={() => setChanging(true)}
    onChoose={(name, value) => { const next = changeUploadChoice(choices, missing, name, value); setChoices(next.choices); setMissing(next.missing); }} />
   {error && <p role="alert">{error}</p>}
   {busy && <p role="status">Reading workbook…</p>}
   <footer><button type="button" disabled={busy} onClick={onCancel}>Cancel</button><button type="submit" disabled={!file || busy}>Continue</button></footer>
  </form>
 </dialog>;
}
/** What the API read from the workbook's standard names as one line with Change, and a question only for what it could not
 * read; Change opens the questions for every choice, with what was read already chosen. */
export function UploadChoices({ missing, choices, changing, busy, onChoose, onChange }: { missing: UploadChoice[]; choices: UploadAnswers; changing: boolean; busy: boolean;
 onChoose(name: string, value: string): void; onChange(): void }) {
 const summary = changing ? null : uploadReadSummary(missing);
 const firstChoice = useRef<HTMLSelectElement>(null);
 useEffect(() => { if (changing) firstChoice.current?.focus(); }, [changing]);
 const visible = missing.filter(choice => changing || choice.detected === undefined);
 const none = (name: string) => name === 'metadataSheet' ? 'Continue without sample labels' : 'Not in this workbook';
 return <>
  <div className={summary ? 'upload-read' : undefined}>
   <span role="status">{summary}</span>
   {summary && <> <button type="button" className="link" disabled={busy} aria-label="Change how the workbook is read" onClick={onChange}>Change</button></>}
  </div>
  {visible.map((choice, index) => {
   const answer = choices[choice.name];
   return <label key={choice.name}>{choice.label}
    <select ref={index === 0 ? firstChoice : undefined} required value={typeof answer === 'string' ? answer : ''} disabled={busy} onChange={e => onChoose(choice.name, e.target.value)}>
     <option value="">Choose an option</option>{choice.choices.map(value => <option key={value} value={value}>{value === '__none__' ? none(choice.name) : value === '__all__' ? 'All sheets combined' : value}</option>)}
    </select>
   </label>;
  })}
 </>;
}
