// Una lectura con plazo (revisión u20, A3-14): su valor si llega antes de `ms` milisegundos; null si tarda más o falla.
// La lectura sigue en marcha (otra parte de la página puede compartirla); solo deja de esperarse aquí.
export function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([promise.catch(() => null), late]).finally(() => clearTimeout(timer));
}
