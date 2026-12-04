import { ALL_AIRPORTS, getAirport } from '../data/airports'
import {
  AirportMetar,
  FlightCategory,
  WeatherDataset,
  WindGrid,
} from '../types/weather'

const WEATHER_API_BASE = `${import.meta.env.BASE_URL}api/weather`
const RAINVIEWER_MAPS_API = 'https://api.rainviewer.com/public/weather-maps.json'

interface FetchResult<T> {
  ok: boolean
  data: T
}

async function fetchJsonSafe<T>(url: string, fallback: T): Promise<FetchResult<T>> {
  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 12000)

    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })

    clearTimeout(timeoutId)

    if (res.status === 204) {
      return { ok: true, data: fallback }
    }

    if (!res.ok) {
      return { ok: false, data: fallback }
    }

    const text = await res.text()
    if (!text.trim()) {
      return { ok: true, data: fallback }
    }

    return { ok: true, data: JSON.parse(text) as T }
  } catch {
    return { ok: false, data: fallback }
  }
}

function normalizeFlightCategory(raw: unknown): FlightCategory | null {
  const val = String(raw || '').toUpperCase().trim()
  if (val === 'VFR' || val === 'MVFR' || val === 'IFR' || val === 'LIFR') {
    return val
  }
  return null
}

function parseMetarRecords(records: Record<string, unknown>[]): AirportMetar[] {
  const seen = new Set<string>()
  const metars: AirportMetar[] = []

  for (const rec of records) {
    const icao = String(rec.icaoId || rec.station_id || '').toUpperCase().trim()
    if (!icao || seen.has(icao)) continue

    const airport = getAirport(icao)
    if (!airport) continue

    const flightCategory = normalizeFlightCategory(rec.fltCat ?? rec.fltcat)
    if (!flightCategory) continue

    seen.add(icao)

    const tempC = typeof rec.temp === 'number' ? rec.temp : undefined
    const dewpointC = typeof rec.dewp === 'number' ? rec.dewp : undefined
    const windSpeedKt = typeof rec.wspd === 'number' ? rec.wspd : undefined
    const windGustKt = typeof rec.wgst === 'number' ? rec.wgst : undefined
    const windDir =
      typeof rec.wdir === 'number' || typeof rec.wdir === 'string' ? rec.wdir : undefined
    const visibilitySm =
      rec.visib !== undefined && rec.visib !== null && String(rec.visib).trim() !== ''
        ? String(rec.visib)
        : undefined
    const wxString =
      typeof rec.wxString === 'string' && rec.wxString.trim() ? rec.wxString.trim() : undefined
    const rawOb =
      typeof rec.rawOb === 'string' && rec.rawOb.trim() ? rec.rawOb.trim() : undefined

    metars.push({
      icao,
      iata: airport.iata,
      airportName: airport.name,
      latitude: airport.latitude,
      longitude: airport.longitude,
      flightCategory,
      tempC,
      dewpointC,
      windDir,
      windSpeedKt,
      windGustKt,
      visibilitySm,
      wxString,
      rawOb,
    })
  }

  return metars
}

// Global 250 hPa (~34,000 ft / FL340) jet stream grid: 18 x 9 = 162 points
// Rows 0..3: Southern Hemisphere (-52 to -10) -> Wave 2 (Rest of World)
// Rows 4..8: Northern Hemisphere (+4 to +60, incl. US & Canada) -> Wave 1 (Priority)
const WIND_GRID_COLS = 18
const WIND_GRID_ROWS = 9
const WIND_LON_MIN = -180
const WIND_LON_STEP = 20 // -180 to +160 (wraps seamlessly across antimeridian)
const WIND_LAT_MIN = -52
const WIND_LAT_STEP = 14 // -52, -38, -24, -10, +4, +18, +32, +46, +60
const NORTH_START_ROW = 4

interface OpenMeteoWindPoint {
  hourly?: {
    wind_speed_250hPa?: Array<number | null>
    wind_direction_250hPa?: Array<number | null>
  }
  current?: {
    wind_speed_250hPa?: number | null
    wind_direction_250hPa?: number | null
  }
}

interface RainViewerMapsResponse {
  host?: string
  radar?: {
    past?: Array<{ time?: number; path?: string }>
  }
}

function pickFirstNumber(arr?: Array<number | null>): number | null {
  if (!Array.isArray(arr)) return null
  for (const val of arr) {
    if (typeof val === 'number' && !Number.isNaN(val)) return val
  }
  return null
}

async function fetchWindRowSlice(
  rowStart: number,
  rowEndExclusive: number
): Promise<FetchResult<OpenMeteoWindPoint[]>> {
  const lats: number[] = []
  const lons: number[] = []

  for (let r = rowStart; r < rowEndExclusive; r++) {
    const lat = WIND_LAT_MIN + r * WIND_LAT_STEP
    for (let c = 0; c < WIND_GRID_COLS; c++) {
      lats.push(lat)
      lons.push(WIND_LON_MIN + c * WIND_LON_STEP)
    }
  }

  const url = `${WEATHER_API_BASE}/wind?latitude=${lats.join(',')}&longitude=${lons.join(
    ','
  )}&hourly=wind_speed_250hPa,wind_direction_250hPa&models=gfs_seamless&wind_speed_unit=kn&forecast_hours=1`

  return fetchJsonSafe<OpenMeteoWindPoint[]>(url, [])
}

function applyWindRowSlice(
  u: Float32Array,
  v: Float32Array,
  rowStart: number,
  rowEndExclusive: number,
  points: OpenMeteoWindPoint[]
): number {
  const expected = (rowEndExclusive - rowStart) * WIND_GRID_COLS
  if (!Array.isArray(points) || points.length < expected) return 0

  let sliceMaxKt = 0
  let idx = 0
  for (let r = rowStart; r < rowEndExclusive; r++) {
    for (let c = 0; c < WIND_GRID_COLS; c++) {
      const pt = points[idx++]
      const speed =
        pickFirstNumber(pt?.hourly?.wind_speed_250hPa) ?? pt?.current?.wind_speed_250hPa
      const dirDeg =
        pickFirstNumber(pt?.hourly?.wind_direction_250hPa) ?? pt?.current?.wind_direction_250hPa
      if (
        typeof speed === 'number' &&
        typeof dirDeg === 'number' &&
        !Number.isNaN(speed) &&
        !Number.isNaN(dirDeg)
      ) {
        const cellIdx = r * WIND_GRID_COLS + c
        const rad = (dirDeg * Math.PI) / 180
        u[cellIdx] = -speed * Math.sin(rad)
        v[cellIdx] = -speed * Math.cos(rad)
        if (speed > sliceMaxKt) sliceMaxKt = speed
      }
    }
  }
  return sliceMaxKt
}

async function fetchGlobalRadarTileUrl(): Promise<FetchResult<string | null>> {
  const res = await fetchJsonSafe<RainViewerMapsResponse>(RAINVIEWER_MAPS_API, {})
  if (!res.ok) return { ok: false, data: null }

  const host = res.data?.host || 'https://tilecache.rainviewer.com'
  const pastFrames = res.data?.radar?.past
  const latestPath =
    Array.isArray(pastFrames) && pastFrames.length > 0
      ? pastFrames[pastFrames.length - 1]?.path
      : undefined

  if (!latestPath) return { ok: false, data: null }

  // RainViewer free tier: Universal Blue color scheme (2), PNG, max native zoom 7
  return {
    ok: true,
    data: `${host}${latestPath}/256/{z}/{x}/{y}/2/1_1.png`,
  }
}

export interface ProgressiveWeatherCallbacks {
  /** Called incrementally as each Wave 1 / Wave 2 weather feed completes */
  onUpdate: (dataset: WeatherDataset) => void
  /** Called as soon as Wave 1 (US & Canada priority) has finished */
  onPriorityReady?: () => void
  /** Allows callers to stop emitting updates if superseded or unmounted */
  isCancelled?: () => boolean
}

/**
 * Progressively loads aviation weather data in 2 priority waves:
 * - Wave 1 (US & Canada first): US/Canada METARs + Northern Hemisphere 250 hPa jet stream.
 *   Each feed emits immediately on arrival without waiting for the other.
 * - Wave 2 (Rest of World in background): International METARs + Southern Hemisphere wind
 *   + RainViewer global radar tile metadata.
 */
export async function fetchAviationWeatherProgressive({
  onUpdate,
  onPriorityReady,
  isCancelled = () => false,
}: ProgressiveWeatherCallbacks): Promise<WeatherDataset> {
  const naIcaos: string[] = []
  const rowIcaos: string[] = []

  for (const airport of ALL_AIRPORTS) {
    if (!airport.icao) continue
    if (airport.country === 'US' || airport.country === 'CA') {
      naIcaos.push(airport.icao)
    } else {
      rowIcaos.push(airport.icao)
    }
  }

  const totalCells = WIND_GRID_COLS * WIND_GRID_ROWS
  const windU = new Float32Array(totalCells)
  const windV = new Float32Array(totalCells)
  let maxSpeedKt = 0
  let hasWindData = false

  const metarByIata: Record<string, AirportMetar> = {}
  let globalRadarTileUrl: string | null = null
  let anySucceeded = false

  const buildSnapshot = (): WeatherDataset => {
    const metars = Object.values(metarByIata)
    const degradedMetarCount = metars.filter(m => m.flightCategory !== 'VFR').length
    const windGrid: WindGrid | null = hasWindData
      ? {
          cols: WIND_GRID_COLS,
          rows: WIND_GRID_ROWS,
          lonMin: WIND_LON_MIN,
          lonStep: WIND_LON_STEP,
          latMin: WIND_LAT_MIN,
          latStep: WIND_LAT_STEP,
          u: new Float32Array(windU),
          v: new Float32Array(windV),
          maxSpeedKt,
        }
      : null

    return {
      metars,
      metarByIata: { ...metarByIata },
      windGrid,
      globalRadarTileUrl,
      counts: {
        radar: 1,
        wind: hasWindData ? Math.round(maxSpeedKt) : 0,
        metar: degradedMetarCount,
      },
      fetchedAt: Date.now(),
    }
  }

  const emit = () => {
    if (isCancelled()) return
    onUpdate(buildSnapshot())
  }

  const mergeMetars = (records: Record<string, unknown>[]) => {
    const parsed = parseMetarRecords(Array.isArray(records) ? records : [])
    for (const m of parsed) {
      metarByIata[m.iata.toUpperCase()] = m
    }
  }

  // --- WAVE 1: US & Canada priority ---
  const wave1MetarTask = (async () => {
    if (naIcaos.length === 0) return
    const res = await fetchJsonSafe<Record<string, unknown>[]>(
      `${WEATHER_API_BASE}/metar?ids=${encodeURIComponent(naIcaos.join(','))}&format=json`,
      []
    )
    if (res.ok) {
      anySucceeded = true
      mergeMetars(res.data)
      emit()
    }
  })()

  const wave1WindTask = (async () => {
    const res = await fetchWindRowSlice(NORTH_START_ROW, WIND_GRID_ROWS)
    if (res.ok) {
      const sliceMax = applyWindRowSlice(windU, windV, NORTH_START_ROW, WIND_GRID_ROWS, res.data)
      if (sliceMax > 0) {
        anySucceeded = true
        hasWindData = true
        maxSpeedKt = Math.max(maxSpeedKt, sliceMax)
        emit()
      }
    }
  })()

  await Promise.all([wave1MetarTask, wave1WindTask])

  if (!isCancelled()) {
    onPriorityReady?.()
  }

  // --- WAVE 2: Rest of World (non-blocking background fill) ---
  const wave2MetarTask = (async () => {
    if (rowIcaos.length === 0 || isCancelled()) return
    const res = await fetchJsonSafe<Record<string, unknown>[]>(
      `${WEATHER_API_BASE}/metar?ids=${encodeURIComponent(rowIcaos.join(','))}&format=json`,
      []
    )
    if (res.ok) {
      anySucceeded = true
      mergeMetars(res.data)
      emit()
    }
  })()

  const wave2WindTask = (async () => {
    if (isCancelled()) return
    const res = await fetchWindRowSlice(0, NORTH_START_ROW)
    if (res.ok) {
      const sliceMax = applyWindRowSlice(windU, windV, 0, NORTH_START_ROW, res.data)
      if (sliceMax > 0) {
        anySucceeded = true
        hasWindData = true
        maxSpeedKt = Math.max(maxSpeedKt, sliceMax)
        emit()
      }
    }
  })()

  const wave2GlobalRadarTask = (async () => {
    if (isCancelled()) return
    const res = await fetchGlobalRadarTileUrl()
    if (res.ok && res.data) {
      anySucceeded = true
      globalRadarTileUrl = res.data
      emit()
    }
  })()

  await Promise.all([wave2MetarTask, wave2WindTask, wave2GlobalRadarTask])

  if (!anySucceeded) {
    throw new Error('Unable to reach weather data services')
  }

  return buildSnapshot()
}
