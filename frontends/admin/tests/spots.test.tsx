// Step 4 of the prototype plan (approved by the project owner on 2026-12-04): three small illustrations in the style of
// the sign-in art, only where a screen is empty or finished. "empty": a client with no patients, a patient with no
// tube; "nomatch": Patients and Pipeline when nothing matches; "saved": the end of Receive a tube. Decorative (hidden
// from screen readers), a light and a dark drawing with the theme choosing one, and the gentle rise stops under
// reduced motion. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PatientTimeline } from "@/components/patient-timeline";
import { PatientRoster, PatientsEmpty } from "@/components/patient-roster";
import { ReceiveTube } from "@/components/receive-tube";
import { Spot } from "@/components/spot";
import { SPOTS } from "@/components/spot-art";
import { seedDemoStudies } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";
import { typeConditions } from "./helpers/conditions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/patients", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn(), saveTubeCommentAction: vi.fn() }));

const spots = (container: HTMLElement) => [...container.querySelectorAll("[data-spot]")].map(item => item.getAttribute("data-spot"));

describe("the three illustrations", () => {
  it("are decorative, with a light and a dark drawing, made of fixed shapes only", () => {
    const { container } = render(<Spot name="empty" />);
    const spot = container.querySelector(".spot")!;
    expect(spot).toHaveAttribute("aria-hidden", "true");
    expect(spot.querySelector(".spot-light svg")).not.toBeNull();
    expect(spot.querySelector(".spot-dark svg")).not.toBeNull();
    for (const { light, dark } of Object.values(SPOTS)) for (const svg of [light, dark]) {
      expect(svg).toMatch(/^<svg [^>]*aria-hidden="true" focusable="false">/);
      expect(svg).not.toMatch(/<script|<foreignObject|\son\w+=|href=/i);
      // The rise and the float stop under reduced motion; their names are their own.
      expect(svg).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\.spot-fl,\.spot-up\{animation:none!important\}\}/);
      expect(svg).not.toMatch(/@keyframes (up|bob)\{/);
    }
  });

  it("show where a screen has nothing yet: a client with no patients and a patient with no tube", () => {
    const empty = render(<PatientsEmpty clientId="example-meridian" />);
    expect(spots(empty.container)).toEqual(["empty"]);
    empty.unmount();
    const overview = demoPatientOverview(seedDemoStudies(), { id: "example-cedar", name: "Example Cedar" }, "SYN-002", demoStudyPool())!;
    const { container } = render(<PatientTimeline overview={{ ...overview, visits: [] }} />);
    expect(screen.getByText("No tube yet.").closest(".empty-state")!.querySelector('[data-spot="empty"]')).not.toBeNull();
    expect(spots(container)).toEqual(["empty"]);
  });

  it("show where a search finds nothing on Patients, one at a time", () => {
    const rows = [{ code: "SYN-001", href: "/patients/SYN-001?client=example-cedar", kind: "Patient", client: { id: "example-cedar", name: "Example Cedar" }, days: [0], pending: 0, lastReceived: null, status: "Complete", complete: true }];
    const { container } = render(<PatientRoster rows={rows} clients={[rows[0].client]} />);
    expect(spots(container)).toEqual([]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search patients" }), { target: { value: "nothing-like-this" } });
    expect(screen.getByText("No patient matches.").closest("[role=status]")!.querySelector('[data-spot="nomatch"]')).not.toBeNull();
    expect(spots(container)).toEqual(["nomatch"]);
  });

  it("end Receive a tube with the saved illustration beside what was recorded", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day pending", tube: { patient: "SYN-001", day: null, patientCreated: false, visitCreated: true, visitId: "v-1",
      receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "SYN-001" } });
    const { container } = render(<ReceiveTube client={{ id: "example-cedar", name: "Example Cedar" }} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    expect(spots(container)).toEqual([]);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-001" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm / }));
    const heading = await screen.findByRole("heading", { name: "Tube saved" });
    expect(spots(container)).toEqual(["saved"]);
    expect(heading.closest("section")!.querySelector('[data-spot="saved"]')).not.toBeNull();
  });

  it("are 200 px on a desktop and 150 px on a phone, and the theme shows one drawing (print stays light)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8").replace(/\r\n/g, "\n");
    const part = css.slice(css.indexOf("/* Step 4 of the prototype plan (2026-12-04): the three small illustrations"));
    expect(part).toMatch(/\n\.spot \{[^}]*width: 200px;/);
    expect(part).toMatch(/@media \(max-width: 760px\) \{\n {2}\.spot \{ width: 150px; \}/);
    expect(part).toMatch(/@media screen \{\n {2}:root\[data-theme="dark"\] \.spot-light \{ display: none; \}\n {2}:root\[data-theme="dark"\] \.spot-dark \{ display: block; \}/);
    expect(part).toMatch(/@media screen and \(prefers-color-scheme: dark\) \{\n {2}:root\[data-theme="system"\] \.spot-light \{ display: none; \}/);
  });
});
