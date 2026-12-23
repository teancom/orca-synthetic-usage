# Synthetic Usage for Orca

An [Orca plugin](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md) that shows your [Synthetic](https://synthetic.new/) plan usage as an item in **Orca's status bar** (bottom of the window) and refreshes itself in the background. Design details are in [DESIGN.md](./DESIGN.md).

```bash
◔ Synthetic 31%  ↻   ← green until 75%, amber to 90%, red above; click ↻ to refresh
```

Adapted from [orca-neuralwatt-usage](https://github.com/rzkmak/orca-neuralwatt-usage) by @rzkmak. The poll loop, key storage and OpenCode key borrowing are carried over unchanged; the API client, normalizer and status bar text are new.

## Install (development)

```bash
orca plugin dev watch .        # from this folder; approves on first load
# or, without a terminal:
# Settings → Plugins → Turn on plugins → Development folders… → add this folder
```

The `orca` CLI ships inside the app: `/Applications/Orca.app/Contents/Resources/bin/orca`.

## Configure

The plugin looks for a key in this order and uses the first one it finds:

1. **Settings → Plugins → Synthetic Usage → API key.** The field is **entry-only**: on the next refresh the key is moved into the encrypted secret store (macOS Keychain) and the field is cleared. Paste a new value any time to replace the key.
2. **OpenCode**, if you've connected Synthetic there: a running OpenCode server (the **OpenCode server URL** setting, optionally with `?password=…`), then `opencode auth export`, then OpenCode's legacy `~/.local/share/opencode/auth.json`.

Optional: refresh interval (1–60 min, default 5), and whether the bar shows the percent of the weekly budget **used** (default) or **left**.

The key is sent only to `https://api.synthetic.new/v2/quotas` as a Bearer token and never appears in logs, errors or tooltips. When the key is borrowed, the tooltip says "key from OpenCode".

## What it shows

Synthetic's current plans are limited by a **weekly budget that refills in steps** (for example +2% every few hours) rather than resetting all at once. The status bar shows that budget; the tooltip adds the next refill and the separate hourly search limit:

```bash
Synthetic
Weekly: 31% used (69% left) · +2% in 3h
Search (hourly): 40 of 250 requests · resets in 30m
Updated just now
```

Older plans that still report a five-hour request window show that window instead. The API also returns a `subscription` request counter that Synthetic has retired (it stays at 0); it is ignored unless nothing else is reported.

## Status bar states

| State | Text | Colour |
| --- | --- | --- |
| No API key | `Synthetic · set key` | neutral |
| Fetching (no cache yet) | `Synthetic …` | neutral |
| Normal | `Synthetic 31%` or `Synthetic 69% left` | neutral / warning (≥75% used) / danger (≥90% used) |
| Weekly budget used up | `Synthetic · out` | danger |
| Request failed, no cache | `Synthetic · offline` | warning |
| Request failed, cache exists | last good text | unchanged (error noted in tooltip) |

**Click** the refresh icon (or the usage item itself) to refresh immediately.

## Commands

| Command | What it does |
| --- | --- |
| **Synthetic: Refresh usage now** | Immediate refresh (also bound to clicking the status bar item) |
| **Synthetic: Forget stored API key** | Removes the stored credentials (the Keychain entries and any plain fallback), then looks for a key again; OpenCode may still supply one |

## Where is the key stored?

| Source | Location |
| --- | --- |
| Pasted API key | macOS Keychain via Orca's encrypted secret store (`secrets:own`); the Settings field is cleared automatically |
| OpenCode server password | macOS Keychain (same migration; a `?password=` in the server URL is stripped too) |
| OpenCode credential | Held by OpenCode; read on demand and kept in memory only |
| Cached usage snapshot | `plugins-data/<owner>.synthetic-usage/storage.json`, usage numbers only, no key |

If the encrypted store is unavailable (some Linux setups), a pasted key stays in plain settings so the plugin keeps working; the log says so.

## Development

```bash
npm install
npm test                              # unit + worker integration tests with a mock Orca host
orca plugin validate .                # strict manifest checks
orca plugin types .                   # writes Orca typings + tsconfig into .orca/types
npx -p typescript tsc --noEmit -p .   # type-check against those typings
orca plugin dev watch . --check       # load into Orca, hot-reload, log panels/worker
orca plugin shot . --status-bar       # capture the status bar exactly as Orca draws it
```

The icon is rendered from `design/icon.svg` with `sips`:

```bash
sips -s format png -z 256 256 design/icon.svg --out assets/icon.png
```

## Files

| File | Purpose |
| --- | --- |
| `orca-plugin.json` | Manifest: 2 status bar items, 2 commands, 5 settings, capabilities (`settings:own`, `storage:own`, `secrets:own`) |
| `src/main.ts` | Worker entry: poll loop, key lookup + Keychain migration, status bar paint, commands, settings listener |
| `src/synthetic.ts` | API client + response normalizer (no Orca imports) |
| `src/opencodeauth.ts` | Borrowing the key from OpenCode (server, `auth export`, legacy `auth.json`) |
| `src/display.ts` | Status bar text, colour and tooltip |
| `src/schedule.ts` | Poll interval, jitter, error backoff |
| `src/settings.ts` | Settings normalization, bounds and defaults |
| `src/format.ts` | Percent, number and relative-time helpers |
| `src/protocol.ts` | Shared types + the storage snapshot type guard |
| `test/` | `node --test` suites for each module, plus a worker integration suite (mock Orca host + mock timers) |

## License

[MIT](./LICENSE)
