/**
 * Keep the interface languages at Chinese and English.
 *
 * WHAT THIS IS ABOUT. The settings page's Language row lists every locale the locale runtime has in
 * its catalogue, and the catalogue is filled from two places: the two baseline locales (`zh`, `en`,
 * which the runtime itself seeds) and whatever packages add. Upstream `dsh-client-locale` adds six
 * more for its own audience — 日本語, Español, Français, Deutsch, Русский, Português — in one loop
 * inside its `apply()`. Measured on the packaged build: opening Settings → Language offered eight
 * entries, in the order 中文 / English / 日本語 / Español / Français / Deutsch / Русский / Português.
 *
 * WHY THAT IS WRONG FOR THIS PRODUCT, and it is not a matter of taste. Everything this application
 * says beyond the harness's own strings is written in exactly two languages — the provider page's
 * dictionaries, the About dialog, the user-guide label, the window title. A user who picks 日本語
 * from that list therefore gets a window whose chrome is Japanese and whose provider page, first-run
 * overlay and About panel are English, because there is no third dictionary to fall back to. The
 * menu promises a language the product cannot speak. The honest menu is the two languages that are
 * complete, and the way to make it honest is to stop the six from being registered at all.
 *
 * WHY THE CATALOGUE AND NOT THE DICTIONARIES. `addLanguage()` is what appends to the catalogue, and
 * the catalogue is what the Language row renders. The `register()` calls that follow it install
 * per-locale string tables; leaving those alone is deliberate — they cost nothing when no locale can
 * select them, and removing them would mean editing six dictionary literals for no visible effect,
 * which is how a patch grows a second failure mode. One anchor, one meaning: which locales exist.
 *
 * WHY NOT SET `locale.preference` OR HIDE THE ROW. Neither answers the question. A preference picks
 * a value, not a list, and the row is upstream's own component — the list it draws comes from the
 * catalogue this patch edits, so the menu is corrected at the source rather than papered over.
 *
 * FAIL LOUDLY. The anchor is asserted to occur exactly once before anything is written; an upstream
 * that renames the loop or stops adding languages throws with the constant to update, rather than
 * silently leaving seven languages in a menu this product can only partly honour. The write is
 * idempotent: the marker is written beside the removed loop, and a second run returns without
 * touching the file.
 *
 * @module qialike-desktop/harness-patches/locale-two-languages
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Idempotency marker, written where the six extra languages used to be registered. */
export const LOCALE_TWO_LANGUAGES_MARKER = 'qialike:two-interface-languages'

/**
 * The one bundle that fills in the extra locales.
 *
 * The served client bundle, not a `lib/types/` copy: the module loader resolves `exports['./client']`
 * and that is the file the browser runs. See `app-version.mjs` for the same reasoning measured on a
 * sibling package.
 */
export const LOCALE_TARGET = '-deepseek-ai-dsh-client-locale/lib/client.js'

/**
 * The loop that adds the six extra languages, in the spellings the bundler emits.
 *
 * BOTH ARE LISTED FOR THE REASON `session-list-parity.mjs` records: a pretty build and a minified one
 * differ in whitespace and quote style only, and a literal that matched one spelling reported "0
 * occurrences" against a bundle that still had the code. The minified form is what ships today —
 * backticks, no spaces — and the pretty one is kept so the patch still applies to an unminified farm.
 */
export const ANCHORS = {
  addLanguages: [
    'for (const [id, label] of [["ja", "日本語"], ["es", "Español"], ["fr", "Français"], '
      + '["de", "Deutsch"], ["ru", "Русский"], ["pt", "Português"]]) {',
    'for(const[id,label]of[[`ja`,`日本語`],[`es`,`Español`],[`fr`,`Français`],[`de`,`Deutsch`],'
      + '[`ru`,`Русский`],[`pt`,`Português`]])',
  ],
}

/** The comment that replaces the removed loop, so the bundle says why the six are gone. */
const REPLACEMENT = '/* ' + LOCALE_TWO_LANGUAGES_MARKER + ': Chinese and English are the only interface '
  + 'languages this product has dictionaries for; see apps/desktop-bin/harness-patches/'
  + 'locale-two-languages.mjs */'

/**
 * Remove the six extra interface languages from the catalogue.
 *
 * The loop's whole statement is removed, not just its body: `addLanguage` is what appends to the
 * catalogue the Language row renders, and an empty loop would leave a reader asking why it is there.
 *
 * @param options.root - the farm root (never the harness checkout).
 * @param options.log - progress sink.
 * @returns the files written; empty on a farm that already carries the patch.
 * @throws Error when the target is absent, the anchor is missing, or exists more than once.
 */
export function patchLocaleTwoLanguages({ root, log = () => {} }) {
  const path = join(root, LOCALE_TARGET)
  if (!existsSync(path)) {
    throw new Error(
      `qialike-desktop: the locale patch target ${LOCALE_TARGET} is missing from the farm at ${root}. `
      + 'Either the harness renamed @deepseek-ai/dsh-client-locale, or the farm is incomplete. Update '
      + 'LOCALE_TARGET in apps/desktop-bin/harness-patches/locale-two-languages.mjs.',
    )
  }
  const text = readFileSync(path, 'utf8')
  if (text.includes(LOCALE_TWO_LANGUAGES_MARKER)) {
    log(`locale-two-languages: already applied (${LOCALE_TARGET})`)
    return []
  }

  // THE STATEMENT IS THE ANCHOR. `ctx.effect(() => locale.addLanguage(...), ...)` follows the loop
  // head directly in both spellings, and the whole statement has to go: removing only the head would
  // leave the body running once per iteration with no binder.
  // COUNTED, NOT MERELY FOUND. One spelling has to occur exactly once: a bundle that carries the
  // loop twice would be trimmed in one place and keep six languages in the other, which is the
  // failure this patch exists to prevent wearing a passing build.
  const found = ANCHORS.addLanguages
    .map((anchor) => ({ anchor, index: text.indexOf(anchor), count: text.split(anchor).length - 1 }))
    .filter((entry) => entry.count > 0)
  if (found.length !== 1 || found[0].count !== 1) {
    throw new Error(
      `qialike-desktop: expected exactly one occurrence of the extra-language loop in `
      + `${LOCALE_TARGET}, found ${String(found.reduce((total, entry) => total + entry.count, 0))}. `
      + 'This patch cannot tell which languages to stop registering, and the language menu would keep '
      + 'offering six the product cannot speak. Update ANCHORS in '
      + 'apps/desktop-bin/harness-patches/locale-two-languages.mjs.',
    )
  }

  const { anchor, index } = found[0]
  // The statement ends at the first `;` that closes the `ctx.effect(...)` call after the loop head.
  const rest = text.slice(index + anchor.length)
  const effectEnd = rest.indexOf(');')
  if (effectEnd === -1) {
    throw new Error(
      `qialike-desktop: the extra-language loop in ${LOCALE_TARGET} is not followed by a single `
      + '`ctx.effect(...)` call. The bundle changed shape, so this patch would corrupt it rather than '
      + 'trim it.',
    )
  }
  const statementEnd = index + anchor.length + effectEnd + 2
  const removed = text.slice(index, statementEnd)
  // A sanity check on WHAT is being removed: the text has to be the language registration itself.
  if (!removed.includes('addLanguage')) {
    throw new Error(
      `qialike-desktop: the text this patch would remove from ${LOCALE_TARGET} does not call `
      + '`addLanguage`. Refusing to write a bundle whose language menu this patch cannot describe.',
    )
  }
  const replacement = `${text.slice(0, index)}${REPLACEMENT}${text.slice(statementEnd)}`
  writeFileSync(path, replacement)
  log(`locale-two-languages: 8 -> 2 interface languages (${LOCALE_TARGET})`)
  return [LOCALE_TARGET]
}
