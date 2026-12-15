// @vitest-environment node
// Review of 0075, ASTR4 (0076): the retention of the email log's addresses runs by itself once a day. The timer and its
// service are versioned in frontends/deploy/notification-privacy/ and frontends/deploy/SERVER.md names them; the
// coordinator installs them on the server after the merge. This checks the files say what SERVER.md promises.
import { execFile, type ExecFileException } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const deploy = join(__dirname, "..", "..", "deploy");
const read = (...parts: string[]) => readFileSync(join(deploy, ...parts), "utf8").replace(/\r\n/g, "\n");

describe("ASTR4: the daily timer of POST /api/cron/pseudonymise-notifications", () => {
  it("runs daily, catches up a missed day, and fails loudly on any answer but 2xx", () => {
    const timer = read("notification-privacy", "admin-notification-privacy@.timer");
    expect(timer).toMatch(/^OnCalendar=daily$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
    expect(timer).toMatch(/^WantedBy=timers\.target$/m);
    const service = read("notification-privacy", "admin-notification-privacy@.service");
    expect(service).toMatch(/^Type=oneshot$/m);
    expect(service).toMatch(/^EnvironmentFile=%h\/\.config\/admin-results-check\/%i\.env$/m);
    expect(service).toContain("--max-redirs 0");
    expect(service).toContain("--config -");
    expect(service).toContain('-X POST "$$ADMIN_URL/api/cron/pseudonymise-notifications"');
    expect(service).not.toMatch(/Bearer [0-9a-f]{8}/);
  });

  it("is named in SERVER.md with its exact unit, installed per environment with the failure alert", () => {
    const server = read("SERVER.md");
    expect(server).toContain("| Old notification addresses, daily | `admin-notification-privacy@.service`, `.timer`");
    expect(server).toContain("systemctl --user enable --now admin-notification-privacy@production.timer");
    expect(server).not.toContain("not installed yet");
    const readme = read("notification-privacy", "README.md");
    expect(readme).toContain("onfailure.conf");
    expect(readme).toContain("systemctl --user enable --now admin-notification-privacy@staging.timer");
  });
});

// Round 2 (0077, ASTR4): the unit's own command, run by sh against a local server: success only for HTTP 200 with the
// route's JSON; a redirect (the POST never reached the cron), another body or another status fails the unit.
describe("ASTR4 round 2: the timer's command needs HTTP 200 and the route's JSON", () => {
  const CRON = "synthetic-cron-value";
  // ExecStart as systemd hands it to sh: the single-quoted argument of /bin/sh -c, with "\\" read as "\", "$$" as "$"
  // and "%%" as "%".
  const command = () => {
    const line = read("notification-privacy", "admin-notification-privacy@.service").split("\n").find(item => item.startsWith("ExecStart="))!;
    const quoted = /^ExecStart=\/bin\/sh -c '(.*)'$/.exec(line)![1];
    return quoted.replace(/\\\\/g, "\\").replace(/\$\$/g, "$").replace(/%%/g, "%");
  };
  async function run(answer: (request: IncomingMessage, response: ServerResponse) => void) {
    const seen: { method?: string; url?: string; authorization?: string }[] = [];
    const server = createServer((request, response) => { seen.push({ method: request.method, url: request.url, authorization: request.headers.authorization }); answer(request, response); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const result = await new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
      const env = { PATH: process.env.PATH, ADMIN_URL: `http://127.0.0.1:${port}/admin`, ADMIN_CRON_SECRET: CRON } as unknown as NodeJS.ProcessEnv;
      // Windows has no /bin/sh: the sh of Git for Windows, on the PATH.
      execFile(process.platform === "win32" ? "sh" : "/bin/sh", ["-c", command()], { env, timeout: 20_000, encoding: "utf8" },
        (error: ExecFileException | null, stdout: string, stderr: string) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr }));
    });
    await new Promise<void>(resolve => server.close(() => resolve()));
    return { ...result, seen };
  }
  const json = (status: number, body: unknown) => (_: IncomingMessage, response: ServerResponse) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };

  it("succeeds on HTTP 200 with {pseudonymised, more}, after one POST with the secret", async () => {
    const ok = await run(json(200, { pseudonymised: 3, more: false }));
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain('{"pseudonymised":3,"more":false}');
    expect(ok.seen).toEqual([{ method: "POST", url: "/admin/api/cron/pseudonymise-notifications", authorization: `Bearer ${CRON}` }]);
    expect((await run(json(200, { pseudonymised: 500, more: true }))).code).toBe(0);
  });

  it("fails on a redirect (not followed), another status or another body", async () => {
    for (const status of [301, 302, 307, 308]) {
      const redirected = await run((_, response) => { response.writeHead(status, { Location: "/admin/sign-in" }); response.end(); });
      expect(redirected.code, String(status)).not.toBe(0);
      expect(redirected.seen, String(status)).toHaveLength(1);
      expect(redirected.stderr).toContain(`HTTP status ${status}`);
    }
    for (const answer of [json(503, { error: "This is the example workspace: it has no email log to pseudonymise." }), json(500, { error: "failed" }),
      json(200, { error: "something else" }), json(200, { pseudonymised: 3 }),
      (_: IncomingMessage, response: ServerResponse) => { response.writeHead(200, { "Content-Type": "text/html" }); response.end("<html>Sign in</html>"); }]) {
      expect((await run(answer)).code).not.toBe(0);
    }
  });
});
