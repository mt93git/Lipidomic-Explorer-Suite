import Link from "@/components/app-link";

// A3-17 (auditoría 2026-12-04): lo que el aviso de Release y la página de una versión publicada dicen del libro de análisis
// cuando el cliente no puede abrir Nexo. El enlace lleva a los archivos del pedido (#deliverables), donde alguien del lab lo
// confirma y lo muestra, o lo añade a mano si el alta automática falló.
export const workbookWaiting = "The analysis workbook is in Files for the client, waiting for your confirmation.";
export const workbookMissing = "The analysis workbook could not be added to Files for the client. Add it by hand.";

export function FilesForClientLink({ orderCode }: { orderCode: string }) {
  return <Link className="button" href={`/orders/${encodeURIComponent(orderCode)}#deliverables`}>Files for the client →</Link>;
}

// La nota fija de la versión publicada mientras el libro espera la confirmación.
export function WorkbookWaitingNotice({ orderCode }: { orderCode: string }) {
  return <p className="notice" role="status">{workbookWaiting}<FilesForClientLink orderCode={orderCode} /></p>;
}
