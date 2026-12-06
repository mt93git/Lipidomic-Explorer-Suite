// Revisión de 0064: la línea "Atlas code" de la página del estudio sale de la etiqueta del código GUARDADO, como el
// registro del Atlas y el nombre del archivo; recortar antes no convierte una grafía antigua en otro código de puente.
// Solo datos sintéticos.
import { describe, expect, test } from "vitest";
import { atlasFileId, atlasLabel } from "@/lib/atlas-file-name";
import { atlasCode } from "@/lib/study-view";

describe("the study page's Atlas code agrees with the label the Atlas receives", () => {
  test("a legacy donor stored with surrounding spaces is sent as its standard label everywhere", () => {
    for (const stored of ["\tDonor-008", " Donor_008 ", "D-8"]) {
      expect(atlasLabel(stored)).toBe("Donor-8");
      expect(atlasCode(stored, 7)).toEqual({ code: "Donor-8-D7", error: null });
      expect(atlasFileId(stored)).toEqual({ ok: true, id: "Donor-8" });
    }
  });
  test("a bridge code keeps its own label", () => {
    expect(atlasCode("Yale-012", 5)).toEqual({ code: "Yale-012-D5", error: null });
  });
});
