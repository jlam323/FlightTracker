import React, { useState } from 'react'
import { Loader2, Check, Wind, Radar, ChevronDown, ChevronUp } from 'lucide-react'
import {
  FlightCategory,
  WeatherDataset,
  WeatherLayerType,
  WeatherVisibilityState,
} from '../../types/weather'
import { FLIGHT_CATEGORY_COLORS } from './layers/WeatherLayers'
import { WIND_GRADIENT_CSS } from './WindParticleOverlay'

interface WeatherLegendProps {
  visible: boolean
  isLoading: boolean
  error: string | null
  weatherData: WeatherDataset | null
  lastUpdated: Date | null
  visibility: WeatherVisibilityState
  onToggleCategory: (category: WeatherLayerType) => void
  rightOffsetClass?: string
}

const DEGRADED_METAR_CATEGORIES: FlightCategory[] = ['MVFR', 'IFR', 'LIFR']

// Classic NOAA NEXRAD base reflectivity ramp (light rain -> heavy rain -> severe storm)
const RADAR_GRADIENT_CSS =
  'linear-gradient(90deg, #22c55e 0%, #84cc16 25%, #facc15 50%, #f97316 70%, #ef4444 86%, #d946ef 100%)'

const LegendCheckbox: React.FC<{ checked: boolean }> = ({ checked }) => (
  <span
    aria-hidden="true"
    className={`w-3.5 h-3.5 rounded-[3px] shrink-0 flex items-center justify-center border transition-all ${
      checked
        ? 'bg-cyan-400 border-cyan-400 text-neutral-950'
        : 'bg-transparent border-neutral-600 group-hover:border-neutral-400'
    }`}
  >
    {checked && <Check className="w-2.5 h-2.5 text-neutral-950" strokeWidth={3} />}
  </span>
)

export const WeatherLegend: React.FC<WeatherLegendProps> = ({
  visible,
  isLoading,
  error,
  weatherData,
  lastUpdated,
  visibility,
  onToggleCategory,
  rightOffsetClass = 'sm:right-4',
}) => {
  const [isCollapsed, setIsCollapsed] = useState(false)

  if (!visible) return null

  const formattedTime = lastUpdated
    ? lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null

  const peakWindKt = weatherData?.counts.wind ?? 0

  return (
    <div
      className={`absolute bottom-[calc(7.5rem+env(safe-area-inset-bottom))] sm:bottom-6 left-3 sm:left-auto ${rightOffsetClass} z-20 w-[232px] sm:w-[244px] max-h-[calc(100dvh-15rem)] overflow-y-auto bg-[#090a0f]/90 backdrop-blur-md rounded-md border border-white/[0.08] shadow-xl text-neutral-200 font-mono transition-all duration-200`}
    >
      {/* Header */}
      <button
        type="button"
        onClick={() => setIsCollapsed(prev => !prev)}
        className={`w-full flex items-center justify-between px-2.5 py-2 text-left cursor-pointer hover:bg-white/[0.03] transition-colors ${
          isCollapsed ? '' : 'border-b border-white/[0.08]'
        }`}
        aria-expanded={!isCollapsed}
        title={isCollapsed ? 'Expand weather legend' : 'Collapse weather legend'}
      >
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-white">
            Aviation Weather
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {isLoading && (
            <Loader2 className="w-3 h-3 text-cyan-400 animate-spin" aria-label="Loading weather" />
          )}
          {isCollapsed ? (
            <ChevronUp className="w-3.5 h-3.5 text-neutral-400" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-neutral-400" />
          )}
        </div>
      </button>

      {!isCollapsed && (
        <>
          {/* Body */}
      <div className="p-1.5 flex flex-col gap-0.5">
        {/* Live NEXRAD Precipitation & Storm Radar Tiles */}
        <button
          type="button"
          onClick={() => onToggleCategory('radar')}
          className={`group w-full flex flex-col gap-1.5 px-2 py-1.5 rounded-[4px] text-left transition-all cursor-pointer border ${
            visibility.radar
              ? 'bg-white/[0.03] hover:bg-white/[0.06] border-transparent text-neutral-100'
              : 'opacity-45 hover:opacity-75 border-transparent text-neutral-400'
          }`}
          title={`${visibility.radar ? 'Hide' : 'Show'} live NOAA NEXRAD precipitation & storm radar tiles`}
        >
          <div className="w-full flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <LegendCheckbox checked={visibility.radar} />
              <div className="min-w-0">
                <div className="text-[11px] leading-tight flex items-center gap-1">
                  <Radar className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                  <span className="truncate">Precipitation Radar</span>
                </div>
                <div className="text-[9px] text-neutral-500 leading-tight truncate">
                  US/CA Doppler • Global
                </div>
              </div>
            </div>
          </div>

          <div className="pl-[22px] pr-0.5 flex flex-col gap-0.5">
            <div
              className="h-1.5 w-full rounded-full opacity-90"
              style={{ background: RADAR_GRADIENT_CSS }}
            />
            <div className="flex items-center justify-between text-[8px] text-neutral-500">
              <span>Light</span>
              <span>Heavy</span>
              <span>Storm</span>
            </div>
          </div>
        </button>

        <div className="my-0.5 h-px bg-white/[0.06]" />

        {/* Animated Jet Stream Particles (250 hPa / FL340) */}
        <button
          type="button"
          onClick={() => onToggleCategory('wind')}
          className={`group w-full flex flex-col gap-1.5 px-2 py-1.5 rounded-[4px] text-left transition-all cursor-pointer border ${
            visibility.wind
              ? 'bg-white/[0.03] hover:bg-white/[0.06] border-transparent text-neutral-100'
              : 'opacity-45 hover:opacity-75 border-transparent text-neutral-400'
          }`}
          title={`${visibility.wind ? 'Hide' : 'Show'} animated 250 hPa jet stream wind particles`}
        >
          <div className="w-full flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <LegendCheckbox checked={visibility.wind} />
              <div className="min-w-0">
                <div className="text-[11px] leading-tight flex items-center gap-1">
                  <Wind className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
                  <span className="truncate">Jet Stream</span>
                </div>
                <div className="text-[9px] text-neutral-500 leading-tight truncate">
                  At 34,000 ft (10,000 m)
                </div>
              </div>
            </div>
            {peakWindKt > 0 && (
              <span className="text-[9px] text-indigo-300 tabular-nums shrink-0">
                {peakWindKt}kt max
              </span>
            )}
          </div>

          <div className="pl-[22px] pr-0.5 flex flex-col gap-0.5">
            <div
              className="h-1.5 w-full rounded-full opacity-90"
              style={{ background: WIND_GRADIENT_CSS }}
            />
            <div className="flex items-center justify-between text-[8px] text-neutral-500 tabular-nums">
              <span>25kt</span>
              <span>75kt</span>
              <span>135+kt</span>
            </div>
          </div>
        </button>

        <div className="my-0.5 h-px bg-white/[0.06]" />

        {/* Signal-first Airport Weather (Degraded METAR Halos) */}
        <button
          type="button"
          onClick={() => onToggleCategory('metar')}
          className={`group w-full flex flex-col gap-1.5 px-2 py-1.5 rounded-[4px] text-left transition-all cursor-pointer border ${
            visibility.metar
              ? 'bg-white/[0.03] hover:bg-white/[0.06] border-transparent text-neutral-100'
              : 'opacity-45 hover:opacity-75 border-transparent text-neutral-400'
          }`}
          title={`${visibility.metar ? 'Hide' : 'Show'} degraded airport weather halos (VFR shown on hover)`}
        >
          <div className="w-full flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <LegendCheckbox checked={visibility.metar} />
              <div className="min-w-0">
                <div className="text-[11px] leading-tight truncate">Degraded Airports</div>
                <div className="text-[9px] text-neutral-500 leading-tight truncate">
                  METAR alerts • VFR on hover
                </div>
              </div>
            </div>
            <span className="text-[10px] text-neutral-400 tabular-nums shrink-0">
              {weatherData?.counts.metar ?? 0}
            </span>
          </div>

          <div className="flex items-center pl-[22px] pr-0.5 gap-2.5">
            {DEGRADED_METAR_CATEGORIES.map(cat => {
              const info = FLIGHT_CATEGORY_COLORS[cat]
              return (
                <span
                  key={cat}
                  className="inline-flex items-center gap-1 text-[9px] text-neutral-300"
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: info.hex,
                      boxShadow: `0 0 4px ${info.hex}`,
                    }}
                  />
                  {info.label}
                </span>
              )
            })}
          </div>
        </button>
      </div>

          {/* Footer */}
          <div className="px-2.5 py-1.5 border-t border-white/[0.06] flex items-center justify-between text-[9px] text-neutral-500">
            <span>NOAA • ECCC • Open-Meteo</span>
            {error ? (
              <span className="text-rose-400 truncate max-w-[100px]" title={error}>
                Partial
              </span>
            ) : formattedTime ? (
              <span>Updated {formattedTime}</span>
            ) : (
              <span>Auto-updates 10m</span>
            )}
          </div>
        </>
      )}
    </div>
  )
}
