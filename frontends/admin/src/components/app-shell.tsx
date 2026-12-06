"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "@/components/app-link";
import { stripBasePath } from "@/lib/base-path";
import { usePathname } from "next/navigation";
import { signOut, switchView } from "@/app/actions";
import type { AppSession } from "@/lib/models";
import { initials } from "@/lib/initials";
import { navLocation, sidebarNavigation, waveTag } from "@/lib/navigation";
import type { Theme } from "@/lib/theme";
import { GlobalSearch } from "./global-search";
import { ThemeSwitch } from "./theme-switch";
import { ScopeControl } from "./scope-control";
import { Companion } from "./companion/Companion";
import { clientScreen } from "./companion/model";
import { LabLogo } from "@/components/lab-logo";
import { NavIcon } from "./nav-icon";

const countLabels: Record<string, string> = { "/people": "access requests waiting", "/release": "versions waiting for your signature" };

// counts: waiting items per sidebar href (only numbers above zero are shown). nexoApiBase: where the client view's
// companion asks its questions (NEXO_API_BASE, read by the workspace layout).
export function AppShell({ session, children, counts = {}, nexoApiBase, theme = "light" }: { session: AppSession; children: ReactNode; counts?: Record<string, number>; nexoApiBase?: string; theme?: Theme }) {
  const pathname = stripBasePath(usePathname() || "/");
  const staff = session.view === "staff";
  // Phone only (CSS decides): the view switch, scope, user chip and sign-out sit behind a Menu button.
  // Desktop always shows them; the state only drives aria-expanded and the data-open hook.
  // It is remembered with the page it was opened on, so navigating (a scope link, say) closes it.
  // Phone (P7 of the visual proposal, then the review of PR 142, finding 2): Menu opens the tools and the screens as one
  // dialog over a dimmed, inert page. Opening moves focus into it; Escape from anywhere, the backdrop or choosing a
  // screen (the current one too) closes it; a change of page closes it, so Back never reopens it.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const closeMenu = () => { setMenuOpen(false); menuButton.current?.focus(); };
  const [shownPath, setShownPath] = useState(pathname);
  if (shownPath !== pathname) { setShownPath(pathname); setMenuOpen(false); }
  useEffect(() => {
    if (!menuOpen) return;
    // Step 5 of the prototype plan (2026-12-05): the screens come first and the account band sits at the bottom, so focus
    // goes to the current screen (else the first one) and Tab follows that order: Menu, the screens, the account band.
    const screens = [...document.querySelectorAll<HTMLElement>("#admin-nav a[href]")];
    // A1-16: en una página de detalle, la pantalla de tarea marcada con "location".
    (screens.find(item => item.hasAttribute("aria-current")) ?? screens[0])?.focus();
    // Tab and Shift+Tab cycle inside the dialog (a modal never lets focus out).
    const cycle = () => [menuButton.current, ...(document.querySelectorAll<HTMLElement>("#admin-nav a[href], #admin-nav summary")),
      ...(document.querySelectorAll<HTMLElement>("#topbar-menu button, #topbar-menu a[href], #topbar-menu summary, #topbar-menu input:not([type=hidden]), #topbar-menu select"))]
      .filter((item): item is HTMLElement => !!item);
    const shown = () => { const all = cycle(); const visible = all.filter(item => item.getClientRects().length > 0); return visible.length ? visible : all; };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") { setMenuOpen(false); menuButton.current?.focus(); return; }
      if (event.key !== "Tab") return;
      const items = shown();
      if (!items.length) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      // Every move is made here: the screens come before the account band on screen but after it in the page's order.
      event.preventDefault();
      const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at === -1 || at === items.length - 1 ? 0 : at + 1);
      items[next].focus();
    };
    document.addEventListener("keydown", onKey);
    // Widening past the phone layout hides Menu: close the dialog so the page is never left inert.
    const wide = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 761px)") : null;
    const onWide = (event: { matches: boolean }) => { if (event.matches) setMenuOpen(false); };
    wide?.addEventListener("change", onWide);
    return () => { document.removeEventListener("keydown", onKey); wide?.removeEventListener("change", onWide); };
  }, [menuOpen]);
  const { groups, comingNext } = sidebarNavigation(session.view, session.role);
  // A1-16: la entrada exacta lleva aria-current="page"; una página de detalle o una pantalla que vive dentro de otra marca su
  // pantalla de tarea con "location" (navLocation en lib/navigation.ts).
  const place = navLocation(pathname, session.view, session.role);
  const current = (href: string) => place?.href === href ? place.current : undefined;
  return <>
    <a className="skip-link" href="#main-content" inert={menuOpen || undefined}>Skip to content</a>
    <header className="topbar">
      <Link className="brand" href={staff ? "/home" : "/client/home"} inert={menuOpen || undefined}>
        <LabLogo /><span className="brand-name">Lipidomic Explorer</span><span className="badge">{staff ? "ADMIN" : "CLIENT PORTAL"}</span>
      </Link>
      {/* A client has few orders, all on Client home: no search box until client search exists. */}
      {staff && <GlobalSearch staff clients={session.clients} inert={menuOpen} />}
      {/* The neutrophil companion: the client view only, never lab staff; it stays in the bar on a phone (not in Menu). */}
      {!staff && <Companion screen={clientScreen(pathname)} user={session.userId} apiBase={nexoApiBase} />}
      <button type="button" className="menu-button" ref={menuButton} aria-expanded={menuOpen} aria-controls="topbar-menu admin-nav" onClick={() => setMenuOpen(!menuOpen)}>
        Menu <span className="chev" aria-hidden="true" />
      </button>
      <div className="topbar-tools" id="topbar-menu" ref={tools} data-open={menuOpen || undefined} onClick={event => { if (menuOpen && (event.target as HTMLElement).closest("a")) closeMenu(); }}>
        {session.mock && <form action={switchView} className="view-switch" aria-label="Example view">
          <button name="view" value="staff" aria-pressed={staff}>Lab staff</button>
          <button name="view" value="client" aria-pressed={!staff}>Client</button>
        </form>}
        {staff ? <ScopeControl clients={session.clients} />
          : session.clients.length > 1 ? <Link className="client-context" href="/choose-client" title="Change selected client">{session.selectedClient?.name ?? "Choose client"} <span className="chev" aria-hidden="true" /></Link>
          : <span className="client-context">{session.selectedClient?.name ?? "No client"}</span>}
        <ThemeSwitch initial={theme} />
        <div className="user-chip">
          <span className="avatar" aria-hidden="true">{initials(session.displayName)}</span>
          <span><span className="user-name">{session.displayName}</span><span className="user-role">{session.role}</span></span>
        </div>
        <form action={signOut}><button className="sign-out">Sign out</button></form>
      </div>
    </header>
    <div className="workspace" data-menu-open={menuOpen || undefined}>
      {menuOpen && <button type="button" className="menu-backdrop" aria-label="Close menu" tabIndex={-1} onClick={closeMenu} />}
      <aside className="sidebar" onClick={event => { if (menuOpen && (event.target as HTMLElement).closest("a")) closeMenu(); }}>
        <nav aria-label="Admin navigation" id="admin-nav">
          {groups.map(group => <div className="nav-group" key={group.title}>
            <h2 className="nav-heading">{group.title}</h2>
            {group.items.map(item => <Link className="nav-link" href={item.href} key={item.href} aria-current={current(item.href)}>
              <NavIcon href={item.href} />{item.label}
              {(counts[item.href] ?? 0) > 0 && <span className="nav-count">{counts[item.href]}<span className="sr-only"> {countLabels[item.href] ?? "waiting"}</span></span>}
            </Link>)}
          </div>)}
          {comingNext.length > 0 && <details className="nav-group nav-coming" open={comingNext.some(item => item.href === pathname) || undefined}>
            <summary className="nav-heading">Coming next · {comingNext.length} screens</summary>
            {comingNext.map(item => { const tag = waveTag(item.phase); return <Link className="nav-link" href={item.href} key={item.href} aria-current={current(item.href)}>
              <NavIcon href={item.href} />{item.label}{tag && <span className="nav-tag">{tag}</span>}
            </Link>; })}
          </details>}
        </nav>
        <div className="sidebar-footer">LIPIDOMICS SERVICE<br />{staff ? "Admin · Phase 1" : "Client portal"}</div>
      </aside>
      <main className="main" id="main-content" tabIndex={-1} inert={menuOpen || undefined}>
        {session.mock && <div className="example-banner"><span className="example-label" data-keep-clear="">Example data</span><span data-keep-clear="">A demo workspace. No lab records are changed.</span></div>}
        {children}
      </main>
    </div>
  </>;
}
