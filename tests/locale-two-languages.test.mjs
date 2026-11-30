/**
 * The interface stays Chinese and English.
 *
 * WHY THIS IS A TEST AND NOT A ONE-OFF EDIT. The Language row draws whatever the locale runtime's
 * catalogue holds, and the catalogue is filled by a loop inside an upstream bundle this repository
 * does not own. A harness bump therefore re-adds six languages to a menu whose text this product
 * only has in two — and nothing else would notice, because eight menu entries look perfectly fine
 * on their own. Measured on the packaged build before this patch existed: Settings → Language
 * offered 中文 / English / 日本語 / Español / Français / Deutsch / Русский / Português.
 *
 * WHAT IS CHECKED, AND WHY EACH HALF MATTERS:
 *
 *   · the patch removes the loop that adds them, and leaves a marker so a second build is a no-op;
 *   · it refuses a bundle whose anchor is missing or ambiguous, because "patched nothing" and
 *     "patched the wrong call" both end with a menu the product cannot honour;
 *   · the assembled runtime tree no longer carries the loop, which is the assertion a fixture
 *     cannot make: the fixture proves the patch works, this proves the build ran it.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ANCHORS,
  LOCALE_TARGET,
  LOCALE_TWO_LANGUAGES_MARKER,
  patchLocaleTwoLanguages,
} from '../apps/desktop-bin/harness-patches/locale-two-languages.mjs'
import { memberDir } from '../apps/desktop-bin/lib/runtime-tree.mjs'
import { DIST_DIR } from '../apps/desktop-bin/lib/paths.mjs'

const RUNTIME_DIR = join(DIST_DIR, 'runtime', 'dsh')
const RUNTIME_TARGET = join(memberDir(RUNTIME_DIR, '@deepseek-ai/dsh-client-locale'), 'lib', 'client.js')
const assembled = existsSync(join(RUNTIME_DIR, 'desktop-runtime.json'))

/** A bundle shaped like the shipped one: the loop, then a statement that must survive. */
function fixture() {
  return 'const a=1;'
    + ANCHORS.addLanguages[1]
    + 'ctx.effect(()=>locale.addLanguage({id,label,fallback:`en`}),`locale: ${id} language`);'
    + 'ctx.effect(()=>locale.register(COMMON_NS,{zh:zh,en:en}),`locale: common dictionaries`);'
    + 'const b=2;'
}

describe('patchLocaleTwoLanguages', () => {
  let root

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'qialike-locale-'))
    mkdirSync(join(root, LOCALE_TARGET, '..'), { recursive: true })
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('drops the six extra languages and keeps everything after them', () => {
    writeFileSync(join(root, LOCALE_TARGET), fixture())
    const written = patchLocaleTwoLanguages({ root })
    expect(written).toEqual([LOCALE_TARGET])

    const text = readFileSync(join(root, LOCALE_TARGET), 'utf8')
    // The registration is what appends to the catalogue the Language row draws.
    expect(text).not.toContain('addLanguage')
    // And the dictionaries that follow it are untouched: removing them would be a second, larger
    // edit with no visible effect, since no locale can select them now.
    expect(text).toContain('locale: common dictionaries')
    expect(text).toContain('const a=1;')
    expect(text).toContain('const b=2;')
    // The bundle still parses as the same shape: the marker replaced the statement, nothing else.
    expect(text).toContain(LOCALE_TWO_LANGUAGES_MARKER)
  })

  it('is idempotent, because a farm is rebuilt and re-patched often', () => {
    writeFileSync(join(root, LOCALE_TARGET), fixture())
    patchLocaleTwoLanguages({ root })
    const once = readFileSync(join(root, LOCALE_TARGET), 'utf8')
    const written = patchLocaleTwoLanguages({ root })
    expect(written).toEqual([])
    expect(readFileSync(join(root, LOCALE_TARGET), 'utf8')).toBe(once)
  })

  it('refuses a bundle whose anchor is missing, rather than shipping eight languages', () => {
    // THE FAILURE MODE THIS EXISTS FOR. A harness that renames the loop would leave the patch
    // matching nothing; a silent no-op here ships a menu that offers 日本語 over an English product.
    writeFileSync(join(root, LOCALE_TARGET), 'const a=1;const b=2;')
    expect(() => patchLocaleTwoLanguages({ root })).toThrow(/exactly one occurrence of the extra-language loop/iu)
  })

  it('refuses a bundle with the anchor twice, because it cannot tell which to trim', () => {
    const text = fixture() + ANCHORS.addLanguages[1]
      + 'ctx.effect(()=>locale.addLanguage({id,label,fallback:`en`}),`locale: ${id} language`);'
    writeFileSync(join(root, LOCALE_TARGET), text)
    expect(() => patchLocaleTwoLanguages({ root })).toThrow(/exactly one occurrence of the extra-language loop/iu)
  })

  it('refuses when the anchor is not followed by the registration it expects', () => {
    // The statement this patch removes has to be the language registration. Anything else means the
    // bundle's shape changed, and trimming by offset would corrupt it.
    writeFileSync(join(root, LOCALE_TARGET), ANCHORS.addLanguages[1] + 'const unrelated = 1;')
    expect(() => patchLocaleTwoLanguages({ root })).toThrow(/addLanguage|ctx\.effect/iu)
  })

  it('refuses a farm that does not carry the package at all', () => {
    const empty = mkdtempSync(join(tmpdir(), 'qialike-locale-empty-'))
    try {
      expect(() => patchLocaleTwoLanguages({ root: empty })).toThrow(/missing from the farm/iu)
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe.skipIf(!assembled)('the assembled runtime tree', () => {
  it('registers no interface language beyond Chinese and English', () => {
    // THE HALF A FIXTURE CANNOT PROVE: that the build actually ran the patch. A farm without it
    // compiles into a window with eight entries in the Language menu, and every other test passes.
    const text = readFileSync(RUNTIME_TARGET, 'utf8')
    expect(text, 'the patch did not run on the assembled tree').toContain(LOCALE_TWO_LANGUAGES_MARKER)
    expect(text).not.toContain('addLanguage({id,label')
  })

  it('still carries the two baseline locales the runtime seeds itself', () => {
    // The catalogue starts with `zh` and `en` inside `LocaleRuntime`, which this patch never touches
    // — the assertion is that the menu still exists at all, so "no languages" cannot pass as "two".
    const text = readFileSync(RUNTIME_TARGET, 'utf8')
    expect(text).toContain('BUILT_IN_LOCALE_METADATA')
    expect(text).toMatch(/zh:\{label:`中文`/)
    expect(text).toMatch(/en:\{label:`English`/)
  })
})

