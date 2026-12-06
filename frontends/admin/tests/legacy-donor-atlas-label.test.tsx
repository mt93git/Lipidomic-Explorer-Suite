// 0064: un donante guardado con una grafía antigua (D-7, Donor_008, donor 9) se envía al Behaviour Atlas con UNA
// etiqueta derivada, su forma estándar Donor-<n> (atlasLabel, espejo de admin.atlas_label). El código guardado no
// cambia; el nombre del archivo se construye con la etiqueta y la página lo dice en una línea. Un código que ya es de
// puente se envía tal cual. Dos pacientes vivos de un cliente nunca exportan la misma etiqueta. Solo datos sintéticos.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AtlasFileName } from "@/components/atlas-file-name";
import { PatientTimeline } from "@/components/patient-timeline";
import { NOT_REQUESTABLE } from "@/components/visit-atlas-actions";
import { atlasFileId, atlasFileName, atlasLabel } from "@/lib/atlas-file-name";
import { otherPatientCodes, requestDemoAtlas } from "@/lib/atlas-request";
import { seedDemoStudies, type Visit } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/patients", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn(), saveTubeCommentAction: vi.fn() }));

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const ids = () => { let n = 0; return () => `synthetic-id-${++n}`; };
const tokens = (...list: string[]) => () => list.shift() ?? "T-ZZZZZ";
const visit = (extra: Partial<Visit> = {}): Visit => ({ id: "v-1", patientId: "p-1", day: null, label: null, receivedOn: "2099-03-01", requestedFor: [], ...extra });

describe("atlasLabel (admin.atlas_label)", () => {
  it("sends a legacy donor with its standard spelling and a bridge code as itself", () => {
    expect(atlasLabel("D-7")).toBe("Donor-7");
    expect(atlasLabel("Donor_008")).toBe("Donor-8");
    expect(atlasLabel("donor 9")).toBe("Donor-9");
    for (const code of ["Donor-3", "Yale-012", "Dana-1", "P-31"]) expect(atlasLabel(code)).toBe(code);
  });

  it("gives no label to a code with no standard bridge spelling", () => {
    for (const code of ["Donor:case-7", "D7x", "42", "D-1234567", "SYN-1234567", "Donor-1234567", "", null, undefined]) expect(atlasLabel(code)).toBeNull();
  });

  it("builds the file name's ID from the label", () => {
    expect(atlasFileId("D-7")).toEqual({ ok: true, id: "Donor-7" });
    expect(atlasFileId("Donor_008")).toEqual({ ok: true, id: "Donor-8" });
    expect(atlasFileId("donor 9")).toEqual({ ok: true, id: "Donor-9" });
    expect(atlasFileId("Donor-3")).toEqual({ ok: true, id: "Donor-3" });
    expect(atlasFileId("Yale-012")).toEqual({ ok: true, id: "Yale-012" });
    expect(atlasFileId("Dana-1")).toEqual({ ok: true, id: "Dana-1" });
    expect(atlasFileId("P-31")).toEqual({ ok: true, id: "P31" });
    for (const code of ["Donor:case-7", "D7x", "42"]) expect(atlasFileId(code)).toEqual({ ok: false, reason: expect.stringMatching(/not an Atlas bridge code/) });
    expect(atlasFileId("D-1234567")).toEqual({ ok: false, reason: "The patient code of this patient is not an Atlas bridge code." });
    expect(atlasFileName({ receivedOn: "2099-03-01", patientCode: "D-7", assay: "Behaviour", conditions: "Vehicle", token: "T-7K3QF" }))
      .toMatchObject({ ok: true, name: "20990301_Donor-7_Behaviour_Vehicle_T-7K3QF.nd2" });
  });
});

describe("the demo's Atlas request for a legacy donor", () => {
  it("issues a token, and keeps the stored code", () => {
    const issued = requestDemoAtlas(visit(), "D-7", { token: tokens("T-7K3QF"), id: ids(), others: ["SYN-001", "Donor-8"] });
    expect(issued).toMatchObject({ tubeToken: "T-7K3QF", requestedFor: ["behaviour_atlas"] });
    for (const code of ["Donor_008", "donor 9"]) expect(requestDemoAtlas(visit(), code, { token: tokens("T-BBBBB"), id: ids() }).tubeToken).toBe("T-BBBBB");
  });

  it("refuses when another live patient of the client is sent with the same label; the standard spelling still works", () => {
    expect(() => requestDemoAtlas(visit(), "D-7", { token: tokens("T-7K3QF"), id: ids(), others: ["Donor-7"] }))
      .toThrow("Another patient of this client is sent to the Atlas as Donor-7");
    expect(() => requestDemoAtlas(visit(), "Donor_9", { token: tokens("T-7K3QF"), id: ids(), others: ["d 9"] }))
      .toThrow("Another patient of this client is sent to the Atlas as Donor-9");
    expect(requestDemoAtlas(visit(), "Donor-7", { token: tokens("T-7K3QF"), id: ids(), others: ["D-7"] }).tubeToken).toBe("T-7K3QF");
    expect(() => requestDemoAtlas(visit(), "Donor:case-7", { token: tokens(), id: ids() })).toThrow("The patient code is not an Atlas bridge code");
  });

  it("compares with the other patients of the patient's own client only", () => {
    const patients = [
      { id: "p-1", clientId: CEDAR.id, code: "D-7" }, { id: "p-2", clientId: CEDAR.id, code: "SYN-001" },
      { id: "p-3", clientId: "another-client", code: "Donor-7" },
    ];
    expect(otherPatientCodes(patients, patients[0])).toEqual(["SYN-001"]);
  });

  it("the patient page shows the file name built from the label, with one line saying so", () => {
    const state = seedDemoStudies();
    state.patients.push({ id: "p-legacy", clientId: CEDAR.id, code: "D-7", status: "pending_clinical", diseaseCategory: null });
    const requested = requestDemoAtlas(visit({ id: "v-legacy", patientId: "p-legacy" }), "D-7",
      { token: tokens("T-7K3QF"), id: ids(), others: otherPatientCodes(state.patients, state.patients.at(-1)!) });
    state.visits.push(requested, visit({ id: "v-legacy-2", patientId: "p-legacy", receivedOn: "2099-03-02" }));
    render(<PatientTimeline overview={demoPatientOverview(state, CEDAR, "D-7", demoStudyPool())!} />);
    expect(screen.getByText("Sent to the Atlas as Donor-7 (stored as D-7).")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Conditions"), { target: { value: "Vehicle" } });
    expect(screen.getByLabelText("File name")).toHaveTextContent("20990301_Donor-7_Behaviour_Vehicle_T-7K3QF.nd2");
    // El otro tubo de D-7 puede pedir el Atlas: no dice que el código no es de puente.
    expect(screen.queryByText(NOT_REQUESTABLE)).toBeNull();
    expect(screen.getByRole("button", { name: "Request for the Atlas" })).toBeInTheDocument();
  });

  it("Receive a tube shows the same line; a code sent as itself shows none", () => {
    const { unmount } = render(<AtlasFileName token="T-7K3QF" patientCode="Donor_008" receivedOn="2099-03-01" withheld={null} />);
    expect(screen.getByText("Sent to the Atlas as Donor-8 (stored as Donor_008).")).toBeInTheDocument();
    unmount();
    render(<AtlasFileName token="T-7K3QF" patientCode="P-31" receivedOn="2099-03-01" withheld={null} />);
    expect(screen.queryByText(/Sent to the Atlas as/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Conditions"), { target: { value: "Vehicle" } });
    expect(screen.getByLabelText("File name")).toHaveTextContent("20990301_P31_Behaviour_Vehicle_T-7K3QF.nd2");
  });
});
