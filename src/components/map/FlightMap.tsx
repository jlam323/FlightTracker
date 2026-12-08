import React, { useMemo, useState, useCallback } from 'react'
import DeckGL from '@deck.gl/react'
import { WebMercatorViewport } from '@deck.gl/core'
import Map, { Source, Layer } from 'react-map-gl/maplibre'
import * as maplibregl from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'

// Point MapLibre GL v6 to the Vite-bundled worker so production/subdirectory deploys never 404
maplibregl.setWorkerUrl(maplibreWorkerUrl)
import { Flight, FlightArc, Airport, MapTheme } from '../../types/flight'
import {
  AirportMetar,
  DEFAULT_WEATHER_VISIBILITY,
  WeatherDataset,
  WeatherVisibilityState,
} from '../../types/weather'
import { ALL_AIRPORTS, getAirport } from '../../data/airports'
import { CARTO_DARK_RASTER_STYLE, CARTO_LIGHT_RASTER_STYLE, CARTO_API_KEY } from './mapConstants'
import {
  createCountryBordersLayer,
  createRouteArcsLayer,
  createAirportDotsLayer,
  createAirportLabelsLayer,
  createHighlightRingsLayer,
  createAirplaneIconsLayer,
  createFlightLabelsLayer,
  createFlightOdLabelsLayer,
  createMetarRingsLayers,
  FLIGHT_CATEGORY_COLORS,
  getFlightPosition,
  createFlightSearchMatcher,
  shouldRenderFlight,
  getFlightOdText,
} from './layers'
import { WindParticleOverlay } from './WindParticleOverlay'

// Wave 1 (Immediate, CONUS + Southern Ontario/BC border): IEM NOAA NEXRAD Doppler mosaic
const NEXRAD_RADAR_TILES = [
  'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png',
]
// Trimmed at -67.5°W (eastern Maine) and 48.9°N (49th parallel tile boundary) so NEXRAD
// never double-renders over Atlantic Canada or Western/Central Canada at z>=5.
const NEXRAD_BOUNDS: [number, number, number, number] = [-130, 20, -67.5, 48.9]

// Wave 1 (Immediate, Canada): Environment Canada MSC GeoMet 1km radar composite
// Routed through our /api/weather/geomet proxy to supply CORS headers for MapLibre WebGL fetches.
// Split cleanly along the exact z>=5 Web Mercator tile boundary (48.92°N):
// - North source (minzoom 0): covers all of Canada at tile z<=4 (single tile spans 41°–55.8°N)
//   and Western/Central/Northern Canada (>=49°N) at tile z>=5.
// - East source (layer minzoom 3.5 / source minzoom 5): covers Eastern Ontario, Quebec,
//   the Maritimes, and Newfoundland (43.2°–48.9°N, east of -78.7°W) at tile z>=5 without
//   double-fetching GeoMet tiles or overlapping Western/Midwest US NEXRAD.
const CANADA_GEOMET_NORTH_BOUNDS: [number, number, number, number] = [-142, 49, -50, 72]
const CANADA_GEOMET_EAST_BOUNDS: [number, number, number, number] = [-78.7, 43.2, -50, 48.9]

function getCanadaGeometRadarTiles(): string[] {
  const baseUrl =
    typeof window !== 'undefined'
      ? new URL(`${import.meta.env.BASE_URL}api/weather/geomet`, window.location.href).href
      : `${import.meta.env.BASE_URL}api/weather/geomet`
  return [
    `${baseUrl}?service=WMS&version=1.3.0&request=GetMap&layers=RADAR_1KM_RRAI&styles=Radar-Rain_8colors&format=image/png&transparent=true&width=256&height=256&crs=EPSG:3857&bbox={bbox-epsg-3857}`,
  ]
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

interface FlightMapProps {
  flights: Flight[]
  arcs: FlightArc[]
  selectedFlightId?: string
  selectedAirportCode?: string
  pinnedFlightIds: string[]
  onSelectFlight: (flight: Flight) => void
  onSelectAirport?: (airport: Airport) => void
  viewState: {
    longitude: number
    latitude: number
    zoom: number
    pitch: number
    bearing: number
    minZoom?: number
    maxZoom?: number
  }
  onViewStateChange: (viewState: any) => void
  showAirportCodes?: boolean
  searchQuery?: string
  mapTheme?: MapTheme
  showWeather?: boolean
  weatherData?: WeatherDataset | null
  weatherVisibility?: WeatherVisibilityState
}

export const FlightMap: React.FC<FlightMapProps> = ({
  flights,
  arcs,
  selectedFlightId,
  selectedAirportCode,
  pinnedFlightIds,
  onSelectFlight,
  onSelectAirport,
  viewState,
  onViewStateChange,
  showAirportCodes = true,
  searchQuery,
  mapTheme = 'dark',
  showWeather = false,
  weatherData = null,
  weatherVisibility = DEFAULT_WEATHER_VISIBILITY,
}) => {
  const pinnedSet = useMemo(() => new Set(pinnedFlightIds), [pinnedFlightIds])
  const [hoveredFlightId, setHoveredFlightId] = useState<string | null>(null)
  const [hoveredAirportIata, setHoveredAirportIata] = useState<string | null>(null)

  // Calculate count of aircraft currently visible in active viewport
  const visibleFlightCount = useMemo(() => {
    try {
      const width = typeof window !== 'undefined' ? window.innerWidth : 1200
      const height = typeof window !== 'undefined' ? window.innerHeight : 800
      const vp = new WebMercatorViewport({
        width,
        height,
        longitude: viewState.longitude,
        latitude: viewState.latitude,
        zoom: viewState.zoom,
        pitch: 0,
        bearing: viewState.bearing || 0,
      })
      const isSearchMatch = createFlightSearchMatcher(searchQuery)

      let count = 0
      for (const f of flights) {
        if (!shouldRenderFlight(f, selectedFlightId, pinnedSet, isSearchMatch)) continue

        const [lon, lat] = getFlightPosition(f)

        let isVisible = false
        for (const offset of [0, -360, 360]) {
          try {
            const [px, py] = vp.project([lon + offset, lat])
            if (px >= 0 && px <= width && py >= 0 && py <= height) {
              isVisible = true
              break
            }
          } catch {}
        }

        if (isVisible) {
          count++
        }
      }
      return count
    } catch {
      return flights.length
    }
  }, [flights, selectedFlightId, pinnedSet, searchQuery, viewState.longitude, viewState.latitude, viewState.zoom, viewState.bearing])

  // Dynamically scale max aircraft allowed for displaying flight IDs with zoom level
  const maxPlanesForLabels = useMemo(() => {
    // Clamped between min zoom 1.5 (global) and high zoom 9.0
    const clampedZoom = Math.max(1.5, Math.min(9.0, viewState.zoom))
    const t = (clampedZoom - 1.5) / 7.5
    // Global starts at 35 planes, scaling up to 800 planes at high zoom
    return Math.round(35 + Math.pow(t, 1.4) * 765)
  }, [viewState.zoom])

  const isLowAirplaneDensity = visibleFlightCount > 0 && visibleFlightCount <= maxPlanesForLabels
  const shouldShowFlightLabels = isLowAirplaneDensity

  // Resolve currently selected flight & origin/dest/hub airports
  const selectedFlight = useMemo(() => {
    if (!selectedFlightId) return null
    return flights.find(f => f.id === selectedFlightId) || null
  }, [flights, selectedFlightId])

  const selectedAirportIatas = useMemo(() => {
    const set = new Set<string>()
    if (selectedAirportCode) set.add(selectedAirportCode.toUpperCase())
    if (selectedFlight?.originIata) set.add(selectedFlight.originIata.toUpperCase())
    if (selectedFlight?.destIata) set.add(selectedFlight.destIata.toUpperCase())
    return set
  }, [selectedFlight, selectedAirportCode])

  // Sort arcs so selected flight's arc is rendered on top
  const sortedArcs = useMemo(() => {
    if (!selectedFlightId) return arcs
    return [...arcs].sort((a, b) => {
      if (a.flightId === selectedFlightId) return 1
      if (b.flightId === selectedFlightId) return -1
      return 0
    })
  }, [arcs, selectedFlightId])

  // Sort flights so selected / pinned flights render on top of other icons
  const sortedFlights = useMemo(() => {
    if (!selectedFlightId && pinnedFlightIds.length === 0) return flights
    return [...flights].sort((a, b) => {
      const aPriority = a.id === selectedFlightId ? 2 : pinnedSet.has(a.id) ? 1 : 0
      const bPriority = b.id === selectedFlightId ? 2 : pinnedSet.has(b.id) ? 1 : 0
      return aPriority - bPriority
    })
  }, [flights, selectedFlightId, pinnedFlightIds, pinnedSet])

  // Extend flights and airports so transpacific flights render continuously
  // across the antimeridian without abrupt vanishing
  const renderedFlights = useMemo(() => {
    const list: Flight[] = []
    for (const f of sortedFlights) {
      list.push(f)
      if (f.longitude > 90) {
        list.push({ ...f, longitude: f.longitude - 360 })
      } else if (f.longitude < -90) {
        list.push({ ...f, longitude: f.longitude + 360 })
      }
    }
    return list
  }, [sortedFlights])

  const renderedAirports = useMemo(() => {
    const list: Airport[] = []
    for (const a of ALL_AIRPORTS) {
      list.push(a)
      if (a.longitude > 90) {
        list.push({ ...a, longitude: a.longitude - 360 })
      } else if (a.longitude < -90) {
        list.push({ ...a, longitude: a.longitude + 360 })
      }
    }
    return list
  }, [])

  // Shared interaction handlers
  const handleFlightClick = useCallback(
    (info: { object?: unknown }) => {
      if (info.object && onSelectFlight) {
        onSelectFlight(info.object as Flight)
      }
    },
    [onSelectFlight]
  )

  const handleFlightHover = useCallback((info: { object?: unknown }) => {
    const flight = info.object as Flight | undefined
    setHoveredFlightId(flight?.id || null)
  }, [])

  const handleAirportClick = useCallback(
    (info: { object?: unknown }) => {
      if (info.object && onSelectAirport) {
        onSelectAirport(info.object as Airport)
      }
    },
    [onSelectAirport]
  )

  const handleAirportHover = useCallback((info: { object?: unknown }) => {
    const airport = info.object as Airport | undefined
    setHoveredAirportIata(airport?.iata || null)
  }, [])

  const handleMetarClick = useCallback(
    (info: { object?: unknown }) => {
      const metar = info.object as AirportMetar | undefined
      if (!metar?.iata || !onSelectAirport) return
      const airport = getAirport(metar.iata)
      if (airport) {
        onSelectAirport(airport)
      }
    },
    [onSelectAirport]
  )

  const handleMetarHover = useCallback((info: { object?: unknown }) => {
    const metar = info.object as AirportMetar | undefined
    setHoveredAirportIata(metar?.iata || null)
  }, [])

  // Memoize METAR weather halos independently from flight hover/zoom state
  const metarRingsLayers = useMemo(() => {
    return createMetarRingsLayers({
      weatherData,
      visible: showWeather,
      visibility: weatherVisibility,
      hoveredAirportIata,
      onClickMetar: handleMetarClick,
      onHoverMetar: handleMetarHover,
    })
  }, [weatherData, showWeather, weatherVisibility, hoveredAirportIata, handleMetarClick, handleMetarHover])

  // Stack all map layers
  const layers = useMemo(() => {
    const bordersLayer = createCountryBordersLayer()

    const arcLayers = createRouteArcsLayer({
      arcs: sortedArcs,
      selectedFlightId,
    })

    const airportDotsLayer = createAirportDotsLayer({
      airports: renderedAirports,
      selectedAirportCode,
      selectedAirportIatas,
      hoveredAirportIata,
      selectedFlight,
      zoom: viewState.zoom,
      onClickAirport: handleAirportClick,
      onHoverAirport: handleAirportHover,
    })

    const airportLabelsLayer = createAirportLabelsLayer({
      airports: renderedAirports,
      showAirportCodes,
      zoom: viewState.zoom,
      selectedAirportCode,
      selectedAirportIatas,
      hoveredAirportIata,
      selectedFlight,
      onClickAirport: handleAirportClick,
      onHoverAirport: handleAirportHover,
    })

    const highlightRingLayer = createHighlightRingsLayer({
      flights: renderedFlights,
      selectedFlightId,
      pinnedSet,
      searchQuery,
    })

    const airplaneIconLayer = createAirplaneIconsLayer({
      flights: renderedFlights,
      selectedFlightId,
      hoveredFlightId,
      pinnedSet,
      bearing: viewState.bearing,
      searchQuery,
      onClickFlight: handleFlightClick,
      onHoverFlight: handleFlightHover,
    })

    const textLayer = createFlightLabelsLayer({
      flights: renderedFlights,
      shouldShowFlightLabels,
      selectedFlightId,
      hoveredFlightId,
      pinnedSet,
      searchQuery,
      onClickFlight: handleFlightClick,
      onHoverFlight: handleFlightHover,
    })

    const flightOdLayer = createFlightOdLabelsLayer({
      flights: renderedFlights,
      selectedFlightId,
      hoveredFlightId,
      onClickFlight: handleFlightClick,
      onHoverFlight: handleFlightHover,
    })

    return [
      bordersLayer,
      ...arcLayers,
      ...metarRingsLayers,
      airportDotsLayer,
      ...(highlightRingLayer ? [highlightRingLayer] : []),
      airplaneIconLayer,
      ...(textLayer ? [textLayer] : []),
      ...(airportLabelsLayer ? [airportLabelsLayer] : []),
      ...(flightOdLayer ? [flightOdLayer] : []),
    ]
  }, [
    metarRingsLayers,
    sortedArcs,
    selectedFlightId,
    renderedAirports,
    selectedAirportCode,
    selectedAirportIatas,
    hoveredAirportIata,
    selectedFlight,
    showAirportCodes,
    viewState.zoom,
    viewState.bearing,
    pinnedSet,
    renderedFlights,
    hoveredFlightId,
    shouldShowFlightLabels,
    searchQuery,
    handleAirportClick,
    handleAirportHover,
    handleFlightClick,
    handleFlightHover,
  ])

  // Stable tile array for Canada GeoMet radar (resolved against current deployment base path)
  const canadaGeometRadarTiles = useMemo(() => getCanadaGeometRadarTiles(), [])

  // Stable tile array for Wave 2 global radar (RainViewer) so MapLibre doesn't reset tiles on render
  const globalRadarTiles = useMemo(
    () => (weatherData?.globalRadarTileUrl ? [weatherData.globalRadarTileUrl] : null),
    [weatherData?.globalRadarTileUrl]
  )

  // Only load Rest-of-World RainViewer tiles when camera zooms out globally or pans beyond US/Canada
  const shouldShowGlobalRadar = Boolean(
    showWeather &&
      weatherVisibility.radar &&
      globalRadarTiles &&
      (viewState.zoom < 3.4 ||
        viewState.longitude < -134 ||
        viewState.longitude > -54 ||
        viewState.latitude < 22 ||
        viewState.latitude > 62)
  )

  const radarOpacity = mapTheme === 'light' ? 0.52 : 0.62

  // Attach CARTO API key to any Carto map request that needs authentication
  const transformRequest = useMemo(() => {
    return (url: string) => {
      if (CARTO_API_KEY && url.includes('cartocdn.com') && !url.includes('key=')) {
        const delimiter = url.includes('?') ? '&' : '?'
        return {
          url: `${url}${delimiter}key=${CARTO_API_KEY}`,
        }
      }
      return { url }
    }
  }, [])

  return (
    <div className={`relative w-full h-full ${mapTheme === 'light' ? 'bg-[#f1f5f9]' : 'bg-slate-950'}`}>
      <DeckGL
        viewState={viewState}
        onViewStateChange={e => onViewStateChange(e.viewState)}
        controller={{ doubleClickZoom: false, dragRotate: false }}
        layers={layers}
        pickingRadius={10}
        getCursor={({ isDragging }) => {
          if (isDragging) return 'grabbing'
          if (hoveredFlightId || hoveredAirportIata) return 'pointer'
          return 'default'
        }}
        getTooltip={({ object }: any) => {
          if (!object) return null

          // Hovering an Airport dot, Airport label, or Weather METAR halo
          const isAirportObj = 'iata' in object && 'city' in object
          const isMetarObj = 'iata' in object && 'flightCategory' in object

          if (isAirportObj || isMetarObj) {
            const a = isAirportObj
              ? (object as Airport)
              : getAirport((object as AirportMetar).iata)

            const fallbackMetar = isMetarObj ? (object as AirportMetar) : undefined
            const iataCode = a?.iata || fallbackMetar?.iata || ''
            const airportName = a?.name || fallbackMetar?.airportName || iataCode
            const locationLine = a
              ? `${escapeHtml(a.city)}, ${escapeHtml(a.country)} (${escapeHtml(a.icao)})`
              : fallbackMetar?.icao
                ? `(${escapeHtml(fallbackMetar.icao)})`
                : ''

            const metar =
              fallbackMetar ||
              (showWeather && weatherVisibility.metar
                ? weatherData?.metarByIata[iataCode.toUpperCase()]
                : undefined)

            const isDegradedMetar = Boolean(metar && metar.flightCategory !== 'VFR')
            const borderAccent = isDegradedMetar && metar
              ? `${FLIGHT_CATEGORY_COLORS[metar.flightCategory].hex}99`
              : 'rgba(56, 189, 248, 0.5)'

            let metarBlock = ''
            if (metar) {
              const catInfo = FLIGHT_CATEGORY_COLORS[metar.flightCategory]
              const windPart =
                metar.windSpeedKt !== undefined
                  ? `${metar.windDir ?? 'VRB'}° ${metar.windSpeedKt}${metar.windGustKt ? `G${metar.windGustKt}` : ''}kt`
                  : null
              const tempPart = metar.tempC !== undefined ? `${Math.round(metar.tempC)}°C` : null
              const visPart = metar.visibilitySm ? `Vis ${escapeHtml(metar.visibilitySm)}sm` : null
              const wxPart = metar.wxString ? escapeHtml(metar.wxString) : null
              const details = [tempPart, windPart, visPart, wxPart].filter(Boolean).join(' • ')

              metarBlock = `
                <div style="margin-top: 5px; padding-top: 5px; border-top: 1px solid rgba(148, 163, 184, 0.2);">
                  <div style="display: flex; align-items: center; gap: 6px;">
                    <span style="font-weight: 700; font-size: 10px; color: ${catInfo.hex}; padding: 1px 5px; border-radius: 3px; border: 1px solid ${catInfo.hex}77; background: ${catInfo.hex}22;">${catInfo.label}</span>
                    <span style="color: ${catInfo.hex}; font-size: 10px; font-weight: 600;">${catInfo.description}</span>
                  </div>
                  ${details ? `<div style="color: #cbd5e1; font-size: 10px; margin-top: 3px;">${details}</div>` : ''}
                </div>
              `
            }

            return {
              html: `
                <div style="font-family: ui-monospace, monospace; font-size: 11px; padding: 6px 9px; background: rgba(15, 23, 42, 0.96); border: 1px solid ${borderAccent}; border-radius: 6px; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.65);">
                  <div style="font-weight: bold; color: #38bdf8; font-size: 12px;">✈ ${escapeHtml(iataCode)} - ${escapeHtml(airportName)}</div>
                  ${locationLine ? `<div style="color: #94a3b8; font-size: 10px;">${locationLine}</div>` : ''}
                  ${metarBlock}
                </div>
              `,
              style: {
                backgroundColor: 'transparent',
                padding: '0',
                marginLeft: '12px',
                marginTop: '12px',
              },
            }
          }

          // Hovering a Flight: 2-line clean card showing Flight ID and Origin -> Destination
          if (object.flightNumber) {
            const f = object as Flight
            const odText = getFlightOdText(f) || '--- → ---'
            return {
              html: `
                <div style="font-family: ui-monospace, monospace; font-size: 11px; line-height: 1.4; padding: 5px 8px; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(250, 204, 21, 0.6); border-radius: 6px; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.6);">
                  <div style="font-weight: 700; color: #facc15; font-size: 12px; letter-spacing: 0.02em;">${escapeHtml(f.flightNumber)}</div>
                  <div style="color: #e2e8f0; font-weight: 500;">${escapeHtml(odText)}</div>
                </div>
              `,
              style: {
                backgroundColor: 'transparent',
                padding: '0',
                marginLeft: '12px',
                marginTop: '12px',
              },
            }
          }

          return null
        }}
      >
        <Map
          mapLib={maplibregl}
          mapStyle={mapTheme === 'light' ? CARTO_LIGHT_RASTER_STYLE : CARTO_DARK_RASTER_STYLE}
          transformRequest={transformRequest}
          attributionControl={false}
          maxPitch={0}
          minZoom={1.5}
          maxZoom={12}
        >
          {/* Wave 2 (Rest of World): RainViewer global composite underneath US/Canada Doppler */}
          {shouldShowGlobalRadar && globalRadarTiles && (
            <Source
              id="rainviewer-global-radar"
              type="raster"
              tiles={globalRadarTiles}
              tileSize={256}
              minzoom={0}
              maxzoom={7}
            >
              <Layer
                id="rainviewer-global-radar-layer"
                type="raster"
                paint={{
                  'raster-opacity': mapTheme === 'light' ? 0.42 : 0.48,
                  'raster-fade-duration': 250,
                  'raster-resampling': 'linear',
                }}
              />
            </Source>
          )}
          {/* Wave 1 (Immediate, US + Southern Canada): IEM NEXRAD Doppler */}
          {showWeather && weatherVisibility.radar && (
            <Source
              id="iem-nexrad-radar"
              type="raster"
              tiles={NEXRAD_RADAR_TILES}
              bounds={NEXRAD_BOUNDS}
              tileSize={256}
              minzoom={0}
              maxzoom={12}
            >
              <Layer
                id="iem-nexrad-radar-layer"
                type="raster"
                paint={{
                  'raster-opacity': radarOpacity,
                  'raster-fade-duration': 250,
                  'raster-resampling': 'linear',
                }}
              />
            </Source>
          )}
          {/* Wave 1 (Immediate, Canada North + full Canada at tile z<=4): Environment Canada GeoMet */}
          {showWeather && weatherVisibility.radar && (
            <Source
              id="canada-geomet-radar"
              type="raster"
              tiles={canadaGeometRadarTiles}
              bounds={CANADA_GEOMET_NORTH_BOUNDS}
              tileSize={256}
              minzoom={0}
              maxzoom={12}
            >
              <Layer
                id="canada-geomet-radar-layer"
                type="raster"
                paint={{
                  'raster-opacity': radarOpacity,
                  'raster-fade-duration': 250,
                  'raster-resampling': 'linear',
                }}
              />
            </Source>
          )}
          {/* Wave 1 (Immediate, Eastern Ontario / Quebec / Atlantic Canada at tile z>=5): Environment Canada GeoMet */}
          {showWeather && weatherVisibility.radar && (
            <Source
              id="canada-east-geomet-radar"
              type="raster"
              tiles={canadaGeometRadarTiles}
              bounds={CANADA_GEOMET_EAST_BOUNDS}
              tileSize={256}
              minzoom={5}
              maxzoom={12}
            >
              <Layer
                id="canada-east-geomet-radar-layer"
                type="raster"
                minzoom={3.5}
                paint={{
                  'raster-opacity': radarOpacity,
                  'raster-fade-duration': 250,
                  'raster-resampling': 'linear',
                }}
              />
            </Source>
          )}
        </Map>
        {showWeather && weatherVisibility.wind && weatherData?.windGrid && (
          <WindParticleOverlay
            windGrid={weatherData.windGrid}
            viewState={viewState}
            mapTheme={mapTheme}
          />
        )}
      </DeckGL>
    </div>
  )
}
export default FlightMap

