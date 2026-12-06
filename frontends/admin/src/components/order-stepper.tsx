import { shownStage, shownStages } from "@/lib/models";

// A3-20: nueve pasos, sin Extracted; un pedido guardado en Extracted está en Registered.
export function OrderStepper({ stage, released }: { stage: number; released: boolean }) {
  const shown = shownStage(stage);
  return <div className="stepper-scroll" role="region" aria-label="Order lifecycle" tabIndex={0}>
    <ol className="stepper" aria-label="Order progress">{shownStages.map(({ label, index }, position) => {
      const complete = released || index < shown;
      const current = !released && index === shown;
      return <li className={`step ${complete ? "complete" : ""}`} key={label} aria-current={current ? "step" : undefined}>
        <span className="step-dot" aria-hidden="true">{complete ? "✓" : position + 1}</span>
        <span className="step-name">{label}</span><span className="step-status">{complete ? "Complete" : current ? "Current" : "Upcoming"}</span>
      </li>;
    })}</ol>
    {released && <p className="released-status">Released</p>}
  </div>;
}
