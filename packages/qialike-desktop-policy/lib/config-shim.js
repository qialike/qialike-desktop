/**
 * The three `qialike.json` operations the compiled protected-directory guard calls.
 *
 * HAND-WRITTEN, AND DELIBERATELY SMALL. `security-paths.ts` (CLI 0.16.4) imports
 * `configPath`, `readSection` and `writeSection` from the CLI's `config.ts`; that module is not
 * compiled here because it pulls in `yaml`, `dsh-home-paths`' full home resolution and a migration
 * path this row has no use for. What the guard actually needs is one JSON file and one section of
 * it, which is all this file provides — see `cli-policy.mjs`'s rewrite table.
 *
 * WHY IT MIRRORS THE WRITER RATHER THAN REUSING THE PROVIDERS ONE. The providers package already
 * writes this file, and it is a different runtime member: importing it from here would make this
 * security row depend on the provider layer being placed, which is not a relationship either
 * package has. The RULES are the ones already recorded there and in the CLI: merge rather than
 * replace, two-space JSON with a trailing newline, mode 0600. The one deliberate difference from
 * the CLI's own writer is the same improvement the providers package makes — the write is atomic,
 * because both products write this file and a half-written document would take the other one down.
 *
 * WHAT IT DOES NOT DO: notify anyone. The CLI's `writeSection` fires an in-process listener
 * registry; this build's single listener is the policy row itself, which pushes the new list to
 * the sandbox policy at the point it writes (see `security-api.js`). A registry here would be a
 * second mechanism for one caller.
 *
 * @module @qialike/qialike-desktop-policy/config-shim
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/** Absolute path of the shared configuration file. */
export function configPath() {
  return dshHomePath('qialike.json')
}

/**
 * Read the configuration document.
 *
 * Absent or unparsable is `{}`, matching the CLI: a half-written file must not take a tool decision
 * down, and every reader treats a missing key as a default.
 *
 * @returns the parsed document, or an empty one.
 */
export function readConfig() {
  try {
    const parsed = JSON.parse(readFileSync(configPath(), 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed
  } catch {
    // Missing or malformed -> defaults.
  }
  return {}
}

/**
 * One section of the document, or `undefined` when unset.
 *
 * @param {string} key - the top-level section name.
 * @returns the section value.
 */
export function readSection(key) {
  return readConfig()[key]
}

/**
 * Merge one section into the document and write it.
 *
 * @param {string} key - the top-level section name.
 * @param {unknown} value - the section value; `undefined` drops the key (JSON.stringify does).
 * @returns {boolean} whether the write landed.
 */
export function writeSection(key, value) {
  const path = configPath()
  const temporary = join(dirname(path), `.qialike.json.${String(process.pid)}.tmp`)
  try {
    const next = { ...readConfig(), [key]: value }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, path)
    // `mode` only applies at creation; an older 0644 file would otherwise keep its bits.
    chmodSync(path, 0o600)
    return true
  } catch {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // The cleanup is best-effort; the write failure is what matters.
    }
    return false
  }
}
