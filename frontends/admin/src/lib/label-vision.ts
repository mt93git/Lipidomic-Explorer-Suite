import "server-only";
import { looksLikeRecordNumber } from "./atlas-file-name";
import { getEnvironment } from "./environment";
import { LABEL_RECORD_NUMBER, readSampleLabel, type LabelReading } from "./sample-label";

// Reads the patient ID on a tube-label photo with a vision model, optional: a model on this machine or the lab's
// network (LABEL_VISION_URL, an OpenAI-compatible chat completions endpoint such as
// http://127.0.0.1:11434/v1/chat/completions), or the OpenAI API (LABEL_VISION_API_KEY; LABEL_VISION_URL then defaults
// to https://api.openai.com/v1/chat/completions). LABEL_VISION_MODEL names the model and is required (no model name is
// built in). The key, when set, goes only in the Authorization header. Only a loopback or private-network address, or
// https://api.openai.com, is used: any other public address is treated as unset. Without a usable configuration the
// "Take photo" button is not shown.
// Privacy: the image travels in memory only (a data: URL in the request body; OpenAI is asked not to store it). It is
// never written to disk, the database, storage or a log; the log lines below carry no image, prompt, key or answer,
// only a status. The prompt asks only for the patient ID. Whatever the model returns goes through sample-label.ts and
// the same confirm step as a typed label; an answer that looks like a medical record number is refused here and never
// leaves the server.

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
// OpenAI answered 400 ("unsupported image") to a HEIC photo (measured 2026-12-04), so HEIC and HEIF are refused with
// their own words, without a call.
const OPENAI_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
// OpenAI's reasoning models spend this budget thinking before they answer: with 1024, 3 of 39 synthetic labels came back
// empty (finish_reason "length", measured 2026-12-04); the longest full answer took 1102 tokens.
const OPENAI_MAX_COMPLETION_TOKENS = 4096;
export const VISION_PROMPT = "You read sample tube labels. Reply with only the patient ID printed on the label: letters and a number, "
  + "like Yale-012 (add -D and the day only if a day is printed, like Yale-012-D5). No other words. If you cannot read a patient ID, reply NONE.";

type Env = Record<string, string | undefined>;
export type VisionConfig = { url: string; model: string; apiKey: string | null; openai: boolean };
export const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";
const OPENAI_HOST = "api.openai.com";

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

const warned = new Set<string>();
const warnOnce = (message: string) => { if (!warned.has(message)) { warned.add(message); console.warn(`[label-vision] ${message}: label photos are off`); } };

export function labelVisionConfig(env: Env = process.env): VisionConfig | null {
  const apiKey = env.LABEL_VISION_API_KEY?.trim() || null;
  const raw = env.LABEL_VISION_URL?.trim() || (apiKey ? OPENAI_CHAT_URL : "");
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  const openai = url.protocol === "https:" && url.hostname === OPENAI_HOST && (url.port === "" || url.port === "443");
  if (!openai && (!/^https?:$/.test(url.protocol) || !isLocalHost(url.hostname))) {
    warnOnce("LABEL_VISION_URL is neither a local or private-network address nor https://api.openai.com");
    return null;
  }
  const model = env.LABEL_VISION_MODEL?.trim();
  if (!model) { warnOnce("LABEL_VISION_MODEL is not set"); return null; }
  return { url: url.toString(), model, apiKey, openai };
}
export const labelVisionEnabled = (env: Env = process.env) => labelVisionConfig(env) !== null;
// "Photo (optional)" is offered with a vision model; the demo offers it anyway, with an example reader (receive/actions.ts).
export const labelPhotoOffered = () => labelVisionEnabled() || getEnvironment().mock;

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
  if (config.openai && !OPENAI_PHOTO_TYPES.has(photo.type)) return { error: "HEIC photos cannot be read here. Take the photo as JPEG, or type or scan the label instead." };
  if (!photo.bytes.byteLength || photo.bytes.byteLength > MAX_PHOTO_BYTES) return { error: "The photo must be 5 MB at most." };
  // OpenAI: no stored completion, and no temperature or max_tokens (some of its models refuse them); a token budget
  // that leaves room for a reasoning model's thinking. A local server keeps the deterministic, short request.
  const limits = config.openai ? { store: false, max_completion_tokens: OPENAI_MAX_COMPLETION_TOKENS } : { temperature: 0, max_tokens: 32 };
  const body = {
    model: config.model,
    ...limits,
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
      method: "POST", headers: { "Content-Type": "application/json", ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store",
    });
  } catch (error) {
    console.error(`[label-vision] the label reader did not answer (${error instanceof Error ? error.name : "error"})`);
    return { error: "The label reader did not answer. Type or scan the label instead." };
  }
  if (!response.ok) {
    console.error(`[label-vision] the label reader answered ${response.status}`);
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
  if (looksLikeRecordNumber(text)) return { error: LABEL_RECORD_NUMBER };
  return { text, reading: readSampleLabel(text) };
}
