/**
 * The rows the 0.2.0-rc.2 upgrade added, and the ones whose safety is a name comparison.
 *
 * WHY THIS SUITE EXISTS. Moving the harness gate from 0.1.7-rc.2 to 0.2.0-rc.2 pulled in 448 upstream
 * commits, and three of the row changes are invisible to every static check this repository had:
 *
 *   1. **`desktop-product-telemetry` and `product-analytics` are new, and both are guarded by
 *      `ctx.get('profileContext')?.name !== 'desktop'`.** This application's profile is named
 *      `qialike-desktop`, so the guard keeps them off. That is safe today and *accidentally* so: the
 *      safety rests on a name comparison, which means renaming the profile would silently start
 *      shipping analytics. The assertion makes the dependency explicit.
 *   2. **`otel` is a new base row with no `disabled` key, so it mounts.** Whether that matters is a
 *      question about *what consumes the service*, and the answer is unchanged by the upgrade — but
 *      that had to be established rather than assumed, and it is recorded below.
 *   3. **`ui-settings-session-log` is a new web-app row that brought the `session-log-deepseek`
 *      settings namespace with it**, which is why the namespace count moved 14 → 15. A row that
 *      silently failed to mount would show up here as a smaller number.
 *
 * HOW THE STATE IS READ, because the obvious way is wrong. `entry.options.disabled` holds the raw
 * `!!js "…"` expression — a truthy *string* — so reading it reports `false` for every row and would
 * have asserted the exact opposite of the truth. The evaluated flag is `entry.disabled`, which is what
 * upstream's own loader sweep reads, and `entry.fiber.state` (2 = active) distinguishes disabled from
 * mounted. Both are read by the probe; this file asserts on its report.
 *
 * The probe boots the profile in-process, so it is skipped when the runtime tree is absent.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DIST_DIR, ROOT } from '../apps/desktop-bin/lib/paths.mjs'

const RUNTIME_DIR = join(DIST_DIR, 'runtime', 'dsh')
const PROBE = join(ROOT, 'apps', 'desktop-bin', 'lib', 'profile-additions-probe.mjs')
const assembled = existsSync(join(RUNTIME_DIR, 'desktop-runtime.json'))

/** `fiber.state` for an active row, as `app-boot` numbers it. */
const FIBER_ACTIVE = 2

/**
 * Boot one probe process and return its report, optionally with extra environment.
 *
 * Each boot mounts a whole profile, so reports are cached by the telemetry environment: the
 * default case is shared by most assertions, and the telemetry-switch cases each need their own
 * process because `readProfilePatches` reads `process.env` at launch.
 *
 * @param extraEnv - additional environment variables for the boot (e.g. `DSH_TELEMETRY_MODE`).
 * @returns the probe's report.
 */
const probeCache = new Map()
function bootProbe(extraEnv = {}) {
  const key = JSON.stringify(Object.entries(extraEnv).sort())
  const cached = probeCache.get(key)
  if (cached !== undefined) return cached
  const started = new Promise((resolve, reject) => {
    // `cwd` and an absolute runtime path are both load-bearing: a relative path leaves the profile
    // composed with no services, which the probe refuses outright.
    const env = { ...process.env, DSH_HOME: undefined }
    delete env.DSH_TELEMETRY_MODE
    delete env.DSH_TELEMETRY_DISABLED
    Object.assign(env, extraEnv)
    const child = spawn(process.execPath, [PROBE, RUNTIME_DIR], {
      cwd: RUNTIME_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', reject)
    child.on('close', () => {
      const marker = out.indexOf('__REPORT__')
      if (marker < 0) {
        reject(new Error(`the probe printed no report. stderr:\n${err}`))
        return
      }
      resolve(JSON.parse(out.slice(marker + '__REPORT__'.length)))
    })
  })
  probeCache.set(key, started)
  return started
}

/** Boot once and reuse: the profile takes seconds to settle. */
const probe = () => bootProbe()

describe.skipIf(!assembled)('the rows 0.2.0-rc.2 added', () => {
  it('keeps both telemetry rows off, and asserts the guard that keeps them off', async () => {
    // The assertion is the pairing: the rows are disabled AND the profile is not named `desktop`.
    // Either fact alone is a coincidence; together they are the reason, and a rename that breaks the
    // second while leaving the first would show up here.
    const report = await probe()
    expect(report.profileName).not.toBe('desktop')
    expect(report.watched.desktopProductTelemetry?.disabled).toBe(true)
    expect(report.watched.productAnalytics?.disabled).toBe(true)
    // Disabled means no fiber at all, which is the stronger statement: a row with a pending fiber
    // could still activate later.
    expect(report.watched.desktopProductTelemetry?.fiberState).toBe(null)
    expect(report.watched.productAnalytics?.fiberState).toBe(null)
    // And the service they would provide is absent, which is the effect a user could observe.
    expect(report.services.productAnalytics).toBe(false)
  })

  it('mounts the otel service, with the base row left in its feedback-only mode', async () => {
    // `otel` is a Service definition — it opens no channel itself; the senders are the rows that
    // consume it. The upstream web-app rows that would send product telemetry are disabled above.
    // Harness 0.3.0-rc.5's base row computes its mode with `!!js process.env.DSH_TELEMETRY_MODE ||
    // 'FEEDBACK_ONLY'` (the later master refactor that moved this into `readProfilePatches` is not
    // in the rc.5 release tag). The probe reads the backend's own `sessionTelemetry.sharing`, so
    // this assertion holds whichever layer selected the mode. With no telemetry variable set the
    // row is feedback-only. Recorded here so the next upgrade re-checks the consumer rather than
    // the service.
    const report = await probe()
    expect(report.watched.otel?.disabled).toBe(false)
    expect(report.watched.otel?.fiberState).toBe(FIBER_ACTIVE)
    expect(report.services.otel).toBe(true)
    expect(report.telemetry?.disabled).toBe(false)
    expect(report.telemetry?.fiberState).toBe(FIBER_ACTIVE)
    expect(report.telemetry?.sharing).toBe('feedback-only')
    expect(report.telemetry?.mode).toBe('FEEDBACK_ONLY')
    expect(report.services.sessionTelemetry).toBe(true)
  })

  it('honours DSH_TELEMETRY_MODE=DISABLED, whichever layer selects the mode', async () => {
    // On the 0.3.0-rc.5 release tag the base row itself reads `process.env.DSH_TELEMETRY_MODE`, so
    // the desktop Host gets the switch through upstream's `runProfile` without a desktop-side copy
    // of the selection logic. The launch environment must reach the Host's process, which
    // `hostEnvironment` preserves. A silent regression here would fail open.
    const report = await bootProbe({ DSH_TELEMETRY_MODE: 'DISABLED' })
    expect(report.telemetry?.disabled).toBe(false)
    expect(report.telemetry?.sharing).toBe('disabled')
    expect(report.telemetry?.mode).toBe('DISABLED')
  })

  it('honours DSH_TELEMETRY_DISABLED=1 by disabling the row outright', async () => {
    // The older hard opt-out is applied by `readProfilePatches` as `{ id: 'session-telemetry-otel',
    // disabled: true }`. The base row lives inside one `- insert:` group, so this only works when the
    // row id is collected from the composed entries rather than the top-level patch list — the bug
    // the CLI's telemetry-env test records upstream.
    const report = await bootProbe({ DSH_TELEMETRY_DISABLED: '1' })
    expect(report.telemetry?.disabled).toBe(true)
    expect(report.telemetry?.mode).toBeNull()
    expect(report.services.sessionTelemetry).toBe(false)
  })

  it('fails closed on an invalid DSH_TELEMETRY_MODE', async () => {
    // rc.5 does not coerce an unknown mode for a launcher-driven profile: the base row's `!!js`
    // expression passes `FULL` straight into the plugin's schema, which rejects it. The row then
    // fails to activate (`1 entry did not activate`) and no `sessionTelemetry` backend is
    // registered — so nothing can upload, which is the privacy property this pins. A later
    // harness launcher that normalises the value to `DISABLED` still leaves the backend in the same
    // closed state, so assert on the absent backend as well as the mode.
    const report = await bootProbe({ DSH_TELEMETRY_MODE: 'FULL' })
    expect(report.telemetry?.mode).toBeNull()
    expect(report.telemetry?.sharing).toBeNull()
    expect(report.telemetry?.fiberState).not.toBe(FIBER_ACTIVE)
    expect(report.services.sessionTelemetry).toBe(false)
  })

  it('mounts the new session-log settings row and its namespace', async () => {
    // 14 → 15 namespaces: this row is the reason. Asserting both halves means a row that mounts but
    // fails to register its namespace is distinguishable from one that never mounted.
    const report = await probe()
    expect(report.watched.uiSettingsSessionLog?.disabled).toBe(false)
    expect(report.watched.uiSettingsSessionLog?.fiberState).toBe(FIBER_ACTIVE)
    expect(report.namespaces).toContain('session-log-deepseek')
  })

  it('keeps every one of this application’s own rows mounted', async () => {
    // A slot that stopped matching would drop a row rather than fail, so the set is asserted. These
    // nine cover the visible surface: the settings page, the model layer, the three gateway groups, the
    // theme picker, the two workspace mutations and this application's policy row. There were ten until
    // CLI 0.16.1 deleted the `azure` group — and with it the `./azure` export this row was mounted from,
    // which is why the row had to be deleted rather than merely skipped.
    const report = await probe()
    for (const id of [
      'qialike-fs-tools',
      'qialike-policy',
      'qialike-llm',
      'qialike-opencode',
      'qialike-china-gateways',
      'qialike-foreign-gateways',
      'qialike-theme',
      'qialike-providers',
      'qialike-brand',
    ]) {
      expect(report.ourRows, `${id} is not mounted`).toContain(id)
    }
  })
})
