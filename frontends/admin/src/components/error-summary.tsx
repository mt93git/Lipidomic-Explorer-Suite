"use client";

import { useEffect, useRef, type ReactNode } from "react";

// Validation feedback that does not leave a keyboard user on the page body. The summary names every field with a
// problem (links jump to the control) and moves the focus to the first invalid control once the action's errors
// arrive. FormAlert is the one-message variant for a refusal without field errors: it takes the focus itself.
// focusFirst false: the form moves the focus itself (New order clears each error as it is fixed, and the summary must
// not then pull the focus to the next field while the person is typing).
export function ErrorSummary({ fields, focusFirst = true }: { fields: { id: string; label: string }[]; focusFirst?: boolean }) {
  const first = fields[0]?.id;
  useEffect(() => { if (first && focusFirst) document.getElementById(first)?.focus(); }, [first, fields.length, focusFirst]);
  if (!fields.length) return null;
  return <div className="error error-summary" role="alert">
    <strong>{fields.length} field{fields.length === 1 ? " needs" : "s need"} attention.</strong>{" "}
    {fields.map((field, index) => <span key={field.id}>{index > 0 && " · "}<a href={`#${field.id}`}>{field.label}</a></span>)}
  </div>;
}

export function FormAlert({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return <p ref={ref} role="alert" className="error" tabIndex={-1}>{children}</p>;
}

// A1-27 (auditoría 2026-12-04): el resultado de una acción que vuelve a la página por redirección toma el foco al
// aparecer, para que el teclado no quede en el cuerpo de la página. Una clave nueva por resultado lo vuelve a enfocar.
export function ResultNotice({ children, className = "notice success" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return <p ref={ref} role="status" className={className} tabIndex={-1}>{children}</p>;
}
