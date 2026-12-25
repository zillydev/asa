import assert from "node:assert/strict"
import { test } from "node:test"
import { loadPage } from "./load.mjs"

test("a visit recorded in one tab is suggested in another", () => {
  const storage = {}
  const first = loadPage({ storage })
  const second = loadPage({ storage })

  first.Suggestions.record("https://a.example")
  assert.equal(second.Suggestions.query("a.example").length, 0)

  second.windowListeners.storage({ key: "asa-suggestions-db" })
  assert.deepEqual(
    Array.from(second.Suggestions.query("a.example"), ({ href }) => href),
    ["https://a.example"],
    "reload the database when another tab stores it",
  )
})
