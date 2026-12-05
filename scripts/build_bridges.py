"""Build public/data/bridges.geojson from the hackathon bridges data.

Run from the project root:  python3 scripts/build_bridges.py
"""
import csv
import json
import math
import re
from collections import Counter
from pathlib import Path

SRC = Path("grokathon/data/bridges")
OUT = Path("public/data/bridges.geojson")

CONDITION = {"G": "Good", "F": "Fair", "P": "Poor"}
STATUS = {
    "A": "Open",
    "B": "Open, action pending",
    "D": "Open with temporary shoring",
    "E": "Temporary structure",
    "K": "Closed",
    "P": "Posted for load",
    "R": "Posted (other)",
}


def dms(value: str, lon: bool = False) -> float:
    """NBI packs coordinates as DDMMSSss (lat) / DDDMMSSss (lon)."""
    v = value.strip().zfill(9 if lon else 8)
    d = 3 if lon else 2
    deg, minutes, sec = int(v[:d]), int(v[d:d + 2]), int(v[d + 2:]) / 100
    out = deg + minutes / 60 + sec / 3600
    return -out if lon else out  # Massachusetts is west of Greenwich


def num(value: str):
    try:
        return int(value)
    except ValueError:
        return None


def clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def priority(lowest, adt, detour_km, status, scour) -> int:
    """DRAFT priority score, 0-100. Transparent on purpose: tune the weights here.

    60  condition   lowest NBI rating: 3 or below = full points, 7 or above = none
    20  traffic     average daily traffic on a log scale (100,000/day = full points)
    10  detour      detour length if the bridge closes (30 km = full points)
     5  restricted  posted, shored, temporary or closed
     5  scour       scour critical (NBI item 113 is 3 or lower)
    """
    cond = 0 if lowest is None else min(max((7 - lowest) / 4, 0), 1)
    traffic = min(math.log10((adt or 0) + 1) / 5, 1)
    detour = min((detour_km or 0), 30) / 30
    restricted = 1 if status not in ("A", "") else 0
    scour_critical = 1 if scour.isdigit() and int(scour) <= 3 else 0
    return round(60 * cond + 20 * traffic + 10 * detour + 5 * restricted + 5 * scour_critical)


def report_counts() -> Counter:
    """Count inspection report PDFs per bridge. File names start with e.g. A-13-014_0FN."""
    counts = Counter()
    for pdf in (SRC / "docs").glob("*inspection_reports*/*.pdf"):
        m = re.match(r"([A-Z])-(\d\d)-(\d\d\d)_([0-9A-Z]{3})_", pdf.name)
        if m:
            counts["".join(m.groups())] += 1
    return counts


def main():
    reports = report_counts()
    features = []
    with open(SRC / "DERIVED_bridges.csv", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            sn = r["STRUCTURE_NUMBER_008"]
            lowest = num(r["LOWEST_RATING"])
            adt = num(r["ADT_029"])
            detour = num(r["DETOUR_KILOS_019"])
            status = r["OPEN_CLOSED_POSTED_041"].strip()
            insp = r["DATE_OF_INSPECT_090"].strip().zfill(4)
            props = {
                "id": sn,
                "name": f'{clean(r["FACILITY_CARRIED_007"])} over {clean(r["FEATURES_DESC_006A"])}',
                "dept_no": f"{sn[0]}-{sn[1:3]}-{sn[3:6]}",
                "bin": sn[6:9],
                "town": r["TOWN"],
                "cluster": r["CLUSTER"],
                "score": priority(lowest, adt, detour, status, r["SCOUR_CRITICAL_113"].strip()),
                "condition": CONDITION.get(r["BRIDGE_CONDITION"], r["BRIDGE_CONDITION"]),
                "lowest_rating": lowest,
                "deck": r["DECK_COND_058"],
                "superstructure": r["SUPERSTRUCTURE_COND_059"],
                "substructure": r["SUBSTRUCTURE_COND_060"],
                "culvert": r["CULVERT_COND_062"],
                "status": STATUS.get(status, status),
                "scour_113": r["SCOUR_CRITICAL_113"].strip(),
                "year_built": num(r["YEAR_BUILT_027"]),
                "daily_traffic": adt,
                "detour_km": detour,
                "last_inspection": f"20{insp[2:]}-{insp[:2]}",
                "report_pdfs": reports.get(sn[:9], 0),
            }
            features.append({
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [round(dms(r["LONG_017"], lon=True), 6), round(dms(r["LAT_016"]), 6)],
                },
                "properties": props,
            })

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"type": "FeatureCollection", "features": features}))
    scores = sorted(f["properties"]["score"] for f in features)
    lons = [f["geometry"]["coordinates"][0] for f in features]
    lats = [f["geometry"]["coordinates"][1] for f in features]
    print(f"{len(features)} bridges -> {OUT}")
    print("condition:", dict(Counter(f["properties"]["condition"] for f in features)))
    print("score min/median/max:", scores[0], scores[len(scores) // 2], scores[-1])
    print("lon range:", min(lons), max(lons), "lat range:", min(lats), max(lats))
    print("bridges with report PDFs:", sum(1 for f in features if f["properties"]["report_pdfs"]),
          "of", len(reports), "report keys")


main()
