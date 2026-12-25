import fs from "node:fs"
import vm from "node:vm"

const read = (path) =>
  fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8")

const createElement = () => ({
  value: "",
  textContent: "",
  innerHTML: "",
  style: {},
  classList: { add() {}, remove() {} },
  children: [],
  listeners: {},
  addEventListener(type, listener) {
    this.listeners[type] = listener
  },
  appendChild(child) {
    this.children.push(child)
  },
  removeChild(child) {
    this.children.splice(this.children.indexOf(child), 1)
  },
  get firstChild() {
    return this.children[0]
  },
  scrollTo() {},
  focus() {},
  setSelectionRange() {},
})

/**
 * Run the page scripts against a minimal fake DOM and return their modules.
 */
export const loadPage = ({
  storage = {},
  fetch = async () => {
    throw new Error("offline")
  },
  geolocation,
  prompt = () => null,
} = {}) => {
  const elements = {}
  const visited = []
  const windowListeners = {}
  const document = {
    activeElement: null,
    addEventListener() {},
    getElementById(id) {
      if (id.startsWith("t-suggest")) {
        const label = createElement()
        const suggestion = { ...createElement(), querySelector: () => label }
        return { content: { cloneNode: () => ({ children: [suggestion] }) } }
      }
      return (elements[id] ??= createElement())
    },
  }
  const context = vm.createContext({
    document,
    navigator: { userAgent: "Mac", geolocation },
    localStorage: {
      getItem: (key) => storage[key] ?? null,
      setItem: (key, value) => {
        storage[key] = String(value)
      },
      removeItem: (key) => delete storage[key],
    },
    window: {
      location: { assign: (url) => visited.push(url) },
      addEventListener(type, listener) {
        windowListeners[type] = listener
      },
    },
    location: { href: "https://newtab.test/?x", search: "?x" },
    chrome: {
      topSites: { get: async () => [] },
      bookmarks: { search: async () => [] },
    },
    console: { ...console, warn() {}, error() {} },
    requestAnimationFrame: (callback) => setTimeout(callback, 0),
    AbortController,
    URL,
    setTimeout,
    clearTimeout,
    fetch,
    prompt,
  })
  const source = [...read("index.html").matchAll(/<script src="([^"]+)"/g)]
    .map(([, path]) => read(path))
    .join("\n")
  const modules = vm.runInContext(
    `${source}\n;({ Core, LinkProviders, Search, Suggestions, Weather })`,
    context,
  )
  return {
    ...modules,
    element: document.getElementById,
    visited,
    storage,
    windowListeners,
  }
}
