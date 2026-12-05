"use client";

import { useState, useTransition, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { setTheme } from "@/app/actions";
import { THEMES, themeLabels, type Theme } from "@/lib/theme";

const icons: Record<Theme, ReactNode> = {
  light: <><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" /></>,
  dark: <path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z" />,
  system: <><rect x="1.8" y="2.6" width="12.4" height="8.4" rx="1.4" /><path d="M5.5 13.6h5M8 11v2.6" /></>,
};

// Light, Dark or System, in the top bar (in Menu on a phone): three small icons, each named for screen readers and in a
// tooltip. The choice applies at once on <html data-theme> and is saved in a cookie (setTheme) that the root layout
// reads on the next page, so nothing flashes.
export function ThemeSwitch({ initial }: { initial: Theme }) {
  const [theme, setLocal] = useState<Theme>(initial);
  const [, startTransition] = useTransition();
  const choose = (next: Theme) => {
    setLocal(next);
    document.documentElement.dataset.theme = next;
    startTransition(() => { void setTheme(next); });
  };
  // One tab stop; the arrow keys move between the three and choose (radio group keyboard, cross-review of PR 144).
  const onKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = THEMES[(THEMES.indexOf(theme) + step + THEMES.length) % THEMES.length];
    choose(next);
    (event.currentTarget.parentElement?.querySelector(`[data-theme-option="${next}"]`) as HTMLElement | null)?.focus();
  };
  return <div className="theme-switch" role="radiogroup" aria-label="Theme">
    {THEMES.map(item => <button key={item} type="button" role="radio" aria-checked={theme === item} tabIndex={theme === item ? 0 : -1} data-theme-option={item}
      title={themeLabels[item]} onClick={() => choose(item)} onKeyDown={onKey}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{icons[item]}</svg>
      <span className="sr-only">{themeLabels[item]}</span>
    </button>)}
  </div>;
}
