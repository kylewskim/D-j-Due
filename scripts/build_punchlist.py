"""Build public/data/punchlist.json: one row per deficiency in the simulated inspection reports.

Run from the project root (needs pypdf:  pip install pypdf):
    python3 scripts/build_punchlist.py

What it does, with no AI involved (the table in the simulated reports is regular enough to parse):
- reads the deficiency summary table on page 1 of every report in
  docs/SIMULATED_inspection_reports (current cycle) and docs/SIMULATED_inspection_reports_prior
- marks a finding "deja due" when the same finding is in the bridge's previous-cycle report
- gives each finding a due date from its urgency code (see DUE_DAYS: our assumption, shown in the app)
- decides whether a maintenance crew can do it (CREW_WORK) or it needs contract work
- looks for a work order of the matching type on the same bridge after the report date
  (work orders have no deficiency id, so this is a possible match, never a certain one)
- copies the report PDFs to public/reports/ so the app can link to the source page
"""
import csv
import json
import re
import shutil
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

from pypdf import PdfReader

SRC = Path("grokathon/data/bridges")
CURRENT = SRC / "docs/SIMULATED_inspection_reports"
PRIOR = SRC / "docs/SIMULATED_inspection_reports_prior"
OUT = Path("public/data/punchlist.json")
PDF_OUT = Path("public/reports")
AS_OF = date(2026, 12, 5)  # "today" for the hackathon

# Urgency legend printed on every report:
#   Immediate (I) - act now, notify District Maintenance Engineer; ASAP (A) - within weeks;
#   Prioritize (P) - next maintenance cycle; Schedule (S) - routine maintenance.
# The report gives words, not days. These day counts are OUR assumption, shown in the app.
DUE_DAYS = {"Immediate": 7, "ASAP": 30, "Prioritize": 365, "Schedule": 730}
URGENCY_RULE = {
    "Immediate": "Act now, notify District Maintenance Engineer",
    "ASAP": "Within weeks",
    "Prioritize": "Next maintenance cycle",
    "Schedule": "Routine maintenance",
}

# Findings a district maintenance crew can fix, mapped to the crew work order type.
# Everything else is structural or scour work, which the crew calendar marks "contract required".
CREW_WORK = [
    (r"pothole|delaminated patch|spalls? with exposed rebar in wheel", "Patch potholes on bridge deck"),
    (r"map cracking", "Seal deck cracks"),
    (r"joint seal", "Reseal deck joint"),
    (r"paint system|active corrosion at fascia", "Spot-paint corroded steel"),
    (r"bearings frozen", "Clean and lubricate bearings"),
    (r"railing|guard ?rail", "Repair guardrail / bridge railing after collision"),
    (r"debris accumulation", "Remove debris at piers / upstream face"),
    (r"posting|object marker|sign", "Install / replace signs (clearance, posting, object markers)"),
    (r"graffiti", "Remove graffiti"),
    (r"vegetation", "Clear vegetation from abutments and wingwalls"),
]

QTY = re.compile(r"^(\d+(?:\.\d+)?)\s*(SF|LF|EA|CY|SY|LS|FT|TON|TONS)$", re.I)
SEVERITIES = {"Minor", "Moderate", "Severe", "Critical"}
URGENCIES = set(DUE_DAYS)


def clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def parse_report(pdf: Path) -> dict:
    """Header fields and deficiency rows from page 1 of a simulated report."""
    m = re.match(r"([A-Z]-\d\d-\d\d\d)_([0-9A-Z]{3})_(.+)_(routine|special)_(\d{4}-\d\d-\d\d)", pdf.stem)
    if not m:
        raise ValueError(f"Unexpected file name: {pdf.name}")
    bdept, bin_, _town, kind, day = m.groups()
    lines = [ln.strip() for ln in (PdfReader(pdf).pages[0].extract_text() or "").splitlines() if ln.strip()]

    def after(label: str, offset: int) -> str:
        return lines[lines.index(label) + offset] if label in lines else ""

    owner = next((lines[i + 1] for i, ln in enumerate(lines) if ln.endswith("SCOUR CRIT.")), "")
    team_leader, unit = after("TEMP (air)", 1), after("TEMP (air)", 3)

    rows, i = [], lines.index("URGENCY") + 1 if "URGENCY" in lines else len(lines)
    while i < len(lines) and lines[i].isdigit():
        n, comp_el = int(lines[i]), lines[i + 1]
        j, desc = i + 2, []
        while j < len(lines) and not QTY.match(lines[j]):
            desc.append(lines[j])
            j += 1
        if j + 2 >= len(lines):
            break
        qty = QTY.match(lines[j])
        severity, urgency = lines[j + 1], lines[j + 2]
        if severity not in SEVERITIES or urgency not in URGENCIES:
            raise ValueError(f"{pdf.name} row {n}: could not read severity/urgency ({severity!r}, {urgency!r})")
        component, _, element = comp_el.partition(" / ")
        rows.append({
            "n": n,
            "component": component,
            "element": element,
            "description": clean(" ".join(desc)),
            "qty": float(qty.group(1)),
            "unit": qty.group(2).upper(),
            "severity": severity,
            "urgency": urgency,
        })
        i = j + 3
    return {"file": pdf.name, "bdept": bdept, "bin": bin_, "kind": kind, "date": day,
            "owner": owner, "team_leader": team_leader, "unit": unit, "rows": rows}


def same_finding(a: str, b: str) -> bool:
    return a[:40].lower() == b[:40].lower()


def crew_work(description: str):
    for pattern, work_type in CREW_WORK:
        if re.search(pattern, description, re.I):
            return work_type
    return None


def load_bridges() -> dict:
    out = {}
    with open(SRC / "DERIVED_bridges.csv", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            sn = r["STRUCTURE_NUMBER_008"]
            out[f"{sn[0]}-{sn[1:3]}-{sn[3:6]}"] = {
                "structure_number": sn,
                "name": f'{clean(r["FACILITY_CARRIED_007"])} over {clean(r["FEATURES_DESC_006A"])}',
                "town": r["TOWN"],
                "district": r["HIGHWAY_DISTRICT_002"].strip(),
                "condition": {"G": "Good", "F": "Fair", "P": "Poor"}.get(r["BRIDGE_CONDITION"], r["BRIDGE_CONDITION"]),
                "lowest_rating": int(r["LOWEST_RATING"]) if r["LOWEST_RATING"].strip().isdigit() else None,
                "daily_traffic": int(r["ADT_029"]) if r["ADT_029"].strip().isdigit() else None,
                "max_span_ft": round(float(r["MAX_SPAN_LEN_MT_048"]) * 3.28084, 1) if r["MAX_SPAN_LEN_MT_048"].strip() else None,
            }
    return out


def load_work_orders() -> dict:
    by_bridge = {}
    with open(SRC / "SIMULATED_work_orders.csv", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            by_bridge.setdefault(r["BDEPT"], []).append(r)
    return by_bridge


def main():
    bridges = load_bridges()
    work_orders = load_work_orders()
    current = [parse_report(p) for p in sorted(CURRENT.glob("*.pdf"))]
    prior = [parse_report(p) for p in sorted(PRIOR.glob("*.pdf"))]

    prior_by_bridge = {}
    for rep in prior:
        prior_by_bridge.setdefault(rep["bdept"], []).append(rep)

    findings = []
    for rep in current:
        bridge = bridges.get(rep["bdept"], {})
        report_day = date.fromisoformat(rep["date"])
        earlier = [p for p in prior_by_bridge.get(rep["bdept"], []) if p["date"] < rep["date"]]
        for row in rep["rows"]:
            seen_before = [
                {"report": p["file"], "date": p["date"], "qty": r["qty"], "unit": r["unit"],
                 "severity": r["severity"], "urgency": r["urgency"]}
                for p in earlier for r in p["rows"] if same_finding(r["description"], row["description"])
            ]
            work_type = crew_work(row["description"])
            matches = []
            if work_type:
                matches = [
                    {"id": w["WORK_ORDER_ID"], "opened": w["DATE_OPENED"], "closed": w["DATE_CLOSED"] or None,
                     "status": w["STATUS"], "crew": w["CREW"], "work_type": w["WORK_TYPE"]}
                    for w in work_orders.get(rep["bdept"], [])
                    if w["WORK_TYPE"] == work_type and w["DATE_OPENED"] >= rep["date"]
                ]
                matches.sort(key=lambda w: w["opened"])
            # A matching work order was closed between the previous report and this one,
            # yet the finding is back: the work order says done, the bridge says otherwise.
            closed_then_recurred = []
            if work_type and seen_before:
                closed_then_recurred = [
                    {"id": w["WORK_ORDER_ID"], "opened": w["DATE_OPENED"], "closed": w["DATE_CLOSED"] or None,
                     "status": w["STATUS"], "crew": w["CREW"], "work_type": w["WORK_TYPE"]}
                    for w in work_orders.get(rep["bdept"], [])
                    if w["WORK_TYPE"] == work_type and w["STATUS"] == "Closed"
                    and seen_before[-1]["date"] <= w["DATE_OPENED"] < rep["date"]
                ]
            due = report_day + timedelta(days=DUE_DAYS[row["urgency"]])
            findings.append({
                "id": f'{rep["bdept"]}-{rep["bin"]}-{rep["date"].replace("-", "")}-{row["n"]:02d}',
                **row,
                "bridge": {"bdept": rep["bdept"], "bin": rep["bin"], "owner": rep["owner"], **bridge},
                "report": {"file": rep["file"], "kind": rep["kind"], "date": rep["date"], "page": 1,
                           "team_leader": rep["team_leader"], "unit": rep["unit"]},
                "urgency_rule": URGENCY_RULE[row["urgency"]],
                "due_days": DUE_DAYS[row["urgency"]],
                "due": due.isoformat(),
                "first_seen": seen_before[0]["date"] if seen_before else rep["date"],
                "seen_before": seen_before,
                "route": "crew" if work_type else "contract",
                "crew_work_type": work_type,
                "work_orders": matches,
                "closed_then_recurred": closed_then_recurred,
            })

    # A finding can appear in a routine report and again in a later special report: keep the latest,
    # and carry the earlier report into its history so "first seen" stays right.
    latest = {}
    for f in sorted(findings, key=lambda f: f["report"]["date"]):
        key = (f["bridge"]["bdept"], f["description"][:40].lower())
        old = latest.get(key)
        if old:
            earlier_entry = {"report": old["report"]["file"], "date": old["report"]["date"], "qty": old["qty"],
                             "unit": old["unit"], "severity": old["severity"], "urgency": old["urgency"]}
            history = {h["report"]: h for h in [*old["seen_before"], earlier_entry, *f["seen_before"]]}
            f["seen_before"] = sorted(history.values(), key=lambda h: h["date"])
            f["first_seen"] = f["seen_before"][0]["date"]
            wos = {w["id"]: w for w in [*old["work_orders"], *f["work_orders"]]}
            f["work_orders"] = sorted(wos.values(), key=lambda w: w["opened"])
        latest[key] = f
    findings = sorted(latest.values(), key=lambda f: f["id"])

    PDF_OUT.mkdir(parents=True, exist_ok=True)
    for pdf in [*CURRENT.glob("*.pdf"), *PRIOR.glob("*.pdf")]:
        shutil.copy2(pdf, PDF_OUT / pdf.name)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "as_of": AS_OF.isoformat(),
        "due_days": DUE_DAYS,
        "source": "SIMULATED inspection reports and work orders (hackathon data); bridge identity from the real 2025 NBI.",
        "findings": findings,
    }, indent=1))

    past_due = [f for f in findings if f["due"] < AS_OF.isoformat() and not f["work_orders"]]
    print(f"{len(current)} current + {len(prior)} prior reports -> {len(findings)} findings -> {OUT}")
    print("urgency:", dict(Counter(f["urgency"] for f in findings)))
    print("route:", dict(Counter(f["route"] for f in findings)))
    print("deja due:", sum(1 for f in findings if f["seen_before"]))
    print("crew findings with a possible work order:", sum(1 for f in findings if f["work_orders"]))
    print("past due with no work order:", len(past_due), dict(Counter(f["urgency"] for f in past_due)))
    print("closed work order, finding came back:", sum(1 for f in findings if f["closed_then_recurred"]))
    print("bridges missing from DERIVED_bridges:", sorted({f["bridge"]["bdept"] for f in findings if "name" not in f["bridge"]}))


main()
