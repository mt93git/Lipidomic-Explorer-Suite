import type { FollowUpIndex, FollowUpSelection } from '../followUpView/model';

export function FollowUpControls({ index, selection = {}, onChange }: {
  index?: FollowUpIndex; selection?: FollowUpSelection; onChange: (selection: FollowUpSelection) => void;
}) {
  if (!index) return null;
  return <><label className="follow-up-control">Day
    <select aria-label="Day" value={selection.day ?? ''} onChange={e => onChange({ ...selection, day: e.target.value || undefined })}>
      <option value="">All days</option>
      {index.days.map(day => <option key={day}>{day}</option>)}
    </select>
  </label>
  <label className="follow-up-control">Patient
    <select aria-label="Patient" value={selection.patient ?? ''} onChange={e => onChange({ ...selection, patient: e.target.value || undefined })}>
      <option value="">All patients</option>
      {index.patients.map(patient => <option key={patient}>{patient}</option>)}
    </select>
  </label></>;
}
