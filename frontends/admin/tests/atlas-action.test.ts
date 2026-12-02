import { describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => ({ view: "staff", clients: [{ id: "example-cedar", name: "Example Cedar" }] })) }));
vi.mock("@/lib/data/studies", () => ({ setAtlasMark: vi.fn(async () => undefined) }));

// After a click on "Send to Atlas" the patient page (0047: the client's patient) must show the new state without a reload.
describe("setAtlasAction", () => {
  it("revalidates the patient page and the study matrices before going back", async () => {
    const { setAtlasAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const form = new FormData();
    form.set("sample", "ORD044-S008"); form.set("client", "example-cedar"); form.set("patient", "SYN-002"); form.set("on", "true");
    await expect(setAtlasAction({}, form)).rejects.toThrow(/redirect:.*\/patients\/SYN-002\?client=example-cedar#ORD044-S008/);
    expect(revalidatePath).toHaveBeenCalledWith("/patients/SYN-002");
    expect(revalidatePath).toHaveBeenCalledWith("/studies/[code]", "page");
    form.set("client", "another-client");
    expect(await setAtlasAction({}, form)).toEqual({ error: "That sample is not valid." });
  });
});
