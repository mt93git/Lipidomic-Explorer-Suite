import { SPOTS, type SpotName } from "@/components/spot-art";

// One of the Admin's three small illustrations (step 4 of the prototype plan, approved by the project owner on
// 2026-12-04): "empty" where a screen has nothing yet, "saved" at the end of Receive a tube, "nomatch" where a search or
// a filter finds nothing. At most one per screen and never over data; decorative, so hidden from screen readers (the
// text beside it says what happened). Both versions are in the page and the theme shows one (globals.css, .spot); print
// is always light. The drawings are fixed strings made by scripts/spot-art.py, never user data.
export function Spot({ name, className }: { name: SpotName; className?: string }) {
  return <span className={className ? `spot ${className}` : "spot"} data-spot={name} aria-hidden="true">
    <span className="spot-light" dangerouslySetInnerHTML={{ __html: SPOTS[name].light }} />
    <span className="spot-dark" dangerouslySetInnerHTML={{ __html: SPOTS[name].dark }} />
  </span>;
}
