import { readLabelPhotoAction, receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { ReceiveTube } from "@/components/receive-tube";
import { getEnvironment } from "@/lib/environment";
import { labelVisionEnabled } from "@/lib/label-vision";
import type { ClientIntake } from "@/lib/study-intake";

// The body of "Receive a tube" once the client is known: the tube label (photo, scan or type → patient ID → day or Day
// pending → Confirm) and the client's patients with their tubes, refreshed after each Confirm. "Photo (optional)" needs a
// vision model (lib/label-vision.ts); the demo shows it anyway, with an example reader (receive/actions.ts).
export function ReceiveTubePanel({ intake }: { intake: ClientIntake }) {
  return <ReceiveTube client={intake.client} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction}
    readPhoto={labelVisionEnabled() || getEnvironment().mock ? readLabelPhotoAction : undefined} />;
}
