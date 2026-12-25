import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { loadPage } from "./load.mjs"

const openPage = (options) => {
  const page = loadPage(options)
  page.element("pin").children = [1, 2, 3, 4, 5].map((n) => ({
    href: `https://pin${n}.test/`,
    innerHTML: `icon ${n}`,
  }))
  page.Search.initialize()
  return page
}

const type = (page, value) => {
  const box = page.element("search-value")
  box.value = value
  box.listeners.input({ inputType: "insertText" })
}

const submit = (page) =>
  page.element("search").listeners.submit({ preventDefault() {} })

test("a digit with a pin opens the pin", () => {
  const page = openPage()
  type(page, "5")
  assert.equal(page.element("search-icon-override").innerHTML, "icon 5")
  submit(page)
  assert.deepEqual(page.visited, ["https://pin5.test/"])
})

test("a digit without a pin is searched", () => {
  const page = openPage()
  type(page, "9")
  assert.equal(page.element("search-icon-override").innerHTML, "")
  submit(page)
  assert.deepEqual(page.visited, ["https://www.google.com/search?q=9"])
})

test("a digit without a pin shows search suggestions", async () => {
  const page = openPage({
    fetch: async () => ({ json: async () => ["9", ["9 to 5"]] }),
  })
  type(page, "9")
  await sleep(20)
  assert.equal(page.element("suggestion").style.display, "flex")
})

test("a space shows no suggestions", async () => {
  const page = openPage({
    fetch: async () => ({ json: async () => [" ", ["one"]] }),
  })
  type(page, " ")
  await sleep(20)
  assert.equal(page.element("suggestion").style.display, "none")
})

test("suggestions for an earlier text do not replace a pin's", async () => {
  let respond
  const page = openPage({
    fetch: () => new Promise((resolve) => (respond = resolve)),
  })
  type(page, "5a")
  await sleep(20)
  type(page, "5")
  respond({ json: async () => ["5a", ["one", "two"]] })
  await sleep(20)
  assert.equal(page.element("suggestion").children.length, 1)
})
