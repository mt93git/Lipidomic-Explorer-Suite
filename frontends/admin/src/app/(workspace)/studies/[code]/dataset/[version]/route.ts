import { downloadHeaders } from "@/lib/deliverables";
import { readStudyDatasetWorkbook } from "@/lib/data/study-datasets";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";

// GET /admin/studies/<code>/dataset/<version>: Download on the study page's Study dataset panel (0048). Lab staff only;
// the exact stored workbook of that version, checked against its recorded SHA-256, always as an attachment.
export const dynamic = "force-dynamic";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const plain = (message: string, status: number) => new Response(message, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export async function GET(_request: Request, { params }: { params: Promise<{ code: string; version: string }> }) {
  const session = await getAppSession();
  if (!session) return plain("Sign in to download the study dataset.", 401);
  if (session.view !== "staff") return new Response("Study datasets are for lab staff.", { status: 403, headers: { "Cache-Control": "no-store" } });
  const { code, version } = await params;
  if (!/^STD\d{3,}$/i.test(code) || !/^[1-9]\d{0,5}$/.test(version)) return plain("Not found.", 404);
  try {
    const file = await readStudyDatasetWorkbook(code, Number(version));
    if (!file) return plain("Not found.", 404);
    return new Response(new Blob([new Uint8Array(file.bytes)]), { headers: downloadHeaders({ fileName: file.fileName, contentType: XLSX, sizeBytes: file.bytes.byteLength }) });
  } catch (error) {
    if (error instanceof DataError) return plain(error.message, 502);
    throw error;
  }
}
