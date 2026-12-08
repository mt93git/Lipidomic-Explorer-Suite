# The dev mock's behaviour dataset (VITE_API_MOCK=1, src/mock/behaviour.ts): every behaviour route's answer for the
# synthetic fixture tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx, computed by the independent reference
# of the Nexo API routes (tests/dual-ui/behaviour_reference.py, which test_api_behaviour_session.R checks the R routes
# against), written to src/mock/behaviourFixture.json. The summary also gets the draw and sample lists the API adds
# (frontends/nexo-api/behaviour.R api_behaviour_summary) and the interface's referenceGroup. Synthetic data only.
# Run from the repository root:  python3 -I frontends/nexo/scripts/behaviour-mock-snapshot.py
# Measures are kept for the samples of three patients with numbered days (the file stays small); the mock answers any
# other sample's measures with the API's 422 shape.
import json

source = open("tests/dual-ui/behaviour_reference.py", encoding="utf-8").read().rsplit("\nmain()", 1)[0]
ref = {}
exec(compile(source, "behaviour_reference.py", "exec"), ref)
d = ref["load"]("tests/fixtures/behaviour-dataset-v1/behaviour-dataset-v1.xlsx")
answer = lambda **q: ref["answer"](d, q)
number = ref["number"]

summary = answer(route="summary")
summary.update(datasetKind="behaviour", referenceGroup="Healthy donor")
draws = sorted(d["draws"], key=lambda x: (number(x["patient"]), x["draw_order"]))
summary["drawList"] = [{"drawId": x["draw_id"], "patient": x["patient"], "group": x["group"], "day": x["day"],
                        "drawOrder": x["draw_order"], "status": x["status"]} for x in draws]
summary["sampleList"] = [{"sampleId": s["sample_id"], "drawId": s["draw_id"], "patient": s["patient"], "condition": s["condition"]}
                         for s in d["samples"]]
conditions, days = summary["conditions"], [x["label"] for x in summary["days"]]
patients = list(dict.fromkeys(x["patient"] for x in draws))
exported = list(dict.fromkeys(s["draw_id"] for s in d["samples"]))
key = lambda *parts: "|".join(parts)
out = {"summary": summary, "quality": answer(route="quality"), "mix": {}, "points": {}, "pairs": {}, "transitions": {},
       "cells": {}, "measures": {}, "measureNames": [m for m in ref["MEASURES"] if m not in summary["missingMeasures"]]}
for draw in exported:
    out["mix"][key("sample", draw, "")] = answer(route="mix", level="sample", drawId=draw)
for c in conditions:
    out["mix"][key("group", "", c)] = answer(route="mix", level="group", condition=c)
    out["transitions"][key("group", "", c)] = answer(route="transitions", level="group", condition=c)
    for p in patients:
        out["mix"][key("visit", p, c)] = answer(route="mix", level="visit", patient=p, condition=c)
        out["transitions"][key("patient", p, c)] = answer(route="transitions", patient=p, condition=c)
    for draw in exported:
        out["mix"][key("sample", draw, c)] = answer(route="mix", level="sample", drawId=draw, condition=c)
        out["transitions"][key("draw", draw, c)] = answer(route="transitions", drawId=draw, condition=c)
    for b in ref["STATES"]:
        for level in ("group", "visit"):
            out["points"][key(b, c, level)] = answer(route="points", behaviour=b, condition=c, level=level)
        if c != "Control":
            out["pairs"][key(b, "condition", "Control", c)] = answer(route="pairs", behaviour=b, mode="condition", a="Control", b=c)
        for i, a in enumerate(days):
            for later in days[i + 1:]:
                out["pairs"][key(b, "visit", a, later, c)] = answer(route="pairs", behaviour=b, mode="visit", a=int(a[1:]), b=int(later[1:]), condition=c)
dated = [x["patient"] for x in draws if x["day"] is not None and x["status"] == "exported"]
kept = list(dict.fromkeys(dated))[:3]
for s in d["samples"]:
    cells = answer(route="cells", drawId=s["draw_id"], condition=s["condition"])
    out["background"] = cells.pop("background", [])
    out["cells"][key(s["draw_id"], s["condition"])] = cells
    if s["patient"] in kept:
        for m in out["measureNames"]:
            out["measures"][key(s["draw_id"], s["condition"], m)] = answer(route="measures", drawId=s["draw_id"], condition=s["condition"], measure=m)
out["measurePatients"] = kept


def rounded(value):
    if isinstance(value, float):
        return round(value, 6)
    if isinstance(value, list):
        return [rounded(v) for v in value]
    if isinstance(value, dict):
        return {k: rounded(v) for k, v in value.items()}
    return value


target = "frontends/nexo/src/mock/behaviourFixture.json"
with open(target, "w", encoding="utf-8") as f:
    json.dump(rounded(out), f, separators=(",", ":"), ensure_ascii=False)
print("wrote", target, {k: len(v) for k, v in out.items() if isinstance(v, (dict, list))})
