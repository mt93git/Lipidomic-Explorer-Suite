import { readLabelPhotoAction, receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { ReceiveTube } from "@/components/receive-tube";
import { labToday } from "@/lib/lab-time";
import { labelPhotoOffered } from "@/lib/label-vision";
import type { ClientIntake } from "@/lib/study-intake";

// The body of "Receive a tube" once the client is known: the tube label (photo, scan or type → patient ID → day or Day
// pending → Confirm) and the client's patients with their tubes, refreshed after each Confirm. "Photo (optional)" needs a
// vision model (lib/label-vision.ts); the demo shows it anyway, with an example reader (receive/actions.ts). 0051: who
// asked for the tube, what it is for and its reception date (today in New York by default). U2: the client's draws, for
// the kind preselected and the notice of a draw already received, and its archived codes (never suggested).
export function ReceiveTubePanel({ intake }: { intake: ClientIntake }) {
  return <ReceiveTube client={intake.client} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction}
    requesters={intake.requesters} today={labToday()} draws={intake.draws} archived={intake.archived}
    readPhoto={labelPhotoOffered() ? readLabelPhotoAction : undefined} />;
}
