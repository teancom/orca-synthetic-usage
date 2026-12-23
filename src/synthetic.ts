import type { Snapshot, UsageWindow } from './protocol.ts'

export const SYNTHETIC_QUOTA_URL = 'https://api.synthetic.new/v2/quotas'

const DEFAULT_TIMEOUT_MS = 15_000

/** Minimal shape of `fetch`'s response, so tests can stub it. The real Response satisfies it. */
export type FetchResponseLike = {
  ok: boolean
  status: number
  headers?: { get(name: string): string | null }
  json: () => Promise<unknown>
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<FetchResponseLike>

export type FetchDeps = {
  fetchImpl?: FetchLike
  timeoutMs?: number
  now?: () => number
}

/** Response keys this normalizer understands; used to spot a `{ data: {...} }` wrapper. */
const KNOWN_KEYS = ['planWeeklyLimit', 'weeklyTokenLimit', 'rollingFiveHourLimit', 'search', 'subscription']

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Accepts epoch seconds, epoch ms, or an ISO string; returns epoch ms. */
export function toTimestamp(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return value < 1e12 ? value * 1000 : value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return null
    if (/^\d+(\.\d+)?$/.test(trimmed)) return toTimestamp(Number(trimmed))
    const parsed = Date.parse(trimmed)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

/**
 * The weekly budget. Current plans report only percentages:
 * `{ percentRemaining, nextRegenPercent, nextRegenAt }` — the budget refills
 * by `nextRegenPercent` points at `nextRegenAt` rather than resetting fully.
 * `percentRemaining` is in percentage points (0.5 means half a percent).
 */
function weeklyWindow(source: Record<string, unknown>): UsageWindow {
  const percentRemaining = toNumber(source.percentRemaining)
  const counter = counterWindow('weekly', 'Weekly', source)
  return {
    ...counter,
    usedPercent: percentRemaining !== null ? clampPercent(100 - percentRemaining) : counter.usedPercent,
    resetAt: toTimestamp(source.nextRegenAt) ?? counter.resetAt,
    regenPercent: toNumber(source.nextRegenPercent)
  }
}

/** A request counter that resets fully: `{ limit, requests, renewsAt }`. */
function counterWindow(key: string, title: string, source: Record<string, unknown>): UsageWindow {
  const limit = toNumber(source.limit)
  const used = toNumber(source.requests) ?? toNumber(source.used)
  const usedPercent = limit !== null && limit > 0 && used !== null ? clampPercent((used / limit) * 100) : null
  return {
    key,
    title,
    usedPercent,
    resetAt: toTimestamp(source.renewsAt) ?? toTimestamp(source.resetAt),
    regenPercent: null,
    used,
    limit
  }
}

/**
 * Pure normalizer for the Synthetic `/v2/quotas` payload. Never throws; an
 * unusable payload simply yields no windows (the caller turns that into an
 * error snapshot).
 *
 *  - `planWeeklyLimit` (or the older `weeklyTokenLimit`): the weekly budget, the plan's main limit.
 *  - `rollingFiveHourLimit`: older plans only; a five-hour request window.
 *  - `search.hourly`: the separate search request limit.
 *  - `subscription`: a retired counter that stays at 0 on current plans, so it
 *    is only used when nothing else is present.
 */
export function normalizeQuotaPayload(payload: unknown): Record<string, UsageWindow> {
  let root = asObject(payload)
  const wrapped = asObject(root?.data)
  if (root !== null && wrapped !== null && !KNOWN_KEYS.some((key) => key in root!)) root = wrapped
  const windows: Record<string, UsageWindow> = {}
  if (root === null) return windows

  const weekly = asObject(root.planWeeklyLimit) ?? asObject(root.weeklyTokenLimit)
  if (weekly !== null) windows.weekly = weeklyWindow(weekly)

  const fiveHour = asObject(root.rollingFiveHourLimit)
  if (fiveHour !== null) windows.five_hour = counterWindow('five_hour', '5-hour', fiveHour)

  const search = asObject(asObject(root.search)?.hourly)
  if (search !== null) windows.search_hourly = counterWindow('search_hourly', 'Search (hourly)', search)

  const subscription = asObject(root.subscription)
  if (subscription !== null && windows.weekly === undefined && windows.five_hour === undefined) {
    windows.requests = counterWindow('requests', 'Requests', subscription)
  }

  return windows
}

function parseRetryAfterMs(value: string | null): number | null {
  if (value === null || value.trim() === '') return null
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return seconds >= 0 ? Math.round(seconds * 1000) : null
  const date = Date.parse(value)
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now())
}

/**
 * Fetches and normalizes the quota. Never throws: every failure mode becomes a
 * Snapshot with ok: false and a human-readable error (never containing the key).
 */
export async function fetchQuota(apiKey: string, deps: FetchDeps = {}): Promise<Snapshot> {
  const fetchImpl = (deps.fetchImpl ?? fetch) as FetchLike
  const now = deps.now ?? Date.now
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const failed = (error: string, retryAfterMs: number | null = null): Snapshot => ({
    ok: false,
    configured: true,
    error,
    fetchedAt: now(),
    windows: {},
    retryAfterMs
  })

  try {
    const response = await fetchImpl(SYNTHETIC_QUOTA_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'Accept-Encoding': 'identity'
      },
      signal: timeoutSignal
    })

    if (!response.ok) {
      return failed(
        response.status === 401 || response.status === 403
          ? 'API key rejected — replace it in Settings'
          : `API error: ${response.status}`,
        parseRetryAfterMs(response.headers?.get('retry-after') ?? null)
      )
    }

    const windows = normalizeQuotaPayload(await response.json())
    if (Object.keys(windows).length === 0) return failed('No quota data in response')
    return { ok: true, configured: true, error: null, fetchedAt: now(), windows, retryAfterMs: null }
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    const message = error instanceof Error ? error.message : 'Request failed'
    return failed(
      timeoutSignal.aborted || name === 'TimeoutError' || name === 'AbortError'
        ? 'Request timed out'
        : name === 'SyntaxError'
          ? 'Invalid response from provider'
          : message === '' ? 'Request failed' : message
    )
  }
}
