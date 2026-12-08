// Receive a tube, step 4 (0065): Confirm waits for the tube's conditions. Tests that read a tube for another reason type
// them right after the label is read, so Confirm behaves as before; a label that was not read shows no field.
import { fireEvent, screen } from "@testing-library/react";

export function typeConditions(value = "Vehicle") {
  const field = screen.queryByLabelText("Conditions");
  if (field) fireEvent.change(field, { target: { value } });
}
