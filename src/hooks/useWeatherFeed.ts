import { useState, useEffect, useCallback, useRef } from 'react'
import { fetchAviationWeatherProgressive } from '../api/weatherApi'
import { WeatherDataset } from '../types/weather'

// NOAA AWC METARs update hourly (+ SPECIs), radar every 5-6m, GFS jet stream hourly.
// Refreshing every 10 minutes while enabled balances freshness with low bandwidth & API load.
export const WEATHER_POLL_INTERVAL_MS = 10 * 60 * 1000

interface UseWeatherFeedOptions {
  enabled: boolean
  pollIntervalMs?: number
}

export function useWeatherFeed({
  enabled,
  pollIntervalMs = WEATHER_POLL_INTERVAL_MS,
}: UseWeatherFeedOptions) {
  const [data, setData] = useState<WeatherDataset | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const lastFetchedRef = useRef<number>(0)
  const inFlightRef = useRef<boolean>(false)
  const runIdRef = useRef<number>(0)

  const loadWeather = useCallback(async (showSpinner: boolean) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    const runId = ++runIdRef.current

    if (showSpinner) {
      setIsLoading(true)
    }

    try {
      const finalResult = await fetchAviationWeatherProgressive({
        isCancelled: () => runIdRef.current !== runId,
        onUpdate: partial => {
          setData(partial)
          setError(null)
        },
        onPriorityReady: () => {
          // Clear initial loading spinner as soon as US & Canada priority feeds arrive
          if (showSpinner) {
            setIsLoading(false)
          }
        },
      })

      if (runIdRef.current === runId) {
        lastFetchedRef.current = Date.now()
        setData(finalResult)
        setError(null)
      }
    } catch (err: unknown) {
      if (runIdRef.current === runId) {
        const message = err instanceof Error ? err.message : 'Unable to load weather data'
        setError(message)
      }
    } finally {
      if (runIdRef.current === runId) {
        inFlightRef.current = false
        setIsLoading(false)
      }
    }
  }, [])

  // Cancel any in-flight progressive updates on unmount
  useEffect(() => {
    return () => {
      runIdRef.current += 1
    }
  }, [])

  // Lazy-fetch only when weather is turned on for the first time,
  // or when toggled back on after cached data has gone stale.
  useEffect(() => {
    if (!enabled) return

    const now = Date.now()
    const isMissingOrStale =
      lastFetchedRef.current === 0 || now - lastFetchedRef.current >= pollIntervalMs

    if (isMissingOrStale) {
      loadWeather(lastFetchedRef.current === 0)
    }

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadWeather(false)
      }
    }, pollIntervalMs)

    return () => clearInterval(interval)
  }, [enabled, pollIntervalMs, loadWeather])

  return {
    weatherData: data,
    isLoadingWeather: isLoading,
    weatherError: error,
    weatherLastUpdated: data ? new Date(data.fetchedAt) : null,
  }
}
