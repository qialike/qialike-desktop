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
    // 48 core templates − the 2 Bee rows + the builtin + 15 group routes + the user's own
    // route, which the probe seeds and rule 4 keeps. The four extra core templates are CLI
    // 0.16.4's (Qianfan, Hunyuan, Spark, Baichuan); the literal moved with them, and that is
    // the point of asserting it here rather than deriving it from the same tables the CLI uses.
    expect(report.registered.length).toBe(63)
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

  /**
   * THE COMPLIANCE RULE, IN THE THREE CATEGORIES THE PRODUCT STATES IT BY.
   *
   * The requirement: on a machine whose system language is Simplified Chinese, foreign models are
   * not offered, and "foreign" means exactly three things — an endpoint that is not a mainland
   * server; a foreign relay; and a mainland relay whose catalogue carries foreign models. Those
   * providers must not appear in the provider list at all.
   *
   * THE DEFINITION IS THE CLI'S, AND THIS SUITE DOES NOT RESTATE IT. What it asserts is that the
   * CLI's own answer (`unscoped() - list()`, reported as `withheld` with each route's endpoint)
   * covers all three categories and that the page shows none of them. An endpoint-based rule and a
   * catalogue-based rule would both pass a "no openai" test; only the third category distinguishes
   * them, which is why `qiniu-ai` carries the weight below.
   */
  it('withholds exactly the three categories the compliance rule names, in the list and on the page', async () => {
    const report = await boot('cn')
    const withheldRoutes = report.withheld.map((entry) => entry.route)
    const byRoute = new Map(report.withheld.map((entry) => [entry.route, entry]))

    // ① AN ENDPOINT THAT IS NOT A MAINLAND SERVER. Foreign vendors' own APIs.
    for (const route of ['openai', 'anthropic', 'google', 'mistral', 'xai', 'meta']) {
      expect(withheldRoutes, `${route} is served from outside the mainland`).toContain(route)
      expect(byRoute.get(route).host, `${route}'s endpoint`).not.toMatch(/\.cn$/u)
    }

    // ② A FOREIGN RELAY — a gateway hosted abroad, regardless of which models it resells.
    for (const route of ['openrouter', 'together', 'vercel-ai-gateway', 'huggingface']) {
      expect(withheldRoutes, `${route} is a foreign relay`).toContain(route)
    }

    // ③ A MAINLAND RELAY THAT CARRIES FOREIGN MODELS, withheld WHOLE. This is the category that
    // proves the rule is not merely "check the hostname": qiniu-ai's endpoint is a mainland one
    // (api.qnaigc.com), and it is withheld anyway because its catalogue resells foreign models
    // (`openai/gpt-5`, `x-ai/grok-4-fast`, …) — while a mainland relay with only domestic models is
    // kept. Asserting the host is what separates this from ①/② rather than restating the rule.
    const qiniu = byRoute.get('qiniu-ai')
    expect(qiniu, 'qiniu-ai is a mainland relay with foreign models').toBeDefined()
    expect(qiniu.host).toBe('api.qnaigc.com')
    expect(withheldRoutes, 'a domestic-only mainland endpoint must survive').not.toContain('siliconflow-cn')
    expect(withheldRoutes, 'a domestic-only mainland endpoint must survive').not.toContain('moonshotai-cn')

    // AND THE COMPLIANCE REQUIREMENT ITSELF: none of the withheld routes is on the page — not as an
    // enabled row, and not as a greyed-out one the user could try to switch on.
    for (const route of withheldRoutes) {
      expect(report.page.listed, `${route} appears in the provider list`).not.toContain(route)
    }
    // The rule has to be doing real work, or "nothing withheld" would satisfy the loop above.
    expect(withheldRoutes.length).toBeGreaterThan(30)
  }, 300_000)

  it('applies that rule only to a Simplified-Chinese machine, leaving every other one whole', async () => {
    // THE OTHER HALF OF THE COMPLIANCE SENTENCE. A build that withheld these routes everywhere would
    // pass the assertions above and break every user outside the mainland. The `global` boot is the
    // control, and it names the same three categories.
    const global = await boot('global')
    for (const route of ['openai', 'anthropic', 'google', 'openrouter', 'together', 'qiniu-ai']) {
      expect(global.registered, `${route} must be served outside the mainland`).toContain(route)
      expect(global.page.listed, `${route} must be listed outside the mainland`).toContain(route)
    }
    expect(global.withheld).toEqual([])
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
   * Boot with `QIALIKE_REGION` unset, letting the shared file and the SYSTEM LANGUAGE decide.
   *
   * `language` is the value the CLI reads as an interface language. The three variables it
   * consults before `Intl` are cleared so exactly one of them is in play, which is what makes
   * the case mean the same thing on a Chinese laptop and an English CI box.
   *
   * `configRegion` is the `region` key the throwaway home starts with — omitted for the "no key"
   * case, which is the state a fresh install is in.
   *
   * @param locale - a POSIX locale, e.g. `zh_CN.UTF-8`.
   * @param configRegion - `'cn'` / `'global'` to seed the file, or undefined for no key at all.
   * @returns the probe's report.
   */
  const bootLocale = (locale, configRegion) => {
    const env = { ...process.env, LANG: locale }
    delete env.LC_ALL
    delete env.LC_MESSAGES
    delete env.LANGUAGE
    delete env.QIALIKE_REGION
    return boot('auto', configRegion, undefined, env)
  }

  it('decides from the system language when nothing overrides it', async () => {
    // THE PATH EVERY REAL LAUNCH TAKES. Every other case in this suite — and every other
    // provider suite — passes `QIALIKE_REGION` in, so all of them would stay green if the
    // locale rule stopped reaching the catalogue. This is the only assertion that the
    // desktop actually inherits it: the Host is spawned with the shell's environment, and
    // the CLI reads `LANG` out of it.
    //
    // Measured on this machine against the packaged runtime, not inferred: a Simplified
    // Chinese locale yields 22 routes and no foreign endpoint on the page, the same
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

  /**
   * THE PRECEDENCE, AS A MATRIX: `region` in the file wins; with no key, the machine's language decides.
   *
   * The two requirements this pins, in the words they were given:
   *
   *   1. `region: cn` → only compliant providers, WHATEVER the machine language is. The two cases
   *      below are the ones that would otherwise be wrong: an English or Traditional-Chinese machine
   *      whose file asks for the mainland catalogue must still get the mainland catalogue. A rule
   *      that let the language win would show forty providers whose compliance state contradicts the
   *      one thing the file exists to state.
   *   2. `region: global` → everything, whatever the machine language is. Including a Simplified-
   *      Chinese machine: the key is the escape hatch, and a language rule that overrode it would
   *      remove the only documented way out.
   *   3. NO KEY → the machine's language decides, which is the CLI's own fallback and the state a
   *      fresh install is in. Simplified Chinese scopes; everything else — Traditional Chinese
   *      included — keeps the whole catalogue.
   *
   * The machine language is passed as `LANG`, which is what the CLI reads first, so each row is one
   * variable and nothing else. Every row also asserts the PAGE, not only the adapter: a provider
   * that is withheld from the model layer but still printed in the list is the defect this whole
   * area exists to prevent.
   */
  it('gives the config file priority over the machine language, in both directions', async () => {
    // ① `cn` + a NON-Chinese machine: the file wins.
    const [cnEnglish, cnTraditional] = await Promise.all([
      bootLocale('en_US.UTF-8', 'cn'),
      bootLocale('zh_TW.UTF-8', 'cn'),
    ])
    for (const [name, report] of [['en_US', cnEnglish], ['zh_TW', cnTraditional]]) {
      expect(report.registered, `region:cn must scope a ${name} machine`).not.toContain('openai')
      expect(report.registered, `region:cn must withhold the mainland relay that resells foreign models (${name})`)
        .not.toContain('qiniu-ai')
      expect(report.registered, `region:cn must keep the domestic endpoints (${name})`).toContain('alibaba-cn')
      expect(report.page.listed, `region:cn must not list a foreign row to a ${name} machine`)
        .not.toContain('openai')
    }

    // ② `global` + a SIMPLIFIED-CHINESE machine: the file wins again, which is what makes the key an
    // escape hatch rather than a suggestion.
    const globalChinese = await bootLocale('zh_CN.UTF-8', 'global')
    expect(globalChinese.registered).toContain('openai')
    expect(globalChinese.registered).toContain('qiniu-ai')
    expect(globalChinese.page.listed).toContain('openai')

    // ③ NO key: the machine's language decides. Simplified Chinese scopes, Traditional does not.
    const noKeyChinese = await bootLocale('zh_CN.UTF-8')
    const noKeyTraditional = await bootLocale('zh_TW.UTF-8')
    expect(noKeyChinese.registered).not.toContain('openai')
    expect(noKeyChinese.page.listed).not.toContain('openai')
    expect(noKeyTraditional.registered).toContain('openai')
    expect(noKeyTraditional.page.listed).toContain('openai')
    // `zh_TW` is not a corner case to be folded into `zh`: the script/region subtag is what the rule
    // reads, and treating every `zh` as mainland would take the catalogue away from those readers.
    expect(noKeyTraditional.registered.length).toBeGreaterThan(noKeyChinese.registered.length)
  }, 300_000)

  /**
   * THE SPELLING TABLE, CHECKED AGAINST THE CLI'S OWN DECISION — NOT AGAINST A COPY OF IT.
   *
   * The CLI accepts `china` / `mainland` as well as `cn`, and `intl` / `world` as well as `global`,
   * trimmed and case-insensitive. Anything else is IGNORED and the region falls through to the next
   * source, which for a key in the file means the machine language. That table is not exported by
   * the CLI, so this application restates it to be able to say what the file asks for — and a
   * restated table can drift.
   *
   * SO THE ASSERTION IS BEHAVIOURAL. For each spelling, the payload's `override` is compared with
   * what the model layer ACTUALLY did: `override: 'cn'` must coincide with a scoped catalogue,
   * `override: 'global'` with a full one, and `override: undefined` with whatever the machine
   * language alone would produce. A spelling this application honours but the CLI ignores (or the
   * reverse) fails here, and the failure names the spelling.
   *
   * Both languages are exercised for the unrecognised values, because "falls back" has two different
   * meanings and only running both shows which one is in play.
   */
  it('parses every region spelling exactly as the CLI does, aliases and typos included', async () => {
    const SPELLINGS = [
      // The canonical pair.
      { value: 'cn', means: 'cn', machine: 'en_US.UTF-8' },
      { value: 'global', means: 'global', machine: 'zh_CN.UTF-8' },
      // The aliases, in the cases and whitespace a hand edit actually produces.
      { value: 'CN', means: 'cn', machine: 'en_US.UTF-8' },
      { value: ' Cn ', means: 'cn', machine: 'en_US.UTF-8' },
      { value: 'china', means: 'cn', machine: 'en_US.UTF-8' },
      { value: 'mainland', means: 'cn', machine: 'en_US.UTF-8' },
      { value: 'GLOBAL', means: 'global', machine: 'zh_CN.UTF-8' },
      { value: 'intl', means: 'global', machine: 'zh_CN.UTF-8' },
      { value: 'world', means: 'global', machine: 'zh_CN.UTF-8' },
      // Values the CLI does NOT recognise: no override, the machine language decides.
      { value: 'mars', means: undefined, machine: 'zh_CN.UTF-8' },
      { value: 'mars', means: undefined, machine: 'en_US.UTF-8' },
      { value: 'zh', means: undefined, machine: 'zh_CN.UTF-8' },
      { value: 'cn-north', means: undefined, machine: 'zh_CN.UTF-8' },
      { value: '1', means: undefined, machine: 'en_US.UTF-8' },
    ]

    // The two references the expectations are phrased against: what a scoped boot and a full boot
    // look like, so a CLI that changes the catalogue size does not move this test.
    const [scopedReference, fullReference] = await Promise.all([boot('cn'), boot('global')])
    const looksScoped = (report) => report.registered.length === scopedReference.registered.length
    const looksFull = (report) => report.registered.length === fullReference.registered.length

    const reports = await Promise.all(SPELLINGS.map((entry) => bootLocale(entry.machine, entry.value)))
    SPELLINGS.forEach((entry, index) => {
      const report = reports[index]
      const label = `region:${JSON.stringify(entry.value)} on a ${entry.machine} machine`
      // The payload's answer for the file's value must equal what the CLI's table says it means.
      expect(report.region?.override, `${label}: the payload misreports the spelling`).toBe(entry.means)
      // ...and the catalogue must be the one that answer implies.
      const expected = entry.means ?? (entry.machine.startsWith('zh_CN') ? 'cn' : 'global')
      if (expected === 'cn') {
        expect(looksScoped(report), `${label}: expected the scoped catalogue`).toBe(true)
        expect(report.registered, `${label}: a foreign route survived`).not.toContain('openai')
      } else {
        expect(looksFull(report), `${label}: expected the whole catalogue`).toBe(true)
        expect(report.registered, `${label}: a foreign route is missing`).toContain('openai')
      }
      // An unrecognised value must leave the page agreeing with the model layer, whichever way the
      // fallback went — that is the half a payload-only assertion cannot see.
      expect(report.page.listed.includes('openai'), `${label}: the list contradicts the rule`)
        .toBe(expected === 'global')
    })
  }, 300_000)
})
