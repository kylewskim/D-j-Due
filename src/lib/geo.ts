import Papa from 'papaparse'
import type { Feature, FeatureCollection, Point } from 'geojson'

export type Props = Record<string, unknown> & { _id: number }
export type PointFeature = Feature<Point, Props>
export type PointCollection = FeatureCollection<Point, Props>

const LAT_RE = /^(lat|latitude|y)$/i
const LON_RE = /^(lon|lng|long|longitude|x)$/i

export interface LoadOptions {
  latColumn?: string
  lonColumn?: string
}

/** Load points from a GeoJSON or CSV file and return a GeoJSON FeatureCollection. */
export async function loadPoints(url: string, opts: LoadOptions = {}): Promise<PointCollection> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`)
  const text = await res.text()
  return url.toLowerCase().endsWith('.csv') ? fromCsv(text, opts) : fromGeoJson(text)
}

function fromGeoJson(text: string): PointCollection {
  const raw = JSON.parse(text) as FeatureCollection
  const features = raw.features
    .filter((f): f is Feature<Point> => f.geometry?.type === 'Point')
    .map((f, i) => ({ ...f, properties: { ...f.properties, _id: i } }))
  return { type: 'FeatureCollection', features }
}

function fromCsv(text: string, opts: LoadOptions): PointCollection {
  const parsed = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    dynamicTyping: true,
    skipEmptyLines: true,
  })
  const columns = parsed.meta.fields ?? []
  const latCol = opts.latColumn ?? columns.find((c) => LAT_RE.test(c.trim()))
  const lonCol = opts.lonColumn ?? columns.find((c) => LON_RE.test(c.trim()))
  if (!latCol || !lonCol) {
    throw new Error(
      `No latitude/longitude columns found. Set latColumn and lonColumn in src/config.ts. Columns: ${columns.join(', ')}`,
    )
  }

  const features: PointFeature[] = []
  parsed.data.forEach((row, i) => {
    const lat = Number(row[latCol])
    const lon = Number(row[lonCol])
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { ...row, _id: i },
    })
  })
  return { type: 'FeatureCollection', features }
}

/** Bounding box [[west, south], [east, north]] of all points, or null when empty. */
export function bounds(data: PointCollection): [[number, number], [number, number]] | null {
  if (data.features.length === 0) return null
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
  for (const f of data.features) {
    const [lon, lat] = f.geometry.coordinates
    if (lon < w) w = lon
    if (lon > e) e = lon
    if (lat < s) s = lat
    if (lat > n) n = lat
  }
  return [[w, s], [e, n]]
}
