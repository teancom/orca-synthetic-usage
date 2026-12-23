import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchQuota, normalizeQuotaPayload, SYNTHETIC_QUOTA_URL, toTimestamp } from '../src/synthetic.ts'
import type { FetchLike, FetchResponseLike } from '../src/synthetic.ts'

/** The shape `GET /v2/quotas` returned live on a current (weekly budget) plan. */
const livePayload = {
  subscription: { limit: 500, requests: 0, renewsAt: '2030-01-01T05:00:00.000Z' },
  search: { hourly: { limit: 250, requests: 40, renewsAt: '2030-01-01T01:00:00.000Z' } },
  planWeeklyLimit: { nextRegenAt: '2030-01-01T03:00:00.000Z', percentRemaining: 68.97, nextRegenPercent: 2 }
}

function stubResponse(body: unknown, status = 200, retryAfter: string | null = null): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? retryAfter : null) },
    json: async () => body
  }
}

function stubFetch(response: FetchResponseLike | Error): FetchLike {
  return async () => {
    if (response instanceof Error) throw response
    return response
  }
}

const NOW = 1_700_000_000_000

test('normalize: live payload yields weekly and search windows, ignoring the retired subscription counter', () => {
  const windows = normalizeQuotaPayload(livePayload)
  assert.deepEqual(Object.keys(windows), ['weekly', 'search_hourly'])

  const weekly = windows.weekly!
  assert.equal(weekly.title, 'Weekly')
  assert.ok(Math.abs((weekly.usedPercent ?? 0) - 31.03) < 1e-9)
  assert.equal(weekly.regenPercent, 2)
  assert.equal(weekly.resetAt, Date.parse('2030-01-01T03:00:00.000Z'))
  assert.equal(weekly.used, null)
  assert.equal(weekly.limit, null)

  const search = windows.search_hourly!
  assert.equal(search.title, 'Search (hourly)')
  assert.equal(search.usedPercent, 16)
  assert.equal(search.used, 40)
  assert.equal(search.limit, 250)
  assert.equal(search.regenPercent, null)
  assert.equal(search.resetAt, Date.parse('2030-01-01T01:00:00.000Z'))
})

test('normalize: percentRemaining is percentage points, clamped', () => {
  assert.ok(Math.abs((normalizeQuotaPayload({ planWeeklyLimit: { percentRemaining: 0.5 } }).weekly!.usedPercent ?? 0) - 99.5) < 1e-9)
  assert.equal(normalizeQuotaPayload({ planWeeklyLimit: { percentRemaining: 0 } }).weekly!.usedPercent, 100)
  assert.equal(normalizeQuotaPayload({ planWeeklyLimit: { percentRemaining: 120 } }).weekly!.usedPercent, 0)
  assert.equal(normalizeQuotaPayload({ planWeeklyLimit: { percentRemaining: -3 } }).weekly!.usedPercent, 100)
  assert.equal(normalizeQuotaPayload({ planWeeklyLimit: { percentRemaining: '25' } }).weekly!.usedPercent, 75)
})

test('normalize: the older weeklyTokenLimit name is read as the weekly budget', () => {
  const windows = normalizeQuotaPayload({ weeklyTokenLimit: { percentRemaining: 90, nextRegenPercent: 2 } })
  assert.equal(windows.weekly?.usedPercent, 10)
})

test('normalize: a weekly budget reported as counts falls back to them', () => {
  const windows = normalizeQuotaPayload({ planWeeklyLimit: { limit: 200, requests: 50, renewsAt: 1_893_456_000 } })
  assert.equal(windows.weekly?.usedPercent, 25)
  assert.equal(windows.weekly?.resetAt, 1_893_456_000_000)
  assert.equal(windows.weekly?.regenPercent, null)
})

test('normalize: older five-hour window replaces the subscription counter too', () => {
  const windows = normalizeQuotaPayload({
    rollingFiveHourLimit: { limit: 100, requests: 25, renewsAt: '2030-01-01T05:00:00Z' },
    subscription: { limit: 500, requests: 0 }
  })
  assert.deepEqual(Object.keys(windows), ['five_hour'])
  assert.equal(windows.five_hour?.title, '5-hour')
  assert.equal(windows.five_hour?.usedPercent, 25)
})

test('normalize: subscription counter is used only when nothing else is reported', () => {
  const windows = normalizeQuotaPayload({ subscription: { limit: 500, requests: 125, renewsAt: '2030-01-01T05:00:00Z' } })
  assert.deepEqual(Object.keys(windows), ['requests'])
  assert.equal(windows.requests?.usedPercent, 25)
})

test('normalize: a { data: … } wrapper is unwrapped', () => {
  const windows = normalizeQuotaPayload({ data: livePayload })
  assert.deepEqual(Object.keys(windows), ['weekly', 'search_hourly'])
})

test('normalize: counters with zero, negative or missing limits yield no percent', () => {
  assert.equal(normalizeQuotaPayload({ search: { hourly: { limit: 0, requests: 5 } } }).search_hourly?.usedPercent, null)
  assert.equal(normalizeQuotaPayload({ search: { hourly: { limit: -5, requests: 5 } } }).search_hourly?.usedPercent, null)
  assert.equal(normalizeQuotaPayload({ search: { hourly: { limit: 100 } } }).search_hourly?.usedPercent, null)
  assert.equal(normalizeQuotaPayload({ search: { hourly: { limit: 100, requests: 150 } } }).search_hourly?.usedPercent, 100)
})

test('normalize: an unusable payload yields no windows', () => {
  assert.deepEqual(normalizeQuotaPayload(null), {})
  assert.deepEqual(normalizeQuotaPayload([]), {})
  assert.deepEqual(normalizeQuotaPayload('quota'), {})
  assert.deepEqual(normalizeQuotaPayload({}), {})
  assert.deepEqual(normalizeQuotaPayload({ search: 'none', planWeeklyLimit: [] }), {})
})

test('toTimestamp: epoch seconds, ms, numeric and ISO strings', () => {
  assert.equal(toTimestamp(1_893_456_000), 1_893_456_000_000)
  assert.equal(toTimestamp(1_893_456_000_000), 1_893_456_000_000)
  assert.equal(toTimestamp('1893456000'), 1_893_456_000_000)
  assert.equal(toTimestamp('2030-01-01T00:00:00Z'), Date.parse('2030-01-01T00:00:00Z'))
  assert.equal(toTimestamp(''), null)
  assert.equal(toTimestamp('not a date'), null)
  assert.equal(toTimestamp(undefined), null)
  assert.equal(toTimestamp(Number.POSITIVE_INFINITY), null)
})

test('fetchQuota: success', async () => {
  const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(stubResponse(livePayload)), now: () => NOW })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.error, null)
  assert.equal(snapshot.fetchedAt, NOW)
  assert.equal(snapshot.configured, true)
  assert.ok(snapshot.windows.weekly)
})

test('fetchQuota: sends the bearer token to the v2 quotas endpoint', async () => {
  let seenUrl = ''
  let seenInit: { method?: string; headers?: Record<string, string> } | undefined
  const fetchImpl: FetchLike = async (url, init) => {
    seenUrl = url
    seenInit = init
    return stubResponse(livePayload)
  }
  await fetchQuota('syn_secret', { fetchImpl })
  assert.equal(seenUrl, 'https://api.synthetic.new/v2/quotas')
  assert.equal(seenUrl, SYNTHETIC_QUOTA_URL)
  assert.equal(seenInit?.method, 'GET')
  assert.equal(seenInit?.headers?.Authorization, 'Bearer syn_secret')
  assert.equal(seenInit?.headers?.Accept, 'application/json')
})

test('fetchQuota: 401 and 403 name the API key as the problem', async () => {
  for (const status of [401, 403]) {
    const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(stubResponse({}, status)), now: () => NOW })
    assert.equal(snapshot.ok, false)
    assert.equal(snapshot.error, 'API key rejected — replace it in Settings')
  }
})

test('fetchQuota: other statuses surface the code', async () => {
  const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(stubResponse({}, 502)), now: () => NOW })
  assert.equal(snapshot.error, 'API error: 502')
})

test('fetchQuota: 429 carries Retry-After as retryAfterMs', async () => {
  const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(stubResponse({}, 429, '30')), now: () => NOW })
  assert.equal(snapshot.ok, false)
  assert.equal(snapshot.error, 'API error: 429')
  assert.equal(snapshot.retryAfterMs, 30_000)
})

test('fetchQuota: Retry-After as an HTTP date', async () => {
  const soon = new Date(Date.now() + 60_000).toUTCString()
  const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(stubResponse({}, 429, soon)), now: () => NOW })
  assert.ok((snapshot.retryAfterMs ?? 0) > 0)
})

test('fetchQuota: negative, garbage or absent Retry-After is ignored', async () => {
  for (const header of ['-5', 'soon-ish', null]) {
    const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(stubResponse({}, 429, header)), now: () => NOW })
    assert.equal(snapshot.retryAfterMs, null)
  }
})

test('fetchQuota: timeout', async () => {
  const failure = Object.assign(new Error('terminated'), { name: 'TimeoutError' })
  const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(failure), now: () => NOW })
  assert.equal(snapshot.error, 'Request timed out')
})

test('fetchQuota: invalid JSON', async () => {
  const failure = Object.assign(new Error('Unexpected token'), { name: 'SyntaxError' })
  const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(failure), now: () => NOW })
  assert.equal(snapshot.error, 'Invalid response from provider')
})

test('fetchQuota: network errors keep their message, blank ones say "Request failed"', async () => {
  const named = await fetchQuota('syn_key', { fetchImpl: stubFetch(new Error('getaddrinfo ENOTFOUND')), now: () => NOW })
  assert.equal(named.error, 'getaddrinfo ENOTFOUND')
  const blank = await fetchQuota('syn_key', { fetchImpl: stubFetch(new Error('')), now: () => NOW })
  assert.equal(blank.error, 'Request failed')
})

test('fetchQuota: ok response without quota data is an error', async () => {
  const snapshot = await fetchQuota('syn_key', { fetchImpl: stubFetch(stubResponse({})), now: () => NOW })
  assert.equal(snapshot.ok, false)
  assert.equal(snapshot.error, 'No quota data in response')
})

test('fetchQuota: errors never contain the key', async () => {
  const snapshot = await fetchQuota('syn_secret_value', { fetchImpl: stubFetch(stubResponse({}, 401)), now: () => NOW })
  assert.ok(!JSON.stringify(snapshot).includes('syn_secret_value'))
})
