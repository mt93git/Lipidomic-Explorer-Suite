"use client";

import { useState, useTransition } from "react";
import { setTheme } from "@/app/actions";
import { THEMES, themeLabels, type Theme } from "@/lib/theme";

// Light, Dark or System, in the top bar (in Menu on a phone). The choice applies at once on <html data-theme> and is
// saved in a cookie (setTheme) that the root layout reads on the next page, so nothing flashes.
export function ThemeSwitch({ initial }: { initial: Theme }) {
  const [theme, setLocal] = useState<Theme>(initial);
  const [, startTransition] = useTransition();
  const choose = (next: Theme) => {
    setLocal(next);
    document.documentElement.dataset.theme = next;
    startTransition(() => { void setTheme(next); });
  };
  return <div className="theme-switch" role="radiogroup" aria-label="Theme">
    {THEMES.map(item => <button key={item} type="button" role="radio" aria-checked={theme === item} onClick={() => choose(item)}>{themeLabels[item]}</button>)}
  </div>;
}
