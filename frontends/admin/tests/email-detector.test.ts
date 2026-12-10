// @vitest-environment node
// 0091: the browser's copy of admin.looks_like_email_address answers the database's cases
// (db/admin/test/email-detector-cases.json, measured on PostgreSQL's pg_c_utf8). Synthetic text only.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { looksLikeEmailAddress } from "@/lib/atlas-exclusion";
import { shipmentProblem } from "@/lib/partner-shipments";

const CASES = (JSON.parse(readFileSync(fileURLToPath(new URL("../../../db/admin/test/email-detector-cases.json", import.meta.url)), "utf8")) as
  { cases: { text: string; address: boolean }[] }).cases;

describe("looksLikeEmailAddress (0091)", () => {
  it("answers every case as the database does (domains with more labels; not plain text, numbers or file paths)", () => {
    expect(CASES.length).toBeGreaterThan(20);
    for (const { text, address } of CASES) expect(looksLikeEmailAddress(text), JSON.stringify(text)).toBe(address);
  });

  it("every rule that uses it refuses more: a shipment's partner centre", () => {
    expect(shipmentProblem({ partner: "Centre staff@lab.2.example", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "",
      packedBy: "u-1", visitIds: ["v-1"], aliquotCodes: [] }, "2026-03-10")).toBe("The partner centre must not contain an email address.");
  });
});
