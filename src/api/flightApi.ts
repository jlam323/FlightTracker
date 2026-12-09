import { Flight, FlightArc, FlightSource, Airport } from '../types/flight'
import { parseRawFlight, buildFlightArcs, RawFr24Flight } from '../services/flightProcessor'
import { fetchOpenSkyFeed } from './openSkyApi'

// North America Bounding Box for FR24 zone feed
// Format: maxLat,minLat,minLon,maxLon
const FR24_NA_BOUNDS = '55,24,-125,-65'

export interface FlightFeedResponse {
  flights: Flight[]
  arcs: FlightArc[]
  timestamp: number
  source: FlightSource
  error?: string
}

/**
 * Live multi-source flight data pipeline:
 * 1. Primary: Flightradar24 zone feed (rich telemetry + native origin/destination for all flights)
 * 2. Secondary: OpenSky Network (raw ADS-B state vectors with bounding box)
 */
export async function fetchFlightFeed(
  region: 'north_america' | 'global' = 'north_america',
  highlightedFlightId?: string,
  selectedAirport?: Airport | null
): Promise<FlightFeedResponse> {

  // 1. Try Primary: Flightradar24 Feed
  try {
    const boundsParam = region === 'north_america' ? `bounds=${FR24_NA_BOUNDS}&` : ''
    const url = `${import.meta.env.BASE_URL}api/fr24?${boundsParam}faa=1&satellite=1&mlat=1&flarm=1&adsb=1&gnd=1&air=1&vehicles=0&estimated=1&maxage=14400&gliders=0&stats=0`

    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
      },
    })

    if (!response.ok) {
      throw new Error(`FR24 HTTP ${response.status}: ${response.statusText}`)
    }

    const data = await response.json()
    const flights: Flight[] = []

    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value) && value.length >= 14) {
        const flight = parseRawFlight(key, value as RawFr24Flight)
        flight.source = 'fr24'
        flights.push(flight)
      }
    }

    // 1b. If an airport is selected, query its local zone to capture all live ground flights
    // (FR24 suppresses ground traffic on continent-scale bounds)
    if (selectedAirport) {
      try {
        const airportBounds = `${(selectedAirport.latitude + 0.25).toFixed(4)},${(selectedAirport.latitude - 0.25).toFixed(4)},${(selectedAirport.longitude - 0.35).toFixed(4)},${(selectedAirport.longitude + 0.35).toFixed(4)}`
        const airportUrl = `${import.meta.env.BASE_URL}api/fr24?bounds=${airportBounds}&faa=1&satellite=1&mlat=1&flarm=1&adsb=1&gnd=1&air=1`
        const airportRes = await fetch(airportUrl, {
          headers: { Accept: 'application/json' },
        })
        if (airportRes.ok) {
          const airportData = await airportRes.json()
          const seenIds = new Set(flights.map(f => f.id))
          for (const [key, value] of Object.entries(airportData)) {
            if (Array.isArray(value) && value.length >= 14 && !seenIds.has(key)) {
              const flight = parseRawFlight(key, value as RawFr24Flight)
              flight.source = 'fr24'
              if (flight.onGround && !flight.originIata && !flight.destIata) {
                flight.originIata = selectedAirport.iata
                flight.originAirport = selectedAirport
              }
              flights.push(flight)
              seenIds.add(key)
            }
          }
        }
      } catch (err) {
        console.warn('[FlightFeed] Airport ground live fetch error:', err)
      }
    }

    if (flights.length > 0) {
      const arcs = buildFlightArcs(flights, highlightedFlightId)
      return {
        flights,
        arcs,
        timestamp: Date.now(),
        source: 'fr24',
      }
    }
  } catch (fr24Err) {
    console.warn('[FlightFeed] Primary FR24 feed unavailable, trying OpenSky Network...', fr24Err)
  }

  // 2. Try Secondary: OpenSky Network
  try {
    const openSkyFlights = await fetchOpenSkyFeed(region)
    if (openSkyFlights.length > 0) {
      const arcs = buildFlightArcs(openSkyFlights, highlightedFlightId)
      return {
        flights: openSkyFlights,
        arcs,
        timestamp: Date.now(),
        source: 'opensky',
      }
    }
  } catch (openSkyErr) {
    console.warn('[FlightFeed] Secondary OpenSky feed unavailable:', openSkyErr)
  }

  throw new Error('Live flight data feeds are currently unreachable')
}
