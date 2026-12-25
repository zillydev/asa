import assert from "node:assert/strict"
import { test } from "node:test"
import { loadPage } from "./load.mjs"

const query = "C# & 50% of a+b?"

for (const [prefix, param] of [
  ["", "q"],
  ["yt ", "search_query"],
  ["ask ", "q"],
  ["gpt ", "q"],
  ["cl ", "q"],
]) {
  test(`"${prefix}" search keeps the whole query`, () => {
    const url = new URL(loadPage().Core.composeLink(prefix + query))
    assert.equal(
      url.searchParams.get(param),
      query,
      "wrap the query in encodeURIComponent",
    )
    assert.equal(url.hash, "")
  })
}

test("gh keeps the slashes of a path", () => {
  assert.equal(
    loadPage().Core.composeLink("gh zillydev/asa"),
    "http://github.com/zillydev/asa",
  )
})
