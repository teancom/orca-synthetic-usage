import { formatIn, formatNumber, formatPercent, formatRelative, formatUntil } from './format.ts'
import type { KeySource, PluginSettings, RefreshButtonPaint, Snapshot, StatusBarPaint, Tone, UsageWindow } from './protocol.ts'

export function unconfiguredPaint(): StatusBarPaint {
  return {
    text: 'Synthetic · set key',
    tone: 'neutral',
    tooltip:
      'Add your Synthetic API key in Settings → Plugins → Synthetic Usage, or connect Synthetic in OpenCode so the key can be borrowed.'
  }
}

export function initialPaint(hasApiKey: boolean): StatusBarPaint {
  return hasApiKey
    ? { text: 'Synthetic …', tone: 'neutral', tooltip: 'Fetching Synthetic usage…' }
    : unconfiguredPaint()
}

export function refreshButtonPaint(refreshing: boolean): RefreshButtonPaint {
  return refreshing
    ? { tone: 'accent', tooltip: 'Refreshing Synthetic usage…' }
    : { tone: 'neutral', tooltip: 'Refresh Synthetic usage' }
}

/**
 * Picks what the status bar shows for the latest fetch attempt.
 * `lastGood` (the newest ok snapshot, from cache or this session) keeps the
 * bar useful while the API is failing. `keySource` only labels the tooltip.
 */
export function paintFor(
  settings: PluginSettings,
  snapshot: Snapshot,
  lastGood: Snapshot | null,
  keySource: KeySource = 'setting'
): StatusBarPaint {
  if (settings.apiKey === '') return unconfiguredPaint()
  if (snapshot.ok) return paintUsage(settings, snapshot, keySource)
  if (lastGood !== null && lastGood.ok) {
    const base = paintUsage(settings, lastGood, keySource)
    return {
      ...base,
      tooltip: `${base.tooltip}\n⚠ ${snapshot.error || 'Request failed'} · updated ${formatRelative(lastGood.fetchedAt)}`
    }
  }
  return {
    text: 'Synthetic · offline',
    tone: 'warning',
    tooltip: `${snapshot.error || 'Request failed'}\nClick to retry.`
  }
}

function paintUsage(settings: PluginSettings, snapshot: Snapshot, keySource: KeySource): StatusBarPaint {
  const percent = primaryWindow(snapshot)?.usedPercent ?? null
  const exhausted = percent !== null && percent >= 100
  const tone: Tone = exhausted ? 'danger' : toneFor(percent)
  const text = exhausted ? 'Synthetic · out' : statusText(settings, percent)
  const tooltip = `${tooltipFor(snapshot, keySource)}\nUpdated ${formatRelative(snapshot.fetchedAt)}`
  return { text, tone, tooltip }
}

/**
 * The plan limit drives the bar: the weekly budget on current plans, the
 * five-hour window or the request counter on older ones. The search limit
 * only blocks searches, so it is the primary window only when nothing else is
 * reported.
 */
function primaryWindow(snapshot: Snapshot): UsageWindow | null {
  const windows = snapshot.windows
  return windows.weekly ?? windows.five_hour ?? windows.requests ?? windows.search_hourly ?? null
}

function toneFor(percent: number | null): Tone {
  if (percent === null) return 'neutral'
  if (percent >= 90) return 'danger'
  if (percent >= 75) return 'warning'
  return 'neutral'
}

function statusText(settings: PluginSettings, percent: number | null): string {
  if (percent === null) return 'Synthetic'
  return settings.display === 'remaining'
    ? `Synthetic ${formatPercent(100 - percent)} left`
    : `Synthetic ${formatPercent(percent)}`
}

function tooltipFor(snapshot: Snapshot, keySource: KeySource): string {
  const heading = keySource === 'opencode' ? 'Synthetic · key from OpenCode' : 'Synthetic'
  const lines = [heading]
  for (const window of Object.values(snapshot.windows)) lines.push(windowLine(window))
  return lines.join('\n')
}

function windowLine(window: UsageWindow): string {
  const parts: string[] = []
  if (window.used !== null && window.limit !== null && window.limit > 0) {
    parts.push(`${formatNumber(window.used)} of ${formatNumber(window.limit)} requests`)
  } else if (window.usedPercent !== null) {
    parts.push(`${formatPercent(window.usedPercent)} used (${formatPercent(100 - window.usedPercent)} left)`)
  }
  if (window.regenPercent !== null && window.regenPercent > 0) {
    // A refilling budget: say how much comes back and when, not "resets".
    const when = formatIn(window.resetAt)
    parts.push(when !== null ? `+${formatPercent(window.regenPercent)} ${when}` : `+${formatPercent(window.regenPercent)} due`)
  } else {
    const reset = formatUntil(window.resetAt)
    if (reset !== null) parts.push(reset)
  }
  return parts.length > 0 ? `${window.title}: ${parts.join(' · ')}` : window.title
}
