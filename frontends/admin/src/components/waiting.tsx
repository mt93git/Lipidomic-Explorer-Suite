"use client";
import { useEffect, useState } from "react";

const clock = () => Date.now();

// P3 of the sweep's proposals (2026-12-05): a slow upload shows a turning wheel with the seconds it has taken (the
// project owner chose seconds over a percentage). Nothing shows for the first second, so a fast upload changes nothing.
// Mount it only while the work runs. Screen readers hear the label once; the seconds are hidden from them.
export function Waiting({ label }: { label: string }) {
  const [start] = useState(clock);
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(clock()), 250);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - start) / 1000);
  return <span role="status" className="waiting-slot">
    {seconds >= 1 && <span className="waiting">{label}… <span aria-hidden="true">{seconds} s</span></span>}
  </span>;
}
