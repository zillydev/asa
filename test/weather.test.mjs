import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { loadPage } from "./load.mjs"

const HOUR = 3600000

const forecast = (temperature, startedAt) => {
  const hours = Array.from({ length: 336 }, (_, i) =>
    new Date(startedAt + i * HOUR).toISOString(),
  )
  return {
    hourly: {
      time: hours,
      temperature_2m: hours.map(() => temperature),
      uv_index: hours.map(() => 1),
      cloud_cover: hours.map(() => 0),
      precipitation_probability: hours.map(() => 0),
    },
  }
}

const openPage = ({ respond, locate, cached = true }) => {
  const old = forecast(10, Date.now() - 13 * 24 * HOUR)
  const requests = []
  const page = loadPage({
    storage: cached
      ? {
          "forecast-data": JSON.stringify(old),
          "forecast-until": old.hourly.time.at(-1),
        }
      : {},
    geolocation: {
      getCurrentPosition:
        locate ??
        ((resolve) => resolve({ coords: { latitude: 1, longitude: 2 } })),
    },
    fetch: async (url) => {
      requests.push(url)
      return { json: async () => respond() }
    },
  })
  page.Weather.initialize()
  const click = async () => {
    page.element("status").listeners.click()
    await sleep(20)
  }
  return { ...page, requests, click }
}

test("a click replaces a cached forecast", async () => {
  const page = openPage({ respond: () => forecast(25, Date.now()) })
  await page.click()
  assert.equal(page.requests.length, 1)
  assert.equal(page.element("temperature").textContent, 25)
  assert.equal(
    JSON.parse(page.storage["forecast-data"]).hourly.temperature_2m[0],
    25,
  )
})

test("page load shows the cached forecast without asking for a location", async () => {
  const page = openPage({
    locate: () => assert.fail("page load asked for a location"),
  })
  await page.Weather.updateDisplay(true)
  assert.equal(page.requests.length, 0)
  assert.equal(page.element("temperature").textContent, 10)
})

for (const [failure, options] of [
  ["the request fails", { respond: () => ({ error: true }) }],
  ["no location is given", { locate: (_, reject) => reject(new Error()) }],
]) {
  test(`a click keeps the cached forecast when ${failure}`, async () => {
    const page = openPage(options)
    await page.click()
    assert.equal(page.element("temperature").textContent, 10)
    assert.ok(page.storage["forecast-data"])
  })
}

test("a second click while one is loading is ignored", async () => {
  const waiting = []
  const page = openPage({ locate: (resolve) => waiting.push(resolve) })
  await page.click()
  await page.click()
  assert.equal(waiting.length, 1)
})

test("a click works again after a failure", async () => {
  const replies = [{ error: true }, forecast(25, Date.now())]
  const page = openPage({ respond: () => replies.shift(), cached: false })
  await page.click()
  await page.click()
  assert.equal(page.element("temperature").textContent, 25)
})
