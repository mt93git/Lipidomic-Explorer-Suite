// The three small fixes the full sweep of 2026-12-05 left (the project owner: "haz los tres arreglos pequeños del
// barrido"): one filled button while an access request is reviewed, the guide's button as tall as Menu in the client
// portal's bar, and every disclosure toggle at least 24 px tall (WCAG 2.2, 2.5.8). Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("sweep small fixes", () => {
  it("People: while a request is reviewed, Send invitation steps back so Approve is the one filled button", () => {
    expect(read("src/app/(workspace)/people/access-requests.tsx")).toMatch(/<tr key=\{request\.id\} className=\{expanded \? styles\.reviewing : undefined\} data-reviewing=\{expanded \|\| undefined\}>/);
    expect(read("src/app/(workspace)/people/invite-form.tsx")).toMatch(/<button className=\{`button \$\{styles\.sendInvite\}`\} disabled=\{pending\}>/);
    expect(read("src/app/(workspace)/people/people.module.css")).toMatch(/:global\(main:has\(tr\[data-reviewing\]\)\) \.sendInvite \{ background: var\(--surface\); color: var\(--blue\); border-color: var\(--field-line\); \}/);
  });
  it("the guide's button in the client portal's bar is 48 px, as Menu (its drawing stays 38 px)", () => {
    const css = read("src/components/companion/companion.module.css");
    expect(css).toMatch(/\.slot\{display:inline-flex;flex:none;width:48px;height:48px\}/);
    expect(css).toMatch(/\n\.dock\{width:48px;height:48px;padding:5px\}/);
  });
  it("every disclosure toggle in a page is at least 24 px tall", () => {
    expect(read("src/app/globals.css")).toMatch(/\nmain summary \{ min-height: 24px; \}/);
    // Two toggles sit in a line (a table cell, a sentence): inline-flex, so the height applies there too.
    expect(read("src/app/(workspace)/ingest-results/results.module.css")).toMatch(/\.checkTable details summary \{[^}]*display: inline-flex;[^}]*min-height: 24px;/);
    expect(read("src/app/(workspace)/notifications/notifications.module.css")).toMatch(/\.days \{ display: inline-flex; align-items: center; justify-content: center; min-height: 24px; min-width: 24px; \}/);
    expect(read("src/app/(workspace)/notifications/notifications.module.css")).toMatch(/\.inline summary \{[^}]*min-width: 24px;/);
  });
});
