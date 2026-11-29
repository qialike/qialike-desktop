/**
 * The Windows signature gate: does the artifact we just built actually carry a signature?
 *
 * WHY THIS SUITE EXISTS. The packaging policy answers "is a signer configured?", and the
 * answer can be yes while every produced file is unsigned — the hook runs inside
 * electron-builder, and a mis-resolved hook path, a `signExecutable: false` left in the
 * config, or a builder upgrade that drops the option all fail silently. The failure is
 * expensive precisely because it is quiet: an unsigned installer installs fine, and only
 * SmartScreen and Smart App Control tell the user afterwards.
 *
 * So the gate reads the ARTIFACTS, through the signer's own `--verify-only` — and these
 * tests drive that through an injected runner, because the real one needs a device
 * certificate and a logged-in cloud token. What can be proven here is the decision logic:
 * which files count, what happens when there is no signer, and that a single unverified
 * file fails the whole release rather than being reported as a partial success.
 *
 * The ordering property — verify BEFORE `SHA256SUMS` — is asserted in `package.mjs`
 * rather than here; it is a fact about that script's sequence, and the honest place to
 * check it is the script's own test.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROOT } from '../apps/desktop-bin/lib/paths.mjs'
import { sign } from '../apps/desktop/build/sign-windows.mjs'
import {
  DEFAULT_SIGN_SCRIPT,
  SIGN_SCRIPT_ENV,
  hasWindowsSigner,
  signatureTargets,
  signerScript,
  verifyTool,
  verifyWindowsSignatures,
} from '../apps/desktop-bin/lib/win-signature.mjs'

/** A directory listing shaped like `readdirSync(dir, { withFileTypes: true })`. */
function listing(names, dirs = []) {
  return () => [
    ...names.map((name) => ({ name, isFile: () => true })),
    ...dirs.map((name) => ({ name, isFile: () => false })),
  ]
}

/** A runner that reports one fixed outcome, recording what it was asked. */
function runner(status = 0, output = 'qialike sign: signature: ok\nqialike sign: timestamp: ok') {
  const calls = []
  const run = (script, args) => {
    calls.push({ script, args })
    return { status, stdout: `${output}\n`, stderr: '' }
  }
  return { run, calls }
}

describe('signerScript', () => {
  it('prefers the explicit variable over the default location', () => {
    const env = { [SIGN_SCRIPT_ENV]: '/opt/signer.sh' }
    expect(signerScript(env, (path) => path === '/opt/signer.sh' || path.endsWith(DEFAULT_SIGN_SCRIPT)))
      .toBe('/opt/signer.sh')
  })

  it('falls back to the operator\'s default when nothing is set', () => {
    expect(signerScript({}, (path) => path.endsWith(DEFAULT_SIGN_SCRIPT))).toMatch(/sign-windows\.sh$/u)
  })

  it('treats a set-but-absent path as no signer, rather than as configuration', () => {
    // The dangerous reading is "a variable is present, so signing is set up". It is not:
    // electron-builder would then run a hook that cannot find its signer.
    expect(signerScript({ [SIGN_SCRIPT_ENV]: '/opt/typo.sh' }, () => false)).toBeUndefined()
    expect(hasWindowsSigner({ [SIGN_SCRIPT_ENV]: '/opt/typo.sh' }, () => false)).toBe(false)
  })

  it('ignores a blank variable', () => {
    expect(signerScript({ [SIGN_SCRIPT_ENV]: '   ' }, () => false)).toBeUndefined()
  })
})

describe('verifyTool', () => {
  it('finds osslsigncode on PATH, which is the only tool the gate needs', () => {
    const exists = (path) => path === join('/usr/bin', 'osslsigncode')
    expect(verifyTool({ PATH: '/usr/local/bin:/usr/bin' }, exists)).toBe(join('/usr/bin', 'osslsigncode'))
  })

  it('honours an explicit path, and does not search PATH for one', () => {
    const exists = (path) => path === '/opt/sign/osslsigncode'
    expect(verifyTool({ PATH: '/usr/bin', QIALIKE_OSSLSIGNCODE: '/opt/sign/osslsigncode' }, exists))
      .toBe('/opt/sign/osslsigncode')
    expect(verifyTool({ PATH: '/usr/bin', QIALIKE_OSSLSIGNCODE: '/opt/typo/osslsigncode' }, exists))
      .toBeUndefined()
  })

  it('reports absence rather than guessing', () => {
    expect(verifyTool({ PATH: '/usr/bin:/bin' }, () => false)).toBeUndefined()
    expect(verifyTool({}, () => false)).toBeUndefined()
  })
})

describe('signatureTargets', () => {
  it('lists the installers, and the executable that actually runs once installed', () => {
    const targets = signatureTargets(
      '/out',
      listing(['qialike-desktop-win-x64.exe', 'qialike-desktop-win-arm64.exe', 'latest.yml', 'builder-debug.yml']),
      (path) => path === '/out/win-unpacked/qialike-desktop.exe',
    )
    expect(targets).toEqual([
      '/out/qialike-desktop-win-arm64.exe',
      '/out/qialike-desktop-win-x64.exe',
      '/out/win-unpacked/qialike-desktop.exe',
    ])
  })

  it('does not require the unpacked tree, which a publishing build may not leave behind', () => {
    const targets = signatureTargets('/out', listing(['qialike-desktop-win-x64.exe']), () => false)
    expect(targets).toEqual(['/out/qialike-desktop-win-x64.exe'])
  })

  it('ignores files that are not this application\'s Windows artifacts', () => {
    const targets = signatureTargets(
      '/out',
      listing(['qialike-desktop-linux-x64.AppImage', 'qialike-desktop-linux-amd64.deb', 'SHA256SUMS']),
      () => false,
    )
    expect(targets).toEqual([])
  })

  it('reports nothing when the directory does not exist, instead of throwing', () => {
    const targets = signatureTargets('/nope', () => { throw new Error('ENOENT') }, () => false)
    expect(targets).toEqual([])
  })
})

describe('verifyWindowsSignatures', () => {
  // The signer AND its verifier: the gate distinguishes "no tool to answer with" from
  // "this artifact is unsigned", so a fixture that provided only the signer would be
  // testing the wrong branch.
  const env = { [SIGN_SCRIPT_ENV]: '/opt/signer.sh', PATH: '/usr/bin' }
  const exists = (path) => path === '/opt/signer.sh' || path === '/out/win-unpacked/qialike-desktop.exe'
    || path === '/usr/bin/osslsigncode'
  const readdir = listing(['qialike-desktop-win-x64.exe'])

  it('passes when every artifact verifies, and says which ones it checked', () => {
    const { run, calls } = runner()
    const result = verifyWindowsSignatures({ outputDir: '/out', env, run, exists, readdir })
    expect(result.ok).toBe(true)
    expect(result.verified).toEqual(['/out/qialike-desktop-win-x64.exe', '/out/win-unpacked/qialike-desktop.exe'])
    // The signer is asked in its documented shape, and only to verify — a gate that
    // re-signed would change the bytes it is checking.
    expect(calls[0]).toEqual({ script: '/opt/signer.sh', args: ['--verify-only', '--in', '/out/qialike-desktop-win-x64.exe'] })
  })

  it('fails the whole release when ONE artifact does not verify', () => {
    // The partial-success shape is the trap: an installer can verify while the program
    // inside it does not, because the NSIS payload is a compressed copy the installer's
    // signature cannot cover.
    let n = 0
    const run = () => ({ status: n++ === 0 ? 0 : 1, stdout: '', stderr: 'qialike sign: signature: NOT verified' })
    const result = verifyWindowsSignatures({ outputDir: '/out', env, run, exists, readdir })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('NOT verifiably signed')
    expect(result.reason).toContain('win-unpacked/qialike-desktop.exe')
    // The signer's own words survive into the message: they are the diagnosis.
    expect(result.reason).toContain('NOT verified')
    // And the remedy names the hook, because that is where an unsigned file comes from.
    expect(result.reason).toContain('win.signtoolOptions.sign')
  })

  it('distinguishes a missing verifier from an unsigned artifact, because the remedies differ', () => {
    // Measured on this host: with `osslsigncode` absent, a GENUINELY SIGNED artifact is
    // reported by the signer as `signature: NOT verified` — the line it looks for never
    // appears, for a reason that has nothing to do with the bytes. Reporting that as "your
    // build is unsigned" sends the operator to re-sign something that is fine.
    const result = verifyWindowsSignatures({
      outputDir: '/out',
      env: { [SIGN_SCRIPT_ENV]: '/opt/signer.sh', PATH: '/usr/bin' },
      run: runner().run,
      exists: (path) => path === '/opt/signer.sh',
      readdir,
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('osslsigncode')
    expect(result.reason).toContain('apt install')
    // And it must NOT claim the artifacts were judged.
    expect(result.reason).not.toContain('NOT verifiably signed')
  })

  it('does not report a missing trust store as an unsigned artifact', () => {
    // osslsigncode 2.2 has no system-store fallback: without `-CAfile` it says so and then
    // `Failed`, which the signer relays as `signature: NOT verified`. On Windows none of the
    // three paths the signer probes exists (MSYS2 ships `ca-bundle.crt`), so this is a
    // configuration failure wearing an artifact failure's clothes.
    const run = () => ({
      status: 1,
      stdout: '',
      stderr: 'Use the "-CAfile" option to add one or more trusted CA certificates.\nFailed',
    })
    const result = verifyWindowsSignatures({ outputDir: '/out', env, run, exists, readdir })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('no trust store was found')
    expect(result.reason).toContain('QIALIKE_SIGN_CAFILE')
    expect(result.reason).toContain('QIALIKE_SIGN_TSA_CAFILE')
    expect(result.reason).not.toContain('NOT verifiably signed')
  })

  it('refuses when no signer is reachable, and gives the two ways out', () => {
    const result = verifyWindowsSignatures({ outputDir: '/out', env: { PATH: '/usr/bin' }, run: runner().run, exists, readdir })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain(SIGN_SCRIPT_ENV)
    expect(result.reason).toContain('DSH_DESKTOP_UNSIGNED')
  })

  it('refuses when the build produced no Windows artifact at all', () => {
    // "Nothing to check" must not read as "everything checked out": a packaging run that
    // silently produced nothing is the failure this gate would otherwise bless.
    const result = verifyWindowsSignatures({
      outputDir: '/out',
      env,
      run: runner().run,
      // Only the signer and its verifier exist: no installers listed, no `win-unpacked` tree.
      exists: (path) => path === '/opt/signer.sh' || path === '/usr/bin/osslsigncode',
      readdir: listing(['latest.yml']),
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('no Windows artifact to verify')
  })
})

describe('the electron-builder hook', () => {
  it('refuses a file path it was not given, rather than signing nothing successfully', () => {
    // electron-builder calls the hook with the file in `configuration.path`. A hook that
    // shrugged at a missing path would report success and leave the artifact unsigned.
    return expect(sign({ hash: 'sha256' })).rejects.toThrow(/without a file path/u)
  })

  it('refuses any digest but sha256, naming the config key that caused it', async () => {
    // Default `['sha1', 'sha256']` calls the hook twice; the second pass is a NESTED
    // signature the Certum signer cannot produce. Signing sha256 twice would look like it
    // worked and produce a signature nothing asked for.
    await expect(sign({ path: '/tmp/x.exe', hash: 'sha1' })).rejects.toThrow(/sha256/u)
    await expect(sign({ path: '/tmp/x.exe', hash: 'sha1' })).rejects.toThrow(/signingHashAlgorithms/u)
  })

  it('refuses when no signer is reachable, and names the two ways forward', async () => {
    // A hook that cannot find its signer is the "silently unsigned" failure, so it has to
    // be fatal — and the message has to say how to sign, or how to build unsigned on
    // purpose, because those are the only two legitimate states.
    const saved = process.env[SIGN_SCRIPT_ENV]
    try {
      process.env[SIGN_SCRIPT_ENV] = '/nonexistent/sign-windows.sh'
      await expect(sign({ path: '/tmp/x.exe', hash: 'sha256' })).rejects.toThrow(/no signer at/u)
      await expect(sign({ path: '/tmp/x.exe', hash: 'sha256' })).rejects.toThrow(/DSH_DESKTOP_UNSIGNED/u)
    } finally {
      if (saved === undefined) delete process.env[SIGN_SCRIPT_ENV]
      else process.env[SIGN_SCRIPT_ENV] = saved
    }
  })
})

describe('the packager\'s ordering', () => {
  // WHY A SOURCE ASSERTION. The property is a sequence inside a script that only runs on a
  // release host with a certificate: verification must happen BEFORE the checksums are
  // written, or `SHA256SUMS` describes bytes nobody checked. There is no observable state
  // to assert from here — the alternative is not testing it at all, which is how the
  // order would drift the first time someone moves a block.
  const source = readFileSync(join(ROOT, 'apps', 'desktop-bin', 'package.mjs'), 'utf8')

  it('verifies the Windows signature before writing any checksum', () => {
    const gate = source.indexOf('verifyWindowsSignatures({')
    // The CALL, not the definition: `function writeChecksums(outputDir, log)` appears
    // near the top of the file and would otherwise make this assertion look inverted.
    const checksums = source.indexOf('if (decision.checksums) writeChecksums')
    expect(gate, 'the signature gate is missing from package.mjs').toBeGreaterThan(-1)
    expect(checksums).toBeGreaterThan(-1)
    expect(gate, 'checksums are written before the signature is verified').toBeLessThan(checksums)
  })

  it('scopes the gate to Windows artifacts, and exempts the --dir intermediate tree', () => {
    // `--dir` produces no installer to publish; a Linux build has no Windows signature to
    // check. Both would otherwise fail every non-Windows release.
    expect(source).toContain("targetName === 'win' && !options.dir")
  })

  it('stands aside only for the stated unsigned opt-out, and says so', () => {
    // The gate must not silently pass when signing is merely unconfigured — only when the
    // operator wrote DSH_DESKTOP_UNSIGNED=1, which also writes the UNSIGNED notice.
    expect(source).toContain('decision.unsigned')
    expect(source).toContain('signature gate skipped')
  })
})
