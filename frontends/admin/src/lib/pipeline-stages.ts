import { gateStatus, shownStage, shownStages, type Order } from "./models";

// The minimap and columns describe the same filtered, open population.
// A3-20: index es la etapa guardada y position su lugar en el tablero (sin columna Extracted; un pedido guardado ahí va
// en Registered).
export function pipelineStages(orders: Order[]) {
  return shownStages.map(({ label, index }, position) => {
    const column = orders.filter(order => !order.released && shownStage(order.stage) === index);
    return {
      label,
      index,
      position,
      orders: column,
      count: column.length,
      blocked: column.some(order => gateStatus(order.gates) === "fail"),
      collapsed: column.length === 0,
    };
  });
}
