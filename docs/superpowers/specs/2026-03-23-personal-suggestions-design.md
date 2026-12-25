# Personal Suggestions Database — Design Spec

## Overview

Replace the extension's reliance on live browser API suggestions (`chrome.topSites`, `chrome.bookmarks`) with a self-managed frecency-based suggestion database. The database is seeded once from browser data, then grows organically from user navigations in Asa. An optional Go-based sync service enables automatic backup to any filesystem path.

## Goals

- Personalized, frecency-ranked suggestions based on actual Asa usage
- One-time seed from browser data (topSites, bookmarks, history) via onboarding
- Portable JSON database that can be backed up and used externally
- Optional cross-platform sync service (Go binary) for automatic filesystem writes
- Configurable via command prefix (`set`) in the search bar
- Minimal resource consumption; graceful degradation without the sync service

## Non-Goals

- Recording search queries or command prefix usage (only URLs/direct navigations)
- Real-time sync with browser history after the initial seed
- Cloud sync or multi-device support
- A dedicated settings page (command prefix is sufficient)

---

## 1. Data Model

### Entry

Each entry represents a URL the user has navigated to:

```json
{
  "url": "https://github.com",
  "title": "GitHub",
  "visitCount": 12,
  "lastVisit": 1711152000000,
  "frecency": 847.3,
  "source": "seed"
}
```

| Field        | Type   | Description                                                                 |
|--------------|--------|-----------------------------------------------------------------------------|
| `url`        | string | Full URL. Serves as the dedupe key.                                         |
| `title`      | string | Display label. From page title at seed time or browser suggestion label. For organic visits, derived from the URL hostname (e.g., `github.com` from `https://github.com/user/repo`). Not updated after creation — the initial label persists. |
| `visitCount` | number | Total navigations to this URL via Asa.                                      |
| `lastVisit`  | number | Unix timestamp (ms) of last navigation.                                     |
| `frecency`   | number | Precomputed score: `visitCount * recencyMultiplier`.                        |
| `source`     | string | `"seed"` (from browser import) or `"organic"` (from Asa usage). Informational only. |

### Frecency Calculation

`frecency = visitCount * recencyMultiplier`

Recency multiplier based on age of `lastVisit` (relative to `Date.now()`):
- Less than 24 hours: 100
- Less than 7 days: 70
- Less than 30 days: 50
- Older: 30

Recomputed on each visit.

### Database File

```json
{
  "version": 1,
  "entries": {
    "https://github.com": { ... },
    "https://example.com": { ... }
  },
  "exportedAt": 1711152000000
}
```

Keyed by URL for O(1) lookup on record/upsert. `version` field for future migrations.

### Size Management

Maximum 2000 entries. When the limit is reached on a new insert, the entry with the lowest frecency score is evicted. This keeps localStorage usage well under the ~5MB quota.

---

## 2. Suggestions Module (`scripts/suggestions.js`)

A new IIFE module consistent with the existing codebase pattern.

### Responsibilities

- **Load**: On startup, reads database from `localStorage` key `"asa-suggestions-db"`, parses into an in-memory JS object.
- **Query**: Given a typed string, filters entries where URL or title contains the query (case-insensitive), sorted by frecency descending. Returns top N results (default 6). Results carry `source: "personal"` for display template selection.
- **Record**: On URL navigation via Asa, upserts the entry — increments `visitCount`, updates `lastVisit`, recomputes `frecency`, writes back to localStorage. Title for new organic entries is derived from the URL (strip protocol, extract hostname + path).
- **Seed**: One-time import from `chrome.topSites`, `chrome.bookmarks`, and `chrome.history`. Deduplicates by URL with priority: history data wins (richest visit metadata), then bookmarks (for title), then topSites. Maps browser `visitCount` and `lastVisitTime` to initial frecency scores.
- **Export**: Serializes the database to the JSON file format.
- **Import**: Loads a JSON file and replaces the in-memory database + localStorage.

### Integration with Search Flow

Changes to `fetchSuggestions()` in `search.js`:

1. Call `Suggestions.query(value)` — personal results appear first in the dropdown.
2. Remove the `fetchBrowserSuggestions()` call entirely (data is already in the database).
3. Google suggestions still fetched and appended after personal results, deduped against them.

### Display Templates

Personal suggestion results use `source: "personal"` and render with the existing `t-suggest-browser` template (globe icon + label), since they are URL-based just like the current browser suggestions. The `updateSuggestionDisplay` function's source check changes from `suggest.source === "browser"` to `suggest.source === "browser" || suggest.source === "personal"`.

### Autofill Integration

The existing `tryAutofill()` checks `suggest.source === "browser"`. This check is updated to also include `suggest.source === "personal"`, so personal suggestions participate in URL autofill with the same matching logic (URL prefix match, then title prefix match).

### Recording Navigations

In the `submit` handler in `search.js`, before `window.location.assign(...)`:
- If navigating to a direct URL or autofill completion: call `Suggestions.record(url, title)`. The `title` is taken from the matching suggestion's label if available, otherwise derived from the URL.
- If navigating to a Google search or command prefix: do not record.

---

## 3. Sync Service (Go Binary)

A minimal localhost HTTP server that reads/writes the suggestion database to an arbitrary filesystem path.

### Endpoints

| Method | Path           | Description                                      |
|--------|----------------|--------------------------------------------------|
| GET    | `/health`      | Returns `200 OK`. Extension uses this to detect service availability. |
| GET    | `/suggestions` | Returns the current JSON file contents.          |
| POST   | `/suggestions` | Receives full database JSON, writes to disk.     |
| GET    | `/config`      | Returns current service config.                  |
| PATCH  | `/config`      | Partially updates config at runtime. Missing fields are left unchanged. Writes to `config.json` and applies. |

### Configuration

A `config.json` file next to the binary, created with defaults on first run:

```json
{
  "filePath": "/Users/username/Documents/asa-suggestions.json",
  "port": 19532
}
```

| Field      | Type   | Description                                       |
|------------|--------|---------------------------------------------------|
| `filePath` | string | Absolute path where the database file is written. Tilde (`~`) is not supported — must be a fully resolved path. The `install` subcommand and onboarding UI resolve `~` before writing the config. |
| `port`     | number | Localhost port the server listens on. Default `19532`. |

### Security

- Listens on `127.0.0.1` only — not accessible from the network.
- CORS: the service sets `Access-Control-Allow-Origin: *` but only binds to localhost. Since only local processes can reach it, a permissive CORS header is safe and avoids the complexity of per-user extension ID configuration.
- No authentication (localhost-only is sufficient).

### Cross-Platform Auto-Start

The binary includes subcommands:

- `asa-sync install` — detects OS and registers auto-start:
  - **macOS**: writes a launchd plist to `~/Library/LaunchAgents/com.asa.sync.plist`
  - **Linux**: writes a systemd user service to `~/.config/systemd/user/asa-sync.service`
  - **Windows**: creates a shortcut in the Startup folder (`shell:startup`)
- `asa-sync uninstall` — removes the auto-start registration.
- `asa-sync start` — runs the server (foreground).

### Port Changes

If the port is changed via `PATCH /config`, the service first attempts to bind the new port. If the new port is unavailable (already in use), the service responds with `409 Conflict` and continues on the old port — no change is made. If the bind succeeds, the service responds with `200 OK` and the new port, writes the updated config, and transitions to the new listener. The extension stores the configured port in `asa-settings` in localStorage and uses it for all subsequent requests.

### Build & Distribution

Cross-compiled with `GOOS`/`GOARCH` for:
- `darwin/amd64`, `darwin/arm64`
- `linux/amd64`
- `windows/amd64`

Distributed as standalone binaries (no runtime dependencies).

---

## 4. Onboarding Flow

Triggers when no `asa-suggestions-db` key exists in localStorage.

### Step 1: Welcome

A modal overlay on the new tab page:

> "Asa can learn your frequently visited sites to give you personalized suggestions. Would you like to import your existing browser data?"
>
> **[Import browser data]** / **[Start fresh]**

### Step 2: Browser Seed (if Import chosen)

- Requests `history` as an optional permission (`chrome.permissions.request`), avoiding upfront permission bloat.
- Imports from:
  - `chrome.topSites.get()`
  - `chrome.bookmarks.search({ query: "" })` — limited to first 500 results to avoid performance issues
  - `chrome.history.search({ text: "", maxResults: 1000 })`
- Deduplicates by URL. When the same URL appears in multiple sources, history data takes priority (it has `visitCount` and `lastVisitTime`), then bookmarks (for title), then topSites.
- Maps browser `visitCount` and `lastVisitTime` to initial frecency scores.
- Shows progress indicator and summary: "Imported N entries."

### Step 3: Sync Service Setup (optional)

> "Want to back up your suggestions to a local file? This requires a small background service."
>
> **[Set up sync]** / **[Skip]**

If "Set up sync":
- Shows download links for the Go binary per platform.
- Provides a field to configure the file path.
- Pings `localhost:19532/health` to confirm the service is running.
- Performs an initial export on confirmation.

### Step 4: Done

Sets `asa-onboarding-complete` in localStorage. Dismisses modal. New tab loads normally with suggestions active.

---

## 5. Extension Settings

### `set` Command Prefix

A new `LinkProvider` entry in `config.js`:

```js
{
  id: "settings",
  prefix: "set ",
  icon: () => Icons.settings,  // new settings gear icon
  suggest: (query) => { /* returns matching settings commands */ },
  link: (value) => null  // handled specially — does not navigate
}
```

The `suggest` hook returns the available settings commands filtered by the query. When a settings command is submitted, the form submit handler detects the `settings` provider and calls `Suggestions.handleSettingsCommand(value)` instead of navigating. A brief confirmation message is shown in the suggestion dropdown.

### Available Commands

| Command                     | Description                                         |
|-----------------------------|-----------------------------------------------------|
| `set sync-interval <min>`   | How often to push to the sync service (default: 30) |
| `set sync-path <path>`      | Update the file path on the sync service via `PATCH /config` |
| `set sync-port <port>`      | Update the service port via `PATCH /config` (on the current port), then store the new port locally |
| `set suggestions-reset`     | Clear database, clear `asa-onboarding-complete`, re-trigger onboarding |
| `set suggestions-export`    | Manual export via `chrome.downloads` (no sync service needed) |
| `set suggestions-import`    | Import from a JSON file (file picker)               |

### Behavior

- Typing `set ` shows available commands as suggestions in the dropdown.
- Selecting a command pre-fills the search bar and waits for the value.
- On submit, applies the setting and shows a confirmation in the dropdown.
- Settings stored in `localStorage` under `asa-settings`.

### Sync Behavior

- The extension pushes the database to the sync service **on every URL navigation** (piggybacks on the `record` call). This is reliable because it fires at the moment the user navigates, regardless of tab lifecycle. No background script or timer is needed.
- Additionally, the extension pushes on **new tab open** if the last push was more than `sync-interval` minutes ago (checked via a `lastSyncTime` timestamp in localStorage).
- On startup (new tab open), the extension pings `/health`. If the service is unavailable, sync is silently disabled — no error shown.
- **Startup pull and merge**: when sync is active, the extension pulls from `/suggestions` on startup. Merge strategy: for each URL, take `max(visitCount)` and `max(lastVisit)` from both sources, then recompute `frecency`. This preserves the richest visit history from either source and ensures the frecency score reflects the most recent activity.

---

## 6. Manifest Changes

```json
{
  "permissions": ["geolocation", "topSites", "bookmarks"],
  "optional_permissions": ["history"],
  "host_permissions": [
    "https://api.open-meteo.com/*",
    "https://suggestqueries.google.com/*",
    "http://localhost/*"
  ]
}
```

- `history` moved to `optional_permissions` (requested during onboarding seed only).
- `http://localhost/*` added to `host_permissions` for sync service communication (wildcard port to support configurable port changes).

---

## 7. File Structure Changes

```
asa/
├── scripts/
│   ├── suggestions.js    (NEW - suggestion database module)
│   ├── search.js         (MODIFIED - integrate suggestions, remove fetchBrowserSuggestions)
│   ├── config.js         (MODIFIED - add 'set' command prefix and LinkProvider)
│   ├── icons.js          (MODIFIED - add settings gear icon)
│   └── ...
├── styles/
│   └── components.css    (MODIFIED - onboarding modal styles)
├── index.html            (MODIFIED - add onboarding modal template, load suggestions.js)
├── manifest.json         (MODIFIED - optional_permissions, host_permissions)
└── sync/                 (NEW - Go sync service)
    ├── main.go
    ├── go.mod
    ├── config.go
    ├── server.go
    ├── install.go
    └── Makefile          (cross-compilation targets)
```
