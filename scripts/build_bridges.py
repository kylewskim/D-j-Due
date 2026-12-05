"""Build public/data/bridge_index.json: every bridge in DERIVED_bridges.csv, keyed by BDEPT (e.g. B-16-061).

The DBIE intake screen (src/components/IntakeScreen.tsx) uses it to match an uploaded report to its bridge,
so a new report gets the same bridge facts (owner, district, condition) as the punch list.

Run from the project root:
    python3 scripts/build_bridges.py
"""
import csv
import json
import re
from pathlib import Path

SRC = Path("grokathon/data/bridges/DERIVED_bridges.csv")
OUT = Path("public/data/bridge_index.json")

OWNER = {  # NBI item 22, same wording as the inspection reports
    "01": "State Highway Agency",
    "02": "County Highway Agency",
    "03": "Town or Township Highway Agency",
    "04": "City or Municipal Highway Agency",
    "21": "Other State Agencies",
    "31": "State Toll Authority",
}


def clean(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


out = {}
for r in csv.DictReader(open(SRC, encoding="utf-8-sig")):
    sn = r["STRUCTURE_NUMBER_008"]
    out[f"{sn[0]}-{sn[1:3]}-{sn[3:6]}"] = {
        "bdept": f"{sn[0]}-{sn[1:3]}-{sn[3:6]}",
        "bin": sn[6:9],
        "owner": OWNER.get(r["OWNER_022"], r["OWNER_022"]),
        "structure_number": sn,
        "name": f'{clean(r["FACILITY_CARRIED_007"])} over {clean(r["FEATURES_DESC_006A"])}',
        "town": r["TOWN"],
        "district": r["HIGHWAY_DISTRICT_002"].strip(),
        "condition": {"G": "Good", "F": "Fair", "P": "Poor"}.get(r["BRIDGE_CONDITION"], r["BRIDGE_CONDITION"]),
        "lowest_rating": int(r["LOWEST_RATING"]) if r["LOWEST_RATING"].strip().isdigit() else None,
        "daily_traffic": int(r["ADT_029"]) if r["ADT_029"].strip().isdigit() else None,
        "max_span_ft": round(float(r["MAX_SPAN_LEN_MT_048"]) * 3.28084, 1) if r["MAX_SPAN_LEN_MT_048"].strip() else None,
    }
OUT.write_text(json.dumps(out, indent=0))
print(f"{len(out)} bridges -> {OUT}")
