// Everything you are likely to change at the hackathon lives here.

export const config = {
  // Free vector basemap, no API key needed. Other styles: liberty, bright, dark, fiord.
  mapStyle: 'https://tiles.openfreemap.org/styles/positron',

  // Massachusetts, centered roughly on Boston.
  initialView: { longitude: -71.0589, latitude: 42.3601, zoom: 10.5 },

  // File under public/. Accepts .geojson / .json (FeatureCollection of points) or .csv.
  dataUrl: '/data/bridges.geojson',

  // CSV only: set these if the latitude / longitude columns are not auto-detected.
  latColumn: undefined as string | undefined,
  lonColumn: undefined as string | undefined,

  // Property shown as the title of each point.
  nameField: 'name',

  // Numeric property that drives the color and the sidebar ranking.
  scoreField: 'score',

  // Color stops for scoreField: [value, color]. Low = good, high = urgent.
  colorStops: [
    [0, '#2e9e5b'],
    [40, '#f2c037'],
    [80, '#d64545'],
  ] as [number, string][],

  // Grok model ids. Run listModels() from src/lib/grok.ts to see what your key can use.
  // grokModel: the most capable model (reasoning, image input, tools, long context). Use it for
  // reading scanned reports, comparing reports, the routing agent and X / web search.
  grokModel: 'grok-4.7',
  // grokFastModel: faster model with strong tool calling. Use it for bulk extraction and drafts.
  grokFastModel: 'grok-4.3',
  // Model for the routing agent (many tool calls, then one JSON answer). In our tests grok-4.3 answered
  // in 8-15 s; grok-4.7 took over 80 s, too slow for an engineer waiting on a screen.
  routingModel: 'grok-4.3',
}
