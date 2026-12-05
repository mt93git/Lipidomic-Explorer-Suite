// The colour theme (2026-12-04, the project owner: light by default, and it can be changed). Saved per browser in a
// cookie that the root layout reads, so the first paint already has it: no flash of the wrong theme.
export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];
export const themeLabels: Record<Theme, string> = { light: "Light", dark: "Dark", system: "System" };

export function themeFrom(value: string | undefined): Theme {
  return (THEMES as readonly string[]).includes(value ?? "") ? value as Theme : "light";
}
