import { withBasePath } from "@/lib/base-path";

// The Libreros Lab logo, as on the header of libreros-lab.com (images/logo_nuevo_2.webp, downloaded 2026-12-04,
// sha256 a014673b700b22c271f5bae848a401bf27a9a0fbc910482354198917e917555b), drawn for a dark ground like the navy top
// bar. One responsive image with one name: on a phone the source is public/brand/libreros-lab-mark.webp, the cell alone,
// cropped from it.
export function LabLogo() {
  return <picture className="lab-logo">
    <source media="(max-width: 760px)" srcSet={withBasePath("/brand/libreros-lab-mark.webp")} width={84} height={80} />
    <img src={withBasePath("/brand/libreros-lab.webp")} alt="Libreros Lab" width={240} height={115} />
  </picture>;
}
