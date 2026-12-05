import { withBasePath } from "@/lib/base-path";

// The Libreros Lab logo, as on the header of libreros-lab.com (images/logo_nuevo_2.webp, downloaded 2026-12-04,
// sha256 a014673b700b22c271f5bae848a401bf27a9a0fbc910482354198917e917555b), drawn for a dark ground like the navy top
// bar. public/brand/libreros-lab-mark.webp is the cell alone, cropped from it, for a phone.
export function LabLogo() {
  return <span className="lab-logo">
    {/* eslint-disable-next-line @next/next/no-img-element -- a fixed 8 KB brand image; next/image adds nothing here */}
    <img className="lab-logo-full" src={withBasePath("/brand/libreros-lab.webp")} alt="Libreros Lab" width={240} height={115} />
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img className="lab-logo-mark" src={withBasePath("/brand/libreros-lab-mark.webp")} alt="" aria-hidden="true" width={84} height={80} />
  </span>;
}
