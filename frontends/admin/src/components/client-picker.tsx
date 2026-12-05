"use client";

import { type KeyboardEvent, useId, useRef, useState } from "react";
import Link from "@/components/app-link";
import styles from "./study.module.css";

// Receive a tube's first step as a select with a search (the project owner, 2026-12-05: "deberia ser un select... que
// pasa cuando hay miles?"). The field takes focus; typing narrows the clients by name (accents and case ignored); the
// list under it shows at most SHOWN matches and says how many there are, so a thousand clients never make a long page.
// Arrow keys move through the matches and Enter opens the one marked; each match is a link to that client.
// hrefPrefix: the link of a client is hrefPrefix followed by its id (a string: a server page cannot pass a function).
const SHOWN = 8;
const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function ClientPicker({ clients, hrefPrefix }: { clients: readonly { id: string; name: string }[]; hrefPrefix: string }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const links = useRef<(HTMLAnchorElement | null)[]>([]);
  const wanted = fold(query.trim());
  const matches = clients.filter(client => !wanted || fold(client.name).includes(wanted));
  const shown = matches.slice(0, SHOWN);
  const at = Math.min(active, Math.max(shown.length - 1, 0));
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (shown.length) setActive((at + (event.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
    } else if (event.key === "Enter" && shown.length) {
      event.preventDefault();
      links.current[at]?.click();
    }
  }
  return <div className={styles.picker}>
    <label className="field-label" htmlFor={`${id}-search`}>Client</label>
    <input id={`${id}-search`} className={styles.pickerInput} role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list"
      aria-activedescendant={shown.length ? `${id}-option-${at}` : undefined} autoComplete="off" spellCheck={false} autoFocus
      placeholder={`Type a client name (${clients.length} ${clients.length === 1 ? "client" : "clients"})`} value={query}
      onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={onKey} />
    <ul id={`${id}-list`} className={styles.pickerList} role="listbox" aria-label="Clients">
      {shown.map((client, index) => <li key={client.id} role="presentation">
        <Link id={`${id}-option-${index}`} ref={element => { links.current[index] = element; }} role="option" aria-selected={index === at}
          className={styles.pickerOption} href={`${hrefPrefix}${encodeURIComponent(client.id)}`} onMouseEnter={() => setActive(index)}>{client.name}</Link>
      </li>)}
      {!shown.length && <li role="presentation" className={styles.pickerEmpty}>No client matches \u201c{query.trim()}\u201d.</li>}
    </ul>
    <p className="field-hint" aria-live="polite">{matches.length > SHOWN ? `Showing ${SHOWN} of ${matches.length} clients. Keep typing to narrow the list.` : `${matches.length} of ${clients.length} ${clients.length === 1 ? "client" : "clients"}`}</p>
  </div>;
}
