/**
 * The providers settings API (`qialike.json` as the source of truth).
 *
 * Two of this module's three load-bearing behaviours were established by
 * measurement, not by reading, because the obvious implementation of each is
 * wrong in a way that looks fine:
 *
 *   · Restarting the provider row. `entry.update({}, false, true)` reads as "force
 *     a restart with unchanged options" and is a **no-op**: the Loader restarts a
 *     fiber only when the changed-key set contains `config`, and an empty set
 *     never gets there. The working call is the fiber update that `_patchContext`
 *     itself performs. A wrong choice here is invisible at runtime — the save
 *     succeeds, the file is right, and the adapter keeps serving the old routes.
 *   · Withdrawing a route. `hidden_providers` in `qialike.json` is read by the
 *     CLI's *interface*, not its adapter, so writing it changes what the page
 *     shows and nothing about what the model layer serves. `hideRoutes()` on the
 *     `tuiLlmTemplates` service is what re-registers the adapter.
 *
 * Both produce a running, plausible-looking application. The probe therefore
 * asserts the live registry at each step, and this suite keeps the probe.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DIST_DIR, ROOT } from '../apps/desktop-bin/lib/paths.mjs'

const RUNTIME_DIR = join(DIST_DIR, 'runtime', 'dsh')
const PROBE = join(ROOT, 'apps', 'desktop-bin', 'lib', 'providers-api-probe.mjs')
const assembled = existsSync(join(RUNTIME_DIR, 'desktop-runtime.json'))

/** Boot once for every assertion: the probe performs the whole edit session. */
const probe = (() => {
  let pending
  return () => pending ??= new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PROBE, RUNTIME_DIR], {
      cwd: RUNTIME_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('exit', (code) => {
      const marker = out.indexOf('__REPORT__')
      if (marker < 0) {
        reject(new Error(`the settings probe produced no report (exit ${String(code)}):\n${out}\n${err}`))
        return
      }
      resolve({ report: JSON.parse(out.slice(marker + '__REPORT__'.length)), stderr: err })
    })
  })
})()

describe.skipIf(!assembled)('the providers settings API', () => {
  it('reads the shared configuration file and lists the whole catalogue', async () => {
    const { report } = await probe()
    expect(report.before.status).toBe(200)
    // The builtin + EVERY core template + the gateway-group routes + the route the probe seeded. Derived
    // from the CLI's own tables rather than written down here: this was the literal 63, and it went stale
    // the moment the CLI shipped another provider. See catalogue-expectation.mjs.
    //
    // THIS PAGE COUNTS ONE MORE ROW THAN THE PROFILE MOUNTS, and that is the point of the `hiddenBySwitch`
    // term: the CLI keeps the template row for a provider that ships off (QiaLike Bee) so the switch has
    // something to turn back on, and settings is built from that template list. The registry test asserts
    // the route is absent from the *mount*; this one asserts the row is still *offered*. Counting only
    // `catalogue.total` here would say the row had been deleted, which is the opposite of what happened.
    //
    // The gateway routes matter here for a reason the registry test cannot see: they are registered by
    // their own rows, so a page built from the core template list alone would omit all seventeen —
    // selectable in the chat composer, absent from settings, and therefore impossible to turn off.
    expect(report.before.total).toBe(report.catalogue.total + report.catalogue.hiddenBySwitch.length + 1)
    expect(report.before.seeded.route).toBe('seeded-gateway')
    expect(report.before.seeded.source).toBe('configured')
  }, 300_000)

  it('names BOTH deployments of its own gateway, which one switch governs', async () => {
    // CLI 0.11.4 ships Bee twice — `.com` and mainland — behind a single `bee.enabled`. The Host
    // reports the list rather than one name because the page's rule is "hide these while the
    // switch is off", and a rule written against one of two names hides half of it. Measured on
    // the CLI: `if (!resolveBeeEnabled()) for (const route of QIALIKE_BEE_ROUTES) hiddenRoutes.add`.
    const { report } = await probe()
    expect(Array.isArray(report.before.beeRoutes)).toBe(true)
    expect(report.before.beeRoutes).toEqual(['qialike-bee', 'qialike-bee-cn'])
    // Both are off by default, which is the product decision the CLI recorded on 2026-10-25:
    // "Bee still ships OFF. Its gateways serve, but the service is closed to the public."
    for (const route of report.before.beeRoutes) {
      const row = report.before.routes?.find((r) => r.route === route)
      if (row !== undefined) expect(row.enabled, `${route} shipped enabled`).toBe(false)
    }
  })

  it('names its own gateway, and reports it switched off until the user turns it on', async () => {
    // The page lists what is configured plus this one route. It has to come from the Host,
    // because the name is the CLI's constant (`QIALIKE_BEE_ROUTE`) and a second copy of it in
    // the browser would be a second place to change. And it has to arrive switched OFF: the
    // gateway ships as a beta, so a default install shows no provider rows at all rather than
    // offering a route nobody asked for.
    const { report } = await probe()
    expect(report.before.beeRoutes).toEqual(['qialike-bee', 'qialike-bee-cn'])
    for (const row of report.before.beeRows) {
      expect(row.enabled, `${row.route} shipped enabled`).toBe(false)
      expect(row.keyConfigured, `${row.route} reported a key by default`).toBe(false)
    }
  })

  it('merges rather than replaces, keeping keys this application does not own', async () => {
    // The file is shared with the CLI, which stores many keys here. A writer that
    // serialized only its own section would silently delete the user's settings —
    // and the loss would surface in the terminal client, not here.
    const { report } = await probe()
    expect(report.before.foreignKey).toBe('off')
    expect(report.save.foreignKeyKept).toBe('off')
    expect(report.save.seededKept).toBe(true)
    expect(report.remove.seededKept).toBe(true)
  }, 300_000)

  it('saves a provider and reloads the running adapter', async () => {
    const { report } = await probe()
    expect(report.save.ok).toBe(true)
    expect(report.save.remounted).toBe(true)
    expect(report.save.onDisk.baseURL).toBe('https://probe.example/v1')
    expect(report.save.onDisk.api).toBe('anthropic-messages')
    expect(report.save.onDisk.models).toHaveLength(2)
    expect(report.save.listed.modelCount).toBe(2)
    // The assertion the no-op remount would fail: the model layer must actually
    // be serving the new route, not merely have it on disk.
    expect(report.save.registered).toBe(true)
  }, 300_000)

  it('withdraws a disabled route from the adapter, not just from the page', async () => {
    const { report } = await probe()
    expect(report.disable.ok).toBe(true)
    expect(report.disable.onDisk).toEqual(['probe-gateway'])
    expect(report.disable.enabledInList).toBe(false)
    // The whole reason `hideRoutes` is called instead of only writing the key.
    expect(report.disable.stillRegistered).toBe(false)
  }, 300_000)

  it('brings a re-enabled route back', async () => {
    // `hideRoutes` only ever adds to the hidden set, so enabling cannot be its
    // mirror image; it needs the remount, and the persisted set has to agree.
    const { report } = await probe()
    expect(report.enable.ok).toBe(true)
    expect(report.enable.registeredAgain).toBe(true)
    expect(report.enable.stillHiddenOnDisk).toBe(false)
  }, 300_000)

  it('shows a gateway route and names the group that holds it', async () => {
    // `opencode`, not `azure`: CLI 0.16.1 deleted the azure group along with its
    // `./azure` export, so the row this probe used to exercise no longer exists.
    const { report } = await probe()
    expect(report.group.rowGroup).toBe('opencode')
    expect(report.group.rowGroupDisabled).toBe(true)
    expect(report.group.rowEnabled).toBe(false)
  }, 300_000)

  it('honours a group switch at boot', async () => {
    // `opencode: { enabled: false }` in the shared file, applied by that group's own
    // plugin as it mounts — a second control over the same routes, and the one that
    // outranks this API.
    const { report } = await probe()
    expect(report.group.disabledAtBoot).toBe(true)
  }, 300_000)

  it('refuses to enable a route its group switch holds off, naming the file key', async () => {
    // The failure this replaces: answering `ok: true` for an enable that does not
    // happen. The group's plugin re-reads its switch on every service replacement,
    // so clearing this row's own flag cannot bring the route back — and the page
    // has no way to tell a real success from that one.
    const { report } = await probe()
    expect(report.group.enableOk).toBe(false)
    expect(report.group.enableMessage).toContain('opencode')
    expect(report.group.enableMessage).toContain('enabled')
    expect(report.group.enabledAfter).toBe(false)
  }, 300_000)

  it('reports first run from the credential store, not from a seen-it flag', async () => {
    // Derived from the store so that clearing every key brings the page back and
    // configuring one elsewhere keeps it away. A flag would leave someone with no
    // keys looking at an application that appears ready and cannot answer.
    const { report } = await probe()
    expect(report.welcome.firstRunAtBoot).toBe(true)
  }, 300_000)

  it('stores a provider key through the credentials service', async () => {
    const { report } = await probe()
    expect(report.welcome.keyOk).toBe(true)
    // The reference is the profile's own, resolved on the host rather than trusted
    // from the caller, so the key and the profile that reads it agree.
    expect(report.welcome.keyRef).toBe('DEEPSEEK_API_KEY')
    expect(report.welcome.keyConfigured).toBe(true)
    // And the fact that closes the first-run page is the same one it opened on.
    expect(report.welcome.firstRunAfterKey).toBe(false)
  }, 300_000)

  it('sets the default model the profile will start sessions with', async () => {
    // Written to the harness settings document, not to `qialike.json`: this is a
    // preference of this surface's profile, unlike the provider catalogue the two
    // products share.
    const { report } = await probe()
    expect(report.welcome.defaultBefore.provider).toBe('deepseek-official')
    expect(report.welcome.setDefaultOk).toBe(true)
    expect(report.welcome.defaultAfter.model).toBe('deepseek-v4-pro')
  }, 300_000)

  it('refuses a profile the CLI could not load, without writing it', async () => {
    const { report } = await probe()
    expect(report.validation.ok).toBe(false)
    expect(report.validation.message).toContain('baseURL')
  }, 300_000)

  it('removes a provider from the file and from the adapter', async () => {
    const { report } = await probe()
    expect(report.remove.ok).toBe(true)
    expect(report.remove.goneFromList).toBe(true)
    expect(report.remove.goneFromDisk).toBe(true)
    expect(report.remove.routeNoLongerHidden).toBe(true)
  }, 300_000)

  it('takes the provider key with it, so re-adding asks for one', async () => {
    // THE FAILURE THIS GUARDS IS INVISIBLE ON THE PAGE. Removing a provider dropped its profile
    // but left the key in `.credentials.yaml`, so the row vanished — looking correct — while a
    // usable secret stayed on disk. Re-adding the same route then reported `keyConfigured: true`
    // and reused that key, which is exactly wrong for the two reasons a user removes a provider:
    // switching accounts, or a revoked key.
    const { report } = await probe()
    // The setup itself has to hold, or the other two assertions prove nothing.
    expect(report.remove.keyWasStored).toBe(true)
    expect(report.remove.keyGoneAfterRemove).toBe(true)
    expect(report.remove.keyStillGoneAfterReAdd).toBe(true)
    // AND IT IS SAID OUT LOUD, because the notice under the list is the only place a user can learn
    // it: the row disappears whether the key went or not.
    expect(report.remove.keyRemoved).toBe(true)
  }, 300_000)

  it('offers a delete for a key it can remove, on a row with no profile of its own', async () => {
    // THE ROW THE PAGE COULD NOT REMOVE. A key can be set without a profile — the first-run
    // overlay does exactly that, and so does the CLI's own `/models` — and the row is then
    // `template`. The page's delete control was limited to `builtin | configured`, so such a
    // provider could be given a key and never be rid of it: measured on the shipped build,
    // `setKey` for `moonshotai-cn` reported source `template`, enabled, key set, Edit only.
    //
    // `hasProfile` and `declaredModels` are what the page now reads to decide which removal a row
    // can have; both come from the file rather than from `source`, which cannot answer either.
    const { report } = await probe()
    expect(report.clearKey.rowSource).toBe('template')
    expect(report.clearKey.rowHasProfile).toBe(false)
    expect(report.clearKey.rowKeyConfigured).toBe(true)
    expect(report.clearKey.keyRemoved).toBe(true)
    expect(report.clearKey.keyGoneAfterClear).toBe(true)
  }, 300_000)

  it('clears a key without inventing a profile or withdrawing the route', async () => {
    // The two side effects that would be worse than the bug. Writing a profile for the route would
    // change what the CLI serves — and, because that profile would not match its template, exempt
    // the route from the region rule — while adding the route to `hidden_providers` would take the
    // catalogue entry away, which is the only way back in.
    const { report } = await probe()
    expect(report.clearKey.ok).toBe(true)
    expect(report.clearKey.profileNotInvented).toBe(true)
    expect(report.clearKey.notHidden).toBe(true)
  }, 300_000)

  it('reports whether the file holds a profile, and what that profile declares', async () => {
    // The edit form rebuilds the model list from this. It used to prefill it empty, so saving an
    // edit dropped the route's models — which the CLI reads as "the user's own endpoint"
    // (`isHandConfigured` compares the two lists) and therefore exempts from the region rule.
    const { report } = await probe()
    expect(report.profile.addedHasProfile).toBe(true)
    expect(report.profile.addedDeclaredModels).toEqual(['probe-small', 'probe-large'])
    expect(report.profile.seededHasProfile).toBe(true)
    // A row that resolves to its template says so, and does not restate the template's models.
    expect(report.profile.templateHasProfile).toBe(false)
    expect(report.profile.templateDeclaredModels).toBeUndefined()
  }, 300_000)

  it('reads the region from the shared file and never writes it', async () => {
    // THE PRODUCT DECISION: `region` in the shared qialike.json decides which providers — and which
    // models inside them — may be used, and it is edited BY HAND in that file. The settings page
    // offers no control, and the API offers no write operation: an accepted `setRegion` would be a
    // hidden way to change a compliance setting, reachable from any page script.
    //
    // Both halves are asserted, and the second is asserted ON DISK: the refusal has to leave the
    // file alone, not merely report that it did.
    const { report } = await probe()
    // The read: nothing stored at boot, and the environment's pin reported rather than ignored.
    expect(report.region.atBoot.override).toBeUndefined()
    expect(report.region.envAtBoot).toBe('global')
    // The absence of a write: refused, with a message naming the unknown operation, and the key is
    // still not in the file afterwards.
    expect(report.region.writeOk).toBe(false)
    expect(report.region.writeMessage).toContain('setRegion')
    expect(report.region.keyStillAbsent).toBe(true)
    expect(report.region.overrideAfterAttempt).toBeUndefined()
  }, 300_000)

  it('reports the region with the CLI\'s own spelling table, aliases included', () => {
    // THE READ PATH MUST AGREE WITH THE CLI ABOUT WHAT THE FILE SAYS. The CLI accepts `china` /
    // `mainland` for the mainland and `intl` / `world` for everywhere else, trimmed and
    // case-insensitive; anything else is IGNORED so the value falls through to the next source.
    // This application restates that table (the CLI does not export it) to be able to report the
    // file's meaning, and a restated table drifts — so it is pinned here in both bundles.
    //
    // THE BEHAVIOURAL half of the same property lives in `tests/region-scope.test.mjs`, which boots
    // the real profile for every spelling and compares what the model layer did with what this
    // table said. This one is the cheap guard: the spellings must be present at all.
    const host = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'index.js'), 'utf8')
    for (const spelling of ['china', 'mainland', 'intl', 'world']) {
      // Either quote style: the compiled output uses `'`, a minified client bundle would use a
      // backtick, and this assertion is about the case label rather than about punctuation.
      expect(host, `the CLI's aliases are missing, so ${spelling} would read as "no override"`)
        .toMatch(new RegExp(`case ['"\`]${spelling}['"\`]`, 'u'))
    }
    // Trimmed and lower-cased before the table is consulted, which is the CLI's tolerance.
    expect(host).toContain('value.trim().toLowerCase()')
    // And an unrecognised value yields `undefined` — the fallback, not a pinned region.
    expect(host).toMatch(/default: return undefined;/u)
  }, 300_000)
})

describe.skipIf(!assembled)('the client half reaches the browser', () => {
  const manifest = JSON.parse(
    readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'package.json'), 'utf8'),
  )

  it('declares dsh.client with the web platform', () => {
    expect(manifest.dsh?.client?.platform).toBe('web')
  })

  it('exports a ./client bundle, which the scanner requires of any dsh.client package', () => {
    expect(typeof manifest.exports['./client']?.default).toBe('string')
  })

  it('names the slot contract owner as a dependency edge, per shipped convention', () => {
    // `inject` is informational (preflight display, HMR diffing); the real
    // ordering comes from `ctx.slots.inject`. It still has to name the package
    // that declares the slot, not the one that declares it at runtime.
    expect(manifest.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-settings')
  })

  it('registers under the row id the boot graph carries, which is the package name', () => {
    // The module loader keys the registered factory by this id and fails the row
    // with "loaded without registering <id>" when the two disagree.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    const id = /id:\s*'([^']+)'/u.exec(bundle)
    expect(id?.[1]).toBe(manifest.name)
  })

  it('offers a search box over the provider list', () => {
    // The page lists every row — the builtin, every template and the gateway groups — and the
    // CLI's own picker has a search field for the same list. This pins that the box exists,
    // that it is labelled for assistive technology, and that it filters on the three things
    // a person remembers: what the provider is called, the config's route id, and the
    // endpoint. A filter that matched only `route` would look broken to anyone typing the
    // display name they see on screen.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    expect(bundle).toContain("type: 'search'")
    expect(bundle).toContain("'aria-label': t('search')")
    expect(bundle).toMatch(/\$\{row\.displayName\} \$\{row\.route\} \$\{row\.baseURL\}/u)
    // And it says so when nothing matches, rather than rendering an empty list that reads as
    // a failed load.
    expect(bundle).toContain("t('searchEmpty')")
  })

  it('lists what is configured plus the product gateway, and nothing else', () => {
    // WHY THIS IS A STATIC ASSERTION. The list rule is a predicate over the Host's rows, and
    // the row shape is fixed by the API tests above. What could regress silently is the rule
    // itself — a page that printed all 63 routes again would still pass every API test and
    // still be the thing this replaced: a wall of mostly-empty rows where the question
    // "which providers do I have?" has to be answered by reading.
    //
    // The two survivors are pinned separately because they come from different reasons: a set
    // credential, and the product's own gateway while it is switched on.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    // Two separate rules, and the order matters: the gateway is decided by its switch ALONE,
    // so a key under a switched-off gateway does not bring it back. That is the CLI's
    // behaviour — the route is withdrawn from the registry, not merely filtered — and a row
    // here for a route the model layer is not serving would be a row no request can use.
    // AND THE GATEWAY IS A LIST, NOT A NAME. CLI 0.11.4 renamed `qialike` to `qialike-bee` and
    // added `qialike-bee-cn`; both sit behind one switch, and the CLI hides them together. A page
    // that matched a single name would leave the mainland row on screen while the switch read
    // "off" — the half-hidden state the CLI's own commit calls out by name.
    expect(bundle).toContain('isBeeRoute')
    expect(bundle).toMatch(/bee\.includes\(route\)/)
    expect(bundle).toMatch(/if \(isBeeRoute\(row\.route\)\) return row\.enabled === true/)
    expect(bundle).toMatch(/return row\.keyConfigured === true/)
    // ...and the switched-off gateway is not offered by the catalogue either. Hiding it from
    // the list alone would leave a way to save a profile under a route the CLI refuses to use.
    expect(bundle).toMatch(/all\.filter\(\(row\) => !\(isBeeRoute\(row\.route\) && row\.enabled !== true\)\)/)
    // And the full catalogue stays reachable, or nothing could ever be added.
    expect(bundle).toContain("t('addProviderFromCatalogue')")
    expect(bundle).toContain("t('addCustomProvider')")
  })

  it('offers a removal for every row that has something to remove', () => {
    // THE RULE THIS REPLACES WAS `source === 'builtin' || source === 'configured'`, and it left the
    // most common keyed row unremovable. A key set without a profile — the first-run overlay, the
    // CLI's `/models` — leaves the route as `template`, so the row showed "key set" with Edit as
    // its only control: a provider that could be given a key and never be rid of it. The page now
    // keys on what the row actually owns: `hasProfile` (a profile to delete) and `keyConfigured`
    // (a credential to delete).
    //
    // STATIC, FOR THE SAME REASON AS THE LIST RULE ABOVE: the predicates are the feature, and a
    // bundle that reverted to `source` would still pass every API test.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    expect(bundle).toContain('row.hasProfile === true')
    // The key-only action, which is the half that did not exist at all.
    expect(bundle).toContain("op: 'clearKey'")
    expect(bundle).toMatch(/row\.keyConfigured !== true \|\| \(row\.hasProfile === true && row\.source !== 'builtin'\)/)
    // And the two actions do not both appear where one would do: a configured row's delete already
    // takes its key, so it does not also offer "delete key".
    expect(bundle).toContain("row.source === 'builtin' ? t('reset') : t('remove')")
  })

  it('rebuilds the model list an edit starts from, instead of emptying it', () => {
    // THE DEFECT THIS PINS. The editor prefilled `models: ''`, so saving an edit wrote a profile
    // with no model list. Two consequences, the second invisible: the row reports "0 declared
    // models", and the CLI stops recognising the profile as a copy of its template — its test for
    // "the user's own endpoint" — which EXEMPTS the route from the region rule. Measured on a
    // mainland boot: saving `openai` from the form with an empty list answered `ok: true` and the
    // route was served, while the same save carrying the template's list was refused as withheld.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    expect(bundle).toContain('row.declaredModels')
    expect(bundle).toMatch(/models: modelIdsOf\(row\)\.join\('\\n'\)/)
  })

  it('requests the app route document-relative', () => {
    // The served document carries `<base href="./">`, so a root-absolute literal
    // resolves against the origin rather than the document and breaks under a
    // mount prefix. The harness spells every browser-side route this way.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    expect(bundle).toContain("const API = 'api/qialike/providers'")
    expect(bundle).not.toMatch(/['"]\/api\/qialike\/providers['"]/u)
  })

  it('offers no region control, and no hint about the file either', () => {
    // THE PRODUCT DECISION, PINNED IN BOTH BUNDLES. `region` decides which providers — and which
    // models inside them — may be used, and it is a compliance setting shared with the CLI, so it is
    // edited by hand in qialike.json. No control, no write operation, and nothing on the shell's
    // bridge that exists only to serve one: a `restart` in the preload would be a capability with no
    // consumer left.
    //
    // AND NO HINT EITHER, BY REQUEST. The page used to print `Configuration file: <path> — the region
    // key in this file …`; both halves are gone. The reason is that this page is a list of providers:
    // a path to a JSON file, followed by a sentence about a key inside it, is instruction for an
    // administrator, not information for someone choosing a provider. The key's behaviour is
    // unchanged and still tested (`tests/region-scope.test.mjs`), it is simply not advertised here.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    const host = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'index.js'), 'utf8')

    // No control: no select, no write op, no restart button, no bridge call.
    expect(bundle).not.toContain("op: 'setRegion'")
    expect(bundle).not.toContain("t('regionCn')")
    expect(bundle).not.toContain("t('regionGlobal')")
    expect(bundle).not.toContain('dshDesktopBoot.restart')
    // No write operation on the Host, which is the half a page script could otherwise reach.
    expect(host).not.toContain("op === 'setRegion'")
    // ...while the file's own `region` is still read and reported, so a probe or a maintainer can say
    // which overrides were in play. Absence of a writer must not become absence of the answer.
    expect(host).toContain('function storedRegion')
    expect(host).toContain('function environmentRegion')

    // NEITHER THE PATH NOR THE SENTENCE, INCLUDING THEIR DICTIONARY ENTRIES. Deleting the markup but
    // leaving `configAt`/`regionInFile` in the dictionaries would pass a "no text on screen" check
    // while leaving two dead strings to be resurrected by the next edit.
    expect(bundle).not.toContain('data.configPath')
    expect(bundle).not.toContain("t('regionInFile')")
    expect(bundle).not.toContain("t('configAt')")
    expect(bundle).not.toContain('Configuration file')
    expect(bundle).not.toContain('配置文件')
  })

  it('leaves no restart channel anywhere in the shell', () => {
    // THE CLEANUP THAT FOLLOWS FROM THE CONTROL'S REMOVAL. The channel, its handler and the preload
    // method were added for the region control and nothing else used them; an IPC surface with no
    // caller is reachable from the renderer and earns nothing. `tests/shell-boot-bootstrap.test.mjs`
    // owns the bridge's shape; this pins the specific capability that went with the control.
    for (const file of ['src/ipc.ts', 'src/main.ts', 'preload/preload.cjs']) {
      const text = readFileSync(join(ROOT, 'apps', 'desktop', file), 'utf8')
      expect(text, `${file} still carries the restart channel`).not.toContain('restart-app')
      expect(text, `${file} still carries the restart channel`).not.toContain('RESTART_APP')
      expect(text, `${file} still handles restartApp`).not.toContain('restartApp')
    }
  })

  it('keeps the interface languages at exactly Chinese and English', () => {
    // THE INTERFACE LANGUAGE IS NOT PART OF THE REGION QUESTION. Region decides which providers and
    // models may be used, and it is set in the shared `qialike.json` so both products agree. The
    // language this window is read in is a separate choice with a separate answer, and it is offered
    // in exactly two forms.
    //
    // THIS SUITE OWNS THE RULE BECAUSE THE RULE IS EASY TO BREAK BY ACCIDENT: the Language row in
    // Settings lists the locales a package REGISTERS, so adding a dictionary — for a third
    // language, or to name a region — puts a new entry in that menu. The register call is therefore
    // pinned at two entries.
    const bundle = readFileSync(join(ROOT, 'packages', 'qialike-desktop-providers', 'lib', 'client.js'), 'utf8')
    const registered = /ctx\.locale\.register\(NS,\s*\{\s*([a-z, ]+)\s*\}\)/u.exec(bundle)
    expect(registered, 'the dictionary registration moved or changed shape').not.toBeNull()
    expect(registered[1].split(',').map((name) => name.trim())).toEqual(['en', 'zh'])
  })
})
