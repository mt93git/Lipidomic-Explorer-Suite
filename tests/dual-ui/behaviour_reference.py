# An independent computation of the behaviour session routes (docs/integration/nexo-behaviour/CONTEXT.md, "P4/P5
# interface"; statistics of docs/integration/behaviour-dataset.md section 11), for test_api_behaviour_routes.R.
# Python standard library only (zipfile, xml.etree): it shares no parser and no code with frontends/nexo-api/behaviour.R.
# It trusts the workbook (the R reader checks it) and answers each request of a JSON list with every field of the route's
# answer (the R test compares key for key, both ways):
#   python3 -I tests/dual-ui/behaviour_reference.py <workbook.xlsx> <requests.json>
# prints a JSON list with one answer per request ({"refused": reason} where the route answers a 422). A group transitions
# request may carry "missingTransitions" (sample ids read as missing), a test variant the R test applies to its session.
import json
import re
import statistics
import sys
import zipfile
import xml.etree.ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
STATES = ["B1", "B2", "B3", "B4", "B5"]
GROUPS = ["Healthy donor", "Hospitalized control", "Infection without sepsis", "Severe sepsis", "Septic shock", "Flu A",
          "Diagnosis pending"]
PENDING = "Diagnosis pending"
# The Atlas's own sentence below 3 subjects (ATLAS app/lib/core/compare.ts:449-450, MIN_SUBJECTS = 3).
TOO_SMALL = "A group has fewer than 3 people: shown, but too small to test."
REFERENCE_GROUP = "Healthy donor"
# Units are never added: the Atlas's own measure setting, "units not confirmed" (P0-ANSWERS round 1, answer 1).
UNITS_NOTES = {"voxel_frame": "Units not confirmed. Atlas measure setting: voxels and frames.",
               "um_min": "Units not confirmed. Atlas measure setting: micrometres and minutes."}
TRANSITION_CODES = ["window_settings_unknown", "window_settings_differ", "transitions_bad_state", "transitions_no_windows"]
MEASURES = ["TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity", "LinearDistance",
            "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt", "MeanOblateEllipt",
            "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3", "AngleOfDirection_Sum",
            "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis",
            "AngleOfDirection_Std"]


def column_index(ref):
    letters = re.match(r"[A-Z]+", ref).group(0)
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def read_book(path):
    with zipfile.ZipFile(path) as z:
        shared = [("".join(t.text or "" for t in si.iter("{%s}t" % NS["m"])))
                  for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS)]
        book = ET.fromstring(z.read("xl/workbook.xml"))
        names = [s.get("name") for s in book.find("m:sheets", NS)]
        sheets = {}
        for i, name in enumerate(names):
            root = ET.fromstring(z.read("xl/worksheets/sheet%d.xml" % (i + 1)))
            rows = []
            for row in root.find("m:sheetData", NS):
                values = {}
                for c in row.findall("m:c", NS):
                    v = c.find("m:v", NS)
                    if v is None:
                        continue
                    values[column_index(c.get("r"))] = shared[int(v.text)] if c.get("t") == "s" else float(v.text)
                rows.append(values)
            header = [rows[0][k] for k in sorted(rows[0])]
            sheets[name] = [{h: r.get(k) for k, h in enumerate(header)} for r in rows[1:]]
        return sheets


def as_int(x):
    return None if x is None else int(x)


def load(path):
    sheets = read_book(path)
    prov = {r["Key"]: r["Value"] for r in sheets["Provenance"]}
    draws = [dict(r, draw_order=as_int(r["draw_order"]), day=as_int(r["day"])) for r in sheets["Draws"]]
    counts = {r["sample_id"]: [int(r[b]) for b in STATES] for r in sheets["Behaviours"]}
    min_cells = int(prov["min_cells"])
    samples = []
    for r in sheets["Samples"]:
        s = dict(r, draw_order=as_int(r["draw_order"]), day=as_int(r["day"]), cells=int(r["cells"]),
                 positions=int(r["positions"]), movies=int(r["movies"]),
                 minutes=as_int(r["minutes_since_first_recording"]), counts=counts[r["sample_id"]])
        s["low"] = s["cells"] < min_cells
        samples.append(s)
    transitions = {}
    for r in sheets["Transitions"]:
        transitions.setdefault(r["sample_id"], []).append(int(r["count"]))
    return {"prov": prov, "draws": draws, "samples": samples, "transitions": transitions,
            "cells": sheets["Cells"], "background": sheets["Background"]}


def number(patient):
    return int(patient.split("-")[1])


def stats(key, values):
    n = len(values)
    out = {"key": key, "n": n, "median": None, "min": None, "max": None, "note": TOO_SMALL if n < 3 else None}
    if n >= 2:
        out.update(median=statistics.median(values), min=min(values), max=max(values))
    return out


def share(s, b):
    return s["counts"][STATES.index(b)] / s["cells"]


def first_draw(samples, conditions):
    # Per patient: the draw with the smallest draw_order whose samples hold every condition asked.
    by_draw = {}
    for s in samples:
        by_draw.setdefault(s["draw_id"], []).append(s)
    best = {}
    for draw, rows in by_draw.items():
        if all(any(r["condition"] == c for r in rows) for c in conditions):
            p = rows[0]["patient"]
            if p not in best or rows[0]["draw_order"] < best[p][0]:
                best[p] = (rows[0]["draw_order"], draw)
    return sorted(((p, d) for p, (_, d) in best.items()), key=lambda x: number(x[0]))


def find(samples, draw, condition):
    rows = [s for s in samples if s["draw_id"] == draw and s["condition"] == condition]
    return rows[0] if rows else None


def ordered_conditions(names):
    names = sorted(set(names))
    return (["Control"] if "Control" in names else []) + [c for c in names if c != "Control"]


def mix_row(key, label, rows):
    return {"key": key, "label": label, "counts": [sum(r["counts"][k] for r in rows) for k in range(5)],
            "cells": sum(r["cells"] for r in rows), "low": any(r["low"] for r in rows)}


def answer(d, q):
    samples, draws = d["samples"], d["draws"]
    route = q["route"]
    conditions = {s["condition"] for s in samples}
    if "condition" in q and q["condition"] not in conditions:
        return {"refused": "unknown_condition"}
    if route == "summary":
        days = sorted({x["day"] for x in draws if x["day"] is not None})
        p = d["prov"]

        def losses(text):
            return [{"code": pair.split(":")[0], "n": int(pair.split(":")[1])} for pair in text.split(",")] if text else []
        return {"datasetKind": "behaviour", "draws": len(draws), "samples": len(samples),
                "subjects": len({x["patient"] for x in draws}),
                "cells": sum(s["cells"] for s in samples), "conditions": ordered_conditions(conditions),
                "groups": [g for g in GROUPS if any(s["group"] == g for s in samples)],
                "days": [{"label": "D%d" % x, "day": x} for x in days], "minCells": int(p["min_cells"]),
                "backgroundStatus": p["background_status"], "windowFrames": int(p["window_frames"]),
                "smoothing": p["smoothing"], "measureUnits": p["measure_units"],
                "missingMeasures": (p.get("missing_measures") or "").split(",") if p.get("missing_measures") else [],
                # The donor reference of the difference-from-donors plot (CONTEXT.md, amendments after P5a).
                "referenceGroup": REFERENCE_GROUP,
                # Draws by patient number, then draw_order; samples in sheet order, with their recording counts.
                "drawList": [{"drawId": x["draw_id"], "patient": x["patient"], "group": x["group"], "day": x["day"],
                              "drawOrder": x["draw_order"], "status": x["status"],
                              "conditionsFilmed": int(x["conditions_filmed"]), "conditionsExported": int(x["conditions_exported"]),
                              "losses": losses(x["losses"])}
                             for x in sorted(draws, key=lambda x: (number(x["patient"]), x["draw_order"]))],
                "sampleList": [{"sampleId": s["sample_id"], "drawId": s["draw_id"], "patient": s["patient"],
                                "condition": s["condition"], "positions": s["positions"], "movies": s["movies"],
                                "drawOrder": s["draw_order"], "day": s["day"], "group": s["group"]} for s in samples]}
    if route == "quality":
        return {"cellsPerSample": [{"sampleId": s["sample_id"], "cells": s["cells"], "low": s["low"]} for s in samples],
                "minutes": [{"sampleId": s["sample_id"], "condition": s["condition"], "minutes": s["minutes"]} for s in samples],
                "positionsAgree": [], "positionsAgreeNote": "Not available: positions are pooled in the dataset."}
    if route == "mix":
        if q["level"] == "sample":
            rows = [s for s in samples if s["draw_id"] == q["drawId"]]
            if "condition" in q:
                rows = [s for s in rows if s["condition"] in ("Control", q["condition"])]
            order = ordered_conditions([s["condition"] for s in rows])
            rows.sort(key=lambda s: order.index(s["condition"]))
            return {"rows": [mix_row(s["sample_id"], s["condition"], [s]) for s in rows]}
        if q["level"] == "group":
            # Each subject once: the mean over subjects of each subject's share; Diagnosis pending keeps its own row.
            chosen = [find(samples, dr, q["condition"]) for _, dr in first_draw(samples, [q["condition"]])]
            out = []
            for g in GROUPS:
                rows = [s for s in chosen if s["group"] == g]
                if rows:
                    out.append({"key": g, "label": g, "counts": None, "cells": sum(r["cells"] for r in rows),
                                "low": any(r["low"] for r in rows), "n": len({r["patient"] for r in rows}),
                                "shares": [statistics.fmean(share(r, b) for r in rows) for b in STATES]})
            return {"rows": out}
        # One row per numbered day of the patient, whatever the draw's status.
        out = []
        for x in sorted((x for x in draws if x["patient"] == q["patient"] and x["day"] is not None), key=lambda x: x["day"]):
            label = "D%d" % x["day"]
            reasons = [pair.split(":")[0] for pair in x["losses"].split(",")] if x["losses"] else []
            s = find(samples, x["draw_id"], q["condition"])
            if s is not None:
                row = mix_row(label, label, [s])
                status = "exported"
            else:
                row = {"key": label, "label": label, "counts": None, "cells": None, "low": None}
                status = "absent" if x["status"] == "exported" else x["status"]
            row.update(drawId=x["draw_id"], day=x["day"], status=status, reasons=reasons)
            out.append(row)
        return {"rows": out}
    if route == "points":
        b = q["behaviour"]

        def point(s):
            return {"patient": s["patient"], "group": s["group"], "drawId": s["draw_id"], "drawOrder": s["draw_order"],
                    "day": s["day"], "value": share(s, b), "cells": s["cells"], "low": s["low"]}
        if q["level"] == "group":
            rows = [find(samples, dr, q["condition"]) for _, dr in first_draw(samples, [q["condition"]])]
            return {"points": [point(s) for s in rows],
                    "summaries": [stats(g, [share(s, b) for s in rows if s["group"] == g]) for g in GROUPS
                                  if g != PENDING and any(s["group"] == g for s in rows)]}
        rows = sorted((s for s in samples if s["condition"] == q["condition"]), key=lambda s: (number(s["patient"]), s["draw_order"]))
        days = sorted({s["day"] for s in rows if s["day"] is not None})
        return {"points": [point(s) for s in rows],
                "summaries": [stats("D%d" % x, [share(s, b) for s in rows if s["day"] == x]) for x in days]}
    if route == "pairs":
        b = q["behaviour"]
        pairs = []
        if q["mode"] == "condition":
            for p, dr in first_draw(samples, [q["a"], q["b"]]):
                sa, sb = find(samples, dr, q["a"]), find(samples, dr, q["b"])
                pairs.append({"patient": p, "group": sa["group"], "drawId": dr, "a": share(sa, b), "b": share(sb, b),
                              "change": share(sb, b) - share(sa, b), "cellsA": sa["cells"], "cellsB": sb["cells"],
                              "lowA": sa["low"], "lowB": sb["low"]})
        else:
            rows = [s for s in samples if s["condition"] == q["condition"] and s["day"] is not None]
            # The patient's group is the group of their first draw with the condition (decision G7.2, CANDASTRA-8).
            first_group = {p: find(samples, dr, q["condition"])["group"] for p, dr in first_draw(samples, [q["condition"]])}
            for p in sorted({s["patient"] for s in rows}, key=number):
                sa = [s for s in rows if s["patient"] == p and s["day"] == q["a"]]
                sb = [s for s in rows if s["patient"] == p and s["day"] == q["b"]]
                if len(sa) == 1 and len(sb) == 1:
                    pairs.append({"patient": p, "group": first_group[p], "drawId": sb[0]["draw_id"], "a": share(sa[0], b),
                                  "b": share(sb[0], b), "change": share(sb[0], b) - share(sa[0], b),
                                  "cellsA": sa[0]["cells"], "cellsB": sb[0]["cells"], "lowA": sa[0]["low"], "lowB": sb[0]["low"]})
        summary = stats(None, [x["change"] for x in pairs if x["group"] != PENDING])
        del summary["key"]
        return {"pairs": pairs, "summary": summary,
                "summaries": [stats(g, [x["change"] for x in pairs if x["group"] == g]) for g in GROUPS
                              if g != PENDING and any(x["group"] == g for x in pairs)]}
    if route == "transitions" and q.get("level") == "group":
        chosen = [find(samples, dr, q["condition"]) for _, dr in first_draw(samples, [q["condition"]])]
        groups = []
        for g in GROUPS:
            rows = [s for s in chosen if s["group"] == g]
            if not rows or g == PENDING:
                continue
            # missingTransitions: a test variant (sample ids read as transitions_status missing), so a first draw with
            # missing transitions is reached; the fixture has none.
            ok = [s for s in rows if s["transitions_status"] == "ok" and s["sample_id"] not in q.get("missingTransitions", [])]
            matrices = [d["transitions"][s["sample_id"]] for s in ok]
            cells = []
            for i in range(5):
                line = []
                for j in range(5):
                    values = [m[i * 5 + j] / sum(m[i * 5:(i + 1) * 5]) for m in matrices if sum(m[i * 5:(i + 1) * 5]) > 0]
                    if values:
                        st = stats(None, values)
                        # values: the patients' shares, always an array (decision G6.4; one patient: the point alone).
                        line.append({"n": st["n"], "median": st["median"], "min": st["min"], "max": st["max"], "values": values})
                    else:
                        line.append(None)
                cells.append(line)
            groups.append({"key": g, "n": len(ok), "missing": len(rows) - len(ok),
                           "note": TOO_SMALL if len(ok) < 3 else None, "cells": cells})
        return {"groups": groups}
    if route == "transitions":
        if "drawId" in q:
            wanted = [q["drawId"]]
        else:
            wanted = [s["draw_id"] for s in sorted((s for s in samples if s["patient"] == q["patient"] and
                                                    s["condition"] == q["condition"]), key=lambda s: s["draw_order"])]
        items = []
        for dr in wanted:
            day = next(x["day"] for x in draws if x["draw_id"] == dr)
            s = find(samples, dr, q["condition"])
            if s is None:
                items.append({"drawId": dr, "day": day, "status": "missing", "reason": "condition_not_exported", "counts": None})
            elif s["transitions_status"] == "missing":
                losses = next(x["losses"] for x in draws if x["draw_id"] == dr) or ""
                codes = [pair.split(":")[0] for pair in losses.split(",") if pair.split(":")[0] in TRANSITION_CODES]
                items.append({"drawId": dr, "day": day, "status": "missing",
                              "reason": codes[0] if len(codes) == 1 else "transitions_missing", "counts": None})
            else:
                flat = d["transitions"][s["sample_id"]]
                items.append({"drawId": dr, "day": day, "status": "ok", "reason": None,
                              "counts": [flat[i * 5:(i + 1) * 5] for i in range(5)]})
        return {"items": items}
    s = find(samples, q["drawId"], q["condition"])
    if s is None:
        return {"refused": "unknown_sample"}
    cells = [c for c in d["cells"] if c["sample_id"] == s["sample_id"]]
    if route == "cells":
        return {"cells": [{"seq": int(c["cell_seq"]), "behaviour": c["behaviour"], "x": c["umap_x"], "y": c["umap_y"]} for c in cells],
                "background": [{"behaviour": g["behaviour"], "x": g["umap_x"], "y": g["umap_y"]} for g in d["background"]],
                "backgroundStatus": d["prov"]["background_status"]}
    if route == "measures":
        m = q["measure"]
        if m in (d["prov"].get("missing_measures") or "").split(","):
            return {"refused": "measure_missing"}
        out = []
        for b in STATES:
            # Every cell of the behaviour, a missing measurement as null (CANDASTRA-10); statistics over measured values.
            values = [c[m] for c in cells if c["behaviour"] == b]
            st = stats(b, [v for v in values if v is not None])
            out.append({"behaviour": b, "values": values, "missing": sum(v is None for v in values), "n": st["n"],
                        "median": st["median"], "min": st["min"], "max": st["max"]})
        return {"measure": m, "unitsNote": UNITS_NOTES[d["prov"]["measure_units"]], "byBehaviour": out}
    raise SystemExit("unknown route " + route)


def main():
    d = load(sys.argv[1])
    with open(sys.argv[2], encoding="utf-8") as f:
        requests = json.load(f)
    json.dump([answer(d, q) for q in requests], sys.stdout)


main()
