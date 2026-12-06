// @vitest-environment node
// 0063: a client member has no direct access to Storage (they could mint a signed URL with it, valid after the file is
// retired or its version pulled). The download route reads the row with the client's own token (RLS decides, 0062
// included) and only then takes the bytes with the server's service client. A row RLS hides is never served, even when
// another visible row shares its object path. Staff keep reading with their own token. Synthetic data only.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: false, url: "http://127.0.0.1:54321", anonKey: "synthetic" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => session), requireWorkspace: vi.fn(async () => session) }));

const { createAdminClient } = await import("@/lib/supabase/server");
const { createServiceClient } = await import("@/lib/supabase/service");
const { deliverableDownload } = await import("@/lib/data/deliverables");

const CLIENT = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const BYTES = new TextEncoder().encode("%PDF-1.7\n% synthetic report\n%%EOF\n");
const SHA = createHash("sha256").update(BYTES).digest("hex");
const PATH = `${CLIENT}/ORD001/deliverables/${SHA}/report.pdf`;
const row = (over: Record<string, unknown> = {}) => ({
  id: ID, order_id: "33333333-3333-4333-8333-333333333333", client_id: CLIENT, dataset_id: null, title: "Report", kind: "report", file_name: "report.pdf",
  content_type: "application/pdf", size_bytes: BYTES.byteLength, sha256: SHA, storage_path: PATH, visible_to_client: true, added_at: "2026-12-06T10:00:00Z",
  added_by: null, archived_at: null, archived_reason: null, confirmed_at: null, ...over,
});

type Session = { userId: string; role: string; view: "staff" | "client"; displayName: string; clients: { id: string; name: string; color: string }[]; selectedClient: null };
const client: Session = { userId: "u-client", role: "Requester", view: "client", displayName: "client@example.test", clients: [{ id: CLIENT, name: "Example", color: "cedar" }], selectedClient: null };
const staff: Session = { ...client, userId: "u-staff", role: "Operator", view: "staff", clients: [] };
let session: Session = client;

function storage(bytes: Uint8Array | null) {
  const download = vi.fn(async () => bytes ? { data: new Blob([bytes as BlobPart]), error: null } : { data: null, error: { message: "Object not found" } });
  return { download, client: { storage: { from: vi.fn(() => ({ download })) } } };
}
// What RLS lets the user read, by row id; reads: the answers for successive reads of the same id (the last one repeats).
function userClient(rows: Record<string, ReturnType<typeof row> | null | (ReturnType<typeof row> | null)[]>, bytes: Uint8Array | null) {
  const object = storage(bytes);
  const seen = new Map<string, number>();
  const from = vi.fn(() => {
    let wanted = "";
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn((_column: string, value: string) => { wanted = value; return chain; }),
      maybeSingle: vi.fn(async () => {
        const answers = ([] as (ReturnType<typeof row> | null)[]).concat(rows[wanted] ?? null);
        const n = seen.get(wanted) ?? 0;
        seen.set(wanted, n + 1);
        return { data: answers[Math.min(n, answers.length - 1)], error: null };
      }),
    };
    return chain;
  });
  return { download: object.download, client: { ...object.client, schema: vi.fn(() => ({ from })) } };
}
const OTHER = "44444444-4444-4444-8444-444444444444";

beforeEach(() => { vi.clearAllMocks(); session = client; });

describe("0063: a client's download goes through the server, never through the client's own Storage access", () => {
  test("a visible file: the row is read with the client's token, the bytes with the service client", async () => {
    const user = userClient({ [ID]: row() }, null); // the client's own token reads no object any more (0063)
    const service = storage(BYTES);
    vi.mocked(createAdminClient).mockResolvedValue(user.client as never);
    vi.mocked(createServiceClient).mockReturnValue(service.client as never);
    const found = await deliverableDownload(ID);
    expect("bytes" in found && new TextDecoder().decode(found.bytes)).toContain("synthetic report");
    expect(service.download).toHaveBeenCalledWith(PATH);
    expect(user.download).not.toHaveBeenCalled();
  });

  test("a row RLS hides (a retired file, a pulled version) is not found, even while a visible row shares its object path", async () => {
    // ID: the retired version file, hidden by RLS; OTHER: the same bytes added again as a visible order file, same path.
    const user = userClient({ [ID]: null, [OTHER]: row({ id: OTHER }) }, BYTES);
    const service = storage(BYTES);
    vi.mocked(createAdminClient).mockResolvedValue(user.client as never);
    vi.mocked(createServiceClient).mockReturnValue(service.client as never);
    expect(await deliverableDownload(ID)).toEqual({ status: 404 });
    expect(service.download).not.toHaveBeenCalled();
    const visible = await deliverableDownload(OTHER);
    expect("bytes" in visible && visible.item.id).toBe(OTHER);
    expect(service.download).toHaveBeenCalledTimes(1);
  });

  test("a file retired while the server fetched its bytes is not served", async () => {
    vi.mocked(createAdminClient).mockResolvedValue(userClient({ [ID]: [row(), null] }, null).client as never);
    vi.mocked(createServiceClient).mockReturnValue(storage(BYTES).client as never);
    expect(await deliverableDownload(ID)).toEqual({ status: 404 });
  });

  test("a row read back retired or hidden is refused before any bytes are taken", async () => {
    for (const over of [{ archived_at: "2026-12-06T11:00:00Z", archived_reason: "Wrong file" }, { visible_to_client: false }]) {
      const service = storage(BYTES);
      vi.mocked(createAdminClient).mockResolvedValue(userClient({ [ID]: row(over) }, null).client as never);
      vi.mocked(createServiceClient).mockReturnValue(service.client as never);
      expect(await deliverableDownload(ID)).toEqual({ status: 404 });
      expect(service.download).not.toHaveBeenCalled();
    }
  });

  test("without a service client, or bytes that do not match the record, nothing is served", async () => {
    vi.mocked(createAdminClient).mockResolvedValue(userClient({ [ID]: row() }, BYTES).client as never);
    vi.mocked(createServiceClient).mockReturnValue(null);
    expect(await deliverableDownload(ID)).toEqual({ status: 502 });
    vi.mocked(createServiceClient).mockReturnValue(storage(new TextEncoder().encode("other bytes")).client as never);
    expect(await deliverableDownload(ID)).toEqual({ status: 502 });
  });

  test("staff keep reading the object with their own token; the service client is not used", async () => {
    session = staff;
    const user = userClient({ [ID]: row({ visible_to_client: false }) }, BYTES);
    vi.mocked(createAdminClient).mockResolvedValue(user.client as never);
    const found = await deliverableDownload(ID);
    expect("bytes" in found).toBe(true);
    expect(user.download).toHaveBeenCalledWith(PATH);
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});
