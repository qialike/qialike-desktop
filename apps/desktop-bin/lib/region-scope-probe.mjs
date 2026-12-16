/**
 * Boot the composed profile under one REGION and report which providers it serves.
 *
 * NOT a test itself — a child program `tests/region-scope.test.mjs` spawns, once per
 * region, for the same reason the other probes are children: `runProfile` mounts a
 * real profile and takes over process lifetime.
 *
 * WHY THIS SUITE EXISTS AT ALL. The CLI owns the provider-catalogue scope
 * (`region: cn` opts into mainland-only; every machine defaults to all providers since
 * CLI 0.17.0), and this application inherits that by mounting the CLI's own provider
 * plugin rather than copying its tables. "Inherits" is a claim about behaviour, and
 * until this probe existed nothing here measured it: the other provider suites pin
 * `QIALIKE_REGION=global` precisely so their derived totals stay apples to apples,
 * which means they would all stay green if the scoping silently stopped working.
 *
 * WHAT IT REPORTS, and why each half is needed:
 *
 *   · `registered`  the adapter's route set — what can actually answer a request;
 *   · `hidden`      the `tuiLlmTemplates` service's withdrawal set, which is where the
 *                   region decision lands (CLI unions it into the same set the Bee switch
 *                   uses);
 *   · `page`        the settings route's own view, one row per catalogue template with
 *                   its `enabled` flag. This application does NOT recompute the region
 *                   rule, so the only thing that can keep the page and the adapter
 *                   agreeing is that the page reads this set. If that ever changes,
 *                   the two disagree HERE rather than in front of a user.
 *
 * AND ONE HAND-CONFIGURED ROUTE. The CLI's fourth rule is "a route the user wrote by
 * hand is never withheld", so the throwaway home seeds one: a route no template
 * declares, with its own endpoint. It must survive both scope settings — that is the
 * whole point of the rule, and it is invisible to every static check.
 *
 * Usage: `node region-scope-probe.mjs <runtimeDir> <cn|global|auto> [configRegion] [disabledCsv]`
 *
 *   · `<cn|global|auto>`  `QIALIKE_REGION` for the boot — or `auto` to leave it UNSET, which
 *                       is the default scope (`global`) and how every real launch decides
 *                       when there is no override. The caller can still set `LANG` /
 *                       `LC_*` on the child to prove the machine language is no longer
 *                       consulted;
 *   · `[configRegion]`  when given, also written to `qialike.json` as `region` — the
 *                       durable override, which outranks the environment;
 *   · `[disabledCsv]`   comma-separated routes written to `hidden_providers`, i.e. what the
 *                       user switched off on the page. A route that is ALSO withheld by the
 *                       cn scope must still stay off the list — that overlap is the defect
 *                       this argument exists to exercise.
 *
 * Prints one JSON object.
 *
 * @module qialike-desktop/region-scope-probe
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [runtimeDir, region, configRegion, disabledCsv] = process.argv.slice(2)
if (runtimeDir === undefined || (region !== 'cn' && region !== 'global' && region !== 'auto')) {
  process.stderr.write('usage: region-scope-probe.mjs <runtimeDir> <cn|global|auto> [configRegion] [disabledCsv]\n')
  process.exit(2)
}

const home = mkdtempSync(join(tmpdir(), 'qialike-region-'))
process.env.DSH_HOME = home
// Set BEFORE the profile mounts: the CLI's `region()` is memoised on first use, which
// is exactly what a real launch does.
//
// `auto` MEANS "NO OVERRIDE" and is the only mode that exercises the default scope itself
// (`global` since CLI 0.17.0). The other two pass a value in, so a suite built on them alone
// can be green while the default path — the one every real launch takes — is broken. The
// variable is DELETED rather than left alone because the suite inherits the runner's
// environment: a developer whose shell exports QIALIKE_REGION would otherwise turn the
// default case into a repeat of the override case without saying so.
if (region === 'auto') delete process.env.QIALIKE_REGION
else process.env.QIALIKE_REGION = region

/** A route no shipped template declares: the user's own endpoint, so rule ④ applies. */
const OWN_ROUTE = 'my-own-relay'

writeFileSync(join(home, 'qialike.json'), `${JSON.stringify({
  // An empty string is the placeholder the caller passes when it only wants `disabledCsv`;
  // writing `region: ''` would be a real (if unrecognised) value, so it is dropped here.
  ...(configRegion === undefined || configRegion === '' ? {} : { region: configRegion }),
  // WHAT THE USER SWITCHED OFF, written the way the page writes it. A route that is ALSO
  // withheld by the region must still stay off the list — that overlap is the defect this
  // argument exists to exercise.
  ...(disabledCsv === undefined || disabledCsv === ''
    ? {}
    : { hidden_providers: disabledCsv.split(',').filter((route) => route.length > 0) }),
  llm: {
    providers: {
      [OWN_ROUTE]: {
        displayName: 'My Own Relay',
        baseURL: 'https://relay.example.com/v1',
        api: 'openai-completions',
        apiKeyEnv: 'MY_OWN_RELAY_API_KEY',
        models: [{ id: 'house-model' }],
      },
    },
  },
}, null, 2)}\n`)

try {
  const appBoot = await import(pathToFileURL(join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')).href)
  const profileBoot = await import(pathToFileURL(join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')).href)

  const profileDir = join(home, 'profiles', 'qialike-desktop')
  appBoot.initProfile(profileDir, [
    '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@qialike/qialike-desktop-app',
  ])
  const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  const profile = appBoot.loadProfileDirectory('dsh', profileDir, installAnchor)

  const running = await profileBoot.runProfile({
    environment: appBoot.loadLayeredEnv('dsh'),
    profile: 'qialike-desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: [],
    args: ['--no-open', '--port', '0'],
  })

  const ctx = running.ctx
  const registered = ctx.get('llm').listProviders().map((provider) => provider.id)
  const service = ctx.get('tuiLlmTemplates')

  // The settings page, read over the authenticated route — the same handler the
  // browser calls. Nothing here recomputes the region rule; the page's `enabled`
  // flags are the assertion that it reads the CLI's own set.
  const origin = `http://127.0.0.1:${ctx.get('webServer').port}`
  const __entryUrls = []
  ctx.emit(ctx.get('webServer'), 'webserver/entry-url', `${origin}/`, __entryUrls)
  const __authed = __entryUrls.find((entry) => typeof entry?.url === 'string')?.url
  if (__authed === undefined) throw new Error('no plugin minted an entry URL')
  const handshake = await fetch(__authed, { redirect: 'manual' })
  const raw = handshake.headers.get('set-cookie')
  const cookie = raw.slice(0, raw.indexOf(';'))
  const listed = await (await fetch(`${origin}/api/qialike/providers`, { headers: { cookie } })).json()

  // THE REGION'S OWN ANSWER, as the CLI states it: `unscoped()` minus `list()`. Reported with each
  // route's endpoint so a reader can see WHICH of the three compliance categories a withheld route
  // falls into — a foreign endpoint, a foreign relay, or a mainland relay that resells foreign
  // models — without this probe deciding any of them. The decision is the CLI's; this is evidence.
  const unscoped = service?.unscoped?.() ?? []
  const listedInService = new Set((service?.list() ?? []).map((template) => template.route))
  const withheldRoutes = unscoped
    .map((template) => template.route)
    .filter((route) => !listedInService.has(route))
  const endpointOf = new Map(unscoped.map((template) => [template.route, template.baseURL ?? '']))
  const withheld = withheldRoutes.map((route) => {
    const baseURL = endpointOf.get(route) ?? ''
    let host = ''
    try {
      host = new URL(baseURL).hostname
    } catch {
      host = ''
    }
    return { route, baseURL, host }
  })

  process.stdout.write(`__REPORT__${JSON.stringify({
    requested: { env: region, config: configRegion ?? null },
    registered,
    hidden: service === undefined ? null : service.hiddenRoutes(),
    // WHAT THE PAGE ITSELF SAYS ABOUT THE REGION, taken from the same payload the browser reads.
    // It is what makes the spelling table checkable against the CLI's real decision: for every
    // spelling written into the file, `override` here must explain what the model layer did.
    region: listed.region,
    // WHAT THE REGION REMOVED, and from the CLI's two lists rather than from a rule restated here.
    withheld,
    page: {
      total: listed.routes.length,
      // EVERY ROUTE ON THE PAGE, which is what "must not appear in the provider list" is about: a
      // foreign route shown greyed out is still a row the user can read and try to switch on.
      listed: listed.routes.map((row) => row.route),
      enabled: listed.routes.filter((row) => row.enabled).map((row) => row.route),
      disabled: listed.routes.filter((row) => !row.enabled).map((row) => row.route),
      ownRoute: listed.routes.find((row) => row.route === OWN_ROUTE) ?? null,
      // The reason travels with the row, so the page can name it instead of printing "disabled" for
      // two facts whose remedies live in different files. Reporting the tally here is what keeps the
      // claim "the page can say why" from being a claim about code nobody has seen run.
      // A ROUTE THIS MACHINE IS NOT OFFERED IS NOT ON THE PAGE AT ALL — the same answer the CLI's
      // `/models` gives. `absent` is derived from the adapter rather than from the page, so the
      // assertion is that the page agrees with the model layer instead of with itself.
      absent: registered.filter((route) => !listed.routes.some((row) => row.route === route)),
      userOff: listed.routes.filter((row) => row.offReason === 'user').map((row) => row.route),
    },
    own: {
      registered: registered.includes(OWN_ROUTE),
      hidden: service === undefined ? null : service.hiddenRoutes().includes(OWN_ROUTE),
    },
  })}\n`)

  await running.shutdown.shutdown(0)
  process.exit(0)
} finally {
  rmSync(home, { recursive: true, force: true })
}
