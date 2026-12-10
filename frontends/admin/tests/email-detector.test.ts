// 0091: the browser's copy of admin.looks_like_email_address, tested with the database's cases
// (db/admin/test/shipment_dates_email_detector.test.js). Synthetic text only.
import { describe, expect, it } from "vitest";
import { looksLikeEmailAddress } from "@/lib/atlas-exclusion";
import { shipmentProblem } from "@/lib/partner-shipments";

const ADDRESSES = ["staff@lab.2.example", "a@x.co.uk", "name@lab.example", "name＠lab.example", "write to a.b@c.d.e.f", "x@1.2.example"];
const NOT_ADDRESSES = ["no address here", "3@4.5", "a@b", "ratio 1@2.3", "user@ example.com", "@lab.example", "lab.2.example"];

describe("looksLikeEmailAddress (0091)", () => {
  it("finds domains with more labels; plain text and numbers are not addresses", () => {
    for (const text of ADDRESSES) expect(looksLikeEmailAddress(text), text).toBe(true);
    for (const text of NOT_ADDRESSES) expect(looksLikeEmailAddress(text), text).toBe(false);
  });

  it("every rule that uses it refuses more: a shipment's partner centre", () => {
    expect(shipmentProblem({ partner: "Centre staff@lab.2.example", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "",
      packedBy: "u-1", visitIds: ["v-1"], aliquotCodes: [] }, "2026-03-10")).toBe("The partner centre must not contain an email address.");
  });
});
