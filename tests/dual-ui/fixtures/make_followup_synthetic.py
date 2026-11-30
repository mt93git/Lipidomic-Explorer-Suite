#!/usr/bin/env python3
"""Invented longitudinal data; Admin dataset v1, matching make_admin_dataset_v1_synthetic.R.

Requires openpyxl==3.1.5. Run from any directory; --check verifies committed output.
"""
import argparse
import csv
import hashlib
import io
import random
from datetime import datetime
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from openpyxl import Workbook, load_workbook

ROOT = Path(__file__).resolve().parent
SEED = 20261130
HEADER = ["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm"]
DAYS = [0, 1, 3, 7]
MISSING = {("P03", 3), ("P07", 7)}
LIPIDS = [
    "PC(14:0_16:0)+AcO", "PC(16:0_18:1)+AcO", "PC(18:0_20:4)+AcO",
    "PC(16:0_18:2)+AcO", "PC(18:0_22:6)+AcO",
    "PE(16:0_18:1)+H", "PE(18:0_22:6)+H", "PE(18:0_20:4)+H",
    "PE(16:0_18:2)+H", "PE(18:0_18:1)+H",
    "LPC(16:0)+AcO", "LPC(18:1)+AcO", "LPC(18:0)+AcO",
    "LPC(18:2)+AcO", "LPC(20:4)+AcO",
    "SM(d18:1/16:0)+H", "SM(d18:1/24:1)+H", "SM(d18:1/18:0)+H",
    "SM(d18:1/20:0)+H", "SM(d18:1/22:0)+H",
    "Cer(d18:1/16:0)+ H", "Cer(d18:1/18:0)+ H", "Cer(d18:1/20:0)+ H",
    "Cer(d18:1/22:0)+ H", "Cer(d18:1/24:0)+ H",
    "TAG(48:0)+NH4", "TAG(50:1)+NH4", "TAG(52:2)+NH4",
    "TAG(54:3)+NH4", "TAG(56:4)+NH4",
]


def generate():
    rng = random.Random(SEED)
    metadata = []
    for patient in range(1, 9):
        pid = f"P{patient:02}"
        for day in DAYS:
            if (pid, day) not in MISSING:
                metadata.append([f"{pid}_D{day}", "Control" if patient <= 4 else "Treated",
                                 "Plasma", str((patient - 1) % 4 + 1), pid, f"D{day}"])
    names = [row[0] for row in metadata]
    # A shared patient offset persists across all visits/species. Only Treated has a time effect.
    offsets = {f"P{i:02}": rng.uniform(-0.15, 0.15) for i in range(1, 9)}
    abundance = []
    for lipid in LIPIDS:
        baseline = rng.uniform(100_000, 1_000_000)
        values = []
        for _, group, _, _, pid, time in metadata:
            effect = 0.12 * int(time[1:]) if group == "Treated" else 0
            values.append(round(baseline * (1 + offsets[pid] + effect + rng.uniform(-0.01, 0.01))))
        abundance.append([lipid, *values])
    source = io.StringIO()
    csv.writer(source, delimiter="\t", lineterminator="\n").writerows([["Lipid", *names], *abundance])
    provenance = [
        ["dataset_format", 1], ["dataset_version", "synthetic-followup-v1"],
        ["source_txt_sha256", hashlib.sha256(source.getvalue().encode()).hexdigest()],
        ["sciex_os_version", "synthetic"], ["processing_method", f"synthetic seeded generator {SEED}"],
        ["value_type", "raw peak area"], ["filters", "synthetic; no filtering"],
        ["exclusions", "P03 D3; P07 D7 (intentionally absent visits)"], ["signatures", "[]"],
        ["header_mode", "fullName"], ["synthetic_only", "All identifiers and values are invented"],
        ["source_description", "SHA256 of generated Abundance TSV with LF, including final newline"],
    ]
    book = Workbook()
    book.remove(book.active)
    sheets = {
        "Abundance": [["Lipid", *names], *abundance],
        "Metadata": [HEADER, *metadata],
        "Internal_Standards": [["Lipid", *names],
                               ["PC(15:0_18:1(d7))_Ultimate_SPLASH_ONE.IS", *[100_000] * len(names)]],
        "QC_Injections": [["Lipid", "PooledQC_1", "Blank_1"],
                          *[[row[0], round(sum(row[1:]) / len(names)), None] for row in abundance]],
        "Provenance": [["Key", "Value"], *provenance],
    }
    for name, rows in sheets.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(row)
    book.properties.creator = "Synthetic follow-up fixture generator"
    book.properties.created = book.properties.modified = datetime(2026, 11, 30)
    raw = io.BytesIO()
    book.save(raw)
    # Fix ZIP metadata too: two generations must be byte-for-byte identical.
    output = io.BytesIO()
    with ZipFile(raw) as archive, ZipFile(output, "w", ZIP_DEFLATED) as stable:
        for name in sorted(archive.namelist()):
            entry = ZipInfo(name, (2026, 11, 30, 0, 0, 0))
            entry.compress_type = ZIP_DEFLATED
            stable.writestr(entry, archive.read(name))
    bad = [
        ["P01_D0", "Control", "Plasma", "1", "P01", "D0"],
        ["P01_D7", "Control", "Plasma", "1", "P01", "D7"],
        ["P01_D7_repeat", "Control", "Plasma", "1", "P01", "D7"],
        ["Unassigned_D1", "Control", "Plasma", "2", "", "D1"],
        ["P05_D0", "Treated", "Plasma", "1", "P05", "D0"],
        ["P05_Day7", "Treated", "Plasma", "1", "P05", "Day 7"],
        ["P08_D1", "Treated", "Plasma", "4", "P08", "D1"],
    ]
    tsv = io.StringIO()
    csv.writer(tsv, delimiter="\t", lineterminator="\n").writerows([HEADER, *bad])
    return output.getvalue(), tsv.getvalue().encode()


def check(workbook):
    book = load_workbook(io.BytesIO(workbook), data_only=True)
    assert book.sheetnames == ["Abundance", "Metadata", "Internal_Standards", "QC_Injections", "Provenance"]
    rows = list(book["Metadata"].values)
    assert list(rows[0]) == HEADER
    assert len(rows[1:]) == 30
    actual = {(row[4], int(row[5][1:])) for row in rows[1:]}
    expected = {(f"P{i:02}", day) for i in range(1, 9) for day in DAYS}
    assert expected - actual == MISSING and len(actual) == 30
    for group in ["Control", "Treated"]:
        assert len({row[4] for row in rows[1:] if row[1] == group}) == 4
    names = [row[0] for row in rows[1:]]
    assert len(set(names)) == 30
    for sheet in ["Abundance", "Internal_Standards"]:
        assert list(next(book[sheet].values)) == ["Lipid", *names]
    matrix = list(book["Abundance"].values)[1:]
    assert len(matrix) == 30 and len({row[0].split("(")[0] for row in matrix}) >= 6
    for row in matrix:
        assert all(isinstance(v, int) and v > 0 for v in row[1:])
        values = dict(zip(names, row[1:]))
        for pid in ["P01", "P02", "P03", "P04"]:
            assert 0.95 < values[f"{pid}_D7"] / values[f"{pid}_D0"] < 1.05
        for pid in ["P05", "P06", "P08"]:
            assert values[f"{pid}_D7"] / values[f"{pid}_D0"] > 1.65


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check content and reproducibility without writing")
    args = parser.parse_args()
    workbook, bad = generate()
    check(workbook)
    for name, content in [("followup-synthetic.xlsx", workbook), ("followup-bad-paste.tsv", bad)]:
        path = ROOT / name
        if args.check:
            assert path.read_bytes() == content, f"Regenerate {name}: committed bytes differ"
        else:
            path.write_bytes(content)
        print(f"{'Checked' if args.check else 'Wrote'} {path.name}: {hashlib.sha256(content).hexdigest()}")
