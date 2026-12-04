// @vitest-environment node
// The optional label-photo reader (lib/label-vision.ts) against a fake OpenAI-compatible endpoint on this machine (no
// real model): what is sent, what comes back through sample-label.ts, and that nothing of the photo is logged or kept.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanAnswer, labelVisionConfig, labelVisionEnabled, OPENAI_CHAT_URL, readLabelPhoto, VISION_PROMPT } from "@/lib/label-vision";
import { LABEL_RECORD_NUMBER } from "@/lib/sample-label";

let server: Server;
let url = "";
let answer: { status: number; content: unknown } = { status: 200, content: "Yale-012" };
const received: { headers: IncomingMessage["headers"]; body: Record<string, unknown> }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let data = "";
    request.on("data", chunk => { data += chunk; });
    request.on("end", () => {
      received.push({ headers: request.headers, body: JSON.parse(data) });
      response.writeHead(answer.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer.content } }] }));
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
});
afterAll(() => new Promise<void>(done => server.close(() => done())));
afterEach(() => { received.length = 0; vi.restoreAllMocks(); });

// A few synthetic bytes standing in for a JPEG.
const photo = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]), type: "image/jpeg" };
const env = () => ({ LABEL_VISION_URL: url, LABEL_VISION_MODEL: "synthetic-vision" });

describe("label vision adapter", () => {
  it("is off without LABEL_VISION_URL or a key, without LABEL_VISION_MODEL, and with a public address other than OpenAI's", () => {
    expect(labelVisionConfig({})).toBeNull();
    expect(labelVisionConfig({ LABEL_VISION_URL: "  " })).toBeNull();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(labelVisionConfig({ LABEL_VISION_URL: "https://vision.example.com/v1/chat/completions" })).toBeNull();
    expect(labelVisionConfig({ LABEL_VISION_URL: "https://vision.example.com/v1/chat/completions", LABEL_VISION_API_KEY: "fake", LABEL_VISION_MODEL: "m" })).toBeNull();
    expect(labelVisionConfig({ LABEL_VISION_URL: "http://api.openai.com/v1/chat/completions", LABEL_VISION_MODEL: "m" })).toBeNull();
    expect(labelVisionConfig({ LABEL_VISION_URL: "http://192.168.1.20:8080/v1/chat/completions", LABEL_VISION_MODEL: "m" })).toEqual({ url: "http://192.168.1.20:8080/v1/chat/completions", model: "m", apiKey: null, openai: false });
    expect(labelVisionConfig({ LABEL_VISION_URL: "http://vision:8000/v1/chat/completions" })).toBeNull(); // no model
    expect(labelVisionConfig({ LABEL_VISION_API_KEY: "fake" })).toBeNull(); // no model
    expect(labelVisionConfig({ LABEL_VISION_API_KEY: "fake", LABEL_VISION_MODEL: "synthetic-vision" })).toEqual({ url: OPENAI_CHAT_URL, model: "synthetic-vision", apiKey: "fake", openai: true });
    expect(labelVisionEnabled({ LABEL_VISION_API_KEY: "fake", LABEL_VISION_MODEL: "synthetic-vision" })).toBe(true);
    expect(labelVisionEnabled({ LABEL_VISION_MODEL: "synthetic-vision" })).toBe(false);
  });

  it("posts the photo in memory to the local endpoint and returns what it read, through the label reader", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    answer = { status: 200, content: "```\nPatient ID: YALE012\n```" };
    const result = await readLabelPhoto(photo, { env: env() });
    expect(result).toEqual({ text: "YALE012", reading: { label: { patient: "YALE-012", raw: "YALE012" }, nearMisses: [] } });
    const [call] = received;
    expect(call.body).toMatchObject({ model: "synthetic-vision", temperature: 0, messages: [{ role: "system", content: VISION_PROMPT }, { role: "user" }] });
    const parts = (call.body.messages as { content: unknown }[])[1].content as { type: string; image_url?: { url: string } }[];
    expect(parts.find(part => part.type === "image_url")?.image_url?.url).toBe(`data:image/jpeg;base64,${Buffer.from(photo.bytes).toString("base64")}`);
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });

  it("a model answer that is not a label still goes to the confirm step as text; NONE and errors are said plainly, with no photo in the log", async () => {
    answer = { status: 200, content: "Sample: Yale-012-D5" };
    const near = await readLabelPhoto(photo, { env: env() });
    expect(near).toMatchObject({ text: "Sample: Yale-012-D5", reading: { label: null, nearMisses: [{ suggestion: { patient: "Yale-012", day: 5 } }] } });
    answer = { status: 200, content: "NONE" };
    expect(await readLabelPhoto(photo, { env: env() })).toEqual({ error: expect.stringMatching(/No patient ID/) });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    answer = { status: 500, content: null };
    expect(await readLabelPhoto(photo, { env: env() })).toEqual({ error: expect.stringMatching(/could not read/) });
    expect(error).toHaveBeenCalledWith("[label-vision] the label reader answered 500");
    expect(await readLabelPhoto({ ...photo, type: "application/pdf" }, { env: env() })).toEqual({ error: expect.stringMatching(/Choose a photo/) });
    expect(await readLabelPhoto(photo, { env: {} })).toEqual({ error: expect.stringMatching(/not available/) });
  });

  it("refuses an answer that looks like a medical record number without returning or logging it", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    for (const content of ["MR 1234567", "MR-1234567", "Patient ID: 12-34-567"]) {
      answer = { status: 200, content };
      expect(await readLabelPhoto(photo, { env: env() })).toEqual({ error: LABEL_RECORD_NUMBER });
    }
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });

  it("sends no Authorization header without LABEL_VISION_API_KEY", async () => {
    answer = { status: 200, content: "Yale-012" };
    await readLabelPhoto(photo, { env: env() });
    expect(received[0].headers.authorization).toBeUndefined();
  });

  it("cleans the usual wrappers of a model answer", () => {
    expect(cleanAnswer("\"Yale-012\".")).toBe("Yale-012");
    expect(cleanAnswer([{ type: "text", text: "Label: Yale-7" }])).toBe("Yale-7");
    expect(cleanAnswer(null)).toBe("");
  });

  it("keeps nothing: no file system, database, storage or log of the image in its source", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/label-vision.ts"), "utf8");
    expect(source).not.toMatch(/from ["']node:fs|writeFile|createWriteStream|supabase|storage\.from|console\.\w+\([^)]*(base64|bytes|content|text)\b/);
  });
});

describe("label vision through the OpenAI API (a fake fetch: no network)", () => {
  const KEY = "synthetic-key-not-a-real-one";
  const openaiEnv = { LABEL_VISION_API_KEY: KEY, LABEL_VISION_MODEL: "synthetic-vision" };
  const fakeFetch = (status = 200, content: unknown = "SYN-002") => vi.fn(async (...args: Parameters<typeof fetch>) => {
    expect(args).toHaveLength(2); // the URL and the request
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status, headers: { "Content-Type": "application/json" } });
  });

  it("posts to api.openai.com with the key as a Bearer header, the model from LABEL_VISION_MODEL and nothing stored", async () => {
    const fetch = fakeFetch();
    const result = await readLabelPhoto(photo, { env: openaiEnv, fetch });
    expect(result).toMatchObject({ text: "SYN-002", reading: { label: { patient: "SYN-002" } } });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect((init!.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ model: "synthetic-vision", store: false, max_completion_tokens: 4096, messages: [{ role: "system", content: VISION_PROMPT }, { role: "user" }] });
    expect(body).not.toHaveProperty("temperature");
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  it("refuses a HEIC photo without calling OpenAI, which does not take it; a local reader still gets it", async () => {
    const fetch = fakeFetch();
    for (const type of ["image/heic", "image/heif"]) {
      expect(await readLabelPhoto({ ...photo, type }, { env: openaiEnv, fetch })).toEqual({ error: expect.stringMatching(/HEIC photos cannot be read here/) });
    }
    expect(fetch).not.toHaveBeenCalled();
    answer = { status: 200, content: "Yale-012" };
    expect(await readLabelPhoto({ ...photo, type: "image/heic" }, { env: env() })).toMatchObject({ text: "Yale-012" });
  });

  it("never logs the key or the answer when OpenAI refuses or fails", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    expect(await readLabelPhoto(photo, { env: openaiEnv, fetch: fakeFetch(401, "secret answer SYN-777") })).toEqual({ error: expect.stringMatching(/could not read/) });
    const thrown = vi.fn(async () => { throw new TypeError(`network down ${KEY}`); });
    expect(await readLabelPhoto(photo, { env: openaiEnv, fetch: thrown })).toEqual({ error: expect.stringMatching(/did not answer/) });
    const logged = logs.flatMap(spy => spy.mock.calls.flat()).map(String).join("\n");
    expect(logged).toContain("answered 401");
    expect(logged).not.toMatch(new RegExp(`${KEY}|SYN-777|base64`));
  });
});
