import { ScatterplotLayer } from '@deck.gl/layers'
import {
  AirportMetar,
  FlightCategory,
  WeatherDataset,
  WeatherVisibilityState,
} from '../../../types/weather'
import { ColorRGBA } from '../../../constants/palette'

export const FLIGHT_CATEGORY_COLORS: Record<
  FlightCategory,
  { rgba: ColorRGBA; hex: string; label: string; description: string }
> = {
  VFR: { rgba: [52, 211, 153, 220], hex: '#34d399', label: 'VFR', description: 'Clear / Visual' },
  MVFR: { rgba: [56, 189, 248, 235], hex: '#38bdf8', label: 'MVFR', description: 'Marginal VFR' },
  IFR: { rgba: [244, 63, 94, 245], hex: '#f43f5e', label: 'IFR', description: 'Low Ceiling / Vis' },
  LIFR: { rgba: [232, 121, 249, 250], hex: '#e879f9', label: 'LIFR', description: 'Very Low Vis' },
}

export interface MetarLayersProps {
  weatherData: WeatherDataset | null
  visible: boolean
  visibility: WeatherVisibilityState
  hoveredAirportIata?: string | null
  onClickMetar?: (info: { object?: unknown }) => void
  onHoverMetar?: (info: { object?: unknown }) => void
}

/**
 * Renders crisp color-coded status rings around airports with degraded weather
 * (MVFR, IFR, LIFR) so clear-sky VFR hubs stay uncluttered while poor-weather
 * hubs stand out cleanly without glow clutter.
 */
export function createMetarRingsLayers({
  weatherData,
  visible,
  visibility,
  hoveredAirportIata = null,
  onClickMetar,
  onHoverMetar,
}: MetarLayersProps): ScatterplotLayer<AirportMetar>[] {
  if (!visible || !visibility.metar || !weatherData || weatherData.metars.length === 0) {
    return []
  }

  // Only highlight degraded flight categories (MVFR / IFR / LIFR) on the map
  const degradedMetars = weatherData.metars.filter(m => m.flightCategory !== 'VFR')
  if (degradedMetars.length === 0) return []

  // Mirror transpacific antimeridian wrapping used by airport dots
  const wrappedMetars: AirportMetar[] = []
  for (const m of degradedMetars) {
    wrappedMetars.push(m)
    if (m.longitude > 90) {
      wrappedMetars.push({ ...m, longitude: m.longitude - 360 })
    } else if (m.longitude < -90) {
      wrappedMetars.push({ ...m, longitude: m.longitude + 360 })
    }
  }

  // Single crisp category status ring (alpha=1 fill keeps the ring interior pickable without visible fill)
  const ringLayer = new ScatterplotLayer<AirportMetar>({
    id: 'weather-metar-rings',
    data: wrappedMetars,
    getPosition: d => [d.longitude, d.latitude, 0],
    getRadius: d => {
      const base = d.flightCategory === 'LIFR' ? 22000 : d.flightCategory === 'IFR' ? 19000 : 15000
      return d.iata === hoveredAirportIata ? base * 1.15 : base
    },
    getFillColor: [0, 0, 0, 1],
    getLineColor: d =>
      d.iata === hoveredAirportIata
        ? [255, 255, 255, 255]
        : FLIGHT_CATEGORY_COLORS[d.flightCategory].rgba,
    getLineWidth: d => (d.iata === hoveredAirportIata ? 2.4 : d.flightCategory === 'MVFR' ? 1.5 : 2),
    lineWidthUnits: 'pixels',
    stroked: true,
    filled: true,
    radiusMinPixels: 8,
    radiusMaxPixels: 16,
    pickable: true,
    onClick: onClickMetar,
    onHover: onHoverMetar,
    parameters: {
      depthCompare: 'always' as const,
      depthWriteEnabled: false,
    },
    updateTriggers: {
      getRadius: [hoveredAirportIata],
      getLineColor: [hoveredAirportIata],
      getLineWidth: [hoveredAirportIata],
    },
  })

  return [ringLayer]
}
