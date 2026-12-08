export const config = {
  runtime: 'edge',
}

const ALLOWED_ENDPOINTS = new Set(['metar', 'wind', 'geomet'])

export default async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept',
      },
    })
  }

  try {
    const url = new URL(req.url)
    const queryEndpoint = url.searchParams.get('endpoint')
    const pathMatch = url.pathname.match(/\/api\/weather\/([a-z]+)$/i)
    const endpoint = (queryEndpoint || pathMatch?.[1] || '').toLowerCase()

    if (!ALLOWED_ENDPOINTS.has(endpoint)) {
      return new Response(
        JSON.stringify({ error: `Unsupported weather endpoint: ${endpoint || 'none'}` }),
        {
          status: 400,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          },
        }
      )
    }

    const forwardParams = new URLSearchParams(url.searchParams)
    forwardParams.delete('endpoint')
    const search = forwardParams.toString()

    const isWindEndpoint = endpoint === 'wind'
    const isGeometEndpoint = endpoint === 'geomet'

    const targetUrl = isWindEndpoint
      ? `https://api.open-meteo.com/v1/forecast${search ? `?${search}` : ''}`
      : isGeometEndpoint
        ? `https://geo.weather.gc.ca/geomet${search ? `?${search}` : ''}`
        : `https://aviationweather.gov/api/data/${endpoint}${search ? `?${search}` : ''}`

    const upstreamRes = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'FlightTracker/1.0 (Aviation Weather Overlay)',
        'Accept': isGeometEndpoint ? 'image/png, image/*;q=0.9' : 'application/json',
      },
    })

    // Binary PNG tile passthrough for Environment Canada GeoMet WMS radar
    if (isGeometEndpoint) {
      if (!upstreamRes.ok) {
        return new Response(null, {
          status: upstreamRes.status,
          headers: {
            'Access-Control-Allow-Origin': '*',
          },
        })
      }

      const contentType = upstreamRes.headers.get('Content-Type') || ''
      if (!contentType.toLowerCase().startsWith('image/')) {
        return new Response(null, {
          status: 502,
          headers: {
            'Access-Control-Allow-Origin': '*',
          },
        })
      }

      const imageBuffer = await upstreamRes.arrayBuffer()
      return new Response(imageBuffer, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=120',
        },
      })
    }

    // NOAA AWC returns 204 No Content when zero records are active
    if (upstreamRes.status === 204) {
      const emptyPayload =
        forwardParams.get('format') === 'geojson'
          ? JSON.stringify({ type: 'FeatureCollection', features: [] })
          : JSON.stringify([])

      return new Response(emptyPayload, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=120',
        },
      })
    }

    if (!upstreamRes.ok) {
      return new Response(
        JSON.stringify({ error: `Weather upstream error: ${upstreamRes.status}` }),
        {
          status: upstreamRes.status,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          },
        }
      )
    }

    const data = await upstreamRes.text()

    const cacheControl = isWindEndpoint
      ? 'public, max-age=900, s-maxage=900, stale-while-revalidate=300'
      : 'public, max-age=300, s-maxage=300, stale-while-revalidate=120'

    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Cache-Control': cacheControl,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Weather proxy fetch error'
    return new Response(JSON.stringify({ error: message }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
    })
  }
}
