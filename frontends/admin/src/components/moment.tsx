import type { ReactNode } from "react";
import { Spot } from "@/components/spot";

// P2 of the sweep's proposals (2026-12-05): the end of a daily task (the last signature a release needs, a batch marked
// acquired) as a short line beside the saved drawing. A status, so screen readers announce it; it lives in the page's
// URL, so it is gone when you move on. No confetti, no streaks.
export function Moment({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="notice success moment" role="status">
    <Spot name="saved" className="moment-spot" />
    <p><strong>{title}</strong> {children}</p>
  </div>;
}
