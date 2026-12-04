import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
// Auto-reloaded with .env support
export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
  ],
  optimizeDeps: {
    exclude: ['maplibre-gl'],
  },
  worker: {
    format: 'es',
  },
  server: {
    proxy: {
      // Flightradar24 zone feed proxy to bypass CORS during local dev
      '/api/fr24': {
        target: 'https://data-cloud.flightradar24.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/fr24(\/zones\/fcgi\/feed\.js)?/, '/zones/fcgi/feed.js'),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json',
          'Referer': 'https://www.flightradar24.com/',
        },
      },
      // OpenSky Network API proxy
      '/api/opensky': {
        target: 'https://opensky-network.org',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/opensky(\/api\/states\/all)?/, '/api/states/all'),
      },
      // Open-Meteo upper-air jet stream wind grid proxy (must precede /api/weather)
      '/api/weather/wind': {
        target: 'https://api.open-meteo.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/weather\/wind/, '/v1/forecast'),
      },
      // Environment Canada MSC GeoMet WMS radar proxy (adds CORS headers for MapLibre)
      '/api/weather/geomet': {
        target: 'https://geo.weather.gc.ca',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/weather\/geomet/, '/geomet'),
      },
      // NOAA Aviation Weather Center API proxy
      '/api/weather': {
        target: 'https://aviationweather.gov',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/weather/, '/api/data'),
        headers: {
          'User-Agent': 'FlightTracker/1.0 (Aviation Weather Overlay)',
          'Accept': 'application/geo+json, application/json',
        },
      },
    },
  },
})
