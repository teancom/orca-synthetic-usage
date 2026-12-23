/** Colour of a status bar item, as accepted by `statusBar.update`. */
export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

/** Whether the status bar shows how much of the budget is used or how much is left. */
export type DisplayMode = 'used' | 'remaining'

/**
 * One usage window, normalized from the Synthetic quota response.
 * Every field is always present (null where unknown) so a snapshot survives
 * JSON.stringify round-trips through `storage` losslessly and is assignable
 * to the host's `JsonValue`.
 */
export type UsageWindow = {
  /** 'weekly' | 'five_hour' | 'search_hourly' | 'requests' */
  key: string
  /** Label shown in the tooltip. */
  title: string
  /** 0–100, or null when the response does not expose enough to compute it. */
  usedPercent: number | null
  /** Epoch ms of the next reset (or the next refill step for the weekly budget); null when unknown. */
  resetAt: number | null
  /**
   * For a budget that refills in steps (the weekly budget): the percentage
   * points restored at `resetAt`. Null for windows that reset fully.
   */
  regenPercent: number | null
  /** Raw used count (requests), when the API reports one. */
  used: number | null
  /** Raw limit (requests), when the API reports one. */
  limit: number | null
}

/** The last answer from the Synthetic quota API, success or failure. */
export type Snapshot = {
  ok: boolean
  /** An API key is present (always true from fetchQuota; the worker checks the key itself). */
  configured: boolean
  /** Human-readable, safe to show; never contains the API key. */
  error: string | null
  /** Epoch ms of the fetch attempt. */
  fetchedAt: number
  /** Windows in display order (weekly budget first). */
  windows: Record<string, UsageWindow>
  /** From a 429 Retry-After header, in ms; null otherwise. */
  retryAfterMs: number | null
}

/** Plugin settings as declared in `contributes.settings`. */
export type PluginSettings = {
  apiKey: string
  refreshMinutes: number
  display: DisplayMode
  /** Optional running OpenCode server to borrow the Synthetic key from. */
  openCodeUrl: string
  openCodePassword: string
}

/** Where the API key the worker uses came from. */
export type KeySource = 'setting' | 'opencode'

/** What the worker paints into the status bar item. */
export type StatusBarPaint = {
  text: string
  tone: Tone
  tooltip: string
}

/** What the worker paints into the refresh icon status bar item. */
export type RefreshButtonPaint = {
  tone: Tone
  tooltip: string
}

/** Type guard for snapshots read back from `storage` (they went through JSON). */
export function isSnapshot(value: unknown): value is Snapshot {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.ok === 'boolean' &&
    typeof candidate.fetchedAt === 'number' &&
    typeof candidate.windows === 'object' &&
    candidate.windows !== null
  )
}
