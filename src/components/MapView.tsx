import { useEffect, useRef, useState } from 'react'
import {
  Layer,
  Map,
  NavigationControl,
  Popup,
  ScaleControl,
  Source,
  type MapLayerMouseEvent,
  type MapRef,
} from 'react-map-gl/maplibre'
import { setWorkerUrl, type ExpressionSpecification } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'
import { config } from '../config'
import { bounds, type PointCollection, type PointFeature } from '../lib/geo'

interface Props {
  data: PointCollection
  selected: PointFeature | null
  onSelect: (feature: PointFeature | null) => void
}

// maplibre-gl finds its worker relative to its own file, which breaks once Vite
// bundles it. Point it at a worker that Vite bundles for us.
setWorkerUrl(workerUrl)

const POINTS = 'points'

const scoreColor = [
  'interpolate',
  ['linear'],
  ['coalesce', ['to-number', ['get', config.scoreField], 0], 0],
  ...config.colorStops.flat(),
] as unknown as ExpressionSpecification

export function MapView({ data, selected, onSelect }: Props) {
  const mapRef = useRef<MapRef>(null)
  const [loaded, setLoaded] = useState(false)
  const [cursor, setCursor] = useState('')

  // Fit the view to the data once both the map and the data are ready.
  useEffect(() => {
    const box = bounds(data)
    if (!loaded || !box) return
    mapRef.current?.fitBounds(box, { padding: 80, maxZoom: 14, duration: 600 })
  }, [loaded, data])

  // Fly to the selected point (also when it is picked from the sidebar).
  useEffect(() => {
    if (!selected) return
    const [lon, lat] = selected.geometry.coordinates
    const map = mapRef.current
    map?.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 13), duration: 700 })
  }, [selected])

  const handleClick = (e: MapLayerMouseEvent) => {
    const hit = e.features?.[0]
    if (!hit) return onSelect(null)
    const id = hit.properties?._id
    onSelect(data.features.find((f) => f.properties._id === id) ?? null)
  }

  return (
    <Map
      ref={mapRef}
      initialViewState={config.initialView}
      mapStyle={config.mapStyle}
      interactiveLayerIds={[POINTS]}
      cursor={cursor}
      onLoad={() => setLoaded(true)}
      onClick={handleClick}
      onMouseEnter={() => setCursor('pointer')}
      onMouseLeave={() => setCursor('')}
    >
      <NavigationControl position="top-right" />
      <ScaleControl unit="imperial" />

      <Source id="data" type="geojson" data={data}>
        <Layer
          id={POINTS}
          type="circle"
          paint={{
            'circle-color': scoreColor,
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 3, 10, 6, 14, 10],
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 1.5,
            'circle-opacity': 0.9,
          }}
        />
        <Layer
          id="selected"
          type="circle"
          filter={['==', ['get', '_id'], selected?.properties._id ?? -1]}
          paint={{
            'circle-color': 'rgba(0,0,0,0)',
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 7, 10, 11, 14, 16],
            'circle-stroke-color': '#111827',
            'circle-stroke-width': 2.5,
          }}
        />
      </Source>

      {selected && (
        <Popup
          longitude={selected.geometry.coordinates[0]}
          latitude={selected.geometry.coordinates[1]}
          offset={14}
          closeButton={false}
          closeOnClick={false}
          maxWidth="280px"
        >
          <FeatureCard feature={selected} />
        </Popup>
      )}
    </Map>
  )
}

function FeatureCard({ feature }: { feature: PointFeature }) {
  const { _id, ...props } = feature.properties
  const name = String(props[config.nameField] ?? `#${_id}`)
  const rows = Object.entries(props).filter(([key]) => key !== config.nameField)
  return (
    <div className="card">
      <strong>{name}</strong>
      <dl>
        {rows.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{String(value ?? '')}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
