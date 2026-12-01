import type { FollowUpIndex, FollowUpSelection } from './model';

export interface CanvasFollowUp { index: FollowUpIndex; key: string }

export function validSelection(index: FollowUpIndex, selection?: FollowUpSelection): FollowUpSelection {
  return selection?.day && index.days.includes(selection.day) ? { day: selection.day } : {};
}

export function readFollowUp({ index, key }: CanvasFollowUp): FollowUpSelection {
  try { return validSelection(index, JSON.parse(localStorage.getItem(key) ?? 'null')); }
  catch { return {}; }
}

export function writeFollowUp({ key }: CanvasFollowUp, selection: FollowUpSelection) {
  try { localStorage.setItem(key, JSON.stringify(selection)); } catch { /* The canvas still works with storage disabled. */ }
}
