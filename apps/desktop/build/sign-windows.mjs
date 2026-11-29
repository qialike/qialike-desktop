/**
 * electron-builder's Windows `sign` hook: hand one PE to the Certum signer.
 *
 * WHY A HOOK AT ALL, rather than the `CSC_LINK` path electron-builder documents. The
 * certificate is a Certum CLOUD one; its private key is generated in Certum's HSM and
 * cannot be exported (`docs/cli/sign-windows.md` §1), so there is no `.pfx` to point
 * `CSC_LINK` at, and `signtoolOptions.certificateSha1` — the store-based route — is
 * rejected by app-builder-lib on any non-Windows host (`addCertificateArgs`: "supported
 * only on Windows"). A custom hook is the only shape that works on both, and it is the
 * documented extension point (`resolveFunction(... 'sign' ...)` in
 * `codeSign/windowsSignToolManager.js`).
 *
 * WHY IT DELEGATES, INSTEAD OF CALLING jsign ITSELF. Assembling the PEM chain, running
 * SunPKCS11 against the token, adding the RFC 3161 timestamp and verifying the result are
 * all already implemented and measured in `~/deepseek/scripts/cli/sign-windows.sh` —
 * including the two traps that cost real time: `osslsigncode` segfaults on this cloud
 * module (its vendored OpenSSL 1.0.2 collides with the host's 3.x), and `osslsigncode`
 * exits 0 for both "no timestamp" and "timestamp did not verify". A second implementation
 * here would be a second set of those answers. The hook is an adapter: it names the file,
 * checks the request is one the signer can honour, and fails loudly otherwise.
 *
 * WHY IT REFUSES ANY HASH BUT sha256. electron-builder's default is `["sha1", "sha256"]`
 * — dual signing, where the second pass adds a nested signature. The Certum signer emits
 * one sha256 Authenticode signature; asked for sha1 it would either sign sha1 (wrong, and
 * Windows 10+ rejects it for new code) or re-sign sha256 and produce a second, nested
 * signature that nothing asked for. Refusing is the honest answer, and the config pins
 * `signingHashAlgorithms: ['sha256']` so it never comes up.
 *
 * WHAT IT DOES NOT DO: it does not verify. Verification is a gate on the ARTIFACTS, in
 * `apps/desktop-bin/lib/win-signature.mjs`, because a hook that silently never fires
 * produces no error here — only unsigned files.
 *
 * @module @qialike/desktop/build/sign-windows
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Environment variable naming the signer, matching `lib/win-signature.mjs`. */
const SIGN_SCRIPT_ENV = 'QIALIKE_SIGN_SCRIPT'

/** The signer's default home, matching `lib/win-signature.mjs`. */
const DEFAULT_SIGN_SCRIPT = join('deepseek', 'scripts', 'cli', 'sign-windows.sh')

/**
 * Sign one file, in place.
 *
 * @param configuration - electron-builder's task configuration.
 * @param configuration.path - the file to sign; electron-builder signs in place unless the
 *   hook sets `resultOutputPath`.
 * @param configuration.hash - the digest electron-builder is asking for this pass.
 * @returns nothing; a failure throws, which fails the packaging run.
 * @throws Error when no signer is reachable, the request is one the signer cannot honour,
 *   or signing/verification of that file fails.
 */
export async function sign(configuration) {
  const file = configuration?.path
  if (typeof file !== 'string' || file.length === 0) {
    throw new Error('sign-windows: electron-builder called the hook without a file path')
  }
  const hash = String(configuration?.hash ?? 'sha256').toLowerCase()
  if (hash !== 'sha256') {
    throw new Error(
      `sign-windows: asked to sign with ${hash}, but the Certum signer produces a single sha256 `
      + "Authenticode signature. Set win.signtoolOptions.signingHashAlgorithms to ['sha256'].",
    )
  }

  const explicit = process.env[SIGN_SCRIPT_ENV]
  const script = typeof explicit === 'string' && explicit.trim().length > 0
    ? explicit.trim()
    : join(homedir(), DEFAULT_SIGN_SCRIPT)
  if (!existsSync(script)) {
    throw new Error(
      `sign-windows: no signer at ${script}. Set ${SIGN_SCRIPT_ENV} to the sign-windows.sh that `
      + 'owns the Certum token, or build unsigned on purpose with DSH_DESKTOP_UNSIGNED=1.',
    )
  }

  console.log(`  • signing ${file} (Certum OV, via ${script})`)
  // `bash <script>`, not `<script>`: the signer is a bash program with no shebang
  // guarantee on every host that can run it, and Windows runners often lack the exec bit.
  const result = spawnSync('bash', [script, '--in', file], { encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.error !== undefined) {
    throw new Error(`sign-windows: cannot run ${script}: ${result.error.message}`)
  }
  if (result.status !== 0) {
    // The signer's own words, because they are the diagnosis: a missing token says
    // "0 slots", a refused gate names the line it read, and a bad PIN says so.
    throw new Error(
      `sign-windows: signing ${file} failed (exit ${String(result.status)}):\n${output.trim()}`,
    )
  }
  console.log(`  • signed ${file}`)
}

export default sign
