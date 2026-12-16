/**
 * Keep `apply_patch` off unless a composition explicitly enables it.
 *
 * WHY THIS PATCH EXISTS. Harness 0.2.2 shipped `tool-fs.applyPatch` defaulting to false; 0.3.0 changed
 * the default to the resolved `edit` value (`config.applyPatch ?? config.edit`), so every preset that
 * mounts `tool-fs` with no `config` (standard, cordis, ptc) now registers `apply_patch`. That tool
 * applies hunks on context match alone and does not consult the read-before-write observation fence
 * this product keeps enabled (`fs-observation-policy`), which is exactly the unread-write the fence
 * exists to prevent — the qialike CLI records the same decision in its own bundle patch.
 *
 * WHY THE PACKAGE DEFAULT, NOT THE PRESET YAML. On the desktop surface `dsh-web-app` moves `tool-fs`
 * behind per-session agent presets, and each preset owns its own copy of the row. Overriding the
 * package's resolver restores the 0.2.2 default for every preset (including a custom preset a user
 * adds through the Web editor) without forking four upstream preset plugin lists into
 * `cordis.patch.yml`. An explicit `applyPatch: true` in a composition still wins; only an unset value
 * changes.
 *
 * @module qialike-desktop/harness-patches/apply-patch-default
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Idempotency marker, written beside the expression it replaces. */
export const APPLY_PATCH_DEFAULT_MARKER = 'qialike:apply-patch-off'

/**
 * The farm files carrying the resolver.
 *
 * `lib/index.js` is what the package's `exports` serves to the runtime; the `lib/types/` sibling is a
 * compiled copy that is patched when present so the tree stays self-consistent (the same split
 * `office-engine-message.mjs` and `app-scheme.mjs` document).
 */
export const APPLY_PATCH_TARGETS = [
  { file: '-deepseek-ai-dsh-tool-fs/lib/index.js', required: true },
  { file: '-deepseek-ai-dsh-tool-fs/lib/types/index.js', required: false },
]

/** Accepted spellings of the resolver expression, pretty and minified. */
export const ANCHORS = [
  'applyPatch: config.applyPatch ?? config.edit',
  'applyPatch:config.applyPatch??config.edit',
]

/** Rewrite one file's resolver expression, returning whether it changed. */
function patchFile(path, log) {
  const text = readFileSync(path, 'utf8')
  if (text.includes(APPLY_PATCH_DEFAULT_MARKER)) {
    log(`apply-patch-default: already applied (${path})`)
    return false
  }
  const found = ANCHORS
    .map((anchor) => ({ anchor, count: text.split(anchor).length - 1 }))
    .filter((entry) => entry.count > 0)
  if (found.length !== 1 || found[0].count !== 1) {
    throw new Error(
      `qialike-desktop: expected exactly one \`config.applyPatch ?? config.edit\` resolver in ${path}, `
      + `found ${String(found.reduce((total, entry) => total + entry.count, 0))}. Upstream moved the `
      + 'default, and leaving it would silently turn apply_patch on over the read-before-write fence. '
      + 'Update ANCHORS in apps/desktop-bin/harness-patches/apply-patch-default.mjs.',
    )
  }
  const { anchor } = found[0]
  const replacement = 'applyPatch: config.applyPatch ?? false /* '
    + APPLY_PATCH_DEFAULT_MARKER + ' */'
  writeFileSync(path, text.replace(anchor, replacement))
  log(`apply-patch-default: apply_patch off by default (${path})`)
  return true
}

/**
 * Point `tool-fs`'s default `applyPatch` back at false.
 *
 * @param options.root - the farm root (never the harness checkout).
 * @param options.log - progress sink.
 * @returns the files written; empty on an already-patched farm.
 * @throws Error when a required target is absent or its resolver anchor moved.
 */
export function patchApplyPatchDefault({ root, log = () => {} }) {
  const written = []
  for (const target of APPLY_PATCH_TARGETS) {
    const path = join(root, target.file)
    if (!existsSync(path)) {
      if (!target.required) continue
      throw new Error(
        `qialike-desktop: the apply-patch-default target ${target.file} is missing from the farm at ${root}. `
        + 'Either the harness renamed @deepseek-ai/dsh-tool-fs, or the farm is incomplete. Update '
        + 'APPLY_PATCH_TARGETS in apps/desktop-bin/harness-patches/apply-patch-default.mjs.',
      )
    }
    if (patchFile(path, log)) written.push(target.file)
  }
  return written
}
