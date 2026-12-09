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
// preset: Receive a tube for one patient (?patient= from the patient page), only a code of this client's live patients.
// freezers (0082): the live freezers for "Where it is stored".
export function ReceiveTubePanel({ intake, patient, freezers = [] }: { intake: ClientIntake; patient?: string; freezers?: readonly { id: string; name: string }[] }) {
  const preset = patient ? intake.patients.find(item => item.code.toLowerCase() === patient.toLowerCase())?.code : undefined;
  return <ReceiveTube client={intake.client} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction}
    requesters={intake.requesters} today={labToday()} draws={intake.draws} archived={intake.archived}
    readPhoto={labelPhotoOffered() ? readLabelPhotoAction : undefined} preset={preset} freezers={freezers} />;
}
