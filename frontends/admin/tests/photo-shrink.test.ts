// lib/photo-shrink.ts with a fake decoder and canvas (jsdom has neither): what is drawn, what comes back, and when the
// photo is left as it is. Synthetic bytes only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_PHOTO_BYTES } from "@/lib/label-vision";
import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE, shrinkPhoto } from "@/lib/photo-shrink";

const photo = (bytes: number, type = "image/jpeg", name = "IMG_0001.jpg") => new File([new Uint8Array(bytes)], name, { type });

function fakeBrowser(width: number, height: number) {
  const close = vi.fn();
  const decode = vi.fn().mockResolvedValue({ width, height, close });
  vi.stubGlobal("createImageBitmap", decode);
  const drawImage = vi.fn();
  const encoded: { width: number; height: number; type?: string; quality?: unknown }[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done: BlobCallback, type?: string, quality?: unknown) {
    encoded.push({ width: this.width, height: this.height, type, quality });
    done(new Blob([new Uint8Array(1234)], { type: "image/jpeg" }));
  });
  return { close, decode, drawImage, encoded };
}

afterEach(() => vi.unstubAllGlobals());

describe("shrinkPhoto", () => {
  it("keeps the reader's own limit", () => {
    expect(PHOTO_MAX_BYTES).toBe(MAX_PHOTO_BYTES);
  });

  it("hands back the same file when the browser has no decoder or cannot decode the photo", async () => {
    const heic = photo(900_000, "image/heic", "IMG_0001.HEIC");
    expect(await shrinkPhoto(heic)).toBe(heic);
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("unsupported")));
    expect(await shrinkPhoto(heic)).toBe(heic);
  });

  it("turns a 12-megapixel photo into an upright JPEG at most 2048 pixels long", async () => {
    const browser = fakeBrowser(3024, 4032);
    const big = photo(7_500_000);
    const small = await shrinkPhoto(big);
    expect(browser.decode).toHaveBeenCalledWith(big, { imageOrientation: "from-image" });
    expect(browser.encoded).toEqual([{ width: 1536, height: PHOTO_MAX_SIDE, type: "image/jpeg", quality: 0.85 }]);
    expect(browser.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1536, PHOTO_MAX_SIDE);
    expect(small).toMatchObject({ name: "label.jpg", type: "image/jpeg", size: 1234 });
    expect(browser.close).toHaveBeenCalled();
  });

  it("makes a JPEG of a HEIC the browser can decode, and of a heavy photo, without enlarging them", async () => {
    const browser = fakeBrowser(1000, 800);
    expect(await shrinkPhoto(photo(300_000, "image/heic", "IMG_0002.HEIC"))).toMatchObject({ type: "image/jpeg", size: 1234 });
    expect(await shrinkPhoto(photo(1_500_000))).toMatchObject({ type: "image/jpeg", size: 1234 });
    expect(browser.encoded.map(item => [item.width, item.height])).toEqual([[1000, 800], [1000, 800]]);
  });

  it("leaves a small JPEG, PNG or WebP as it is", async () => {
    const browser = fakeBrowser(1200, 900);
    for (const type of ["image/jpeg", "image/png", "image/webp"]) {
      const file = photo(300_000, type);
      expect(await shrinkPhoto(file)).toBe(file);
    }
    expect(browser.encoded).toEqual([]);
    expect(browser.close).toHaveBeenCalledTimes(3);
  });

  it("hands back the same file when the canvas gives nothing", async () => {
    fakeBrowser(3024, 4032);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done: BlobCallback) => done(null));
    const big = photo(7_500_000);
    expect(await shrinkPhoto(big)).toBe(big);
  });
});
