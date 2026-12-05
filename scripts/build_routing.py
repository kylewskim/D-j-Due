"""Build public/data/routing.json: the facts the Grok routing agent is allowed to use.

Run from the project root:
    python3 scripts/build_routing.py

The agent never makes these up. It reads them through tool calls (src/lib/routing.ts):
- crews: capacity, skills, winter restriction and booking from the crew calendar, plus open work order backlog
- typical_hours: median estimated hours per crew work type, from past work orders
- bid_items: unit prices from real MassDOT bid tabulations (DERIVED_unit_costs.csv)
- work_history: recent work orders on each bridge that has findings
- maintainer: who maintains each bridge (NBI item 21)
- rules: handbook and calendar text the agent must cite
"""
import csv
import json
import re
import statistics
from collections import defaultdict
from pathlib import Path

SRC = Path("grokathon/data/bridges")
OUT = Path("public/data/routing.json")
AS_OF = "2026-12-05"

# The crew calendar says "No deck concrete or joint work Dec 1 - Mar 31". These work types fall under it.
WINTER_RESTRICTED = ["Patch potholes on bridge deck", "Reseal deck joint", "Seal deck cracks"]

MAINTAINER = {  # NBI item 21 / 22 codes
    "01": "State Highway Agency (MassDOT)",
    "02": "County Highway Agency",
    "03": "Town or Township Highway Agency",
    "04": "City or Municipal Highway Agency",
    "21": "Other State Agencies",
    "31": "State Toll Authority",
}

BID_KEYWORDS = re.compile(
    r"bearing|jacking|shoring|structural steel|steel repair|riprap|patching|rapid (setting|hardening)|"
    r"deck excavation|sealing joints|guardrail, tl|transition to bridge rail|paint|safety signing|"
    r"traffic sign removed and reset|sign sup \(not guide\)",
    re.I,
)

RULES = [
    {
        "id": "urgency-codes",
        "source": "MassDOT inspection report form, deficiency key (handbook 4.6.4)",
        "text": "P = Prioritize: shall be prioritized by District Maintenance Engineer or the Responsible Party (if "
        "not a State owned bridge) and repairs made when funds and/or manpower is available. A = ASAP: action/"
        "repair should be initiated by District Maintenance Engineer or the Responsible Party (if not a State "
        "owned bridge) upon receipt of the Inspection Report. I = Immediate corrective action; only for C-S and "
        "C-H deficiencies. (The 2015 handbook names the District Bridge Engineer; the report forms in use name "
        "the District Maintenance Engineer.)",
    },
    {
        "id": "severity-codes",
        "source": "MassDOT Bridge Inspection Handbook 4.6.4",
        "text": "M = Minor: generally do not impact structural integrity and could easily be repaired. S = Severe/"
        "Major: more extensive, need more planning and effort to repair (exposed corroding rebar, considerable "
        "scour or undermining, measurable section loss of structural steel). C-S = Critical-Structural: failure or "
        "imminent failure affecting structural integrity, needs Immediate corrective action. C-H = Critical-Hazard: "
        "extreme hazard to the public without impairing structural integrity, needs immediate corrective action.",
    },
    {
        "id": "corrective-action",
        "source": "MassDOT Bridge Inspection Handbook 4.7",
        "text": "All reports shall be given to the DBIE who after review of the report shall forward it to the "
        "district for corrective action (the handbook names the District Bridge Engineer; the report forms in use "
        "name the District Maintenance Engineer). For critical deficiencies the site shall not be left "
        "unattended until the custodial owners are responding with safety precautions.",
    },
    {
        "id": "municipal-bridges",
        "source": "MassDOT Bridge Inspection Handbook 4.7.2, 4.6.4",
        "text": "For bridges that are not State bridges, the Responsible Party (the municipality) prioritizes and "
        "initiates repairs. For critical deficiencies on municipally owned bridges the DBIE immediately notifies "
        "the Municipal Officials in Charge and sends a cover letter signed by the District Highway Director.",
    },
    {
        "id": "crew-limits",
        "source": "Crew calendar (SIMULATED_crews_calendar.csv)",
        "text": "District bridge crews CAN DO: joints, deck patching, drains, railing, bearings cleaning, signs. "
        "CANNOT DO: structural steel repair, bearing replacement, scour countermeasures (contract required). "
        "On-call contractors (D1-CONTRACTOR, D6-CONTRACTOR) do structural repairs, emergency shoring and scour "
        "countermeasures.",
    },
    {
        "id": "winter",
        "source": "Crew calendar (SIMULATED_crews_calendar.csv)",
        "text": "District bridge crews: no deck concrete or joint work Dec 1 - Mar 31 (applies to: "
        + ", ".join(WINTER_RESTRICTED)
        + "). On-call contractors: concrete placement only with cold-weather protection. A temporary asphalt "
        "patch (bid item 472, TEMPORARY ASPHALT PATCHING) is a possible winter stopgap for deck holes.",
    },
    {
        "id": "district-coverage",
        "source": "Work order history (SIMULATED_work_orders.csv)",
        "text": "Highway District 4 bridges in this dataset are served by District 6 crews (D6-BRG1/2/3, "
        "D6-CONTRACTOR). Crew D1-BRG3 appears in work orders but is not in the crew calendar, so its capacity "
        "is unknown.",
    },
]


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def main():
    bridges = {r["STRUCTURE_NUMBER_008"][:6]: r for r in csv.DictReader(open(SRC / "DERIVED_bridges.csv", encoding="utf-8-sig"))}
    work_orders = list(csv.DictReader(open(SRC / "SIMULATED_work_orders.csv", encoding="utf-8-sig")))
    findings = json.load(open("public/data/punchlist.json"))["findings"]
    finding_bridges = {f["bridge"]["bdept"] for f in findings}

    backlog = defaultdict(lambda: {"open": 0, "scheduled": 0, "deferred_winter": 0, "est_hours": 0.0})
    for w in work_orders:
        if w["STATUS"] == "Closed":
            continue
        b = backlog[w["CREW"]]
        b[{"Open": "open", "Scheduled": "scheduled", "Deferred - winter": "deferred_winter"}[w["STATUS"]]] += 1
        b["est_hours"] += num(w["EST_HOURS"]) or 0

    crews = []
    for r in csv.DictReader(open(SRC / "SIMULATED_crews_calendar.csv", encoding="utf-8-sig")):
        code = "06" if r["DISTRICT"].startswith("District 6") else "01"
        crews.append({
            "crew": r["CREW"],
            "kind": "on_call_contractor" if "CONTRACTOR" in r["CREW"] else "district_crew",
            "serves_districts": ["06", "04"] if code == "06" else ["01"],
            "district": r["DISTRICT"],
            "crew_size": int(r["CREW_SIZE"]),
            "hours_per_week": int(r["HOURS_PER_WEEK_AVAILABLE"]),
            "can_do": r["CAN_DO"],
            "cannot_do": r["CANNOT_DO"] or None,
            "winter_restriction": r["WINTER_RESTRICTION"],
            "booked_through": r["BOOKED_THROUGH"],
            "open_work_orders": {**backlog[r["CREW"]], "est_hours": round(backlog[r["CREW"]]["est_hours"])},
        })

    hours = defaultdict(list)
    for w in work_orders:
        if num(w["EST_HOURS"]):
            hours[w["WORK_TYPE"]].append(num(w["EST_HOURS"]))
    typical_hours = {k: {"median_est_hours": statistics.median(v), "work_orders": len(v)} for k, v in sorted(hours.items())}

    bid_items, seen = [], set()
    for u in csv.DictReader(open(SRC / "DERIVED_unit_costs.csv", encoding="utf-8-sig")):
        key = (u["project_id"], u["item_no"])
        if BID_KEYWORDS.search(u["item_description"]) and key not in seen:
            seen.add(key)
            bid_items.append({
                "item": u["item_description"].strip(),
                "unit": u["unit"],
                "low_bid_unit_usd": num(u["low_bid_unit"]),
                "office_estimate_unit_usd": num(u["office_estimate_unit"]),
                "avg_other_bids_unit_usd": num(u["avg_other_bids_unit"]),
                "project": f'{u["project_id"]} {u["project_description"].strip()}',
                "bid_open_date": u["bid_open_date"],
                "item_no": u["item_no"],
                "source_pdf": u["source_pdf"],
            })

    history = defaultdict(list)
    for w in sorted(work_orders, key=lambda w: w["DATE_OPENED"]):
        if w["BDEPT"] in finding_bridges and w["DATE_OPENED"] >= "2024-01-01":
            history[w["BDEPT"]].append({
                "id": w["WORK_ORDER_ID"], "opened": w["DATE_OPENED"], "type": w["WORK_TYPE"], "category": w["CATEGORY"],
                "crew": w["CREW"], "status": w["STATUS"], "closed": w["DATE_CLOSED"] or None,
            })

    maintainer = {}
    for bd in finding_bridges:
        r = bridges[bd.replace("-", "")]
        maintainer[bd] = {
            "maintainer": MAINTAINER.get(r["MAINTENANCE_021"], r["MAINTENANCE_021"]),
            "owner": MAINTAINER.get(r["OWNER_022"], r["OWNER_022"]),
            "highway_district": r["HIGHWAY_DISTRICT_002"].strip(),
            "scour_critical_item_113": r["SCOUR_CRITICAL_113"],
            "open_closed_posted_item_41": r["OPEN_CLOSED_POSTED_041"],
        }

    OUT.write_text(json.dumps({
        "as_of": AS_OF,
        "winter_window": {"start": "12-01", "end": "03-31", "restricted_work_types": WINTER_RESTRICTED},
        "crews": crews,
        "typical_hours": typical_hours,
        "bid_items": bid_items,
        "work_history": history,
        "bridges": maintainer,
        "rules": RULES,
    }, indent=1))
    print(f"{len(crews)} crews, {len(typical_hours)} work types, {len(bid_items)} bid items, "
          f"{sum(map(len, history.values()))} recent work orders on {len(history)} bridges -> {OUT}")


main()
