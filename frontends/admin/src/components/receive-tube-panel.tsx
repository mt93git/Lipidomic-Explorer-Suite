import { readLabelPhotoAction, receiveTubeAction } from "@/app/(workspace)/studies/[code]/receive/actions";
import { ReceiveTube } from "@/components/receive-tube";
import { labelVisionEnabled } from "@/lib/label-vision";
import type { StudyIntake } from "@/lib/study-intake";

// The body of "Receive a study tube" once the study is known: the tube label (type, scan or photo → patient ID → day or
// Day pending → Confirm) and the study's patients with their visit days, refreshed after each Confirm. Shared by
// /receive (client and study picked there) and /studies/[code]/receive (both preset by the study).
export function ReceiveTubePanel({ intake }: { intake: StudyIntake }) {
  return <ReceiveTube study={intake.study.code} title={intake.study.title} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction}
    readPhoto={labelVisionEnabled() ? readLabelPhotoAction : undefined} />;
}
