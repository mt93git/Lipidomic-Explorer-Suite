import "server-only";
import { readSampleLabel, type LabelReading } from "./sample-label";

// Reads the patient ID on a tube-label photo with a LOCAL vision model, optional. LABEL_VISION_URL is an
// OpenAI-compatible chat completions endpoint (for example a model served on this machine or the lab's network:
// http://127.0.0.1:11434/v1/chat/completions); LABEL_VISION_MODEL names the model. Without LABEL_VISION_URL the
// "Take photo" button is not shown. Only a loopback or private-network address is used: a public address is treated as
// unset, so a photo never leaves the lab's network.
// Privacy: the image travels in memory only (a data: URL in the request body). It is never written to disk, the
// database, storage or a log; the log lines below carry no image, prompt or answer, only a status. Whatever the model
// returns goes through sample-label.ts and the same confirm step as a typed label.

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
export const VISION_PROMPT = "You read sample tube labels. Reply with only the patient ID printed on the label: letters and a number, "
  + "like Yale-012 (add -D and the day only if a day is printed, like Yale-012-D5). No other words. If you cannot read a patient ID, reply NONE.";

type Env = Record<string, string | undefined>;
export type VisionConfig = { url: string; model: string | null };

// 127.0.0.0/8, ::1, localhost, 10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, *.local, *.internal and single-label
// names (a container's service name).
function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
  const ip = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return !host.includes(".") && !host.includes(":");
}

let warned = false;
export function labelVisionConfig(env: Env = process.env): VisionConfig | null {
  const raw = env.LABEL_VISION_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !isLocalHost(url.hostname)) {
    if (!warned) { warned = true; console.warn("[label-vision] LABEL_VISION_URL is not a local or private-network address: label photos are off"); }
    return null;
  }
  return { url: url.toString(), model: env.LABEL_VISION_MODEL?.trim() || null };
}
export const labelVisionEnabled = (env: Env = process.env) => labelVisionConfig(env) !== null;

// The model's answer as one line of label text: code fences, quotes and a "Patient ID:" lead-in removed.
export function cleanAnswer(content: unknown): string {
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.map(part => (part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : "")).join(" ") : "";
  const line = text.replace(/```[a-z]*|```/gi, " ").split(/\r?\n/).map(item => item.trim()).find(Boolean) ?? "";
  return line.replace(/^(patient\s*id|id|label)\s*[:=-]\s*/i, "").replace(/^["'`]+|["'`.]+$/g, "").trim().slice(0, 80);
}

export type PhotoReading = { text: string; reading: LabelReading } | { error: string };
type Deps = { env?: Env; fetch?: typeof fetch };

export async function readLabelPhoto(photo: { bytes: Uint8Array; type: string }, deps: Deps = {}): Promise<PhotoReading> {
  const config = labelVisionConfig(deps.env ?? process.env);
  if (!config) return { error: "Label photos are not available on this server. Type or scan the label instead." };
  if (!PHOTO_TYPES.has(photo.type)) return { error: "Choose a photo (JPEG, PNG, WebP or HEIC)." };
  if (!photo.bytes.byteLength || photo.bytes.byteLength > MAX_PHOTO_BYTES) return { error: "The photo must be 5 MB at most." };
  const body = {
    ...(config.model ? { model: config.model } : {}),
    temperature: 0,
    max_tokens: 32,
    messages: [
      { role: "system", content: VISION_PROMPT },
      { role: "user", content: [
        { type: "text", text: "Read the patient ID on this tube label." },
        { type: "image_url", image_url: { url: `data:${photo.type};base64,${Buffer.from(photo.bytes).toString("base64")}` } },
      ] },
    ],
  };
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(config.url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store",
    });
  } catch (error) {
    console.error(`[label-vision] the local model did not answer (${error instanceof Error ? error.name : "error"})`);
    return { error: "The label reader did not answer. Type or scan the label instead." };
  }
  if (!response.ok) {
    console.error(`[label-vision] the local model answered ${response.status}`);
    return { error: "The label reader could not read this photo. Type or scan the label instead." };
  }
  let content: unknown;
  try {
    content = ((await response.json()) as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
  } catch {
    return { error: "The label reader gave an answer that is not JSON. Type or scan the label instead." };
  }
  const text = cleanAnswer(content);
  if (!text || /^none$/i.test(text)) return { error: "No patient ID could be read on the photo. Type or scan the label instead." };
  return { text, reading: readSampleLabel(text) };
}
