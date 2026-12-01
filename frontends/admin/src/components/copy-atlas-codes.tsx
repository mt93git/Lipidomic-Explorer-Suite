"use client";

import { useState } from "react";
import { atlasClipboard, type AtlasLine } from "@/lib/study-view";

// The order's samples going to the Behaviour Atlas, one line per sample on the clipboard: "<Atlas code>\t<sample ID>\t<matrix>".
export function CopyAtlasCodes({ lines }: { lines: AtlasLine[] }) {
  const [copied, setCopied] = useState(false);
  if (!lines.length) return <p className="muted"><small>No sample of this order goes to the Atlas yet (mark them on the patient pages).</small></p>;
  const codes = [...new Set(lines.map(line => line.code))];
  const copy = async () => {
    try { await navigator.clipboard.writeText(atlasClipboard(lines)); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  };
  return <p>
    <button type="button" className="button secondary" onClick={copy}>Copy Atlas codes</button>{" "}
    <small className="muted"><span className="mono">{codes.join(", ")}</span>{copied && <span role="status"> · Copied {lines.length === 1 ? "1 sample" : `${lines.length} samples`}</span>}</small>
  </p>;
}
