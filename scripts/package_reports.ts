// Prepare Grok's work order packages for every DME report, so the screen opens with them.
// Calls Grok through the running dev server's /api/grok proxy (the key stays in the dev server).
//
//   npm run dev            # in another terminal
//   npx tsx scripts/package_reports.ts [--only <report file>] [--concurrency 6]
//
// Writes public/data/packages.json. Reports whose checks still fail after the correction round are
// kept in the file with their failed checks; the app then falls back to the rules for them.

import { readFileSync, writeFileSync } from 'node:fs'
import { config } from '../src/config'
import { setGrokBase } from '../src/lib/grok'
import { grokPackages, groupReports, isUrgentFinding, type PackageRun, type PackagesFile } from '../src/lib/packaging'
import { isMunicipal, type PunchListData } from '../src/lib/punchlist'
import { type RoutingData } from '../src/lib/routing'

const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : undefined
}
setGrokBase(process.env.DEV_SERVER ?? 'http://localhost:5173')

const punch: PunchListData = JSON.parse(readFileSync('public/data/punchlist.json', 'utf8'))
const routing: RoutingData = JSON.parse(readFileSync('public/data/routing.json', 'utf8'))
const outPath = 'public/data/packages.json'
let existing: PackagesFile | null = null
try {
  existing = JSON.parse(readFileSync(outPath, 'utf8'))
} catch {
  // first run
}

const only = arg('--only')
const reports = groupReports(punch.findings)
  .filter((r) => !isMunicipal(r.bridge.owner) && r.open.length > 0)
  .filter((r) => !only || r.file === only)
  // Urgent ones first, so a partial run still covers what matters.
  .sort((a, b) => Number(b.open.some(isUrgentFinding)) - Number(a.open.some(isUrgentFinding)))

const runs: Record<string, PackageRun> = { ...(existing?.runs ?? {}) }
const concurrency = Number(arg('--concurrency') ?? 6)
let next = 0
let done = 0

async function worker() {
  while (next < reports.length) {
    const r = reports[next++]
    try {
      const run = await grokPackages(routing, r, { model: config.routingModel })
      runs[r.file] = run
      const failed = run.checks.filter((c) => !c.ok)
      console.log(
        `${++done}/${reports.length} ${r.file}: ${r.open.length} → ${run.plans.length} work orders in ${run.seconds}s` +
          `${run.corrected.length ? ' (corrected)' : ''}${failed.length ? `  FAILED: ${failed.map((c) => c.text).join(' | ')}` : ''}`,
      )
    } catch (e) {
      console.log(`${++done}/${reports.length} ${r.file}: ERROR ${(e as Error).message.slice(0, 200)}`)
    }
    const file: PackagesFile = { as_of: routing.as_of, model: config.routingModel, runs }
    writeFileSync(outPath, JSON.stringify(file, null, 1))
  }
}

await Promise.all(Array.from({ length: concurrency }, worker))
console.log(`Wrote ${outPath}: ${Object.keys(runs).length} reports`)
