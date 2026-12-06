"use client";

import { useEffect, useRef } from "react";
import { stripBasePath, withBasePath } from "@/lib/base-path";
import { usePathname, useSearchParams } from "next/navigation";
import type { Client } from "@/lib/models";
import { emptyFilters, parseFilters, serializeFilters } from "@/lib/pipeline-filters";

// Top-bar search. On the overview it keeps every other active filter: the hidden fields make the plain GET
// submission filter-aware, and with JavaScript the submit becomes a history entry with no server round trip.
export function GlobalSearch({ staff, clients, inert }: { staff: boolean; clients: Client[]; inert?: boolean }) {
  const pathname = stripBasePath(usePathname() || "/");
  const params = useSearchParams();
  const onOverview = staff && pathname === "/pipeline";
  const current = onOverview ? parseFilters(params ?? new URLSearchParams(), clients) : emptyFilters;
  const carried = Array.from(new URLSearchParams(serializeFilters({ ...current, query: "" })));
  // A1-07: el campo queda montado (antes una key con la consulta lo rehacía en cada cambio del tablero y perdía el foco);
  // sigue la consulta del tablero solo mientras nadie escribe en él.
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current && document.activeElement !== input.current) input.current.value = current.query;
  }, [current.query]);
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    if (!onOverview) return;
    event.preventDefault();
    const query = String(new FormData(event.currentTarget).get("q") ?? "");
    const search = serializeFilters({ ...current, query });
    window.history.pushState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
  };
  return <form className="search" inert={inert || undefined} action={withBasePath(staff ? "/pipeline" : "/client/home")} method="get" role="search" onSubmit={submit}>
    <label className="sr-only" htmlFor="global-search">Search orders</label>
    <input id="global-search" ref={input} name="q" type="search" defaultValue={current.query} placeholder={staff ? "Search orders, descriptions…" : "Client search · Phase 2"} disabled={!staff} />
    {carried.map(([name, value], index) => <input key={`${name}-${index}`} type="hidden" name={name} value={value} />)}
  </form>;
}
