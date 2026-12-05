# Generates src/components/spot-art.ts: the Admin's three small illustrations (step 4 of the prototype plan, approved by
# the project owner on 2026-12-04), in the style of the sign-in art (scripts/auth-art.py): soft circles, lipids, tubes
# and a plate drawn with a dark line. Three scenes, each in a light and a dark version: "empty" (nothing here yet),
# "saved" (the end of Receive a tube) and "nomatch" (a search or filter that finds nothing). Deterministic (fixed seed).
# Usage, from frontends/admin: python3 scripts/spot-art.py
import json
import random
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "src" / "components" / "spot-art.ts"
# Same six (soft, strong, ring) triples as the sign-in art; the dark theme lowers the soft fills and lifts the ink.
PAL = [("#BCD8EC", "#5C8DB8", "#7a8c99"), ("#FFCBE1", "#E86F5C", "#b2997e"), ("#DCCCEC", "#8E6BB8", "#8497a5"),
       ("#D6E5BD", "#5E9A4E", "#8b957b"), ("#FFDAB4", "#E08A3C", "#a68e75"), ("#F9E1A8", "#D9A531", "#a2926d")]
THEMES = {
    "light": {"ink": "#162230", "glass": "#FFFFFF", "glass_o": ".8", "circle_o": ".55", "plate": "#FFFFFF", "empty": "#A9BED1", "ok": "#1f6b4c", "ok_ink": "#FFFFFF"},
    "dark": {"ink": "#c9d6e1", "glass": "#e8eef3", "glass_o": ".12", "circle_o": ".22", "plate": "#1c2833", "empty": "#4b5d6e", "ok": "#6fcf9f", "ok_ink": "#0d141b"},
}

STYLE = ('<style>.spot-fl{animation:spot-bob 7s ease-in-out infinite}.spot-up{animation:spot-up .9s cubic-bezier(.2,.7,.2,1) both}'
         '@keyframes spot-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}'
         '@keyframes spot-up{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}'
         '@media (prefers-reduced-motion:reduce){.spot-fl,.spot-up{animation:none!important}}</style>')

def lipid(x, y, pal, s=1.0, rot=0, delay=0.0):
    soft, strong, ring = pal
    return (f'<g class="spot-fl" style="animation-delay:-{delay:.1f}s"><g transform="translate({x} {y}) rotate({rot}) scale({s})">'
            f'<path d="M-3 7 q-4 8 0 16 t0 16" stroke="{strong}" stroke-width="2.4" fill="none" stroke-linecap="round"/>'
            f'<path d="M4 7 q4 8 0 16 t0 13" stroke="{strong}" stroke-width="2.4" fill="none" stroke-linecap="round"/>'
            f'<circle r="8" fill="{soft}" stroke="{ring}" stroke-width="1.6"/></g></g>')

def tube(x, base, h, pal, t, fill=0.0, w=30):
    soft, strong, _ = pal
    top = base - h
    glass = f'M{x} {top+12} V{base-w/2} a{w/2} {w/2} 0 0 0 {w} 0 V{top+12}'
    # The glass first, then the liquid inside it, then the outline on top (so the liquid keeps its colour).
    parts = [f'<path d="{glass}" fill="{t["glass"]}" fill-opacity="{t["glass_o"]}"/>']
    if fill:
        lvl = base - w / 2 - (h - w / 2 - 14) * fill
        parts.append(f'<path d="M{x+3} {lvl:.0f} H{x+w-3} V{base-w/2} a{w/2-3} {w/2-3} 0 0 1 -{w-6} 0Z" fill="{soft}" stroke="{strong}" stroke-width="1.4"/>')
    parts.append(f'<path d="{glass}" fill="none" stroke="{t["ink"]}" stroke-width="2"/>')
    parts.append(f'<rect x="{x-4}" y="{top}" width="{w+8}" height="14" rx="4" fill="{strong}"/>')
    return "".join(parts)

def frame(t, body, circles):
    c = "".join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{PAL[i][0]}" opacity="{t["circle_o"]}"/>' for i, (cx, cy, r) in circles)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160" width="240" height="160" aria-hidden="true" focusable="false">'
            f'{STYLE}{c}{body}<line x1="16" y1="146" x2="224" y2="146" stroke="{t["ink"]}" stroke-width="2" stroke-linecap="round" opacity=".7"/></svg>')

def empty_rack(t):
    # "Nothing here yet": a rack of empty tubes waiting, one lipid floating in.
    body = '<g class="spot-up">'
    for i, x in enumerate((62, 98, 134, 170)):
        body += tube(x, 140, 92 + (i % 2) * 10, PAL[i], t)
    body += f'<rect x="48" y="116" width="166" height="26" rx="6" fill="{t["plate"]}" stroke="{t["ink"]}" stroke-width="2"/></g>'
    body += lipid(36, 40, PAL[1], .9, -20, 0) + lipid(218, 22, PAL[3], .8, 25, 2.4)
    return frame(t, body, [(0, (52, 44, 34)), (2, (196, 70, 28))])

def tube_saved(t):
    # "Tube recorded": one filled tube with a tick, two lipids rising from it.
    body = '<g class="spot-up">' + tube(105, 140, 112, PAL[0], t, fill=.55, w=34)
    body += (f'<circle cx="150" cy="58" r="18" fill="{t["ok"]}"/>'
             f'<path d="M141 58.5l6 6 11-12" fill="none" stroke="{t["ok_ink"]}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></g>')
    body += lipid(70, 50, PAL[2], .9, -25, 0) + lipid(186, 96, PAL[4], .85, 20, 1.8)
    return frame(t, body, [(1, (66, 92, 30)), (3, (180, 40, 26))])

def no_match(t):
    # "No match": a well plate with a magnifier over empty wells.
    random.seed(7)
    body = f'<g class="spot-up"><rect x="36" y="76" width="168" height="62" rx="9" fill="{t["plate"]}" stroke="{t["ink"]}" stroke-width="2"/>'
    for r in range(3):
        for c in range(8):
            cx, cy = 54 + c * 19, 92 + r * 16
            if random.random() < .35:
                soft, strong, _ = PAL[(c // 2 + r) % 6]
                body += f'<circle cx="{cx}" cy="{cy}" r="5.5" fill="{soft}" stroke="{strong}" stroke-width="1.2"/>'
            else:
                body += f'<circle cx="{cx}" cy="{cy}" r="5.5" fill="none" stroke="{t["empty"]}" stroke-width="1.2"/>'
    body += (f'<circle cx="150" cy="56" r="24" fill="{t["glass"]}" fill-opacity="{t["glass_o"]}" stroke="{t["ink"]}" stroke-width="3"/>'
             f'<path d="M167 73l18 18" stroke="{t["ink"]}" stroke-width="5" stroke-linecap="round"/></g>')
    body += lipid(64, 40, PAL[5], .8, 15, 1.1)
    return frame(t, body, [(4, (76, 52, 30)), (0, (200, 120, 22))])


spots = {name: {theme: fn(t) for theme, t in THEMES.items()} for name, fn in (("empty", empty_rack), ("saved", tube_saved), ("nomatch", no_match))}
OUT.write_text("// Generated by scripts/spot-art.py (fixed seed): do not edit by hand.\n"
               "export type SpotName = \"empty\" | \"saved\" | \"nomatch\";\n"
               f"export const SPOTS: Record<SpotName, {{ light: string; dark: string }}> = {json.dumps(spots, indent=2)};\n")
print(OUT)
