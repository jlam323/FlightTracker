export type WeatherLayerType = 'radar' | 'wind' | 'metar'

export type FlightCategory = 'VFR' | 'MVFR' | 'IFR' | 'LIFR'

export type WeatherVisibilityState = Record<WeatherLayerType, boolean>

export const DEFAULT_WEATHER_VISIBILITY: WeatherVisibilityState = {
  radar: true,
  wind: true,
  metar: true,
}

export interface AirportMetar {
  icao: string
  iata: string
  airportName: string
  latitude: number
  longitude: number
  flightCategory: FlightCategory
  tempC?: number
  dewpointC?: number
  windDir?: number | string
  windSpeedKt?: number
  windGustKt?: number
  visibilitySm?: string
  wxString?: string
  rawOb?: string
}

export interface WindGrid {
  cols: number
  rows: number
  lonMin: number
  lonStep: number
  latMin: number
  latStep: number
  /** Eastward wind component in knots (row-major: r * cols + c) */
  u: Float32Array
  /** Northward wind component in knots (row-major: r * cols + c) */
  v: Float32Array
  /** Peak wind speed across the grid in knots */
  maxSpeedKt: number
}

export interface WeatherDataset {
  metars: AirportMetar[]
  metarByIata: Record<string, AirportMetar>
  windGrid: WindGrid | null
  /** Latest RainViewer global radar tile template (loaded in Wave 2 for Rest of World) */
  globalRadarTileUrl: string | null
  counts: Record<WeatherLayerType, number>
  fetchedAt: number
}
