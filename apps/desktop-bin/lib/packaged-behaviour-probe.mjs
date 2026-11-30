/**
 * Verify a built artifact by driving its own window, rather than by reading files.
 *
 * WHY THIS EXISTS NEXT TO `packaged-app-probe.mjs`. That one answers "does it start": it launches
 * the artifact and reads the first document. This one answers the next question — "does it still DO
 * the things we changed" — for the three behaviours the provider page owns, and it asks through the
 * application's own HTTP route from inside its own renderer. Nothing is mocked: the bundle under
 * test, the Host under test, the real credential store and the real `qialike.json`.
 *
 * IT IS THE ONLY FORM OF CHECK THAT WOULD HAVE CAUGHT THE LAST THREE DEFECTS. Each of them was a
 * change that existed in the sources, passed its unit tests, and did nothing in the shipped
 * application: a provider region that never reached the Host because no one passed the system
 * language to it, a "delete" control that only appeared for rows the page itself had created, and a
 * region override that was written to the file but applied only on the next launch. Every one of
 * them answered "ok: true" somewhere.
 *
 * WHAT IT PROVES, AND WHAT IT DOES NOT. The unpacked tree (`win-unpacked`, an extracted AppImage,
 * `linux-unpacked`) carries the same `app.asar` and the same `resources/dsh` runtime the installer
 * installs, so what runs here is what runs after an install — that is the point of checking this
 * directory instead of the sources. What it cannot say anything about: the installer and uninstaller,
 * code signing, the update feed, the shortcuts. Those are `package.mjs`'s gates, not this.
 *
 * Usage: `node packaged-behaviour-probe.mjs <appBinary|AppImage>`
 *
 * @module qialike-desktop/packaged-behaviour-probe
 */

import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp, removeDir, sleep, stopApp } from './app-launch.mjs'

const app = process.argv[2]
if (app === undefined) {
  console.error('usage: packaged-behaviour-probe.mjs <appBinary|AppImage>')
  process.exit(2)
}

/** Every check that ran, so the exit status can be one number rather than a reading exercise. */
const results = []
const record = (name, ok, detail) => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  — ${detail}`}`)
}

/**
 * A TCP port the OS hands out.
 *
 * NOT A CONSTANT, for the reason `ui-screenshot-probe.mjs` records: a probe that leaked its
 * application held the port, and the next run's `/json/list` answered from the STALE instance — so
 * the measurements described a window someone had already navigated. A port the OS chose cannot be
 * held by an older run.
 *
 * @returns a port that was free a moment ago.
 */
async function freePort() {
  const { createServer } = await import('node:net')
  return await new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => { resolve(port) })
    })
  })
}

/**
 * Launch the artifact and attach to its renderer.
 *
 * `home` is supplied by the caller because one check has to survive a relaunch: the region override
 * lives in `$DSH_HOME/qialike.json`, so a fresh directory would prove nothing about persistence.
 * Everything else gets its own, so one check cannot seed another.
 *
 * @param env - the environment the artifact is launched with.
 * @param home - `$DSH_HOME` for this launch.
 * @param unsetEnv - names to remove from the inherited environment; see `LOCALE_LEAK`.
 * @returns a small page driver: `evaluate`, `click`, `stop`.
 */
async function open(env, home, unsetEnv = []) {
  const port = await freePort()
  const userData = mkdtempSync(join(tmpdir(), 'qialike-behaviour-ud-'))
  const launched = launchApp({
    binary: app,
    args: [
      ...(app.endsWith('.AppImage') ? ['--appimage-extract-and-run'] : []),
      `--remote-debugging-port=${String(port)}`,
      `--user-data-dir=${userData}`,
      // Chromium's own sandbox needs namespaces a CI container often lacks, and this runs on a
      // build machine rather than a user's desktop.
      '--no-sandbox', '--disable-gpu',
    ],
    env: { ...env, DSH_HOME: home, QIALIKE_DESKTOP_USER_DATA_DIR: userData, TMPDIR: tmpdir() },
    unsetEnv,
  })
  let target
  for (let attempt = 0; attempt < 150 && target === undefined; attempt += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json()
      target = list.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl)
    } catch { /* not up yet */ }
    if (target === undefined) await sleep(1000)
  }
  if (target === undefined) throw new Error(`no debugger target on ${String(port)}\n${launched.log().slice(-1500)}`)

  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let id = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  }
  const send = (method, params) => new Promise((resolve) => {
    const next = ++id
    pending.set(next, resolve)
    ws.send(JSON.stringify({ id: next, method, params }))
  })
  /**
   * Evaluate in the page, surfacing a thrown expression.
   *
   * A silent `undefined` is indistinguishable from "the page has no such thing", which is the wrong
   * conclusion to draw from a typo in the expression itself.
   */
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    const thrown = result.result?.exceptionDetails
    if (thrown !== undefined) throw new Error(thrown.exception?.description ?? thrown.text ?? 'evaluate threw')
    return result.result?.result?.value
  }
  // The boot rows are injected after the document exists, so "the document is there" is not the
  // same fact as "the page is mounted".
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const ready = await evaluate(`typeof globalThis.__DSH_BOOT__ !== 'undefined' && !/Loading plugins/i.test(document.body.innerText)`)
    if (ready === true) break
    await sleep(1000)
  }
  await sleep(2500)

  return {
    evaluate,
    /**
     * Click the innermost element whose accessible name matches, with real input events.
     *
     * @param text - the label, or a fragment of it when `exact` is false.
     * @param exact - whether the name has to match whole.
     * @returns whether a target was found and clicked.
     */
    async click(text, exact = true) {
      const target2 = await evaluate(`(() => {
        const wanted = ${JSON.stringify(text)}
        const matches = (v) => ${exact ? 'v === wanted' : 'v.includes(wanted)'}
        const name = (el) => ((el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '')).replace(/\\s+/g, ' ').trim()
        const found = [...document.querySelectorAll('button,a,[role="button"],[role="tab"],[role="menuitem"],div,span')]
          .filter((el) => matches(name(el)))
          .map((el) => { const r = el.getBoundingClientRect()
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), area: Math.round(r.width * r.height),
              interactive: el.matches('button,a,[role="button"],[role="tab"],[role="menuitem"]') } })
          .filter((entry) => entry.area > 0)
        if (found.length === 0) return null
        found.sort((a, b) => (Number(b.interactive) - Number(a.interactive)) || (a.area - b.area))
        return found[0]
      })()`)
      if (target2 === null) return false
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, x: target2.x, y: target2.y, button: 'left', clickCount: 1 })
      }
      await sleep(2500)
      return true
    },
    async stop() {
      try { ws.close() } catch { /* already gone */ }
      await stopApp(launched.child)
      removeDir(userData)
    },
  }
}

/** The provider page's own answer: how many routes, which foreign ones, and the region it reports. */
const catalogue = (page) => page.evaluate(`(async () => {
  const data = await (await fetch('api/qialike/providers')).json()
  const foreign = ['openai', 'anthropic', 'google', 'qiniu-ai', 'kimi-coding-intl']
    .filter((route) => data.routes.some((row) => row.route === route))
  return {
    total: data.routes.length,
    foreign,
    // THE LIST ITSELF, because "must not appear in the provider list" is about every row on the
    // page — an enabled one or a greyed-out one the user could try to switch on.
    listed: data.routes.map((row) => row.route),
    region: data.region,
  }
})()`)

/**
 * The three compliance categories, by representative route.
 *
 * WHY REPRESENTATIVES AND NOT A RECOMPUTED RULE: "foreign" is the CLI's definition — an endpoint that
 * is not a mainland server, a foreign relay, and a mainland relay carrying foreign models — and this
 * probe must not decide it a second time. Naming one route per category is enough to show all three
 * are gone from the shipped list; the exhaustive, table-driven form lives in
 * `tests/region-scope.test.mjs`, which reads the CLI's own withheld set.
 */
const COMPLIANCE_CATEGORIES = {
  'a non-mainland endpoint': ['openai', 'anthropic', 'google'],
  'a foreign relay': ['openrouter', 'together', 'vercel-ai-gateway'],
  'a mainland relay carrying foreign models': ['qiniu-ai'],
}

/** Post one mutation the way the page does, and read the answer. */
const mutate = (page, body) => page.evaluate(`(async () => await (await fetch('api/qialike/providers', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}),
})).json())()`)

/**
 * The shared configuration, or an empty document when the profile has not written one yet.
 *
 * A FRESH HOME HAS NO `qialike.json`: the file appears the first time something is configured. The
 * hand edit this probe performs may therefore be the FIRST write, which is exactly what an
 * administrator deploying the application does, so treating the absence as an empty document is the
 * honest reading rather than a convenience.
 *
 * @param home - `$DSH_HOME` for this run.
 * @returns the parsed document, or `{}`.
 */
function readConfigOrEmpty(home) {
  try {
    return JSON.parse(readFileSync(join(home, 'qialike.json'), 'utf8'))
  } catch {
    return {}
  }
}

/** The `region` key the shared file stores, or undefined when it stores none. */
const readRegionKey = (home) => readConfigOrEmpty(home).region

// THE ENVIRONMENT IS CLEARED OF LOCALE AND REGION, so the two paths that decide the catalogue can be
// told apart: a launch with neither must be decided by the system language alone, and the override
// must be the only thing that changes it. `LANGUAGE` is set explicitly for the Chinese case, which is
// the variable the shell itself uses to pass the display languages on.
//
// DELETING FROM A COPY OF `process.env` IS NOT ENOUGH, and that is why `LOCALE_LEAK` exists: the
// launcher merges the caller's variables over the inherited environment, so a name only deleted here
// arrives anyway. Measured — on a build machine whose shell carries `LANG=en_US.UTF-8` the
// Simplified-Chinese case was launched as an English machine, the CLI read that `LANG` before
// `LANGUAGE`, and four compliance checks failed against a product that was behaving correctly.
const LOCALE_LEAK = ['LANG', 'LC_ALL', 'LC_MESSAGES']
const baseEnv = { ...process.env }
for (const name of [...LOCALE_LEAK, 'LANGUAGE', 'QIALIKE_REGION']) delete baseEnv[name]

let page
try {
  // ONE HOME, TWO LAUNCHES: the region override is only interesting if a relaunch reads it.
  const home = mkdtempSync(join(tmpdir(), 'qialike-behaviour-'))
  page = await open(baseEnv, home, LOCALE_LEAK)

  // ── the system language, with nothing overriding it ────────────────────────
  const unscoped = await catalogue(page)
  record('no locale and no override: the whole catalogue is offered',
    unscoped.total > 50 && unscoped.foreign.length > 0,
    `${String(unscoped.total)} routes, foreign: ${unscoped.foreign.join(',')}`)

  // ── the page offers neither a control nor a pointer at the file ────────────
  await page.click('Skip for now', false)
  await page.click('Settings', true)
  let onProviders = false
  for (let attempt = 0; attempt < 8 && !onProviders; attempt += 1) {
    onProviders = await page.click('Providers', false)
    // The providers section is recognised by its own controls, not by the file hint: that hint has
    // been removed, so waiting for it would time out on a correct build.
    if (!onProviders) onProviders = await page.evaluate(`/添加 provider|Add provider/.test(document.body.innerText)`)
  }
  // BOTH REMOVALS, ON THE RENDERED PAGE. No way to change the region from here, and no
  // `Configuration file: … — the region key …` line either: the page is a provider list, not a
  // pointer at a JSON file. Asserted as absence, because a sentence that reappears would otherwise
  // pass unnoticed — the build would still be "correct" by every other check.
  const regionUi = await page.evaluate(`(() => {
    const text = document.body.innerText
    const select = [...document.querySelectorAll('select')].find((el) =>
      [...el.options].some((option) => option.value === 'cn'))
    return {
      hasControl: select !== undefined,
      showsConfigPath: /Configuration file|配置文件/.test(text),
      namesRegionInFile: /region key in this file|region 键/.test(text),
    }
  })()`)
  record('the provider page shows no region control and no configuration-file hint',
    regionUi.hasControl === false && regionUi.showsConfigPath === false && regionUi.namesRegionInFile === false,
    `control: ${String(regionUi.hasControl)}, path: ${String(regionUi.showsConfigPath)}, `
    + `region sentence: ${String(regionUi.namesRegionInFile)}`)

  // ── a key with no profile: the row whose only removable thing is the key ────
  await mutate(page, { op: 'setKey', route: 'moonshotai-cn', value: 'probe-not-a-real-key' })
  const keyed = await page.evaluate(`(async () => {
    const data = await (await fetch('api/qialike/providers')).json()
    const row = data.routes.find((entry) => entry.route === 'moonshotai-cn')
    return { source: row.source, hasProfile: row.hasProfile, keyConfigured: row.keyConfigured }
  })()`)
  record('a key can exist on a row with no profile of its own',
    keyed.hasProfile === false && keyed.keyConfigured === true, `source=${keyed.source}`)

  const cleared = await mutate(page, { op: 'clearKey', route: 'moonshotai-cn' })
  const afterClear = await page.evaluate(`(async () => {
    const data = await (await fetch('api/qialike/providers')).json()
    const row = data.routes.find((entry) => entry.route === 'moonshotai-cn')
    return { keyConfigured: row?.keyConfigured, listed: row !== undefined }
  })()`)
  record('deleting that key removes the credential and keeps the catalogue row',
    cleared.ok === true && cleared.keyRemoved === true && afterClear.keyConfigured === false && afterClear.listed === true,
    `keyRemoved=${String(cleared.keyRemoved)}, still listed=${String(afterClear.listed)}`)

  // ── THE REGION IS EDITED IN THE FILE BY HAND, AND THAT IS THE ONLY WAY ─────
  //
  // The product decision, exercised the way a user or an administrator would: write `region` into
  // the shared qialike.json with a text editor, restart, and the catalogue is scoped. Two things are
  // measured, and the second is the one an API could otherwise break while the first still passed.
  //
  // ① THE PAGE CANNOT WRITE IT. A `setRegion` request is refused and the file is untouched — this is
  //    the control's removal made verifiable, because a control merely hidden in the bundle would
  //    leave the operation reachable from any page script.
  // ② THE FILE IS HONOURED. After editing it by hand and relaunching, the same page is scoped.
  const writeAttempt = await mutate(page, { op: 'setRegion', region: 'cn' })
  const fileBefore = readRegionKey(home)
  record('the page offers no way to write the region',
    writeAttempt.ok === false && fileBefore === undefined,
    `refused: ${String(writeAttempt.message ?? 'no message').slice(0, 60)}; region in file: ${String(fileBefore)}`)

  // The hand edit. Written the way an administrator would: read the file, add the key, save — and
  // the file may not exist yet, because this profile has not needed to write one.
  const config = readConfigOrEmpty(home)
  config.region = 'cn'
  writeFileSync(join(home, 'qialike.json'), `${JSON.stringify(config, null, 2)}\n`)
  const stillWhole = await catalogue(page)
  record('a hand edit does not move the running model layer, which is why it needs a restart',
    stillWhole.total > 50, `still ${String(stillWhole.total)} routes before the relaunch`)

  // ── the relaunch applies it ────────────────────────────────────────────────
  await page.stop()
  page = await open(baseEnv, home, LOCALE_LEAK)
  const scoped = await catalogue(page)
  record('after a restart the hand-edited region scopes the catalogue',
    scoped.total < 30 && scoped.foreign.length === 0, `${String(scoped.total)} routes, foreign: none`)

  // ── and the interface language did not move with it ───────────────────────
  // THE SEPARATION THE PRODUCT PROMISES: region decides what may be used, the language decides how
  // it is read, and the two answers are independent. The menu is opened and read the way a person
  // reads it, because what the product offers is the menu — not the dictionaries behind it.
  await page.click('Skip for now', false)
  await page.click('Settings', true)
  const opened = await page.evaluate(`(() => {
    const selector = [...document.querySelectorAll('button')].find((el) => {
      const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '')).trim()
      return /^(English|中文)$/.test(label) || /language|语言/i.test(el.getAttribute('aria-label') || '')
    })
    if (selector === undefined) return null
    return { label: (selector.textContent || '').trim() }
  })()`)
  const expanded = opened === null ? false : await page.click(opened.label, true)
  const languages = expanded
    ? await page.evaluate(`(() => [...document.querySelectorAll('[role="menuitem"]')]
        .map((el) => (el.textContent || '').trim()).filter((text) => text.length > 0))()`)
    : []
  record('the interface language is still a choice of exactly two, unaffected by the region',
    languages.length === 2, `the Language menu offers ${languages.join(' / ') || 'nothing'}`)
  await page.stop()
  page = undefined

  // ── COMPLIANCE: a Simplified-Chinese machine, with nothing written in the file ─
  //
  // THE REQUIREMENT, STATED THE WAY IT HAS TO HOLD: when the computer running this application has
  // a Simplified-Chinese system language, foreign models are not offered — and that must be true
  // with no `region` key anywhere, because the default has to be safe rather than configured.
  //
  // `LANGUAGE` is the channel the shell uses to tell the Host what language the machine is
  // (see `systemLanguageOf` in apps/desktop/src/host-process.ts): the environment cannot carry it on
  // Windows, where ICU follows the regional format instead. Setting it here exercises the same edge
  // the shell writes, on a fresh home with no configuration at all.
  const complianceHome = mkdtempSync(join(tmpdir(), 'qialike-behaviour-zh-'))
  page = await open({ ...baseEnv, LANGUAGE: 'zh_Hans_CN:en_US' }, complianceHome, LOCALE_LEAK)
  const chinese = await catalogue(page)
  record('COMPLIANCE: a Simplified-Chinese machine with no region key is offered no foreign model',
    chinese.foreign.length === 0 && chinese.region.override === undefined,
    `${String(chinese.total)} routes, foreign: ${chinese.foreign.join(',') || 'none'}, `
    + `region key: ${String(chinese.region.override)}`)

  // CATEGORY BY CATEGORY, ON THE LIST ITSELF. A single "no openai" would also pass an implementation
  // that only checked hostnames, so the third category is the one that has to be named: `qiniu-ai`
  // is a MAINLAND endpoint withheld because its catalogue resells foreign models.
  for (const [category, routes] of Object.entries(COMPLIANCE_CATEGORIES)) {
    const present = routes.filter((route) => chinese.listed.includes(route))
    record(`COMPLIANCE: ${category} is absent from the provider list`,
      present.length === 0,
      present.length === 0 ? `none of ${routes.join(', ')} is listed` : `listed: ${present.join(', ')}`)
  }
  await page.stop()
  page = undefined

  // The other side of the same rule: Traditional Chinese is NOT the mainland, and the rule must leave
  // that machine's catalogue alone. A test that only proved the zh-Hans case would pass on an
  // implementation that treated every `zh` as mainland.
  const traditionalHome = mkdtempSync(join(tmpdir(), 'qialike-behaviour-tw-'))
  page = await open({ ...baseEnv, LANGUAGE: 'zh_Hant_TW:en_US' }, traditionalHome, LOCALE_LEAK)
  const traditional = await catalogue(page)
  record('COMPLIANCE: Traditional Chinese keeps the whole catalogue, as the rule defines it',
    traditional.foreign.length > 0, `${String(traditional.total)} routes, `
    + `foreign: ${traditional.foreign.join(',') || 'none'}`)
} finally {
  if (page !== undefined) await page.stop()
  // A relaunch or a crash can outlive the handle this script holds; on Windows the tree is what
  // has to go, and `taskkill /T` is the only spelling that reaches it.
  try {
    execSync(process.platform === 'win32' ? 'taskkill /IM qialike-desktop.exe /T /F' : 'pkill -f qialike-desktop', { stdio: 'ignore' })
  } catch { /* nothing left to stop */ }
}

const failed = results.filter((entry) => !entry.ok)
console.log(`\n${String(results.length - failed.length)}/${String(results.length)} checks passed`)
if (failed.length > 0) {
  for (const entry of failed) console.log(`  failed: ${entry.name}`)
  process.exitCode = 1
}
