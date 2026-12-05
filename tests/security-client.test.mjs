/**
 * The Security page's browser half: what it renders, and what its buttons ask the Host to do.
 *
 * WHY A STUB LOADER AND A MINI RENDERER. The page talks to `api/qialike/security` through `fetch` and draws
 * through the `settings.section` slot, neither of which exists outside the harness client. Lifting the bundle
 * out of its file and running it against a fake `__ModuleLoader__`, a fake `fetch`, a stateful `react` and a
 * recording client context covers the behaviour while leaving the pixels to a real desktop — the same
 * division `tests/update-client.test.mjs` and `tests/theme-client.test.mjs` use.
 *
 * WHY THE FETCH STUB ANSWERS WITH A STATE MACHINE RATHER THAN ONE FIXED BODY. The page's whole contract is
 * "every mutation re-reads the Host's answer": the list it renders after an add is the response's `paths`,
 * not the local array plus the new entry. A stub that always returned the same body could not tell those
 * apart, which is exactly the defect (a page holding its own copy) this would otherwise miss.
 *
 * WHAT IS NOT COVERED: that the section appears in a real Settings column, that the directory listing looks
 * right on Windows, and that the browser's drive rows are reachable. The first is asserted at the profile
 * level (`tests/profile-boot.test.mjs`); the other two need a Windows desktop.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createContext, Script } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { ROOT } from '../apps/desktop-bin/lib/paths.mjs'

const BUNDLE = join(ROOT, 'packages', 'qialike-desktop-policy', 'lib', 'client.js')
const SOURCE = readFileSync(BUNDLE, 'utf8')

/** The module id the bundle registers itself under; also the row's package name. */
const PLUGIN_ID = '@qialike/qialike-desktop-policy'

/**
 * A `react` that re-renders, with the three hooks this bundle uses.
 *
 * Hook storage is keyed by call order per component — the shape React itself relies on for a component with
 * no conditional hooks, which this one is. `useCallback` and `useEffect` advance the cursor like `useState`,
 * or the next hook would read the previous one's slot and the page would render a stale list while every
 * assertion about the API still passed.
 *
 * @returns the stub, plus `mount` and the tree as of the last render.
 */
function makeReact() {
  const stores = new Map()
  const cleanups = []
  let scope = ''
  let cursor = 0
  let component = null
  let props = null
  let rendered = null

  const storeFor = () => {
    let store = stores.get(scope)
    if (store === undefined) { store = new Map(); stores.set(scope, store) }
    return store
  }

  const expand = (node, path) => {
    if (node === null || node === undefined || typeof node !== 'object' || Array.isArray(node)) return node
    if (typeof node.type !== 'function') {
      return { ...node, children: node.children.map((child, index) => expand(child, `${path}.${index}`)) }
    }
    const savedScope = scope
    const savedCursor = cursor
    scope = path
    cursor = 0
    const output = node.type({ ...node.props, children: node.children })
    scope = savedScope
    cursor = savedCursor
    return expand(output, path)
  }

  const renderNow = () => {
    scope = 'root'
    cursor = 0
    rendered = expand(component(props), 'root')
    return rendered
  }

  const React = {
    createElement: (type, elementProps, ...children) => ({
      type,
      props: elementProps ?? {},
      children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false),
    }),
    useState(initial) {
      const index = cursor
      cursor += 1
      const store = storeFor()
      if (!store.has(index)) store.set(index, typeof initial === 'function' ? initial() : initial)
      const set = (next) => {
        const current = store.get(index)
        store.set(index, typeof next === 'function' ? next(current) : next)
        renderNow()
      }
      return [store.get(index), set]
    },
    useCallback(fn) {
      // No dependency comparison: the stub re-renders synchronously and the component captures only
      // state it already reads through `useState`, so returning the fresh closure is faithful enough.
      cursor += 1
      return fn
    },
    useEffect(effect) {
      const index = cursor
      cursor += 1
      const store = storeFor()
      if (store.has(index)) return
      store.set(index, true)
      const cleanup = effect()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
  }

  return {
    React,
    mount(Component, componentProps) {
      component = Component
      props = componentProps
      stores.clear()
      renderNow()
      // Twice: the first render runs the effect, whose promise may set state and re-enter the renderer;
      // returning the first pass would hand back a frame the component had already replaced.
      return renderNow()
    },
    tree: () => rendered,
    cleanup() {
      for (const fn of cleanups.splice(0)) fn()
      stores.clear()
    },
  }
}

/** Every string in a rendered tree, in document order. */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('\n')
  return textOf(node.children)
}

/** Every node with a click handler, so a test can find a button by its label. */
function buttons(node, found = []) {
  if (node === null || node === undefined || typeof node !== 'object' || Array.isArray(node)) return found
  if (typeof node.props?.onClick === 'function') found.push(node)
  for (const child of node.children ?? []) buttons(child, found)
  return found
}

/**
 * Find a button by its label.
 *
 * EXACT TEXT WINS, and that matters here: "Protect" (a row) and "Protect this directory" (the form)
 * both contain "Protect", and clicking the wrong one protects a different directory. The CLI has two
 * keys for exactly that reason, so the stub must be able to tell them apart.
 */
function button(node, label) {
  const all = buttons(node)
  const exact = all.find((candidate) => textOf(candidate.children).trim() === label)
  if (exact !== undefined) return exact
  const partial = all.find((candidate) => textOf(candidate.children).includes(label))
  expect(partial, `no button labelled ${JSON.stringify(label)}`).toBeDefined()
  return partial
}

/** Let every queued promise callback run (the page chains two or three per mutation). */
async function settle() {
  // A macrotask turn, not just a microtask hop: `fetch` and `response.json()` are separate awaited
  // promises, and the mutation handler awaits both before it asks the Host for the new snapshot.
  for (let round = 0; round < 3; round += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Mount the section against a scripted Host.
 *
 * The fake Host keeps the list itself and answers every request with the CURRENT list, which is what the
 * real route does — so a page that forgot to re-read would show the old one and fail the assertions below.
 *
 * @returns the mounted tree, the request log, the fake Host's list and helpers to click buttons.
 */
async function mountPage() {
  const home = '/home/u'
  const workspace = '/home/u/project'
  let paths = [{ path: '/home/u/client-work', display: '~/client-work' }]
  const requests = []

  const snapshot = () => ({
    ok: true,
    platform: 'linux',
    home,
    workspaceRoot: workspace,
    mode: 'workspace-write',
    paths,
  })

  const fetchStub = async (url, options = {}) => {
    requests.push({ url, method: options.method ?? 'GET', body: options.body === undefined ? undefined : JSON.parse(options.body) })
    const parsed = new URL(url, 'http://host/')
    if ((options.method ?? 'GET') === 'GET') {
      if (parsed.searchParams.has('dir')) {
        const dir = parsed.searchParams.get('dir')
        return respond({
          ...snapshot(),
          browse: {
            dir,
            display: dir,
            parent: '/home/u',
            drives: [],
            entries: [{ name: 'sub', path: `${dir}/sub`, hidden: false }],
          },
        })
      }
      return respond(snapshot())
    }
    const body = JSON.parse(options.body)
    if (body.op === 'add') {
      // One scripted refusal, so the page's "show the Host's own words" contract is testable. The real
      // refusal comes from `checkProtectedPath`; the sentence it returns names the path it judged.
      if (body.path === workspace) {
        return respond({ ok: false, message: `${workspace} covers the workspace (${workspace})` })
      }
      paths = [...paths, { path: body.path, display: body.path }]
      return respond({ ok: true, added: body.path, display: body.path, ...snapshot() })
    }
    if (body.op === 'remove') {
      paths = paths.filter((entry) => entry.path !== body.path)
      return respond({ ok: true, removed: body.path, display: body.path, ...snapshot() })
    }
    return respond({ ok: false, message: 'unknown op' })
  }
  const respond = (payload) => ({ json: async () => payload })

  let captured
  const context = createContext({
    window: { __ModuleLoader__: { load: (entry) => { captured = entry } } },
    fetch: fetchStub,
    URL,
    console: { error: () => {}, warn: () => {} },
  })
  new Script(SOURCE, { filename: BUNDLE }).runInContext(context)
  expect(captured, 'the bundle registered nothing with __ModuleLoader__').toBeDefined()

  const mini = makeReact()
  const registered = []
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    locale: {
      register: (ns, dictionaries) => { registered.push({ ns, dictionaries }) },
      bind: (ns) => (key) => `${ns}:${key}`,
    },
    slots: {
      inject: (name, fn) => { fn() },
      register: (options, Component) => { registered.push({ slot: options.name, options, Component }) },
    },
  }
  const exports = captured.factory((id) => {
    if (id === 'react') return mini.React
    throw new Error(`the bundle required ${id}, which this stub does not provide`)
  })
  exports.apply(ctx)

  const section = registered.find((item) => item.Component !== undefined && item.slot === 'settings.section')
  expect(section, 'the bundle registered no settings section').toBeDefined()
  const t = (key) => {
    const dictionaries = registered.find((item) => item.dictionaries !== undefined)?.dictionaries
    return dictionaries?.en?.[key] ?? `«${key}»`
  }
  mini.mount(section.Component, { t })
  await settle()
  return {
    mini,
    requests,
    section,
    tree: () => mini.tree(),
    /** Click a button by label and let the round trips finish. */
    async click(label) {
      button(mini.tree(), label).props.onClick()
      await settle()
    },
    /** Type into the manual path field. */
    async type(value) {
      const input = findInput(mini.tree())
      expect(input, 'the page has no path field').toBeDefined()
      input.props.onChange({ target: { value } })
      await settle()
    },
    paths: () => paths,
  }
}

/** The first text input in the tree. */
function findInput(node) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findInput(child)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof node.props?.onChange === 'function' && typeof node.props?.value === 'string') return node
  return findInput(node.children)
}

describe('the Security page bundling', () => {
  it('is a settings section of its own, next to Providers', async () => {
    const page = await mountPage()
    expect(page.section.slot).toBe('settings.section')
    expect(page.section.options.id).toBe('qialike-security')
    // After Providers (20) and before Update (30): both pages answer "what may the model reach".
    expect(page.section.options.order).toBe(25)
    expect(typeof page.section.options.label).toBe('function')
    // The module id has to be the package name: the loader keys the factory by it and fails the row with
    // "loaded without registering <id>" when the two disagree.
    expect(PLUGIN_ID).toBe(JSON.parse(readFileSync(join(ROOT, 'packages', 'qialike-desktop-policy', 'package.json'), 'utf8')).name)
  })

  it('shows the persisted list with a display form, and the boundary it cannot keep', async () => {
    const page = await mountPage()
    const text = textOf(page.tree())
    expect(text).toContain('~/client-work')
    // The three gap sentences are the feature's honesty, not decoration: full access, the shell text check
    // and the excluded tools. A page that showed only the list would imply a completeness it does not have.
    expect(text).toMatch(/file tools refuse/u)
    expect(text).toMatch(/command text/u)
    expect(text).toMatch(/MCP tools/u)
  })

  it('makes a removal take two presses, and removes by the path the Host stored', async () => {
    const page = await mountPage()
    // First press only arms: the list is a security promise, and the CLI's contract is the same two-step.
    await page.click('Remove')
    expect(page.requests.filter((request) => request.method === 'POST')).toHaveLength(0)
    expect(textOf(page.tree())).toContain('Confirm removal')
    await page.click('Confirm removal')
    const removal = page.requests.filter((request) => request.method === 'POST')
    expect(removal).toHaveLength(1)
    expect(removal[0].body).toEqual({ op: 'remove', path: '/home/u/client-work' })
    // Rendered from the Host's answer, not from a local array: the row is gone and the page re-read it.
    expect(textOf(page.tree())).not.toContain('~/client-work')
    expect(page.requests.filter((request) => request.url === 'api/qialike/security' && request.method === 'GET').length)
      .toBeGreaterThan(1)
  })

  it('browses from the home directory and protects the directory being shown', async () => {
    const page = await mountPage()
    await page.click('Browse directories')
    const listing = page.requests.find((request) => request.url.includes('?dir='))
    expect(listing, 'the browser did not ask for a listing').toBeDefined()
    expect(listing.url).toContain(encodeURIComponent('/home/u'))
    expect(textOf(page.tree())).toContain('sub')
    await page.click('Protect this directory')
    const add = page.requests.filter((request) => request.method === 'POST').at(-1)
    expect(add.body).toEqual({ op: 'add', path: '/home/u' })
    expect(page.paths()).toHaveLength(2)
  })

  it('protects a row from the listing, which is the CLI\'s `space`', async () => {
    const page = await mountPage()
    await page.click('Browse directories')
    // The row's own button, not the form's primary action: the two targets are different directories and
    // conflating them was a real defect in the CLI's panel.
    await page.click('Protect')
    const add = page.requests.filter((request) => request.method === 'POST').at(-1)
    expect(add.body).toEqual({ op: 'add', path: '/home/u/sub' })
  })

  it('accepts a typed path as the escape hatch the CLI also has', async () => {
    const page = await mountPage()
    await page.type('~/notes')
    await page.click('Protect this path')
    const add = page.requests.filter((request) => request.method === 'POST').at(-1)
    expect(add.body).toEqual({ op: 'add', path: '~/notes' })
  })

  it("reports a refusal in the Host's own words instead of dropping it", async () => {
    // `checkProtectedPath` is the only gate, and its sentence names the path it judged — which is what lets
    // a user reconcile "I picked ~/x" with the answer. The page must show it, not replace it with "failed",
    // and it must NOT add the entry to the list before the Host agrees.
    const page = await mountPage()
    await page.type('/home/u/project')
    await page.click('Protect this path')
    expect(textOf(page.tree())).toContain('covers the workspace')
    expect(page.paths()).toHaveLength(1)
  })
})
