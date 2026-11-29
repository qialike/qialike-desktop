/**
 * The region rule the CLI owns, measured on the surface this application serves.
 *
 * WHY THIS SUITE IS SEPARATE FROM THE OTHER PROVIDER SUITES. Every other one pins
 * `QIALIKE_REGION=global`: `catalogueExpectation()` derives an unscoped total from the
 * CLI's tables, so comparing it to a live registry only means anything in one region.
 * That pinning is correct and it is also why nothing else here would notice if the
 * scoping stopped working — a suite that names one region cannot see a rule about two.
 *
 * WHAT CLI 0.16.1 DECIDED, and what each assertion below is holding:
 *
 *   1. **Simplified Chinese is the mainland signal.** `zh_TW` / `zh_HK` / `zh-MO` /
 *      `zh-Hant` count as elsewhere. That is the CLI's own predicate, tested there; here
 *      the inputs are the two overrides, because a suite that depended on the runner's
 *      locale would pass or fail with the laptop.
 *   2. **The endpoint decides, not the company.** `alibaba-cn` is served; `alibaba` is
 *      not. The Kimi pair is the case that reversed a TLD-based rule: `kimi-coding`
 *      (`api.kimi.com`) is mainland, `kimi-coding-intl` (`api.kimi.ai`) is not.
 *   3. **An aggregator that resells foreign models is withheld WHOLE.** `qiniu-ai` is a
 *      mainland endpoint whose catalogue carries 30 foreign ids, so a mainland machine
 *      does not see it at all — not "qiniu-ai minus 30 rows".
 *   4. **The user's own route is never withheld.** Seeded into the throwaway home as a
 *      route no template declares; it has to survive both regions.
 *   5. **The config file outranks the environment.** `region` in `qialike.json` beats
 *      `QIALIKE_REGION`, which is the precedence every other setting in that file uses.
 *
 * AND ONE PROPERTY OF THIS APPLICATION, not of the CLI: the settings page must not
 * disagree with the adapter. It reads `tuiLlmTemplates.hiddenRoutes()` rather than
 * recomputing anything, so the assertion is that the page's enabled set IS the
 * adapter's registered set. A second implementation of the region rule would show up
 * here as a page offering a route the model layer refuses.
 *
 * The probe boots the real profile, so this suite is skipped when no runtime tree is
 * assembled.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DIST_DIR, ROOT } from '../apps/desktop-bin/lib/paths.mjs'

const RUNTIME_DIR = join(DIST_DIR, 'runtime', 'dsh')
const PROBE = join(ROOT, 'apps', 'desktop-bin', 'lib', 'region-scope-probe.mjs')
const assembled = existsSync(join(RUNTIME_DIR, 'desktop-runtime.json'))

/**
 * Boot once per (region, config) pair and remember it: each boot mounts a whole
 * profile, and the three cases below are independent of one another.
 *
 * @param region - `QIALIKE_REGION` for the boot.
 * @param configRegion - when given, also written to `qialike.json`.
 * @returns the probe's report.
 */
const boots = new Map()
function boot(region, configRegion, disabledCsv, env) {
  const key = `${region}/${configRegion ?? '-'}/${disabledCsv ?? '-'}/${env?.LANG ?? '-'}`
  const pending = boots.get(key)
  if (pending !== undefined) return pending
  const started = new Promise((resolve, reject) => {
    const args = [PROBE, RUNTIME_DIR, region]
    // The probe's arguments are positional, so asking for a `disabledCsv` forces the region
    // slot to exist; an empty string is its documented "no config region" placeholder.
    if (configRegion !== undefined || disabledCsv !== undefined) args.push(configRegion ?? '')
    if (disabledCsv !== undefined) args.push(disabledCsv)
    const child = spawn(process.execPath, args, {
      cwd: RUNTIME_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      // A locale boot has to CONTROL the variables the rule reads, and a POSIX locale
      // outranks `LANGUAGE` — so the caller passes a COMPLETE environment with the others
      // removed, rather than a delta over the developer's shell. That is what makes a
      // Chinese laptop and an English CI box agree about what this case means.
      ...(env === undefined ? {} : { env }),
    })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      const marker = out.indexOf('__REPORT__')
      if (marker < 0) {
        reject(new Error(`the region probe printed no report (exit ${String(code)}). stderr:\n${err}`))
        return
      }
      resolve(JSON.parse(out.slice(marker + '__REPORT__'.length)))
    })
  })
  boots.set(key, started)
  return started
}

describe.skipIf(!assembled)('the region scope CLI 0.16.1 owns', () => {
  it('serves the whole catalogue outside the mainland, minus the row its own switch withholds', async () => {
    const report = await boot('global')
    // The two Bee rows are hidden by `bee.enabled`, not by the region rule — 0.16.1 unions
    // both into one set, so the assertion is over the set and not over a count.
    expect(report.hidden).toEqual(['qialike-bee', 'qialike-bee-cn'])
    for (const route of ['openai', 'anthropic', 'mistral', 'qiniu-ai', 'alibaba-cn', 'kimi-coding-intl']) {
      expect(report.registered, `${route} should be served outside the mainland`).toContain(route)
    }
    expect(report.registered).toContain('deepseek-official')
    // 44 core templates − the 2 Bee rows + the builtin + 15 group routes + the user's own
    // route, which the probe seeds and rule 4 keeps.
    expect(report.registered.length).toBe(59)
  }, 300_000)

  it('withholds every endpoint that is not hosted in the mainland, and says so on the page too', async () => {
    const report = await boot('cn')
    for (const route of ['openai', 'anthropic', 'mistral', 'google', 'openrouter']) {
      expect(report.registered, `${route} is hosted outside the mainland`).not.toContain(route)
    }
    // RULE 2 — the endpoint decides, not the company or the TLD. Both of these are the same
    // vendor at two endpoints, and `kimi-coding` is the one a `.com` heuristic got backwards.
    expect(report.registered).toContain('alibaba-cn')
    expect(report.registered).not.toContain('alibaba')
    expect(report.registered).toContain('kimi-coding')
    expect(report.registered).not.toContain('kimi-coding-intl')
    // RULE 3 — an aggregator with foreign models goes WHOLE, including the mainland ones:
    // qiniu-ai is a mainland endpoint and is still absent.
    expect(report.registered).not.toContain('qiniu-ai')
    expect(report.registered).toContain('deepseek-official')

    // THE PAGE AGREES WITH THE ADAPTER, which is the property this application has to hold
    // because it delegates the region decision. This assertion is also the one that caught the
    // page reading `hiddenRoutes()`: the CLI does NOT put region-withdrawn routes there, so
    // before the fix the page called all 58 enabled while the adapter served 18.
    const page = report.page
    expect(new Set(page.enabled)).toEqual(new Set(report.registered))
    expect(page.enabled.filter((route) => page.disabled.includes(route))).toEqual([])
    expect(page.total).toBe(page.enabled.length + page.disabled.length)
    // NOT LISTED AT ALL — the stricter claim, and the one that matches the CLI's `/models`. A
    // foreign endpoint shown greyed out still tells a mainland user their catalogue holds forty
    // more providers they cannot have, and offers no action they could take.
    expect(page.disabled).not.toContain('openai')
    expect(page.disabled).not.toContain('qiniu-ai')
    // THE ONLY LISTED-BUT-UNSERVED ROWS ARE THE ONES THE USER CAN TURN ON. That is `qialike-bee`
    // and `qialike-bee-cn`, which ship off behind one switch and stay in the catalogue so the switch
    // has something to switch — the CLI keeps those template rows for the same reason. Every other
    // row on the page is served, which is what `absent` (registered routes the page does not list)
    // checks from the other side.
    expect(page.userOff).toEqual(['qialike-bee', 'qialike-bee-cn'])
    expect(page.total).toBe(report.registered.length + page.userOff.length)
    expect(page.absent).toEqual([])
  }, 300_000)

  it('keeps a region-withheld route off the list even when the user also switched it off', async () => {
    // THE OVERLAP THAT USED TO LEAK. `hidden_providers` is one flat set from this side, and a
    // withheld route that is also named there used to be reported as "you turned this off" — so
    // it stayed on the page as a grey, re-enableable row while the adapter refused to serve it.
    // A mainland user therefore saw `openai`, `moonshotai` and every foreign aggregator they had
    // switched off before upgrading, which is precisely what the region scope exists to stop.
    //
    // The two causes are indistinguishable from the withdrawal sets alone: measured on a real
    // boot, a user-disabled domestic route and a region-withheld foreign one answer `list`,
    // `unscoped`, `hidden` and `served` identically. The page therefore reads the region's own
    // answer, snapshotted from `unscoped() - list()` BEFORE the user's hides are applied.
    const report = await boot('cn', undefined, 'openai,anthropic,alibaba-cn')
    const page = report.page
    // Withheld by the region AND named in `hidden_providers`: gone either way.
    expect(page.disabled).not.toContain('openai')
    expect(page.disabled).not.toContain('anthropic')
    expect(page.enabled).not.toContain('openai')
    expect(page.enabled).not.toContain('anthropic')
    // Merely switched off by the user, on a machine that WOULD serve it: still listed, still
    // switchable. That is the half a blunter "drop everything unserved" rule would break.
    expect(page.disabled).toContain('alibaba-cn')
    expect(page.total).toBe(page.enabled.length + page.disabled.length)
  }, 300_000)

  it('keeps a hand-configured route in both regions, which is the rule that protects a working setup', async () => {
    // Rule 4. The route is not in any template, so qialike cannot know where it is served from —
    // and guessing would break exactly the user who set it up on purpose.
    for (const region of ['global', 'cn']) {
      const report = await boot(region)
      expect(report.own.registered, `the user's own route was withheld in ${region}`).toBe(true)
      expect(report.own.hidden).toBe(false)
      // Listed AND enabled: rule ④ is what keeps a hand-written endpoint out of the region rule, so
      // it must survive the page's own "do not list what this machine cannot have" pass as well.
      expect(report.page.ownRoute?.enabled).toBe(true)
    }
  }, 300_000)

  it('lets the config file outrank the environment variable, and both outrank nothing', async () => {
    // `region` in `qialike.json` is the durable override, and it wins over `QIALIKE_REGION` one
    // run — the precedence `config.ts` documents for every other setting in that file.
    const scoped = await boot('global', 'cn')
    expect(scoped.registered).not.toContain('openai')
    expect(scoped.registered).toContain('alibaba-cn')
    // The probe reports what it asked for, so a boot that ignored the argument cannot pass by
    // looking like the case above.
    expect(scoped.requested).toEqual({ env: 'global', config: 'cn' })

    const unscoped = await boot('cn', 'global')
    expect(unscoped.registered).toContain('openai')
    expect(unscoped.hidden).toEqual(['qialike-bee', 'qialike-bee-cn'])
  }, 300_000)

  /**
   * Boot with `QIALIKE_REGION` unset, letting the SYSTEM LANGUAGE decide.
   *
   * `language` is the value the CLI reads as an interface language. The three variables it
   * consults before `Intl` are cleared so exactly one of them is in play, which is what makes
   * the case mean the same thing on a Chinese laptop and an English CI box.
   *
   * @param locale - a POSIX locale, e.g. `zh_CN.UTF-8`.
   * @returns the probe's report.
   */
  const bootLocale = (locale) => {
    const env = { ...process.env, LANG: locale }
    delete env.LC_ALL
    delete env.LC_MESSAGES
    delete env.LANGUAGE
    delete env.QIALIKE_REGION
    return boot('auto', undefined, undefined, env)
  }

  it('decides from the system language when nothing overrides it', async () => {
    // THE PATH EVERY REAL LAUNCH TAKES. Every other case in this suite — and every other
    // provider suite — passes `QIALIKE_REGION` in, so all of them would stay green if the
    // locale rule stopped reaching the catalogue. This is the only assertion that the
    // desktop actually inherits it: the Host is spawned with the shell's environment, and
    // the CLI reads `LANG` out of it.
    //
    // Measured on this machine against the packaged runtime, not inferred: a Simplified
    // Chinese locale yields 18 routes and no foreign endpoint on the page, the same
    // catalogue `QIALIKE_REGION=cn` produces — which is the comparison made below, because
    // it pins the equivalence rather than a count that a CLI bump would move.
    const [locale, cn] = await Promise.all([bootLocale('zh_CN.UTF-8'), boot('cn')])
    expect(locale.requested.env).toBe('auto')
    expect(locale.registered).toEqual(cn.registered)
    expect(locale.registered).not.toContain('openai')
    expect(locale.registered).not.toContain('qiniu-ai')
    // And the page agrees, which is the half this application owns: a Chinese system must not
    // be shown forty providers its model layer refuses.
    expect(locale.page.enabled.sort()).toEqual(cn.page.enabled.sort())
    expect(locale.page.disabled).not.toContain('openai')
  }, 300_000)

  it('reads Traditional Chinese and English as elsewhere, which keeps every model', async () => {
    // The user's own line: 简体中文才算国内，繁体中文不算，可以使用所有模型. Pinned from the
    // locale side too, because `zh_TW` reaching the mainland branch would take the whole
    // catalogue away from a reader who was promised it.
    const [tw, en, global] = await Promise.all([
      bootLocale('zh_TW.UTF-8'),
      bootLocale('en_US.UTF-8'),
      boot('global'),
    ])
    for (const [name, report] of [['zh_TW', tw], ['en_US', en]]) {
      expect(report.registered, `${name} should keep the whole catalogue`).toEqual(global.registered)
      expect(report.registered, `${name} should keep openai`).toContain('openai')
    }
  }, 300_000)
})
