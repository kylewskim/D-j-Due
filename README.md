# Déjà Due

**Stop finding the same crack twice.** Grok Bot Massachusetts Infrastructure hackathon, Bridges track.

Bridge inspection reports are approved and filed, but the deficiencies in them are never handed to anyone,
so the next inspection writes the same deficiency up again two years later. Déjà Due turns every finding in an
approved report into a tracked item with a due date, flags the ones already written up last cycle ("déjà due"),
and shows whether anything is on record that acts on it.

## Run it

```bash
git clone https://github.com/Enlaye/Grokathon.git grokathon   # hackathon data (git-ignored here)
npm install
cp .env.example .env.local                                      # then paste your xAI key
npm run dev                                                     # http://localhost:5173
```

`public/data/punchlist.json` and `public/reports/` are already built. To rebuild them from the reports:

```bash
pip install pypdf
python3 scripts/build_punchlist.py
```

## What is in it

- `scripts/build_punchlist.py` parses the deficiency table in every simulated inspection report (61 current,
  29 prior), matches findings to the previous cycle, gives each a due date from its urgency, and looks for a
  matching work order on the same bridge after the report.
- `src/App.tsx`, `src/components/PunchList.tsx`, `src/components/FindingDetail.tsx`: the punch list screen.
- `src/lib/grok.ts`: xAI Responses API client (JSON schema output, image input, function-calling agent loop,
  web / X search). Calls go through the Vite dev server (`vite.config.ts`), which adds the key server-side.

## Assumptions

- Reports give urgency in words, not days. We use Immediate 7 days, ASAP 30, Prioritize 365, Schedule 730.
- Work orders carry no deficiency ID, so a work order of the matching type on the same bridge after the report
  is shown as a *possible* match only.
- Inspection reports and work orders are SIMULATED hackathon data. Bridge identity and condition come from the
  real 2025 NBI.
