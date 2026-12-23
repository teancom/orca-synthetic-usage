# Synthetic Usage — Orca Plugin Design

A plugin that shows Synthetic plan usage as an item in Orca's status bar and refreshes it in the background.

This plugin is a port of [orca-neuralwatt-usage](https://github.com/rzkmak/orca-neuralwatt-usage). The Orca side is carried over unchanged:

- a `trusted-worker` with `main` and status bar items, which keeps the worker running while the plugin is enabled
- a `setTimeout` poll loop with jitter, error backoff and 429 `Retry-After` handling
- entry-only settings migrated into `secrets:own`
- borrowing the key from OpenCode
- the last good snapshot cached in `storage:own`

The upstream DESIGN.md explains those choices in detail. This document covers what is specific to Synthetic.

- **Sources:**
  - Live response from `GET https://api.synthetic.new/v2/quotas` (2026-12-23)
  - CodexBar's Synthetic notes: https://github.com/steipete/CodexBar/blob/main/docs/synthetic.md
  - ai-usagebar's switch to the weekly budget: https://github.com/akitaonrails/ai-usagebar/pull/517
  - Orca manifest reference: https://github.com/stablyai/orca/blob/main/docs/reference/plugin-manifest.md

---

## 1. Synthetic API contract

### Request

```
GET https://api.synthetic.new/v2/quotas
Authorization: Bearer <apiKey>
Accept: application/json
Timeout: 15 s
```

(`/v1/quotas` returns 404.)

### Response (current plans, observed live)

```jsonc
{
  "subscription":    { "limit": 500, "requests": 0, "renewsAt": "<iso>" },      // retired counter, stays at 0
  "search":          { "hourly": { "limit": 250, "requests": 0, "renewsAt": "<iso>" } },
  "planWeeklyLimit": { "nextRegenAt": "<iso>", "percentRemaining": 100, "nextRegenPercent": 2 }
}
```

Synthetic dropped the five-hour request window. The plan is now limited by a weekly budget that **refills in steps**: `nextRegenPercent` points come back at `nextRegenAt`. It does not reset all at once. On percentage-only plans the API reports no credit amounts and no plan tier.

### Normalization (`src/synthetic.ts`)

| Response field | Window key | How it is read |
| --- | --- | --- |
| `planWeeklyLimit` (older name `weeklyTokenLimit`) | `weekly` | `usedPercent = 100 − percentRemaining`, clamped 0–100. `percentRemaining` is in percentage points (0.5 means half a percent). `resetAt = nextRegenAt`, `regenPercent = nextRegenPercent`. If a plan reports counts instead (`limit` / `requests`), those are used. |
| `rollingFiveHourLimit` | `five_hour` | Older plans only. Counter: `requests / limit`, `resetAt = renewsAt`. |
| `search.hourly` | `search_hourly` | Counter, as above. |
| `subscription` | `requests` | Counter. Used **only** when neither a weekly nor a five-hour window exists, because on current plans it permanently reads 0, which would pin the bar at 0%. |

- A `{ data: { … } }` wrapper is unwrapped when the root has none of the known keys.
- Timestamps may be epoch seconds, epoch ms or ISO strings.
- A response that yields no windows is an error ("No quota data in response"), not an empty success.
- 401 and 403 mean "API key rejected — replace it in Settings". Any other non-OK status becomes `API error: <status>`.

---

## 2. Data model (`src/protocol.ts`)

```ts
type UsageWindow = {
  key: string                 // 'weekly' | 'five_hour' | 'search_hourly' | 'requests'
  title: string
  usedPercent: number | null
  resetAt: number | null      // next reset, or the next refill step for the weekly budget
  regenPercent: number | null // refill size for a stepwise budget; null for windows that reset fully
  used: number | null         // request counts, when reported
  limit: number | null
}

type Snapshot = { ok, configured, error, fetchedAt, windows, retryAfterMs }
type DisplayMode = 'used' | 'remaining'
type KeySource = 'setting' | 'opencode'
```

NeuralWatt's credit, overage and spend-cap fields are gone; Synthetic reports none of them.

---

## 3. Status bar (`src/display.ts`)

- **Primary window** is the plan limit: `weekly`, else `five_hour`, else `requests`. The search limit only blocks searches, so it drives the bar only when nothing else is reported.
- **Text:** `Synthetic 31%` (used, the default) or `Synthetic 69% left`. Values between 0 and 1 keep one decimal (`0.4% left`), so a nearly empty budget never reads as 0%.
- **Colour:** neutral below 75% used, warning from 75%, danger from 90%. At 100% used the text becomes `Synthetic · out` in danger.
- **Tooltip:** one line per window, kept under Orca's 256-character tooltip limit:
  ```
  Synthetic · key from OpenCode
  Weekly: 31% used (69% left) · +2% in 3h
  Search (hourly): 40 of 250 requests · resets in 30m
  Updated just now
  ```
  A stepwise budget says how much comes back and when (`+2% in 3h`, or `+2% due` once that time has passed) instead of "resets in".
- The icon is `gauge`, chosen from Orca's fixed list of status bar icon names.

---

## 4. Where the key comes from (`src/main.ts`)

Evaluated on every refresh:

1. A key pasted into Settings, moved into the encrypted secret store and cleared from the field, or the key already in that store.
2. OpenCode (provider id `synthetic`): the configured server's `GET /api/credential`, then `opencode auth export` (cached for 60 s), then the legacy `auth.json`.

**Synthetic: Forget stored API key** clears the stored key only; the OpenCode credential belongs to OpenCode.

The plugin deliberately does not read a `SYNTHETIC_API_KEY` environment variable. Orca's worker only inherits shell variables when Orca is launched from that shell, so that source was unreliable.

---

## 5. Security notes

- The upstream security review applies unchanged to the secret store, the OpenCode password and the export handling.
- The key travels only over TLS to `api.synthetic.new`. Error strings are fixed messages or status codes; a test asserts that the snapshot never contains the key.

---

## 6. Open questions

- **Credit amounts.** `weeklyTokenLimit` on usage-based plans reportedly carries credit figures, but their field names aren't documented and none were observed. The normalizer accepts generic `limit` / `requests` / `used` counts and otherwise relies on `percentRemaining`.
- **Plan tier.** The API exposes no tier (Go / Standard / Big), so none is shown.
- **Cover image.** The upstream plugin had a NeuralWatt-branded cover; this port ships only an icon. `cover` is optional in the manifest.
