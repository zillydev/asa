/**
 * Suggestions Module
 * Manages a personal frecency-based suggestion database
 */

const Suggestions = (() => {
  const DB_KEY = "asa-suggestions-db"
  const RESET_KEY = "asa-suggestions-reset-at"
  const ERASED_KEY = "asa-suggestions-erased-at"
  const ONBOARDING_KEY = "asa-onboarding-complete"
  const MAX_ENTRIES = 2000

  // In-memory copy of the database all open tabs share: { [url]: entry }
  let db = {}

  /**
   * Load database from localStorage into memory. Call it before every change, or save() undoes other tabs' changes.
   */
  const load = () => {
    try {
      db = JSON.parse(localStorage.getItem(DB_KEY))?.entries || {}
    } catch {
      db = {}
    }
  }

  window.addEventListener("storage", (event) => {
    if (event.key === DB_KEY || event.key === null) load()
  })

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
   * Combine two databases, keeping the later visit and the higher count of each entry
   */
  const mergeEntries = (a, b) => {
    const merged = { ...a }
    for (const [url, entry] of Object.entries(b)) {
      const other = merged[url]
      merged[url] = other
        ? {
            ...(other.lastVisit > entry.lastVisit ? other : entry),
            visitCount: Math.max(other.visitCount || 1, entry.visitCount || 1),
          }
        : entry
      if (other) merged[url].frecency = computeFrecency(merged[url])
    }
    return merged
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
  /**
   * Normalize a URL for consistent deduplication
   */
  const normalizeUrl = (url) => {
    try {
      const parsed = new URL(url)
      // Remove trailing slash from path if it's just "/"
      if (parsed.pathname === "/") parsed.pathname = ""
      return parsed.toString().replace(/\/$/, "")
    } catch {
      return url.replace(/\/$/, "")
    }
  }

  const record = (url, title) => {
    url = normalizeUrl(url)
    load()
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
    // Piggyback sync on navigation
    syncPush()
  }

  /**
   * Check if the database exists (has been initialized)
   */
  const exists = () => {
    return localStorage.getItem(DB_KEY) !== null
  }

  /**
   * Remove an entry by URL (normalized) and push to sync.
   */
  const remove = (url) => {
    const normalized = normalizeUrl(url)
    load()
    if (!(normalized in db)) return false
    delete db[normalized]
    save()
    syncPush()
    return true
  }

  // When a reset last erased the sync file. The service refuses a push from a browser that has not seen it yet.
  const erasedAt = () => Number(localStorage.getItem(ERASED_KEY)) || 0

  /**
   * Get the raw database object (for export/sync)
   */
  const getExportData = () => {
    load()
    return {
      version: 1,
      entries: db,
      exportedAt: Date.now(),
      erasedAt: erasedAt(),
    }
  }

  /**
   * Replace the database with imported data
   */
  const importData = (data) => {
    if (data && data.entries) {
      db = data.entries
      save()
      syncPush()
    }
  }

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

  /**
   * Seed the database from browser APIs (one-time import)
   * Returns the number of entries imported
   */
  const seed = async () => {
    const entries = {}

    // 1. Request history permission FIRST (must be first await to preserve user gesture)
    let historyGranted = false
    try {
      historyGranted = await chrome.permissions.request({
        permissions: ["history"],
      })
    } catch {}

    // 2. Fetch from all sources
    let topSites = []
    let bookmarks = []
    let history = []

    try {
      topSites = await chrome.topSites.get()
    } catch {}

    try {
      const tree = await chrome.bookmarks.getTree()
      const flatten = (nodes) => {
        for (const node of nodes) {
          if (node.url) bookmarks.push(node)
          if (node.children) flatten(node.children)
          if (bookmarks.length >= 500) return
        }
      }
      flatten(tree)
    } catch {}

    try {
      if (historyGranted) {
        history = await chrome.history.search({ text: "", maxResults: 1000 })
      }
    } catch {}

    // 3. Process topSites (lowest priority)
    topSites.forEach((site) => {
      if (!site.url) return
      const url = normalizeUrl(site.url)
      entries[url] = {
        url,
        title: site.title || titleFromUrl(site.url),
        visitCount: 1,
        lastVisit: Date.now(),
        frecency: 0,
        source: "seed",
      }
    })

    // 4. Process bookmarks (medium priority — overwrite topSites for title)
    bookmarks.forEach((bm) => {
      if (!bm.url) return
      const bmUrl = normalizeUrl(bm.url)
      const existing = entries[bmUrl]
      if (existing) {
        if (bm.title) existing.title = bm.title
      } else {
        entries[bmUrl] = {
          url: bmUrl,
          title: bm.title || titleFromUrl(bm.url),
          visitCount: 1,
          lastVisit: Date.now(),
          frecency: 0,
          source: "seed",
        }
      }
    })

    // 5. Process history (highest priority — has visitCount and lastVisitTime)
    history.forEach((item) => {
      if (!item.url) return
      const itemUrl = normalizeUrl(item.url)
      const existing = entries[itemUrl]
      const visitCount = item.visitCount || 1
      const lastVisit = item.lastVisitTime || Date.now()

      if (existing) {
        existing.visitCount = Math.max(existing.visitCount, visitCount)
        existing.lastVisit = Math.max(existing.lastVisit, lastVisit)
        if (item.title) existing.title = item.title
      } else {
        entries[itemUrl] = {
          url: itemUrl,
          title: item.title || titleFromUrl(item.url),
          visitCount,
          lastVisit,
          frecency: 0,
          source: "seed",
        }
      }
    })

    // 6. Compute frecency for all entries
    for (const url in entries) {
      entries[url].frecency = computeFrecency(entries[url])
    }

    // 7. If over capacity, keep top entries by frecency
    const allEntries = Object.values(entries)
    if (allEntries.length > MAX_ENTRIES) {
      allEntries.sort((a, b) => b.frecency - a.frecency)
      const kept = allEntries.slice(0, MAX_ENTRIES)
      for (const url in entries) delete entries[url]
      kept.forEach((e) => {
        entries[e.url] = e
      })
    }

    // Another tab may have recorded visits since the import began
    load()
    db = mergeEntries(entries, db)
    evictIfNeeded()
    save()
    await syncPush()
    return Object.keys(db).length
  }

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

  let syncToken = ""

  // Requests must leave before a navigation unloads the page, so the token is read ahead of time.
  const loadSyncToken = async () => {
    try {
      const res = await fetch("./sync/token")
      syncToken = (await res.text()).trim()
    } catch {
      syncToken = ""
    }
  }

  const syncFetch = (path, options = {}) => {
    const port = getSettings().syncPort || 19532
    return fetch(`http://localhost:${port}${path}`, {
      ...options,
      headers: { ...options.headers, "X-Asa-Token": syncToken },
    })
  }

  /**
   * Handle a settings command, return a confirmation message, null, or a promise of one
   */
  const handleSettingsCommand = (value) => {
    const parts = value.trim().split(/\s+/)
    const command = parts[1]
    const arg = parts.slice(2).join(" ")
    const settings = getSettings()

    switch (command) {
      case "sync-interval": {
        const minutes = parseInt(arg, 10)
        if (isNaN(minutes) || minutes < 1)
          return "Invalid interval. Use: set sync-interval <minutes>"
        settings.syncInterval = minutes
        saveSettings(settings)
        return `Sync interval set to ${minutes} minutes`
      }
      case "sync-port": {
        const port = parseInt(arg, 10)
        if (isNaN(port) || port < 1 || port > 65535)
          return "Invalid port. Use: set sync-port <1-65535>"
        settings.syncPort = port
        saveSettings(settings)
        return `Using sync port ${port}`
      }
      case "sync-connect":
        return connect()
      case "suggestions-reset":
        return reset()
      case "suggestions-export": {
        const json = JSON.stringify(getExportData(), null, 2)
        try {
          if (chrome.downloads) {
            const blob = new Blob([json], { type: "application/json" })
            const url = URL.createObjectURL(blob)
            chrome.downloads.download(
              { url, filename: "asa-suggestions.json", saveAs: true },
              () => {
                URL.revokeObjectURL(url)
              },
            )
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

  /**
   * Check if the sync service is running and accepts this extension
   */
  const checkSyncHealth = async () => {
    await loadSyncToken()
    try {
      const res = await syncFetch("/health")
      return res.ok
    } catch {
      return false
    }
  }

  /**
   * Push the database to the sync service
   * Returns true if successful
   */
  const syncPush = async () => {
    if (getSettings().syncPaused) return false
    return pushData(getExportData())
  }

  const pushData = async (data) => {
    try {
      const res = await syncFetch("/suggestions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      })
      if (!res.ok) {
        console.warn(`Sync refused: ${res.status} ${await res.text()}`)
        return false
      }
      saveSettings({ ...getSettings(), lastSyncTime: Date.now() })
      return true
    } catch {
      return false
    }
  }

  /**
   * Pull from sync service — file is source of truth, except for visits it never received
   */
  const syncPull = async () => {
    const resetAt = localStorage.getItem(RESET_KEY)
    load()
    const before = Object.keys(db)
    try {
      const res = await syncFetch("/suggestions")
      if (!res.ok) return false
      const remote = await res.json()
      if (!remote || !remote.entries) return false

      // Another tab reset the database while this one waited for the old file
      if (
        localStorage.getItem(RESET_KEY) !== resetAt ||
        getSettings().syncPaused
      )
        return false

      load()
      // Another tab removed these while this one waited for the file
      for (const url of before) if (!(url in db)) delete remote.entries[url]
      const erased = (remote.erasedAt || 0) > erasedAt()
      // Server returns {entries:{}} when the sync file is missing. Don't let
      // that wipe a populated localStorage — fall back to local and push it up.
      // A reset that erased the file on purpose leaves its time there.
      if (Object.keys(remote.entries).length === 0 && !erased) {
        if (Object.keys(db).length > 0) syncPush()
        return false
      }

      const unsynced = Object.entries(db).filter(
        ([url, entry]) =>
          entry.lastVisit > (erased ? remote.erasedAt : remote.exportedAt) &&
          !(remote.entries[url]?.lastVisit >= entry.lastVisit),
      )
      db = { ...remote.entries, ...Object.fromEntries(unsynced) }
      if (erased) localStorage.setItem(ERASED_KEY, String(remote.erasedAt))
      // Storing an empty database would count as set up and skip onboarding
      if (Object.keys(db).length > 0 || exists()) save()
      saveSettings({ ...getSettings(), lastSyncTime: Date.now() })
      if (unsynced.length > 0) syncPush()
      return true
    } catch {
      return false
    }
  }

  /**
   * Start using the sync file from onboarding: keep what it holds and add this browser's entries
   */
  const syncConnect = async () => {
    const resetAt = localStorage.getItem(RESET_KEY)
    try {
      const res = await syncFetch("/suggestions")
      if (!res.ok) return false
      const remote = await res.json()
      load()
      db = mergeEntries(remote.entries || {}, db)
      evictIfNeeded()
      const combined = {
        version: 1,
        entries: db,
        exportedAt: Date.now(),
        erasedAt: Math.max(remote.erasedAt || 0, erasedAt()),
      }
      if (!(await pushData(combined))) return false
      if (localStorage.getItem(RESET_KEY) !== resetAt) return false

      load()
      db = mergeEntries(combined.entries, db)
      evictIfNeeded()
      save()
      localStorage.setItem(ERASED_KEY, String(combined.erasedAt))
      saveSettings({ ...getSettings(), syncPaused: false })
      return true
    } catch {
      return false
    } finally {
      load()
    }
  }

  const connect = async () =>
    (await checkSyncHealth()) && (await syncConnect())
      ? "Sync is on. The file's suggestions and yours are combined."
      : "The sync service is not running or refused this extension."

  const clearLocal = (syncPaused) => {
    // Removed first, because a full localStorage refuses anything new
    localStorage.removeItem(DB_KEY)
    localStorage.setItem(RESET_KEY, String(Date.now()))
    localStorage.setItem(ONBOARDING_KEY, "false")
    saveSettings({ ...getSettings(), syncPaused })
    load()
  }

  /**
   * Ask whether a reset should erase the sync file too. Resolves to "erase", "keep" or "cancel".
   */
  const askAboutSyncFile = () =>
    new Promise((resolve) => {
      const modal = Core.id("onboarding")
      modal.style.display = "flex"
      showStep("suggestions-reset-ask")
      for (const choice of ["erase", "keep", "cancel"]) {
        Core.id(`suggestions-reset-${choice}`).onclick = () => {
          modal.style.display = "none"
          resolve(choice)
        }
      }
      Core.id("suggestions-reset-cancel").focus()
    })

  /**
   * Clear the database. A running sync service would bring it back, so its file is erased or no longer used.
   */
  const reset = async () => {
    const { syncPaused, lastSyncTime } = getSettings()
    if (syncPaused || !(await checkSyncHealth())) {
      clearLocal(Boolean(syncPaused || lastSyncTime))
      return lastSyncTime
        ? "Database cleared. The sync file still has your old suggestions and is no longer used. Reload to start onboarding."
        : "Database cleared. Reload to start onboarding."
    }
    const choice = await askAboutSyncFile()
    if (choice === "cancel") return "Nothing was reset."
    if (choice === "erase") {
      const now = Date.now()
      const empty = { version: 1, entries: {}, exportedAt: now, erasedAt: now }
      if (!(await pushData(empty)))
        return "The sync service did not erase its file. Nothing was reset."
      // Removed first, because a full localStorage refuses anything new
      localStorage.removeItem(DB_KEY)
      localStorage.setItem(ERASED_KEY, String(now))
    }
    clearLocal(choice === "keep")
    return "Database cleared. Reload to start onboarding."
  }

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

  const finishOnboarding = (modal, count, syncEnabled) => {
    localStorage.setItem(ONBOARDING_KEY, "true")
    const summary =
      count > 0
        ? `Imported ${count} entries.${syncEnabled ? " Sync enabled." : ""}`
        : `Started fresh.${syncEnabled ? " Sync enabled." : ""}`
    Core.id("onboarding-summary").textContent = summary
    showStep("onboarding-done")
  }

  /**
   * Run the onboarding flow
   */
  const startOnboarding = () => {
    const modal = Core.id("onboarding")
    modal.style.display = "flex"
    showStep("onboarding-welcome")

    let importedCount = 0

    Core.id("onboarding-import").addEventListener("click", async () => {
      showStep("onboarding-importing")
      importedCount = await seed()
      Core.id("onboarding-progress").textContent =
        `Imported ${importedCount} entries.`
      setTimeout(() => showStep("onboarding-sync"), 1000)
    })

    Core.id("onboarding-fresh").addEventListener("click", () => {
      load()
      save()
      showStep("onboarding-sync")
    })

    Core.id("onboarding-setup-sync").addEventListener("click", () => {
      showStep("onboarding-sync-config")
      checkSyncHealth().then((ok) => {
        Core.id("onboarding-sync-status").textContent = ok
          ? "Sync service detected!"
          : "Sync service not detected. Start it and try again."
      })
    })

    Core.id("onboarding-skip-sync").addEventListener("click", () => {
      finishOnboarding(modal, importedCount, false)
    })

    Core.id("onboarding-sync-confirm").addEventListener("click", async () => {
      if ((await checkSyncHealth()) && (await syncConnect())) {
        finishOnboarding(modal, importedCount, true)
      } else {
        Core.id("onboarding-sync-status").textContent =
          "The sync service is not running or refused this extension."
      }
    })

    Core.id("onboarding-sync-back").addEventListener("click", () => {
      finishOnboarding(modal, importedCount, false)
    })

    Core.id("onboarding-finish").addEventListener("click", () => {
      modal.style.display = "none"
    })
  }

  /**
   * Initialize: load database, check sync, optionally trigger onboarding
   */
  const initialize = async () => {
    if (!getSettings().syncPaused && (await checkSyncHealth())) {
      // Sync service is running — JSON file is source of truth
      const pulled = await syncPull()
      if (!pulled) {
        // File may be empty/missing — fall back to localStorage
        load()
      }
    } else {
      // Another tab may connect sync later
      await loadSyncToken()
      // No sync service, or a reset left its file alone — localStorage only
      load()
    }

    if (!exists() || localStorage.getItem(ONBOARDING_KEY) === "false") {
      startOnboarding()
      return
    }
  }

  return {
    load,
    save,
    record,
    remove,
    exists,
    getExportData,
    importData,
    computeFrecency,
    titleFromUrl,
    query,
    handleSettingsCommand,
    getSettings,
    saveSettings,
    seed,
    initialize,
    syncPush,
    startOnboarding,
  }
})()
