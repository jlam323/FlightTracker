import React, { useEffect, useRef, useState } from 'react'
import { WebMercatorViewport } from '@deck.gl/core'
import { MapTheme } from '../../types/flight'
import { WindGrid } from '../../types/weather'

interface WindViewState {
  longitude: number
  latitude: number
  zoom: number
  bearing?: number
}

interface WindParticleOverlayProps {
  windGrid: WindGrid
  viewState: WindViewState
  mapTheme: MapTheme
}

interface SpeedBucket {
  maxKt: number
  darkStroke: string
  lightStroke: string
  lineWidth: number
}

// 6-stop jet stream speed ramp (250 hPa / ~FL340 knots)
const SPEED_BUCKETS: SpeedBucket[] = [
  { maxKt: 25, darkStroke: 'rgba(148, 163, 184, 0.36)', lightStroke: 'rgba(100, 116, 139, 0.36)', lineWidth: 1.05 },
  { maxKt: 50, darkStroke: 'rgba(56, 189, 248, 0.58)', lightStroke: 'rgba(2, 132, 199, 0.52)', lineWidth: 1.25 },
  { maxKt: 75, darkStroke: 'rgba(34, 211, 238, 0.76)', lightStroke: 'rgba(6, 182, 212, 0.68)', lineWidth: 1.45 },
  { maxKt: 105, darkStroke: 'rgba(129, 140, 248, 0.88)', lightStroke: 'rgba(79, 70, 229, 0.78)', lineWidth: 1.65 },
  { maxKt: 135, darkStroke: 'rgba(192, 132, 252, 0.94)', lightStroke: 'rgba(147, 51, 234, 0.86)', lineWidth: 1.85 },
  { maxKt: Infinity, darkStroke: 'rgba(244, 114, 182, 0.98)', lightStroke: 'rgba(219, 39, 119, 0.92)', lineWidth: 2.0 },
]

export const WIND_GRADIENT_CSS =
  'linear-gradient(90deg, #38bdf8 0%, #22d3ee 28%, #818cf8 56%, #c084fc 80%, #f472b6 100%)'

const FIELD_COLS = 56
const FIELD_ROWS = 36

function sampleWindGrid(grid: WindGrid, rawLon: number, lat: number): [number, number] {
  const latMax = grid.latMin + (grid.rows - 1) * grid.latStep
  if (lat < grid.latMin - 8 || lat > latMax + 8) {
    return [0, 0]
  }

  // Smoothly taper off beyond grid polar edges
  let latFade = 1
  if (lat < grid.latMin) {
    latFade = Math.max(0, 1 - (grid.latMin - lat) / 8)
  } else if (lat > latMax) {
    latFade = Math.max(0, 1 - (lat - latMax) / 8)
  }

  // Normalize longitude into [-180, 180)
  const lon = ((((rawLon + 180) % 360) + 360) % 360) - 180

  const clampedLat = Math.max(grid.latMin, Math.min(latMax, lat))
  const fRow = (clampedLat - grid.latMin) / grid.latStep
  const r0 = Math.min(grid.rows - 1, Math.floor(fRow))
  const r1 = Math.min(grid.rows - 1, r0 + 1)
  const ty = fRow - r0

  const fCol = (lon - grid.lonMin) / grid.lonStep
  const c0 = ((Math.floor(fCol) % grid.cols) + grid.cols) % grid.cols
  const c1 = (c0 + 1) % grid.cols
  const tx = fCol - Math.floor(fCol)

  const i00 = r0 * grid.cols + c0
  const i10 = r0 * grid.cols + c1
  const i01 = r1 * grid.cols + c0
  const i11 = r1 * grid.cols + c1

  const uTop = grid.u[i00] * (1 - tx) + grid.u[i10] * tx
  const uBot = grid.u[i01] * (1 - tx) + grid.u[i11] * tx
  const u = (uTop * (1 - ty) + uBot * ty) * latFade

  const vTop = grid.v[i00] * (1 - tx) + grid.v[i10] * tx
  const vBot = grid.v[i01] * (1 - tx) + grid.v[i11] * tx
  const v = (vTop * (1 - ty) + vBot * ty) * latFade

  return [u, v]
}

function getSpeedBucketIndex(speedKt: number): number {
  for (let i = 0; i < SPEED_BUCKETS.length; i++) {
    if (speedKt < SPEED_BUCKETS[i].maxKt) return i
  }
  return SPEED_BUCKETS.length - 1
}

/**
 * Renders 60fps animated 250 hPa jet-stream wind streamlines synced to the
 * active deck.gl WebMercator viewport. Placed at zIndex: -1 directly above
 * MapLibre tiles and strictly underneath deck.gl layers (hazards, routes, planes).
 */
export const WindParticleOverlay: React.FC<WindParticleOverlayProps> = ({
  windGrid,
  viewState,
  mapTheme,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const themeRef = useRef<MapTheme>(mapTheme)

  const [size, setSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1200,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }))

  // Track exact rendered canvas dimensions on window or layout resize
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const updateSize = () => {
      const rect = canvas.getBoundingClientRect()
      const w = Math.max(1, Math.round(rect.width))
      const h = Math.max(1, Math.round(rect.height))
      setSize(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    }

    updateSize()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateSize)
      observer.observe(canvas)
      return () => observer.disconnect()
    }

    window.addEventListener('resize', updateSize)
    return () => window.removeEventListener('resize', updateSize)
  }, [])

  // Precomputed screen-space velocity lookup table for O(1) per-particle sampling
  const fieldRef = useRef<{
    u: Float32Array
    v: Float32Array
    width: number
    height: number
    zoom: number
  }>({
    u: new Float32Array(FIELD_COLS * FIELD_ROWS),
    v: new Float32Array(FIELD_COLS * FIELD_ROWS),
    width: 0,
    height: 0,
    zoom: 4,
  })

  // Track last camera signature so progressive Wave 2 wind updates don't clear active trails
  const lastCameraKeyRef = useRef<string>('')

  // Rebuild screen-space velocity grid whenever camera, size, or wind data changes
  useEffect(() => {
    const width = Math.max(1, size.width)
    const height = Math.max(1, size.height)
    const cameraKey = `${width}:${height}:${viewState.longitude.toFixed(4)}:${viewState.latitude.toFixed(4)}:${viewState.zoom.toFixed(3)}:${(viewState.bearing || 0).toFixed(2)}`
    const cameraChanged = lastCameraKeyRef.current !== cameraKey
    lastCameraKeyRef.current = cameraKey

    const canvas = canvasRef.current
    if (canvas && cameraChanged) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const targetW = Math.round(width * dpr)
      const targetH = Math.round(height * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, width, height)
      }
    }

    const viewport = new WebMercatorViewport({
      width,
      height,
      longitude: viewState.longitude,
      latitude: viewState.latitude,
      zoom: viewState.zoom,
      pitch: 0,
      bearing: viewState.bearing || 0,
    })

    const field = fieldRef.current
    field.width = width
    field.height = height
    field.zoom = viewState.zoom

    const xStep = width / (FIELD_COLS - 1)
    const yStep = height / (FIELD_ROWS - 1)

    for (let r = 0; r < FIELD_ROWS; r++) {
      const py = r * yStep
      for (let c = 0; c < FIELD_COLS; c++) {
        const px = c * xStep
        const idx = r * FIELD_COLS + c
        try {
          const [lon, lat] = viewport.unproject([px, py])
          if (Number.isFinite(lon) && Number.isFinite(lat)) {
            const [u, v] = sampleWindGrid(windGrid, lon, lat)
            field.u[idx] = u
            field.v[idx] = v
          } else {
            field.u[idx] = 0
            field.v[idx] = 0
          }
        } catch {
          field.u[idx] = 0
          field.v[idx] = 0
        }
      }
    }
  }, [
    windGrid,
    size.width,
    size.height,
    viewState.longitude,
    viewState.latitude,
    viewState.zoom,
    viewState.bearing,
  ])

  // Sync theme ref & clear canvas cleanly when switching map theme so old trail colors don't linger
  useEffect(() => {
    themeRef.current = mapTheme
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, fieldRef.current.width || canvas.width, fieldRef.current.height || canvas.height)
  }, [mapTheme])

  // Continuous 60fps streamline animation loop (paused automatically when tab is hidden)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const initialW = Math.max(1, fieldRef.current.width || window.innerWidth)
    const initialH = Math.max(1, fieldRef.current.height || window.innerHeight)
    const particleCount = Math.min(2200, Math.max(1000, Math.round((initialW * initialH) / 680)))

    const px = new Float32Array(particleCount)
    const py = new Float32Array(particleCount)
    const age = new Float32Array(particleCount)
    const maxAge = new Float32Array(particleCount)

    const respawn = (i: number, w: number, h: number, randomAge: boolean) => {
      px[i] = Math.random() * w
      py[i] = Math.random() * h
      const life = 90 + Math.random() * 110
      maxAge[i] = life
      age[i] = randomAge ? Math.random() * life : 0
    }

    for (let i = 0; i < particleCount; i++) {
      respawn(i, initialW, initialH, true)
    }

    // Reusable per-bucket segment lists to avoid GC allocations per frame
    const bucketCoords: number[][] = SPEED_BUCKETS.map(() => [])

    let rafId = 0
    let lastTime = performance.now()

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick)

      if (document.visibilityState !== 'visible') {
        lastTime = now
        return
      }

      const dtMs = Math.min(32, Math.max(8, now - lastTime))
      lastTime = now
      const dtFactor = dtMs / 16.667

      const field = fieldRef.current
      const w = field.width
      const h = field.height
      if (w <= 1 || h <= 1) return

      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      // Fade existing trails via destination-in so transparent pixels stay 100% clear
      ctx.globalCompositeOperation = 'destination-in'
      ctx.fillStyle = themeRef.current === 'light' ? 'rgba(0, 0, 0, 0.935)' : 'rgba(0, 0, 0, 0.955)'
      ctx.fillRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'source-over'

      for (let b = 0; b < bucketCoords.length; b++) {
        bucketCoords[b].length = 0
      }

      const zoomFactor = Math.pow(1.16, Math.max(-2, Math.min(5, field.zoom - 3.5)))
      const velocityScale = 0.011 * zoomFactor * dtFactor
      const invW = (FIELD_COLS - 1) / w
      const invH = (FIELD_ROWS - 1) / h

      for (let i = 0; i < particleCount; i++) {
        const x = px[i]
        const y = py[i]

        if (age[i] >= maxAge[i] || x < 0 || x >= w || y < 0 || y >= h) {
          respawn(i, w, h, false)
          continue
        }

        // O(1) bilinear lookup in screen-space velocity grid
        const gx = x * invW
        const gy = y * invH
        const c0 = Math.min(FIELD_COLS - 2, Math.max(0, gx | 0))
        const r0 = Math.min(FIELD_ROWS - 2, Math.max(0, gy | 0))
        const tx = gx - c0
        const ty = gy - r0

        const i00 = r0 * FIELD_COLS + c0
        const i10 = i00 + 1
        const i01 = i00 + FIELD_COLS
        const i11 = i01 + 1

        const u =
          (field.u[i00] * (1 - tx) + field.u[i10] * tx) * (1 - ty) +
          (field.u[i01] * (1 - tx) + field.u[i11] * tx) * ty
        const v =
          (field.v[i00] * (1 - tx) + field.v[i10] * tx) * (1 - ty) +
          (field.v[i01] * (1 - tx) + field.v[i11] * tx) * ty

        const speedKt = Math.hypot(u, v)
        if (speedKt < 2) {
          respawn(i, w, h, false)
          continue
        }

        const nx = x + u * velocityScale
        const ny = y - v * velocityScale // +v is Northward -> screen -y

        const bucket = getSpeedBucketIndex(speedKt)
        const arr = bucketCoords[bucket]
        arr.push(x, y, nx, ny)

        px[i] = nx
        py[i] = ny
        age[i] += dtFactor
      }

      // Draw all particles in just 6 batched stroke calls
      ctx.lineCap = 'round'
      const isLight = themeRef.current === 'light'

      for (let b = 0; b < SPEED_BUCKETS.length; b++) {
        const arr = bucketCoords[b]
        if (arr.length === 0) continue

        const style = SPEED_BUCKETS[b]
        ctx.beginPath()
        ctx.strokeStyle = isLight ? style.lightStroke : style.darkStroke
        ctx.lineWidth = style.lineWidth

        for (let j = 0; j < arr.length; j += 4) {
          ctx.moveTo(arr[j], arr[j + 1])
          ctx.lineTo(arr[j + 2], arr[j + 3])
        }
        ctx.stroke()
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [])

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        zIndex: -1,
        pointerEvents: 'none',
      }}
      aria-hidden="true"
    />
  )
}
