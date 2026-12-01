"use client";

import { useState } from "react";

// The order's samples going to the Behaviour Atlas, as their distinct Atlas codes, one per line on the clipboard.
export function CopyAtlasCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  if (!codes.length) return <p className="muted"><small>No sample of this order goes to the Atlas yet (mark them on the patient pages).</small></p>;
  const copy = async () => {
    try { await navigator.clipboard.writeText(codes.join("\n")); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  };
  return <p>
    <button type="button" className="button secondary" onClick={copy}>Copy Atlas codes</button>{" "}
    <small className="muted"><span className="mono">{codes.join(", ")}</span>{copied && <span role="status"> · Copied {codes.length === 1 ? "1 code" : `${codes.length} codes`}</span>}</small>
  </p>;
}
