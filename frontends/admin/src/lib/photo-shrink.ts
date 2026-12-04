// A phone photo of a tube label, made small and upright in the browser before it goes to the label reader
// (lib/label-vision.ts): today's phones take 5 to 15 MB photos, over the reader's 5 MB limit, and iPhones may hand over
// HEIC, which the reader does not take. The photo is decoded with the rotation the camera recorded (EXIF), drawn at most
// PHOTO_MAX_SIDE pixels long and encoded as JPEG. Nothing is stored or sent here: the caller gets the new file.
// A photo this browser cannot decode (HEIC outside Safari) comes back unchanged, and so does a small JPEG, PNG or WebP.

export const PHOTO_MAX_SIDE = 2048;
// The reader's limit (MAX_PHOTO_BYTES in lib/label-vision.ts, which is server-only; tests/photo-shrink.test.ts keeps the
// two equal). Checked in the browser too, so a photo that is still too big says so instead of failing on the way.
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const PHOTO_TOO_BIG = "The photo must be 5 MB at most. Take it from a little farther away, or type or scan the label instead.";
const JPEG_QUALITY = 0.85;
// Already fine for the reader as it is: one of its formats, and small.
const KEEP_BYTES = 1024 * 1024;
const READER_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function shrinkPhoto(file: File): Promise<File> {
  if (typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file;
  }
  try {
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && READER_TYPES.has(file.type) && file.size <= KEEP_BYTES) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    return blob?.size ? new File([blob], "label.jpg", { type: "image/jpeg" }) : file;
  } finally {
    bitmap.close();
  }
}
