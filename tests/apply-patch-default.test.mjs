/**
 * The apply_patch default patch: 0.3.0's rename-free default flip, undone for this product.
 *
 * The regression it guards is invisible until a model decides to call `apply_patch`: the tool
 * writes on context match alone and does not consult `fs-observation-policy`, while every other
 * assertion in this repository still passes. The unit tests drive the pure transform against both
 * emitted spellings; the farm test, when a build exists, proves the assembled copy carries it.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ANCHORS,
  APPLY_PATCH_DEFAULT_MARKER,
  APPLY_PATCH_TARGETS,
  patchApplyPatchDefault,
} from '../apps/desktop-bin/harness-patches/apply-patch-default.mjs'
import { ROOT } from '../apps/desktop-bin/lib/paths.mjs'

const pretty = `function resolveConfig(config) {\n\treturn {\n\t\t...config,\n\t\tapplyPatch: config.applyPatch ?? config.edit\n\t};\n}\n`
const minified = `function resolveConfig(config){return{...config,applyPatch:config.applyPatch??config.edit}}`

let root
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'qialike-apply-patch-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function writeTarget(relative, text) {
  const file = join(root, relative)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
}

describe('patchApplyPatchDefault', () => {
  for (const [name, text] of [['pretty', pretty], ['minified', minified]]) {
    it(`rewrites the resolver default in the ${name} spelling`, () => {
      writeTarget(APPLY_PATCH_TARGETS[0].file, text)
      expect(patchApplyPatchDefault({ root })).toEqual([APPLY_PATCH_TARGETS[0].file])
      const out = readFileSync(join(root, APPLY_PATCH_TARGETS[0].file), 'utf8')
      expect(out).toContain(APPLY_PATCH_DEFAULT_MARKER)
      expect(out).toContain('config.applyPatch ?? false')
      expect(out).not.toContain(ANCHORS[0])
      expect(out).not.toContain(ANCHORS[1])
      expect(() => new Function(out.replace('export ', ''))).not.toThrow()
    })
  }

  it('patches the optional sibling copy when present', () => {
    writeTarget(APPLY_PATCH_TARGETS[0].file, pretty)
    writeTarget(APPLY_PATCH_TARGETS[1].file, pretty)
    expect(patchApplyPatchDefault({ root })).toEqual([APPLY_PATCH_TARGETS[0].file, APPLY_PATCH_TARGETS[1].file])
  })

  it('is idempotent', () => {
    writeTarget(APPLY_PATCH_TARGETS[0].file, pretty)
    patchApplyPatchDefault({ root })
    const once = readFileSync(join(root, APPLY_PATCH_TARGETS[0].file), 'utf8')
    expect(patchApplyPatchDefault({ root })).toEqual([])
    expect(readFileSync(join(root, APPLY_PATCH_TARGETS[0].file), 'utf8')).toBe(once)
    expect(once.split(APPLY_PATCH_DEFAULT_MARKER).length - 1).toBe(1)
  })

  it('throws when the resolver moved', () => {
    writeTarget(APPLY_PATCH_TARGETS[0].file, 'function resolveConfig(config){return config}\n')
    expect(() => patchApplyPatchDefault({ root })).toThrow(/expected exactly one/u)
  })

  it('throws when the package is absent', () => {
    expect(() => patchApplyPatchDefault({ root })).toThrow(/APPLY_PATCH_TARGETS/u)
  })

  it('leaves the assembled farm carrying the patch', () => {
    const farmFile = join(ROOT, '.farm', 'packages', ...APPLY_PATCH_TARGETS[0].file.split('/'))
    if (!existsSync(farmFile)) return
    const text = readFileSync(farmFile, 'utf8')
    expect(text).toContain(APPLY_PATCH_DEFAULT_MARKER)
    expect(text).toContain('config.applyPatch ?? false')
    expect(text).not.toContain('config.applyPatch ?? config.edit')
  })
})
