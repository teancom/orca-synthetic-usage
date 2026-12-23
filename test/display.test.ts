import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchQuota, normalizeQuotaPayload } from '../src/synthetic.ts'
import { initialPaint, paintFor, refreshButtonPaint, unconfiguredPaint } from '../src/display.ts'
import type { PluginSettings, Snapshot, UsageWindow } from '../src/protocol.ts'

const HOUR_MS = 3_600_000

/** A live-shaped payload: 31% of the weekly budget used, 40 of 250 searches this hour. */
function livePayload(percentRemaining = 68.97): unknown {
  return {
    subscription: { limit: 500, requests: 0, renewsAt: new Date(Date.now() + 5 * HOUR_MS).toISOString() },
    search: { hourly: { limit: 250, requests: 40, renewsAt: new Date(Date.now() + HOUR_MS / 2).toISOString() } },
    planWeeklyLimit: {
      nextRegenAt: new Date(Date.now() + 3 * HOUR_MS).toISOString(),
      percentRemaining,
      nextRegenPercent: 2
    }
  }
}

function makeSettings(overrides: Partial<PluginSettings> = {}): PluginSettings {
  return {
    apiKey: 'syn_key',
    refreshMinutes: 5,
    display: 'used',
    openCodeUrl: '',
    openCodePassword: '',
    ...overrides
  }
}

/** Build an ok snapshot through the real fetch + normalizer. */
async function okSnapshot(payload: unknown = livePayload()): Promise<Snapshot> {
  return fetchQuota('syn_key', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }) })
}

async function errorSnapshot(error: string): Promise<Snapshot> {
  const base = await fetchQuota('syn_key', {
    fetchImpl: async () => ({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) })
  })
  return { ...base, error }
}

/** An ok snapshot straight from the normalizer or hand-built windows, bypassing fetchQuota's empty-window guard. */
function snapshotWith(windows: Record<string, UsageWindow>): Snapshot {
  return { ok: true, configured: true, error: null, fetchedAt: Date.now(), retryAfterMs: null, windows }
}

test('unconfigured paint asks for the API key and mentions the OpenCode fallback', () => {
  const paint = unconfiguredPaint()
  assert.equal(paint.text, 'Synthetic · set key')
  assert.equal(paint.tone, 'neutral')
  assert.match(paint.tooltip, /Settings → Plugins → Synthetic Usage/)
  assert.match(paint.tooltip, /OpenCode/)
  assert.ok(paint.tooltip.length <= 256) // Orca's tooltip limit

  assert.equal(initialPaint(false).text, 'Synthetic · set key')
  assert.equal(initialPaint(true).text, 'Synthetic …')
})

test('normal paint: weekly percent used, tooltip lists every window', async () => {
  const paint = paintFor(makeSettings(), await okSnapshot(), null)
  assert.equal(paint.text, 'Synthetic 31%')
  assert.equal(paint.tone, 'neutral')
  assert.match(paint.tooltip, /^Synthetic\n/)
  assert.match(paint.tooltip, /^Weekly: 31% used \(69% left\) · \+2% in 3h$/m)
  assert.match(paint.tooltip, /^Search \(hourly\): 40 of 250 requests · resets in 30m$/m)
  assert.ok(!paint.tooltip.includes('Requests:')) // retired counter is not shown
  assert.match(paint.tooltip, /Updated just now$/)
  assert.ok(paint.tooltip.length <= 256)
})

test('normal paint: remaining display mode', async () => {
  const paint = paintFor(makeSettings({ display: 'remaining' }), await okSnapshot(), null)
  assert.equal(paint.text, 'Synthetic 69% left')
})

test('normal paint: a nearly empty budget keeps a decimal', async () => {
  const snapshot = await okSnapshot(livePayload(0.4))
  assert.equal(paintFor(makeSettings({ display: 'remaining' }), snapshot, null).text, 'Synthetic 0.4% left')
  assert.equal(paintFor(makeSettings(), snapshot, null).tone, 'danger')
})

test('paint tones: warning at 75, danger at 90', async () => {
  const toneAt = async (usedPercent: number): Promise<string> =>
    paintFor(makeSettings(), await okSnapshot(livePayload(100 - usedPercent)), null).tone
  assert.equal(await toneAt(74.5), 'neutral')
  assert.equal(await toneAt(75), 'warning')
  assert.equal(await toneAt(89.5), 'warning')
  assert.equal(await toneAt(90), 'danger')
})

test('paint: an exhausted weekly budget shows the out state in danger', async () => {
  const paint = paintFor(makeSettings(), await okSnapshot(livePayload(0)), null)
  assert.equal(paint.text, 'Synthetic · out')
  assert.equal(paint.tone, 'danger')
})

test('paint: the search limit does not drive the bar when a plan limit exists', async () => {
  const payload = {
    planWeeklyLimit: { percentRemaining: 90 },
    search: { hourly: { limit: 250, requests: 250 } }
  }
  const paint = paintFor(makeSettings(), await okSnapshot(payload), null)
  assert.equal(paint.text, 'Synthetic 10%')
  assert.equal(paint.tone, 'neutral')
})

test('paint: search alone becomes the primary window', async () => {
  const paint = paintFor(makeSettings(), await okSnapshot({ search: { hourly: { limit: 100, requests: 80 } } }), null)
  assert.equal(paint.text, 'Synthetic 80%')
  assert.equal(paint.tone, 'warning')
})

test('paint: no API key wins over everything', async () => {
  const snapshot = await okSnapshot()
  assert.equal(paintFor(makeSettings({ apiKey: '' }), snapshot, snapshot).text, 'Synthetic · set key')
})

test('paint: error with a cached snapshot keeps the last good text', async () => {
  const lastGood = await okSnapshot()
  const paint = paintFor(makeSettings(), await errorSnapshot('API error: 500'), lastGood)
  assert.equal(paint.text, 'Synthetic 31%')
  assert.equal(paint.tone, 'neutral')
  assert.match(paint.tooltip, /⚠ API error: 500 · updated just now/)
})

test('paint: error without a cached snapshot shows offline', async () => {
  const paint = paintFor(makeSettings(), await errorSnapshot('Request timed out'), null)
  assert.equal(paint.text, 'Synthetic · offline')
  assert.equal(paint.tone, 'warning')
  assert.match(paint.tooltip, /^Request timed out\nClick to retry\.$/)
})

test('paint: a blank error message falls back to "Request failed"', async () => {
  const offline = paintFor(makeSettings(), await errorSnapshot(''), null)
  assert.match(offline.tooltip, /^Request failed\nClick to retry\.$/)
  const withCache = paintFor(makeSettings(), await errorSnapshot(''), await okSnapshot())
  assert.match(withCache.tooltip, /⚠ Request failed · updated just now/)
})

test('paint: tooltip labels where the key came from', async () => {
  const snapshot = await okSnapshot()
  assert.match(paintFor(makeSettings(), snapshot, null, 'opencode').tooltip, /^Synthetic · key from OpenCode\n/)
  assert.match(paintFor(makeSettings(), snapshot, null, 'setting').tooltip, /^Synthetic\n/)
})

test('paint: a regeneration that is already due says so', () => {
  const windows = normalizeQuotaPayload({
    planWeeklyLimit: { percentRemaining: 50, nextRegenPercent: 2, nextRegenAt: new Date(Date.now() - 60_000).toISOString() }
  })
  assert.match(paintFor(makeSettings(), snapshotWith(windows), null).tooltip, /^Weekly: 50% used \(50% left\) · \+2% due$/m)
})

test('paint: overdue and unknown resets render', () => {
  const overdue = normalizeQuotaPayload({ search: { hourly: { limit: 10, requests: 1, renewsAt: Math.floor(Date.now() / 1000) - 60 } } })
  assert.match(paintFor(makeSettings(), snapshotWith(overdue), null).tooltip, /Search \(hourly\): 1 of 10 requests · reset overdue/)

  const unknown = normalizeQuotaPayload({ planWeeklyLimit: { percentRemaining: 50 } })
  assert.match(paintFor(makeSettings(), snapshotWith(unknown), null).tooltip, /^Weekly: 50% used \(50% left\)$/m)
})

test('paint: nothing computable renders the bare label', () => {
  const windows = normalizeQuotaPayload({ planWeeklyLimit: {} })
  const paint = paintFor(makeSettings(), snapshotWith(windows), null)
  assert.equal(paint.text, 'Synthetic')
  assert.equal(paint.tone, 'neutral')
  assert.match(paint.tooltip, /^Weekly$/m)
  assert.equal(paintFor(makeSettings(), snapshotWith({}), null).text, 'Synthetic')
})

test('refreshButtonPaint: highlights while refreshing and resets when idle', () => {
  assert.deepEqual(refreshButtonPaint(false), { tone: 'neutral', tooltip: 'Refresh Synthetic usage' })
  assert.deepEqual(refreshButtonPaint(true), { tone: 'accent', tooltip: 'Refreshing Synthetic usage…' })
})
