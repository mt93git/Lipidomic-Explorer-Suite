import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LabelCapture } from "@/components/label-capture";

const source = readFileSync(resolve(process.cwd(), "src/components/label-capture.tsx"), "utf8");
let fetchSpy: ReturnType<typeof vi.fn>;
let xhrOpen: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  xhrOpen = vi.spyOn(XMLHttpRequest.prototype, "open");
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

const labelPhoto = () => new File([new Uint8Array([1, 2, 3])], "label.jpg", { type: "image/jpeg" });

function typeLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
}

describe("label capture", () => {
  it("without a barcode reader, reads a typed label and only uses it after Confirm", () => {
    const onConfirm = vi.fn();
    render(<LabelCapture onConfirm={onConfirm} />);
    expect(screen.queryByRole("button", { name: "Scan barcode" })).not.toBeInTheDocument();
    typeLabel("YALE 003 D5");
    expect(screen.getByText("Patient YALE-003 · Day 5")).toBeVisible();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(onConfirm).toHaveBeenCalledWith({ patient: "YALE-003", day: 5, raw: "YALE 003 D5" });
  });

  it("Change ID goes back to the text with what was read; a near-miss offers its suggestion", () => {
    render(<LabelCapture onConfirm={vi.fn()} />);
    typeLabel("Yale-003-D5");
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    expect(screen.getByLabelText("Label text")).toHaveValue("Yale-003-D5");
    typeLabel("Sample: Yale-003-D5");
    expect(screen.getByText(/inside other text/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use Patient Yale-003 · Day 5" }));
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeVisible();
  });

  it("scans a camera frame with BarcodeDetector, stops the camera and shows the confirm step, with no upload", async () => {
    const stop = vi.fn();
    const detect = vi.fn().mockResolvedValue([{ rawValue: "Yale-003 Day 5" }]);
    class FakeDetector { static getSupportedFormats = async () => ["qr_code", "code_128", "data_matrix", "ean_13"]; constructor(public options: unknown) {} detect = detect; }
    vi.stubGlobal("BarcodeDetector", FakeDetector);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }) } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    render(<LabelCapture onConfirm={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Scan barcode" }));
    expect(await screen.findByText("Patient Yale-003 · Day 5")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeVisible();
    expect(stop).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhrOpen).not.toHaveBeenCalled();
  });

  it("never puts on screen what a photo or a barcode gave when it looks like a medical record number; typed text stays", async () => {
    const readPhoto = vi.fn().mockResolvedValue({ text: "MR 1234567" });
    render(<LabelCapture onConfirm={vi.fn()} readPhoto={readPhoto} />);
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [labelPhoto()] } });
    expect(await screen.findByText(/looks like a medical record number/)).toBeVisible();
    expect(screen.getByLabelText("Label text")).toHaveValue("");
    expect(document.body.textContent).not.toContain("1234567");
    expect(screen.queryByRole("button", { name: /^Confirm( |$)/ })).not.toBeInTheDocument();
    typeLabel("MR 1234567");
    expect(screen.getByLabelText("Label text")).toHaveValue("MR 1234567");
    expect(screen.getByText(/looks like a medical record number/)).toBeVisible();
  });

  it("shows the photo beside what was read, and frees it at Change ID", async () => {
    const create = vi.fn().mockReturnValue("blob:label-photo");
    const revoke = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
    const photo = labelPhoto();
    render(<LabelCapture onConfirm={vi.fn()} readPhoto={vi.fn().mockResolvedValue({ text: "Yale-012" })} />);
    expect(screen.getByText(/label text level/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [photo] } });
    expect(await screen.findByText("Patient Yale-012")).toBeVisible();
    expect(screen.getByAltText("The photo of the label")).toHaveAttribute("src", "blob:label-photo");
    expect(create).toHaveBeenCalledWith(photo);
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    expect(revoke).toHaveBeenCalledWith("blob:label-photo");
    // The same ID typed again has no photo beside it: the photo belonged to the reading that was changed.
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    expect(screen.getByText("Patient Yale-012")).toBeVisible();
    expect(screen.queryByAltText("The photo of the label")).not.toBeInTheDocument();
  });

  it("shows no photo in a browser without object URLs, and still reads the label", async () => {
    render(<LabelCapture onConfirm={vi.fn()} readPhoto={vi.fn().mockResolvedValue({ text: "Yale-012" })} />);
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [labelPhoto()] } });
    expect(await screen.findByText("Patient Yale-012")).toBeVisible();
    expect(screen.queryByAltText("The photo of the label")).not.toBeInTheDocument();
  });

  it("has no upload path in its source: the photo stays in the browser", () => {
    expect(source).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon|FormData|WebSocket|toDataURL|toBlob|localStorage|indexedDB|["']use server["']|from ["']@\/app\//);
  });
});
