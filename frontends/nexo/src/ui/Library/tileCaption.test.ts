import { expect, it } from 'vitest';
// UX6-A 2: a library tile's caption ("Confirm study design…", an unavailable reason) sits inside its button, which
// inherits shell.css's `button{white-space:nowrap}`: the caption must wrap and clamp inside the tile, as the name does.
// Read from disk: vitest replaces imported CSS with an empty module. The specifier is a variable so the app's tsc needs no node types.
const fsName = 'node:fs';
const { readFileSync } = await import(fsName) as { readFileSync: (path: URL, encoding: string) => string };
const css = readFileSync(new URL('../shell.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Declarations of every top-level rule naming `selector`, in file order (later wins). */
function declarations(selector: string) {
  const out: Record<string, string> = {};
  for (const match of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    if (!match[1].split(',').map(s => s.trim().replace(/\s+/g, ' ')).includes(selector)) continue;
    for (const part of match[2].split(';')) { const [k, ...v] = part.split(':'); if (k?.trim() && v.length) out[k.trim()] = v.join(':').trim(); }
  }
  return out;
}

it('the tile caption wraps and clamps inside its tile', () => {
  const rule = declarations('.library-row.tile small');
  expect(rule['white-space']).toBe('normal');
  expect(rule['overflow-wrap']).toBe('anywhere');
  expect(rule['max-width']).toBe('100%');
  expect(rule['-webkit-line-clamp']).toBe('2');
  expect(rule.overflow).toBe('hidden');
});
