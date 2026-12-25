# Personal Suggestions Database — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace browser API suggestions with a self-managed frecency-based suggestion database, backed by an optional Go sync service for filesystem export.

**Architecture:** A new `Suggestions` IIFE module manages an in-memory database persisted to localStorage. It integrates into the existing search flow, replacing `fetchBrowserSuggestions()`. A separate Go binary provides an HTTP server for reading/writing the database to an arbitrary filesystem path. An onboarding modal handles first-run setup, and a `set` command prefix exposes settings.

**Tech Stack:** Vanilla JavaScript (Chrome Extension APIs), Go (net/http, stdlib only), HTML/CSS

**Spec:** `docs/superpowers/specs/2026-03-23-personal-suggestions-design.md`

---

## File Map

### New Files

| File | Responsibility |
|------|---------------|
| `scripts/suggestions.js` | Suggestion database: load, query, record, seed, export/import, sync, settings commands |
| `sync/main.go` | CLI entrypoint: parses subcommands (`start`, `install`, `uninstall`) |
| `sync/go.mod` | Go module definition |
| `sync/config.go` | Config loading, defaults, saving |
| `sync/server.go` | HTTP server: `/health`, `/suggestions`, `/config` endpoints |
| `sync/install.go` | Cross-platform auto-start registration (launchd, systemd, Windows startup) |
| `sync/Makefile` | Cross-compilation targets |

### Modified Files

| File | Changes |
|------|---------|
| `scripts/icons.js` | Add `settings` gear icon |
| `scripts/config.js` | Add `settings` LinkProvider with `set ` prefix |
| `scripts/search.js` | Replace `fetchBrowserSuggestions` with `Suggestions.query`, update autofill/display source checks, record navigations |
| `scripts/main.js` | Initialize `Suggestions` module, trigger onboarding check |
| `index.html` | Add `<script>` for `suggestions.js`, add onboarding modal template |
| `styles/components.css` | Add onboarding modal styles |
| `manifest.json` | Add `optional_permissions`, update `host_permissions` |

---

## Task 1: Suggestions Module — Core Data Model and Persistence

**Files:**
- Create: `scripts/suggestions.js`

This task builds the foundation: the IIFE module skeleton, database load/save from localStorage, frecency calculation, and the record (upsert) function.

- [ ] **Step 1: Create the module skeleton with load/save**

Create `scripts/suggestions.js`:

```js
/**
 * Suggestions Module
 * Manages a personal frecency-based suggestion database
 */

const Suggestions = (() => {
  const DB_KEY = "asa-suggestions-db"
  const MAX_ENTRIES = 2000

  // In-memory database: { [url]: entry }
  let db = {}

  /**
   * Load database from localStorage into memory
   */
  const load = () => {
    try {
      const raw = localStorage.getItem(DB_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        db = parsed.entries || {}
      }
    } catch {
      db = {}
    }
  }

  /**
   * Save in-memory database to localStorage
   */
  const save = () => {
    const data = {
      version: 1,
      entries: db,
      exportedAt: Date.now(),
    }
    localStorage.setItem(DB_KEY, JSON.stringify(data))
  }

  /**
   * Compute frecency score for an entry
   */
  const computeFrecency = (entry) => {
    const age = Date.now() - entry.lastVisit
    const hours24 = 86400000
    const days7 = 604800000
    const days30 = 2592000000

    let multiplier = 30
    if (age < hours24) multiplier = 100
    else if (age < days7) multiplier = 70
    else if (age < days30) multiplier = 50

    return entry.visitCount * multiplier
  }

  /**
   * Evict lowest-frecency entries until at or below capacity
   */
  const evictIfNeeded = () => {
    while (Object.keys(db).length > MAX_ENTRIES) {
      const urls = Object.keys(db)
      let lowestUrl = urls[0]
      let lowestScore = db[lowestUrl].frecency

      for (let i = 1; i < urls.length; i++) {
        if (db[urls[i]].frecency < lowestScore) {
          lowestUrl = urls[i]
          lowestScore = db[urls[i]].frecency
        }
      }
      delete db[lowestUrl]
    }
  }

  /**
   * Derive a display title from a URL
   */
  const titleFromUrl = (url) => {
    try {
      const parsed = new URL(url)
      let title = parsed.hostname.replace(/^www\./, "")
      if (parsed.pathname && parsed.pathname !== "/") {
        title += parsed.pathname.replace(/\/$/, "")
      }
      return title
    } catch {
      return url
    }
  }

  /**
   * Record a URL navigation (upsert)
   */
  const record = (url, title) => {
    const existing = db[url]
    if (existing) {
      existing.visitCount++
      existing.lastVisit = Date.now()
      existing.frecency = computeFrecency(existing)
    } else {
      const entry = {
        url,
        title: title || titleFromUrl(url),
        visitCount: 1,
        lastVisit: Date.now(),
        frecency: 0,
        source: "organic",
      }
      entry.frecency = computeFrecency(entry)
      db[url] = entry
      evictIfNeeded()
    }
    save()
  }

  /**
   * Check if the database exists (has been initialized)
   */
  const exists = () => {
    return localStorage.getItem(DB_KEY) !== null
  }

  /**
   * Get the raw database object (for export/sync)
   */
  const getExportData = () => ({
    version: 1,
    entries: db,
    exportedAt: Date.now(),
  })

  /**
   * Replace the database with imported data
   */
  const importData = (data) => {
    if (data && data.entries) {
      db = data.entries
      save()
    }
  }

  return {
    load,
    save,
    record,
    exists,
    getExportData,
    importData,
    computeFrecency,
    titleFromUrl,
  }
})()
```

- [ ] **Step 2: Add script tag to index.html and verify**

In `index.html`, add the script tag after `core.js` and before `background.js` (suggestions depends on Core; search depends on Suggestions):

```html
    <script src="./scripts/icons.js"></script>
    <script src="./scripts/config.js"></script>
    <script src="./scripts/core.js"></script>
    <script src="./scripts/suggestions.js"></script>
    <script src="./scripts/background.js"></script>
    <script src="./scripts/clock.js"></script>
    <script src="./scripts/search.js"></script>
    <script src="./scripts/weather.js"></script>
    <script src="./scripts/main.js"></script>
```

Reload the extension and check the console for errors.

- [ ] **Step 3: Commit**

```bash
git add scripts/suggestions.js
git commit -m "feat: add suggestions module with core data model and persistence"
```

---

## Task 2: Suggestions Module — Query Function

**Files:**
- Modify: `scripts/suggestions.js`

Add the query function that filters and ranks entries by frecency.

- [ ] **Step 1: Add the query function**

Add inside the IIFE, before the `return` statement:

```js
  /**
   * Query the database for matching entries
   * Returns up to `limit` results sorted by frecency, with source: "personal"
   */
  const query = (text, limit = 6) => {
    if (!text) return []

    const lowerText = text.toLowerCase()
    const results = []

    for (const url in db) {
      const entry = db[url]
      const lowerUrl = url.toLowerCase()
      const lowerTitle = entry.title.toLowerCase()

      if (lowerUrl.includes(lowerText) || lowerTitle.includes(lowerText)) {
        results.push(entry)
      }
    }

    // Sort by frecency descending
    results.sort((a, b) => b.frecency - a.frecency)

    return results.slice(0, limit).map((entry) => {
      let label = entry.title || entry.url.split("://")[1] || entry.url
      if (label.endsWith("/")) label = label.slice(0, -1)
      return { label, href: entry.url, source: "personal" }
    })
  }
```

- [ ] **Step 2: Export the query function**

Add `query` to the return object.

- [ ] **Step 3: Test manually**

Open the browser console on the new tab page. Run:

```js
Suggestions.record("https://github.com", "GitHub")
Suggestions.record("https://github.com", "GitHub")
Suggestions.query("git")
// Should return [{ label: "GitHub", href: "https://github.com", source: "personal" }]
```

- [ ] **Step 4: Commit**

```bash
git add scripts/suggestions.js
git commit -m "feat: add frecency-ranked query function to suggestions module"
```

---

## Task 3: Integrate Suggestions into Search Flow

**Files:**
- Modify: `scripts/search.js:23-76` (replace `fetchBrowserSuggestions`)
- Modify: `scripts/search.js:195-237` (update `updateSuggestionDisplay` source check)
- Modify: `scripts/search.js:242-286` (update `tryAutofill` source check)
- Modify: `scripts/search.js:291-393` (update `fetchSuggestions`)
- Modify: `scripts/search.js:423-436` (update submit handler to record navigations)

- [ ] **Step 1: Update `updateSuggestionDisplay` source check**

In `scripts/search.js`, change line 208:

```js
// OLD:
const isBrowser = suggest.source === "browser"
// NEW:
const isBrowser = suggest.source === "browser" || suggest.source === "personal"
```

- [ ] **Step 2: Update `tryAutofill` source check**

In `scripts/search.js`, change line 258:

```js
// OLD:
if (suggest.source !== "browser") continue
// NEW:
if (suggest.source !== "browser" && suggest.source !== "personal") continue
```

- [ ] **Step 3: Replace `fetchBrowserSuggestions` with `Suggestions.query` in `fetchSuggestions`**

In `scripts/search.js`, update the `fetchSuggestions` function. Replace the browser suggestions fast path (around line 347):

```js
// OLD:
const browserResults = prefix ? [] : await fetchBrowserSuggestions(value)
tryAutofill(browserResults)
// NEW:
const personalResults = prefix ? [] : Suggestions.query(value)
tryAutofill(personalResults)
```

Update the merge section (around lines 370-385) to use `personalResults` instead of `browserResults`:

```js
// OLD:
const browserUrls = new Set(
  browserResults.map((r) => r.href.replace(/\/$/, "")),
)
// ...
const combined = [...browserResults, ...googleMapped]
// NEW:
const personalUrls = new Set(
  personalResults.map((r) => r.href.replace(/\/$/, "")),
)
const googleMapped = googleSuggestions
  .map((s) => ({
    label: s,
    href: `https://www.google.com/search?q=${encodeURIComponent(prefix + s)}`,
  }))
  .filter((s) => !personalUrls.has(s.href.replace(/\/$/, "")))

const combined = [...personalResults, ...googleMapped]
```

- [ ] **Step 4: Remove `fetchBrowserSuggestions` function and `cachedTopSites`**

Delete the `cachedTopSites` variable (line 9), the pre-cache block (lines 13-18), and the entire `fetchBrowserSuggestions` function (lines 23-76).

- [ ] **Step 5: Record navigations in submit handler**

In the `submit` handler (around line 428-435), add recording before navigation:

```js
searchForm.addEventListener("submit", (event) => {
  event.preventDefault()
  if (autofillHref) {
    // Find the matching suggestion's label for the title
    const suggestionBox = Core.id("suggestion")
    const matchEl = suggestionBox.querySelector(`a[href="${CSS.escape(autofillHref)}"]`)
    const title = matchEl
      ? matchEl.querySelector(".suggest__label")?.textContent || matchEl.textContent
      : null
    Suggestions.record(autofillHref, title)
    window.location.assign(autofillHref)
  } else {
    const url = Core.composeLink(searchBox.value)
    // Only record direct URL navigations, not Google searches or command prefixes
    const mode = LinkProviders.detect(searchBox.value)
    if (mode === "link" || mode === "localhost") {
      Suggestions.record(url, null)
    }
    window.location.assign(url)
  }
})
```

- [ ] **Step 6: Verify by testing in the extension**

Reload the extension. Type a query — personal suggestions should appear at the top. Navigate to a URL — it should be recorded. Type it again — it should appear with higher ranking.

- [ ] **Step 7: Commit**

```bash
git add scripts/search.js
git commit -m "feat: integrate personal suggestions into search flow, replace browser suggestions"
```

---

## Task 4: Settings Icon and `set` Command Prefix

**Files:**
- Modify: `scripts/icons.js` (add settings icon)
- Modify: `scripts/config.js:29-160` (add settings LinkProvider)
- Modify: `scripts/suggestions.js` (add `handleSettingsCommand`)

- [ ] **Step 1: Add settings gear icon to `icons.js`**

Add to the `icons` object in `scripts/icons.js`:

```js
settings: `<svg ${attrs}><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`,
```

- [ ] **Step 2: Add settings LinkProvider to `config.js`**

Add a new provider to the `providers` array in `config.js`, before the closing `]` (around line 159):

```js
    {
      id: "settings",
      name: "Settings",
      prefix: "set ",
      match(search) {
        return search.startsWith(this.prefix)
      },
      link: () => "#",
      icon: () => Icons.settings,
      suggest: (query) => {
        const commands = [
          { label: "sync-interval", desc: "Set sync interval in minutes" },
          { label: "sync-path", desc: "Set sync file path" },
          { label: "sync-port", desc: "Set sync service port" },
          { label: "suggestions-reset", desc: "Reset suggestions database" },
          { label: "suggestions-export", desc: "Export suggestions to file" },
          { label: "suggestions-import", desc: "Import suggestions from file" },
        ]
        const filtered = query
          ? commands.filter((c) => c.label.includes(query.toLowerCase()))
          : commands
        return filtered.map((c) => ({
          label: `set ${c.label}`,
          href: `#set-${c.label}`,
          fillSearch: true,
        }))
      },
    },
```

- [ ] **Step 3: Add `handleSettingsCommand` to suggestions module**

Add to `scripts/suggestions.js` before the return statement:

```js
  const SETTINGS_KEY = "asa-settings"

  /**
   * Load settings from localStorage
   */
  const getSettings = () => {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}
    } catch {
      return {}
    }
  }

  /**
   * Save settings to localStorage
   */
  const saveSettings = (settings) => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  }

  /**
   * Handle a settings command, return a confirmation message or null
   */
  const handleSettingsCommand = (value) => {
    const parts = value.trim().split(/\s+/)
    // parts[0] = "set", parts[1] = command, parts[2...] = args
    const command = parts[1]
    const arg = parts.slice(2).join(" ")
    const settings = getSettings()

    switch (command) {
      case "sync-interval": {
        const minutes = parseInt(arg, 10)
        if (isNaN(minutes) || minutes < 1) return "Invalid interval. Use: set sync-interval <minutes>"
        settings.syncInterval = minutes
        saveSettings(settings)
        return `Sync interval set to ${minutes} minutes`
      }
      case "sync-path": {
        if (!arg) return "Usage: set sync-path <absolute-path>"
        settings.syncPath = arg
        saveSettings(settings)
        // Also update the sync service if running
        syncPatchConfig({ filePath: arg })
        return `Sync path set to ${arg}`
      }
      case "sync-port": {
        const port = parseInt(arg, 10)
        if (isNaN(port) || port < 1 || port > 65535) return "Invalid port. Use: set sync-port <1-65535>"
        // Attempt to update via the current port before storing the new one
        syncPatchConfig({ port }).then((ok) => {
          if (ok) {
            settings.syncPort = port
            saveSettings(settings)
          }
        })
        return `Updating sync port to ${port}...`
      }
      case "suggestions-reset": {
        db = {}
        localStorage.removeItem(DB_KEY)
        localStorage.removeItem("asa-onboarding-complete")
        return "Database cleared. Reload to start onboarding."
      }
      case "suggestions-export": {
        // Use chrome.downloads if available, otherwise fall back to Blob download
        const json = JSON.stringify(getExportData(), null, 2)
        try {
          if (chrome.downloads) {
            const blob = new Blob([json], { type: "application/json" })
            const url = URL.createObjectURL(blob)
            chrome.downloads.download({ url, filename: "asa-suggestions.json", saveAs: true }, () => {
              URL.revokeObjectURL(url)
            })
          } else {
            throw new Error("no downloads API")
          }
        } catch {
          const blob = new Blob([json], { type: "application/json" })
          const url = URL.createObjectURL(blob)
          const a = document.createElement("a")
          a.href = url
          a.download = "asa-suggestions.json"
          a.click()
          URL.revokeObjectURL(url)
        }
        return "Exported suggestions to file"
      }
      case "suggestions-import": {
        const input = document.createElement("input")
        input.type = "file"
        input.accept = ".json"
        input.onchange = (e) => {
          const file = e.target.files[0]
          if (!file) return
          const reader = new FileReader()
          reader.onload = (ev) => {
            try {
              const data = JSON.parse(ev.target.result)
              importData(data)
            } catch {}
          }
          reader.readAsText(file)
        }
        input.click()
        return "Select a JSON file to import"
      }
      default:
        return `Unknown command: ${command}`
    }
  }
```

Also add a stub for `syncPatchConfig`:

```js
  /**
   * Send a PATCH request to the sync service /config endpoint
   * Returns true if successful
   */
  const syncPatchConfig = async (updates) => {
    const settings = getSettings()
    const port = settings.syncPort || 19532
    try {
      const res = await fetch(`http://localhost:${port}/config`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      })
      return res.ok
    } catch {
      return false
    }
  }
```

Export `handleSettingsCommand` and `getSettings` in the return object.

- [ ] **Step 4: Handle settings suggestion clicks and submission in search.js**

First, in `attachSuggestionHandlers`, add handling for `fillSearch` suggestions (settings commands that pre-fill the search bar instead of navigating). Add this at the top of the click handler:

```js
suggestion.addEventListener("click", (event) => {
  const href = suggestion.href

  // Check if this suggestion should fill the search bar instead of navigating
  if (suggestion.dataset.fillSearch) {
    event.preventDefault()
    searchBox.value = suggestion.textContent
    searchBox.focus()
    fetchSuggestions()
    return
  }

  // ... existing bg- check ...
})
```

Also update `updateSuggestionDisplay` to set the `data-fill-search` attribute when `suggest.fillSearch` is truthy:

```js
// After creating the suggestion element, before appendChild:
if (suggest.fillSearch) {
  suggestion.dataset.fillSearch = "true"
}
```

Then, in the `submit` handler, add a check before the existing navigation logic:

```js
searchForm.addEventListener("submit", (event) => {
  event.preventDefault()

  // Handle settings commands
  const settingsProvider = LinkProviders.getById("settings")
  if (settingsProvider && searchBox.value.startsWith(settingsProvider.prefix)) {
    const message = Suggestions.handleSettingsCommand(searchBox.value)
    if (message) {
      // Show non-clickable confirmation
      updateSuggestionDisplay([{ label: message, href: "javascript:void(0)" }])
    }
    searchBox.value = ""
    return
  }

  // ... existing navigation logic
})
```

- [ ] **Step 5: Verify settings commands work**

Reload extension. Type `set ` — should show the 6 settings commands. Type `set sync-interval 15` and submit — should show confirmation. Check `localStorage.getItem("asa-settings")` contains the updated value.

- [ ] **Step 6: Commit**

```bash
git add scripts/icons.js scripts/config.js scripts/suggestions.js scripts/search.js
git commit -m "feat: add settings command prefix and settings handler"
```

---

## Task 5: Browser Seed Function

**Files:**
- Modify: `scripts/suggestions.js` (add seed function)
- Modify: `manifest.json` (add optional_permissions)

- [ ] **Step 1: Update manifest.json**

Add `optional_permissions` and update `host_permissions`:

```json
{
  "manifest_version": 3,
  "name": "Asa",
  "version": "1.0.0",
  "description": "New tab page",
  "chrome_url_overrides": {
    "newtab": "index.html"
  },
  "permissions": ["geolocation", "topSites", "bookmarks"],
  "optional_permissions": ["history"],
  "host_permissions": [
    "https://api.open-meteo.com/*",
    "https://suggestqueries.google.com/*",
    "http://localhost/*"
  ]
}
```

- [ ] **Step 2: Add the seed function to suggestions.js**

Add before the return statement:

```js
  /**
   * Seed the database from browser APIs (one-time import)
   * Returns the number of entries imported
   */
  const seed = async () => {
    const entries = {}

    // 1. Request history permission FIRST (must be first await to preserve user gesture)
    let historyGranted = false
    try {
      historyGranted = await chrome.permissions.request({ permissions: ["history"] })
    } catch {}

    // 2. Fetch from all sources
    let topSites = []
    let bookmarks = []
    let history = []

    try {
      topSites = await chrome.topSites.get()
    } catch {}

    try {
      bookmarks = await chrome.bookmarks.search({ query: "" })
      bookmarks = bookmarks.filter((b) => b.url).slice(0, 500)
    } catch {}

    try {
      if (historyGranted) {
        history = await chrome.history.search({ text: "", maxResults: 1000 })
      }
    } catch {}

    // 2. Process topSites (lowest priority)
    topSites.forEach((site) => {
      if (!site.url) return
      entries[site.url] = {
        url: site.url,
        title: site.title || titleFromUrl(site.url),
        visitCount: 1,
        lastVisit: Date.now(),
        frecency: 0,
        source: "seed",
      }
    })

    // 3. Process bookmarks (medium priority — overwrite topSites for title)
    bookmarks.forEach((bm) => {
      if (!bm.url) return
      const existing = entries[bm.url]
      if (existing) {
        if (bm.title) existing.title = bm.title
      } else {
        entries[bm.url] = {
          url: bm.url,
          title: bm.title || titleFromUrl(bm.url),
          visitCount: 1,
          lastVisit: Date.now(),
          frecency: 0,
          source: "seed",
        }
      }
    })

    // 4. Process history (highest priority — has visitCount and lastVisitTime)
    history.forEach((item) => {
      if (!item.url) return
      const existing = entries[item.url]
      const visitCount = item.visitCount || 1
      const lastVisit = item.lastVisitTime || Date.now()

      if (existing) {
        existing.visitCount = Math.max(existing.visitCount, visitCount)
        existing.lastVisit = Math.max(existing.lastVisit, lastVisit)
        if (item.title) existing.title = item.title
      } else {
        entries[item.url] = {
          url: item.url,
          title: item.title || titleFromUrl(item.url),
          visitCount,
          lastVisit,
          frecency: 0,
          source: "seed",
        }
      }
    })

    // 5. Compute frecency for all entries
    for (const url in entries) {
      entries[url].frecency = computeFrecency(entries[url])
    }

    // 6. If over capacity, keep top entries by frecency
    const allEntries = Object.values(entries)
    if (allEntries.length > MAX_ENTRIES) {
      allEntries.sort((a, b) => b.frecency - a.frecency)
      const kept = allEntries.slice(0, MAX_ENTRIES)
      for (const url in entries) delete entries[url]
      kept.forEach((e) => { entries[e.url] = e })
    }

    db = entries
    save()
    return Object.keys(db).length
  }
```

Export `seed` in the return object.

- [ ] **Step 3: Verify seed works manually**

Open console, run `Suggestions.seed()`. Check it returns a count. Run `Suggestions.query("g")` and verify results appear.

- [ ] **Step 4: Commit**

```bash
git add scripts/suggestions.js manifest.json
git commit -m "feat: add browser data seed function with history/bookmarks/topSites import"
```

---

## Task 6: Onboarding Modal

**Files:**
- Modify: `index.html` (add modal template)
- Modify: `styles/components.css` (add modal styles)
- Modify: `scripts/main.js` (trigger onboarding)
- Modify: `scripts/suggestions.js` (add initialization with onboarding check)

- [ ] **Step 1: Add onboarding modal HTML to index.html**

Add before the closing `</body>` tag (after `</main>`):

```html
    <!-- Onboarding Modal -->
    <div id="onboarding" style="display: none">
      <div class="onboarding__backdrop"></div>
      <div class="onboarding__modal">
        <!-- Step 1: Welcome -->
        <div class="onboarding__step" id="onboarding-welcome">
          <h2 class="onboarding__title">Personalized Suggestions</h2>
          <p class="onboarding__text">
            Asa can learn your frequently visited sites to give you personalized
            suggestions. Would you like to import your existing browser data?
          </p>
          <div class="onboarding__actions">
            <button class="onboarding__btn onboarding__btn--primary" id="onboarding-import">
              Import browser data
            </button>
            <button class="onboarding__btn" id="onboarding-fresh">
              Start fresh
            </button>
          </div>
        </div>
        <!-- Step 2: Importing -->
        <div class="onboarding__step" id="onboarding-importing" style="display: none">
          <h2 class="onboarding__title">Importing...</h2>
          <p class="onboarding__text" id="onboarding-progress">Fetching browser data...</p>
        </div>
        <!-- Step 3: Sync setup -->
        <div class="onboarding__step" id="onboarding-sync" style="display: none">
          <h2 class="onboarding__title">Backup Suggestions</h2>
          <p class="onboarding__text">
            Want to back up your suggestions to a local file? This requires a
            small background service.
          </p>
          <div class="onboarding__actions">
            <button class="onboarding__btn onboarding__btn--primary" id="onboarding-setup-sync">
              Set up sync
            </button>
            <button class="onboarding__btn" id="onboarding-skip-sync">
              Skip
            </button>
          </div>
        </div>
        <!-- Step 3b: Sync config -->
        <div class="onboarding__step" id="onboarding-sync-config" style="display: none">
          <h2 class="onboarding__title">Sync Service</h2>
          <p class="onboarding__text">
            Download the Asa sync service for your platform, run
            <code>asa-sync install && asa-sync start</code>, then enter the
            file path for your backup.
          </p>
          <p class="onboarding__text onboarding__text--small">
            Build from <code>sync/</code> with <code>make</code>, or download
            from the
            <a href="https://github.com/zillydev/asa/releases" target="_blank"
              >releases page</a
            >.
          </p>
          <input
            type="text"
            class="onboarding__input"
            id="onboarding-sync-path"
            placeholder="/path/to/asa-suggestions.json"
          />
          <p class="onboarding__text onboarding__status" id="onboarding-sync-status"></p>
          <div class="onboarding__actions">
            <button class="onboarding__btn onboarding__btn--primary" id="onboarding-sync-confirm">
              Confirm
            </button>
            <button class="onboarding__btn" id="onboarding-sync-back">
              Skip
            </button>
          </div>
        </div>
        <!-- Step 4: Done -->
        <div class="onboarding__step" id="onboarding-done" style="display: none">
          <h2 class="onboarding__title">All Set!</h2>
          <p class="onboarding__text" id="onboarding-summary"></p>
          <div class="onboarding__actions">
            <button class="onboarding__btn onboarding__btn--primary" id="onboarding-finish">
              Get started
            </button>
          </div>
        </div>
      </div>
    </div>
```

- [ ] **Step 2: Add onboarding styles to components.css**

Append to `styles/components.css`:

```css
/* ===================================
   ONBOARDING MODAL
   =================================== */

#onboarding {
  position: fixed;
  z-index: 100;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
}

.onboarding__backdrop {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(8px);
}

.onboarding__modal {
  position: relative;
  width: 100%;
  max-width: 460px;
  padding: 32px;
  background: rgba(0, 0, 0, 0.4);
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 24px;
  backdrop-filter: blur(16px);
  color: #fff;
}

.onboarding__title {
  font-size: 24px;
  font-weight: 600;
  margin: 0 0 12px 0;
}

.onboarding__text {
  font-size: 16px;
  font-weight: 400;
  line-height: 1.5;
  margin: 0 0 20px 0;
  opacity: 0.85;
}

.onboarding__actions {
  display: flex;
  gap: 12px;
}

.onboarding__btn {
  flex: 1;
  padding: 12px 20px;
  font-size: 16px;
  font-weight: 500;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  cursor: pointer;
  transition: background-color 0.15s ease-out;
}

.onboarding__btn:hover {
  background: rgba(255, 255, 255, 0.2);
}

.onboarding__btn--primary {
  background: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.4);
}

.onboarding__btn--primary:hover {
  background: rgba(255, 255, 255, 0.3);
}

.onboarding__input {
  width: 100%;
  padding: 12px 16px;
  font-size: 16px;
  color: #fff;
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 14px;
  outline: none;
  margin-bottom: 12px;
}

.onboarding__input::placeholder {
  color: rgba(255, 255, 255, 0.5);
}

.onboarding__status {
  font-size: 14px;
  min-height: 21px;
}

.onboarding__text--small {
  font-size: 14px;
}

.onboarding__text--small a {
  color: rgba(255, 255, 255, 0.9);
}

.onboarding__text--small code {
  background: rgba(255, 255, 255, 0.1);
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 13px;
}
```

- [ ] **Step 3: Add onboarding logic to suggestions.js**

Add before the return statement:

```js
  /**
   * Show a specific onboarding step, hiding all others
   */
  const showStep = (stepId) => {
    const modal = Core.id("onboarding")
    modal.querySelectorAll(".onboarding__step").forEach((step) => {
      step.style.display = "none"
    })
    Core.id(stepId).style.display = "block"
  }

  /**
   * Run the onboarding flow
   */
  const startOnboarding = () => {
    const modal = Core.id("onboarding")
    modal.style.display = "flex"
    showStep("onboarding-welcome")

    let importedCount = 0

    // Step 1: Import or Start Fresh
    Core.id("onboarding-import").addEventListener("click", async () => {
      showStep("onboarding-importing")
      importedCount = await seed()
      Core.id("onboarding-progress").textContent = `Imported ${importedCount} entries.`
      setTimeout(() => showStep("onboarding-sync"), 1000)
    })

    Core.id("onboarding-fresh").addEventListener("click", () => {
      db = {}
      save()
      showStep("onboarding-sync")
    })

    // Step 3: Sync setup
    Core.id("onboarding-setup-sync").addEventListener("click", () => {
      showStep("onboarding-sync-config")
      // Check if service is running
      checkSyncHealth().then((ok) => {
        Core.id("onboarding-sync-status").textContent = ok
          ? "Sync service detected!"
          : "Sync service not detected. Start it and try again."
      })
    })

    Core.id("onboarding-skip-sync").addEventListener("click", () => {
      finishOnboarding(modal, importedCount, false)
    })

    // Step 3b: Sync config
    Core.id("onboarding-sync-confirm").addEventListener("click", async () => {
      const path = Core.id("onboarding-sync-path").value.trim()
      if (!path) {
        Core.id("onboarding-sync-status").textContent = "Please enter a file path."
        return
      }
      const settings = getSettings()
      settings.syncPath = path
      saveSettings(settings)
      const ok = await syncPatchConfig({ filePath: path })
      if (ok) {
        // Do initial export
        await syncPush()
        finishOnboarding(modal, importedCount, true)
      } else {
        Core.id("onboarding-sync-status").textContent = "Could not reach sync service."
      }
    })

    Core.id("onboarding-sync-back").addEventListener("click", () => {
      finishOnboarding(modal, importedCount, false)
    })

    // Step 4: Done
    Core.id("onboarding-finish").addEventListener("click", () => {
      modal.style.display = "none"
    })
  }

  const finishOnboarding = (modal, count, syncEnabled) => {
    localStorage.setItem("asa-onboarding-complete", "true")
    const summary = count > 0
      ? `Imported ${count} entries.${syncEnabled ? " Sync enabled." : ""}`
      : `Started fresh.${syncEnabled ? " Sync enabled." : ""}`
    Core.id("onboarding-summary").textContent = summary
    showStep("onboarding-done")
  }
```

Export `startOnboarding` in the return object.

- [ ] **Step 4: Add sync helper functions to suggestions.js**

Add before the return statement:

```js
  /**
   * Check if the sync service is running
   */
  const checkSyncHealth = async () => {
    const settings = getSettings()
    const port = settings.syncPort || 19532
    try {
      const res = await fetch(`http://localhost:${port}/health`)
      return res.ok
    } catch {
      return false
    }
  }

  /**
   * Push the database to the sync service
   */
  const syncPush = async () => {
    const settings = getSettings()
    const port = settings.syncPort || 19532
    try {
      await fetch(`http://localhost:${port}/suggestions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(getExportData()),
      })
      settings.lastSyncTime = Date.now()
      saveSettings(settings)
    } catch {}
  }

  /**
   * Pull from sync service and merge with local database
   */
  const syncPull = async () => {
    const settings = getSettings()
    const port = settings.syncPort || 19532
    try {
      const res = await fetch(`http://localhost:${port}/suggestions`)
      if (!res.ok) return
      const remote = await res.json()
      if (!remote || !remote.entries) return

      // Merge: for each URL, take max(visitCount) and max(lastVisit)
      for (const url in remote.entries) {
        const remoteEntry = remote.entries[url]
        const localEntry = db[url]
        if (localEntry) {
          localEntry.visitCount = Math.max(localEntry.visitCount, remoteEntry.visitCount)
          localEntry.lastVisit = Math.max(localEntry.lastVisit, remoteEntry.lastVisit)
          localEntry.frecency = computeFrecency(localEntry)
        } else {
          remoteEntry.frecency = computeFrecency(remoteEntry)
          db[url] = remoteEntry
        }
      }
      evictIfNeeded()
      save()
    } catch {}
  }

  /**
   * Initialize: load database, check sync, optionally trigger onboarding
   */
  const initialize = async () => {
    load()

    if (!exists()) {
      startOnboarding()
      return
    }

    // Startup sync: pull from service if available
    const healthy = await checkSyncHealth()
    if (healthy) {
      await syncPull()
      // Push if sync interval has elapsed
      const settings = getSettings()
      const interval = (settings.syncInterval || 30) * 60000
      const lastSync = settings.lastSyncTime || 0
      if (Date.now() - lastSync > interval) {
        await syncPush()
      }
    }
  }
```

Export `initialize` and `syncPush` in the return object.

- [ ] **Step 5: Update the record function to trigger sync push**

In the `record` function, add after `save()`:

```js
    // Piggyback sync on navigation
    syncPush()
```

- [ ] **Step 6: Wire up initialization in main.js**

In `scripts/main.js`, add `Suggestions.initialize()` to the DOMContentLoaded handler (around line 97):

```js
const initialize = () => {
  document.addEventListener(
    "DOMContentLoaded",
    async () => {
      Background.initialize()
      Suggestions.initialize()
      initializeSearchFocus()
      initializeGlobalShortcuts()
      initializePins()
      Clock.start()
      Search.initialize()

      Weather.initialize()
      Weather.updateDisplay(true)
    },
    { once: true },
  )
}
```

- [ ] **Step 7: Verify the full onboarding flow**

Clear localStorage (`localStorage.clear()`), reload the extension. The onboarding modal should appear. Click "Import browser data" — it should import and show a count. Click "Skip" for sync. Click "Get started" — the modal should dismiss. Type a query — personal suggestions from the seed should appear.

- [ ] **Step 8: Commit**

```bash
git add scripts/suggestions.js scripts/main.js index.html styles/components.css
git commit -m "feat: add onboarding modal with browser seed and sync setup flow"
```

---

## Task 7: Go Sync Service — Project Setup and Config

**Files:**
- Create: `sync/go.mod`
- Create: `sync/main.go`
- Create: `sync/config.go`

- [ ] **Step 1: Initialize Go module**

```bash
cd sync && go mod init github.com/zillydev/asa-sync
```

- [ ] **Step 2: Create config.go**

Create `sync/config.go`:

```go
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

type Config struct {
	FilePath string `json:"filePath"`
	Port     int    `json:"port"`
}

func defaultConfig() Config {
	home, _ := os.UserHomeDir()
	return Config{
		FilePath: filepath.Join(home, "Documents", "asa-suggestions.json"),
		Port:     19532,
	}
}

func configPath() string {
	exe, _ := os.Executable()
	return filepath.Join(filepath.Dir(exe), "config.json")
}

func loadConfig() (Config, error) {
	cfg := defaultConfig()
	data, err := os.ReadFile(configPath())
	if err != nil {
		// Create default config file
		if os.IsNotExist(err) {
			saveConfig(cfg)
			return cfg, nil
		}
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return defaultConfig(), err
	}
	return cfg, nil
}

func saveConfig(cfg Config) error {
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(configPath(), data, 0644)
}
```

- [ ] **Step 3: Create main.go with subcommand routing**

Create `sync/main.go`:

```go
package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Println("Usage: asa-sync <command>")
		fmt.Println("Commands: start, install, uninstall")
		os.Exit(1)
	}

	switch os.Args[1] {
	case "start":
		cfg, err := loadConfig()
		if err != nil {
			fmt.Fprintf(os.Stderr, "Error loading config: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Starting Asa sync service on port %d\n", cfg.Port)
		fmt.Printf("Sync file: %s\n", cfg.FilePath)
		startServer(cfg)
	case "install":
		if err := installService(); err != nil {
			fmt.Fprintf(os.Stderr, "Error installing service: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("Service installed for auto-start.")
	case "uninstall":
		if err := uninstallService(); err != nil {
			fmt.Fprintf(os.Stderr, "Error uninstalling service: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("Service removed from auto-start.")
	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s\n", os.Args[1])
		os.Exit(1)
	}
}
```

- [ ] **Step 4: Create stub files so the project compiles**

Create `sync/server.go` with a stub:

```go
package main

func startServer(cfg Config) {}
```

Create `sync/install.go` with stubs:

```go
package main

func installService() error   { return nil }
func uninstallService() error { return nil }
```

- [ ] **Step 5: Verify it compiles**

```bash
cd sync && go build -o asa-sync .
```

Expected: compiles successfully.

- [ ] **Step 6: Commit**

```bash
git add sync/go.mod sync/main.go sync/config.go sync/server.go sync/install.go
git commit -m "feat: add go sync service project with config loading and CLI entrypoint"
```

---

## Task 8: Go Sync Service — HTTP Server

**Files:**
- Create: `sync/server.go`

- [ ] **Step 1: Replace server.go stub with full implementation**

Replace `sync/server.go` with:

```go
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"sync"
)

var (
	mu         sync.Mutex
	currentCfg Config
	listener   net.Listener
)

var handler http.Handler

func startServer(cfg Config) {
	currentCfg = cfg

	mux := http.NewServeMux()
	mux.HandleFunc("/health", handleHealth)
	mux.HandleFunc("/suggestions", handleSuggestions)
	mux.HandleFunc("/config", handleConfig)

	handler = corsMiddleware(mux)

	addr := fmt.Sprintf("127.0.0.1:%d", cfg.Port)
	var err error
	listener, err = net.Listen("tcp", addr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Failed to listen on %s: %v\n", addr, err)
		os.Exit(1)
	}

	fmt.Printf("Listening on %s\n", addr)
	// serve blocks forever; port changes will close this listener
	// and start a new one in a goroutine
	for {
		if err := http.Serve(listener, handler); err != nil {
			// ErrClosed is expected when swapping listeners for port change
			if opErr, ok := err.(*net.OpError); ok && opErr.Err.Error() == "use of closed network connection" {
				continue
			}
			fmt.Fprintf(os.Stderr, "Server error: %v\n", err)
			return
		}
	}
}

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")

		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}

		next.ServeHTTP(w, r)
	})
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	w.Write([]byte("ok"))
}

func handleSuggestions(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()

	switch r.Method {
	case "GET":
		data, err := os.ReadFile(currentCfg.FilePath)
		if err != nil {
			if os.IsNotExist(err) {
				w.Header().Set("Content-Type", "application/json")
				w.Write([]byte(`{"version":1,"entries":{}}`))
				return
			}
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(data)

	case "POST":
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "Failed to read body", http.StatusBadRequest)
			return
		}
		// Validate JSON
		var check map[string]interface{}
		if err := json.Unmarshal(body, &check); err != nil {
			http.Error(w, "Invalid JSON", http.StatusBadRequest)
			return
		}
		if err := os.WriteFile(currentCfg.FilePath, body, 0644); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))

	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}

func handleConfig(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()

	switch r.Method {
	case "GET":
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(currentCfg)

	case "PATCH":
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "Failed to read body", http.StatusBadRequest)
			return
		}
		var patch Config
		if err := json.Unmarshal(body, &patch); err != nil {
			http.Error(w, "Invalid JSON", http.StatusBadRequest)
			return
		}

		// Apply partial updates
		if patch.FilePath != "" {
			currentCfg.FilePath = patch.FilePath
		}

		portChanged := patch.Port != 0 && patch.Port != currentCfg.Port
		if portChanged {
			// Try to bind new port before committing
			newAddr := fmt.Sprintf("127.0.0.1:%d", patch.Port)
			newListener, err := net.Listen("tcp", newAddr)
			if err != nil {
				http.Error(w, fmt.Sprintf("Port %d unavailable: %v", patch.Port, err), http.StatusConflict)
				return
			}
			currentCfg.Port = patch.Port
			saveConfig(currentCfg)

			// Respond before swapping listeners
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(currentCfg)

			// Start serving on new listener, then close old one
			// The old http.Serve loop will get an error and continue
			// to the next iteration where it picks up the new listener
			oldListener := listener
			listener = newListener
			go func() {
				// Small delay to allow the response to be sent
				oldListener.Close()
			}()
			fmt.Printf("Switched to port %d\n", patch.Port)
			return
		}

		saveConfig(currentCfg)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(currentCfg)

	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}
```

- [ ] **Step 2: Verify it compiles**

```bash
cd sync && go build -o asa-sync .
```

Expected: compiles successfully (install.go stubs already exist from Task 7).

- [ ] **Step 3: Commit**

```bash
git add sync/server.go
git commit -m "feat: add HTTP server with health, suggestions, and config endpoints"
```

---

## Task 9: Go Sync Service — Cross-Platform Install

**Files:**
- Create: `sync/install.go`

- [ ] **Step 1: Replace install.go stub with full implementation**

Replace `sync/install.go` with:

```go
package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func installService() error {
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("cannot determine executable path: %w", err)
	}
	exe, err = filepath.Abs(exe)
	if err != nil {
		return err
	}

	switch runtime.GOOS {
	case "darwin":
		return installLaunchd(exe)
	case "linux":
		return installSystemd(exe)
	case "windows":
		return installWindows(exe)
	default:
		return fmt.Errorf("unsupported OS: %s", runtime.GOOS)
	}
}

func uninstallService() error {
	switch runtime.GOOS {
	case "darwin":
		return uninstallLaunchd()
	case "linux":
		return uninstallSystemd()
	case "windows":
		return uninstallWindows()
	default:
		return fmt.Errorf("unsupported OS: %s", runtime.GOOS)
	}
}

// --- macOS (launchd) ---

func launchdPlistPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library", "LaunchAgents", "com.asa.sync.plist")
}

func installLaunchd(exe string) error {
	plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.asa.sync</string>
    <key>ProgramArguments</key>
    <array>
        <string>%s</string>
        <string>start</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/asa-sync.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/asa-sync.err</string>
</dict>
</plist>`, exe)

	path := launchdPlistPath()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(plist), 0644); err != nil {
		return err
	}
	return exec.Command("launchctl", "load", path).Run()
}

func uninstallLaunchd() error {
	path := launchdPlistPath()
	exec.Command("launchctl", "unload", path).Run()
	return os.Remove(path)
}

// --- Linux (systemd) ---

func systemdServicePath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "systemd", "user", "asa-sync.service")
}

func installSystemd(exe string) error {
	unit := fmt.Sprintf(`[Unit]
Description=Asa Sync Service
After=network.target

[Service]
ExecStart=%s start
Restart=on-failure

[Install]
WantedBy=default.target
`, exe)

	path := systemdServicePath()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(unit), 0644); err != nil {
		return err
	}
	exec.Command("systemctl", "--user", "daemon-reload").Run()
	return exec.Command("systemctl", "--user", "enable", "--now", "asa-sync").Run()
}

func uninstallSystemd() error {
	exec.Command("systemctl", "--user", "disable", "--now", "asa-sync").Run()
	return os.Remove(systemdServicePath())
}

// --- Windows ---

func windowsShortcutPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "asa-sync.bat")
}

func installWindows(exe string) error {
	bat := fmt.Sprintf(`@echo off
start "" "%s" start
`, exe)
	path := windowsShortcutPath()
	return os.WriteFile(path, []byte(bat), 0644)
}

func uninstallWindows() error {
	return os.Remove(windowsShortcutPath())
}
```

- [ ] **Step 2: Build and verify all subcommands**

```bash
cd sync && go build -o asa-sync . && ./asa-sync start &
sleep 1
curl http://localhost:19532/health
# Expected: "ok"
curl http://localhost:19532/config
# Expected: JSON with filePath and port
kill %1
```

- [ ] **Step 3: Commit**

```bash
git add sync/install.go
git commit -m "feat: add cross-platform auto-start install/uninstall for sync service"
```

---

## Task 10: Go Sync Service — Makefile for Cross-Compilation

**Files:**
- Create: `sync/Makefile`

- [ ] **Step 1: Create the Makefile**

Create `sync/Makefile`:

```makefile
BINARY=asa-sync
VERSION=1.0.0

.PHONY: all clean

all: build-darwin-amd64 build-darwin-arm64 build-linux-amd64 build-windows-amd64

build-darwin-amd64:
	GOOS=darwin GOARCH=amd64 go build -ldflags="-s -w" -o dist/$(BINARY)-darwin-amd64 .

build-darwin-arm64:
	GOOS=darwin GOARCH=arm64 go build -ldflags="-s -w" -o dist/$(BINARY)-darwin-arm64 .

build-linux-amd64:
	GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o dist/$(BINARY)-linux-amd64 .

build-windows-amd64:
	GOOS=windows GOARCH=amd64 go build -ldflags="-s -w" -o dist/$(BINARY)-windows-amd64.exe .

clean:
	rm -rf dist/
```

- [ ] **Step 2: Add `sync/dist/` to .gitignore**

Append to `.gitignore`:

```
sync/dist/
```

- [ ] **Step 3: Verify cross-compilation**

```bash
cd sync && make all
ls -la dist/
```

Expected: 4 binaries in `dist/`.

- [ ] **Step 4: Commit**

```bash
git add sync/Makefile .gitignore
git commit -m "feat: add Makefile for cross-platform sync service builds"
```

---

## Task 11: Final Integration and Cleanup

**Files:**
- Verify all modified files work together

- [ ] **Step 1: Clean localStorage and test full flow end-to-end**

1. Clear all localStorage: `localStorage.clear()`
2. Reload extension
3. Onboarding modal should appear
4. Click "Import browser data" — should import and show count
5. Click "Skip" for sync
6. Click "Get started"
7. Type a URL fragment — personal suggestions should appear
8. Navigate to a URL — it should be recorded
9. Open new tab — the recorded URL should rank higher

- [ ] **Step 2: Test the sync service flow**

1. Build and start the sync service: `cd sync && go build -o asa-sync . && ./asa-sync start`
2. Reset suggestions: type `set suggestions-reset`, submit, reload
3. Go through onboarding, this time choose "Set up sync"
4. Enter a file path, confirm
5. Navigate to some URLs
6. Check the file on disk — it should contain the database

- [ ] **Step 3: Test settings commands**

1. `set sync-interval 15` — should confirm
2. `set suggestions-export` — should download a JSON file
3. `set suggestions-import` — should open file picker

- [ ] **Step 4: Commit any final adjustments**

```bash
git add -A
git commit -m "feat: finalize personal suggestions with sync service integration"
```
