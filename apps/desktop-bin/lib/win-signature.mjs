/**
 * The Windows signature gate: is the artifact we just built actually signed?
 *
 * WHY THIS EXISTS SEPARATELY FROM `signing.mjs`. That module answers a question about
 * INTENT — "has a signer been configured?" — from `(target, host, env)`. This one
 * answers a question about RESULT, by asking the produced bytes. The two are not
 * interchangeable, and the gap between them is the failure this file is for:
 * `CSC_LINK` can be exported, the policy can believe the build is signed, the electron
 * builder run can succeed, and the installer can still carry no signature at all. A
 * release built from those bytes looks exactly like a good one until a user installs it.
 *
 * WHY THE CHECK IS DELEGATED. The certificate is a Certum CLOUD one: the private key
 * lives in Certum's HSM, cannot be exported to a `.pfx`, and is reachable only through
 * a PKCS#11 module that a JVM (jsign) or Windows' `signtool` can drive. So the signing
 * AND the verification already exist, tested, in `~/deepseek/scripts/cli/sign-windows.sh`
 * — outside this repository, deliberately: `docs/desktop/qialike-desktop-release.md` §7
 * records that the private key is unreachable from most machines, so a shipped copy
 * would be dead weight. This module therefore does not re-implement PKCS#11 or the
 * chain assembly; it calls that script's `--verify-only` gate and reports what it said.
 *
 * WHY VERIFICATION, AND NOT THE SIGNER'S EXIT CODE FROM THE BUILD. They are different
 * events. The signer runs inside electron-builder's `sign` hook, on each PE the builder
 * decides to sign; the gate runs afterwards, on the ARTIFACTS. A hook that never fired
 * (a mis-resolved path, a `signExecutable: false` left in place, a builder upgrade that
 * dropped the option) produces no error at all — only unsigned files. So `package.mjs`
 * runs this gate BEFORE it writes `SHA256SUMS`, and refuses to produce a manifest for
 * artifacts it could not verify.
 *
 * @module qialike-desktop/win-signature
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/**
 * Where the signer is, unless the operator says otherwise.
 *
 * A default rather than a requirement, because the script has exactly one home on the
 * machines that can sign (`~/deepseek/scripts/cli/`), and making every caller type it
 * would be a second place for the path to be wrong. `QIALIKE_SIGN_SCRIPT` overrides it
 * for a machine that keeps the signer elsewhere — the same shape `QIALIKE_OV_DIR`
 * already has in that script.
 */
export const SIGN_SCRIPT_ENV = 'QIALIKE_SIGN_SCRIPT'

/** The signer's default location, relative to the operator's home. */
export const DEFAULT_SIGN_SCRIPT = join('deepseek', 'scripts', 'cli', 'sign-windows.sh')

/**
 * The signer script this environment points at, or `undefined`.
 *
 * @param env - the process environment.
 * @param exists - existence probe, injected so the policy stays a pure function under test.
 * @returns the absolute-or-relative path to use, or `undefined` when there is none.
 */
export function signerScript(env, exists = existsSync) {
  const explicit = env[SIGN_SCRIPT_ENV]
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return exists(explicit.trim()) ? explicit.trim() : undefined
  }
  const fallback = join(homedir(), DEFAULT_SIGN_SCRIPT)
  return exists(fallback) ? fallback : undefined
}

/**
 * Whether a Windows signer is reachable at all.
 *
 * THE PRE-BUILD HALF OF THE GATE, and it is deliberately weaker than the post-build
 * one: presence says a signature is POSSIBLE, not that one happened. Requiring more
 * here would mean checking a live SimplySign session inside the packaging policy, which
 * would refuse a build the operator could have completed by logging in.
 *
 * @param env - the process environment.
 * @param exists - existence probe.
 * @returns whether a signer script can be found.
 */
export function hasWindowsSigner(env, exists = existsSync) {
  return signerScript(env, exists) !== undefined
}

/**
 * The verifier the signer script shells out to, or `undefined` when it is missing.
 *
 * WHY THIS IS CHECKED HERE RATHER THAN LEFT TO THE SCRIPT. `verify_file()` runs
 * `"$OSSSIGNCODE" verify … || true` and then looks for the line `Signature verification:
 * ok`. With the tool absent, that line is missing for a reason that has nothing to do
 * with the artifact — and the script reports it as `signature: NOT verified`, which reads
 * as "this file is unsigned". Measured on this host: a genuinely signed CLI artifact
 * (PE security directory at 141,772,800, 10,088 bytes — the doc's own +10,088) was
 * reported as NOT verified solely because `osslsigncode` was not installed.
 *
 * So the distinction is made here, before any file is judged: a missing verifier is a
 * machine that cannot answer, not an artifact that failed. One is fixed with
 * `apt install osslsigncode`; the other by signing the build.
 *
 * @param env - the process environment (`QIALIKE_OSSLSIGNCODE` overrides the name/path).
 * @param exists - existence probe, injected for tests.
 * @returns the resolved tool, or `undefined`.
 */
export function verifyTool(env, exists = existsSync) {
  const configured = env.QIALIKE_OSSLSIGNCODE
  const name = typeof configured === 'string' && configured.trim().length > 0 ? configured.trim() : 'osslsigncode'
  // An explicit path is taken as given; a bare name is looked up on PATH the same way a
  // shell would, including the Windows extensions, because this repository's packaging
  // runs on all three hosts.
  if (name.includes('/') || name.includes('\\')) return exists(name) ? name : undefined
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of String(env.PATH ?? '').split(delimiter)) {
    if (dir.length === 0) continue
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`)
      if (exists(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * The files whose signature decides whether a Windows release may ship.
 *
 * TWO KINDS, AND BOTH ARE NEEDED. The installer is what a user downloads — SmartScreen
 * judges it. The unpacked executable is what actually RUNS after installation, and it
 * is a separate PE with its own signature: an NSIS installer embeds the application as
 * a compressed payload, so signing the installer afterwards cannot sign the program
 * inside it. Smart App Control refuses an unsigned executable regardless of how it
 * arrived, which is the whole reason the CLI signs its own binary.
 *
 * The uninstaller is generated during the installer build and signed as part of it; it
 * is not a file this gate can reach separately, so it is not listed.
 *
 * @param outputDir - electron-builder's output directory.
 * @param readdir - directory reader, injected for tests.
 * @param exists - existence probe, injected for tests.
 * @returns the paths to verify, installers first.
 */
export function signatureTargets(outputDir, readdir = readdirSync, exists = existsSync) {
  let entries
  try {
    entries = readdir(outputDir, { withFileTypes: true })
  } catch {
    return []
  }
  const installers = entries
    .filter((entry) => entry.isFile() && /^qialike-desktop-win-.*\.exe$/u.test(entry.name))
    .map((entry) => join(outputDir, entry.name))
    .sort()
  const unpacked = join(outputDir, 'win-unpacked', 'qialike-desktop.exe')
  return exists(unpacked) ? [...installers, unpacked] : installers
}

/**
 * Run the signer's verification gate on one file.
 *
 * `bash <script> --verify-only --in <file>`: the script's documented shape. It exits 0
 * only when the signature verifies AND carries a timestamp, and it prints the two lines
 * that say so. Its exit code is trustworthy precisely because it does not read
 * `osslsigncode`'s code — that returns 0 for "signed, no timestamp" and for "timestamp
 * did not verify", neither of which is shippable (`docs/cli/sign-windows.md` §5.3).
 *
 * @param file - the artifact to check.
 * @param script - the signer script.
 * @param run - command runner, injected so the gate is testable without a certificate.
 * @returns the outcome, with the child's own words on failure.
 */
export function verifyFile(file, script, run = defaultRun) {
  const result = run(script, ['--verify-only', '--in', file])
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  return { file, ok: result.status === 0, output }
}

/** Spawn a command, capturing both streams. */
function defaultRun(command, args) {
  const result = spawnSync('bash', [command, ...args], { encoding: 'utf8' })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/**
 * Decide whether the Windows artifacts this build produced may be published.
 *
 * FAIL CLOSED, AND IN THE ORDER THE REMEDY DIFFERS: no signer is a configuration
 * problem, no artifacts is a build problem, and a file that did not verify is a signing
 * problem — each with a different next step, so none of them may be reported as the
 * others.
 *
 * @param options.outputDir - electron-builder's output directory.
 * @param options.env - the process environment.
 * @param options.run - command runner, injected for tests.
 * @param options.exists - existence probe, injected for tests.
 * @param options.readdir - directory reader, injected for tests.
 * @returns `{ ok, verified }` or `{ ok: false, reason }`.
 */
export function verifyWindowsSignatures({
  outputDir,
  env,
  run = defaultRun,
  exists = existsSync,
  readdir = readdirSync,
}) {
  const script = signerScript(env, exists)
  if (script === undefined) {
    return {
      ok: false,
      reason: 'no Windows signer is reachable, so the artifacts cannot be verified.\n'
        + `  · Point ${SIGN_SCRIPT_ENV} at the signer, or put it at ~/${DEFAULT_SIGN_SCRIPT}.\n`
        + '  · To build unsigned on purpose: set DSH_DESKTOP_UNSIGNED=1 — that writes an\n'
        + '    UNSIGNED notice beside the artifacts so nobody mistakes them for a release.',
    }
  }
  // BEFORE THE ARTIFACTS: can this machine even answer the question? A missing verifier
  // would otherwise be reported as an unsigned artifact, sending the operator to re-sign a
  // build that is already signed.
  if (verifyTool(env, exists) === undefined) {
    return {
      ok: false,
      reason: 'cannot verify the Windows signatures: the signer needs `osslsigncode`, and it is not on PATH.\n'
        + '  · Install it (any recent version — this is the VERIFY path, which never loads the\n'
        + '    cloud token, so the LP #2119094 segfault does not apply): apt install osslsigncode\n'
        + '  · Or point QIALIKE_OSSLSIGNCODE at a binary.\n'
        + '  · Without it this build is not proven signed, so it must not ship.',
    }
  }
  const targets = signatureTargets(outputDir, readdir, exists)
  if (targets.length === 0) {
    return {
      ok: false,
      reason: `no Windows artifact to verify under ${outputDir}: expected at least one `
        + 'qialike-desktop-win-*.exe. A build that produced nothing must not report success.',
    }
  }
  const verified = []
  for (const file of targets) {
    const outcome = verifyFile(file, script, run)
    if (!outcome.ok) {
      // THE TRUST-STORE FAILURE LOOKS EXACTLY LIKE AN UNSIGNED FILE, AND IS NOT ONE.
      // osslsigncode 2.2 does not fall back to a system trust store: with no `-CAfile` it
      // prints "Use the \"-CAfile\" option …" and then `Failed`, which the signer reports
      // as `signature: NOT verified`. Windows has none of the three paths the signer probes
      // (`/etc/ssl/certs/ca-certificates.crt` and two Red Hat/Fedora spellings) — MSYS2 and
      // Git for Windows ship `ca-bundle.crt` instead — so on a Windows build host this is a
      // CONFIGURATION failure that reads as a corrupt artifact. Naming it saves a re-sign.
      if (/Use the "-CAfile" option/iu.test(outcome.output) || /no certificate|unable to load|CERTIFICATE/u.test(outcome.output)) {
        return {
          ok: false,
          reason: `${file} could not be verified because no trust store was found — this is NOT `
            + 'evidence that the file is unsigned.\n'
            + `${outcome.output.split('\n').map((line) => `    ${line}`).join('\n')}\n`
            + '  · osslsigncode does not fall back to a system store. On Windows, MSYS2 and Git\n'
            + '    for Windows ship `ca-bundle.crt`, which is none of the paths the signer probes.\n'
            + '    Set both variables to that file and re-run:\n'
            + '      QIALIKE_SIGN_CAFILE=<bundle>  QIALIKE_SIGN_TSA_CAFILE=<bundle>\n'
            + '  · Then verify by hand: bash <signer> --verify-only --in <file>',
        }
      }
      return {
        ok: false,
        reason: `${file} is NOT verifiably signed, so this Windows build must not ship.\n`
          + `${outcome.output.split('\n').map((line) => `    ${line}`).join('\n')}\n`
          + '  · The signer runs as electron-builder\'s `win.signtoolOptions.sign` hook; a file that\n'
          + '    is unsigned usually means the hook did not fire (check the build log for the\n'
          + '    "signing" line) or that no SimplySign session was logged in.\n'
          + '  · Re-check by hand: bash <signer> --verify-only --in <file>',
      }
    }
    verified.push(file)
  }
  return { ok: true, verified }
}
