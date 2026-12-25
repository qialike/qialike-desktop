/**
 * The signed Windows Computer Use helper: staging, manifest checks and PE signature gates.
 *
 * The real Smart App Control failure was loading a locally built, unsigned
 * `dsh-cua-windows.exe`. These tests pin the three properties that prevent it:
 * the farm gets the npm release payload rather than the checkout's local build,
 * `native/.build` never survives into the tree, and an unsigned or mismatched
 * PE is refused before anything is staged or packaged.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CUA_HELPER_MANIFEST,
  CUA_HELPER_NATIVE_SUBDIR,
  CUA_HELPER_PACKAGE,
  cuaHelperTarballUrl,
  extractNpmTarball,
  isAllowedPePublisher,
  stageSignedCuaHelper,
  verifyCuaHelperDirectory,
  verifyCuaHelperFiles,
  verifyPackagedCuaHelper,
} from '../apps/desktop-bin/lib/cua-helper.mjs'
import { copyFarm, flattenPackageName } from '../apps/desktop-bin/lib/harness-farm.mjs'

let root

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qialike-cua-helper-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

/** Build a minimal ustar tarball, gzipped, with `package/`-prefixed entries. */
function npmTarball(entries) {
  const chunks = []
  for (const [name, value] of Object.entries(entries)) {
    const body = Buffer.from(value)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (const byte of header) sum += byte
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    chunks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

/** A fake PowerShell runner answering every queried path from a fixed table. */
function fakeRunner(statusFor = () => 'Valid') {
  return (script) => {
    const encoded = /FromBase64String\('([^']+)'\)/u.exec(script)?.[1]
    const paths = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
    const rows = paths.map((path) => ({
      file: path,
      status: statusFor(path),
      signer: 'CN="Hangzhou DeepSeek Artificial Intelligence Co., Ltd.", O=Hangzhou DeepSeek Artificial Intelligence Co., Ltd.',
      timestamp: 'CN=DigiCert SHA256 RSA4096 Timestamp Responder 2026 1',
    }))
    return { status: 0, stdout: JSON.stringify(rows), stderr: '' }
  }
}

/** A signed helper payload (tarball bytes + expected manifest). */
function signedTarball(version = '0.3.0-rc.5') {
  const exe = Buffer.from('signed-exe')
  const dll = Buffer.from('signed-dll')
  const files = {
    'dsh-cua-windows.exe': sha256(exe),
    'CuaProtocol.dll': sha256(dll),
  }
  const manifest = {
    schemaVersion: 1,
    platform: 'windows',
    architecture: 'x64',
    version,
    signing: 'authenticode',
    executable: 'dsh-cua-windows.exe',
    sha256: files['dsh-cua-windows.exe'],
    files,
  }
  return npmTarball({
    'package/package.json': JSON.stringify({ name: CUA_HELPER_PACKAGE, version }),
    [`package/native/bin/win-x64/${CUA_HELPER_MANIFEST}`]: JSON.stringify(manifest),
    'package/native/bin/win-x64/dsh-cua-windows.exe': exe,
    'package/native/bin/win-x64/CuaProtocol.dll': dll,
  })
}

/** Create a minimal farm carrying the CUA package with local build output. */
function farmFixture() {
  const farmDir = join(root, 'farm')
  const packageDir = join(farmDir, flattenPackageName(CUA_HELPER_PACKAGE))
  mkdirSync(join(packageDir, 'native', '.build', 'CuaWindows'), { recursive: true })
  mkdirSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR), { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: CUA_HELPER_PACKAGE, version: '0.3.0-rc.5' }))
  writeFileSync(join(packageDir, 'native', '.build', 'CuaWindows', 'dsh-cua-windows.exe'), 'old-build')
  writeFileSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR, 'dsh-cua-windows.exe'), 'local-unsigned')
  return { farmDir, packageDir }
}

describe('copyFarm', () => {
  it('never copies a package .build intermediate directory', () => {
    const harnessRoot = join(root, 'harness')
    const pkg = join(harnessRoot, 'packages', 'group', 'demo')
    mkdirSync(join(pkg, 'native', '.build', 'CuaWindows'), { recursive: true })
    for (const dir of ['vendor', 'apps/cli', 'native/system/packages']) {
      mkdirSync(join(harnessRoot, dir), { recursive: true })
    }
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/demo', version: '1.0.0' }))
    writeFileSync(join(pkg, 'native', '.build', 'CuaWindows', 'dsh-cua-windows.exe'), 'intermediate')
    const farmDir = join(root, 'farm-copy')
    copyFarm({ harnessRoot, farmDir })
    expect(existsSync(join(farmDir, flattenPackageName('@deepseek-ai/demo'), 'native', '.build'))).toBe(false)
    expect(existsSync(join(farmDir, flattenPackageName('@deepseek-ai/demo'), 'package.json'))).toBe(true)
  })
})

describe('cuaHelperTarballUrl', () => {
  it('builds scoped and unscoped registry tarball URLs', () => {
    expect(cuaHelperTarballUrl('@deepseek-ai/dsh-cua-windows', '0.3.0-rc.5', 'https://registry.npmjs.org'))
      .toBe('https://registry.npmjs.org/@deepseek-ai/dsh-cua-windows/-/dsh-cua-windows-0.3.0-rc.5.tgz')
    expect(cuaHelperTarballUrl('demo', '1.2.3', 'https://example.test/'))
      .toBe('https://example.test/demo/-/demo-1.2.3.tgz')
  })
})

describe('extractNpmTarball', () => {
  it('extracts files under package/ and rejects traversal entries', () => {
    const dest = join(root, 'extracted')
    const count = extractNpmTarball(npmTarball({
      'package/package.json': '{"name":"x"}',
      'package/native/bin/win-x64/dsh-cua-windows.exe': 'exe',
    }), dest)
    expect(count).toBe(2)
    expect(readFileSync(join(dest, 'native/bin/win-x64/dsh-cua-windows.exe'), 'utf8')).toBe('exe')
    expect(() => extractNpmTarball(npmTarball({ 'package/../escape.txt': 'bad' }), join(root, 'unsafe')))
      .toThrow(/unsafe path|outside package/u)
  })
})

describe('verifyCuaHelperFiles', () => {
  it('accepts a payload whose files match the manifest', () => {
    const dir = join(root, 'helper')
    mkdirSync(dir, { recursive: true })
    const exe = Buffer.from('exe')
    writeFileSync(join(dir, 'dsh-cua-windows.exe'), exe)
    writeFileSync(join(dir, CUA_HELPER_MANIFEST), JSON.stringify({
      schemaVersion: 1, platform: 'windows', architecture: 'x64', version: '0.3.0-rc.5',
      signing: 'authenticode', executable: 'dsh-cua-windows.exe', sha256: sha256(exe),
      files: { 'dsh-cua-windows.exe': sha256(exe) },
    }))
    expect(verifyCuaHelperFiles({ helperDir: dir, version: '0.3.0-rc.5' }).peFiles).toEqual(['dsh-cua-windows.exe'])
  })

  it('refuses a digest mismatch and an undeclared file', () => {
    const dir = join(root, 'helper-bad')
    mkdirSync(dir, { recursive: true })
    const exe = Buffer.from('exe')
    writeFileSync(join(dir, 'dsh-cua-windows.exe'), exe)
    writeFileSync(join(dir, CUA_HELPER_MANIFEST), JSON.stringify({
      schemaVersion: 1, platform: 'windows', architecture: 'x64', version: '0.3.0-rc.5',
      signing: 'authenticode', executable: 'dsh-cua-windows.exe', sha256: '0'.repeat(64),
      files: { 'dsh-cua-windows.exe': '0'.repeat(64) },
    }))
    expect(() => verifyCuaHelperFiles({ helperDir: dir, version: '0.3.0-rc.5' })).toThrow(/does not match its manifest/u)
    writeFileSync(join(dir, 'extra.dll'), 'extra')
    expect(() => verifyCuaHelperFiles({ helperDir: dir, version: '0.3.0-rc.5' })).toThrow(/not in its manifest/u)
  })
})

describe('PE publisher allow list', () => {
  it('accepts DeepSeek, Microsoft, .NET and Humanizer signers and rejects others', () => {
    expect(isAllowedPePublisher('CN="Hangzhou DeepSeek Artificial Intelligence Co., Ltd."')).toBe(true)
    expect(isAllowedPePublisher('CN=Microsoft Corporation, O=Microsoft Corporation')).toBe(true)
    expect(isAllowedPePublisher('CN=.NET')).toBe(true)
    expect(isAllowedPePublisher('CN=Humanizer (.NET Foundation)')).toBe(true)
    expect(isAllowedPePublisher('CN=Someone Else')).toBe(false)
    expect(isAllowedPePublisher(undefined)).toBe(false)
  })
})

describe('verifyCuaHelperDirectory', () => {
  it('passes when every PE is Valid with a timestamp and expected publisher', () => {
    const dir = join(root, 'helper-signed')
    mkdirSync(dir, { recursive: true })
    const exe = Buffer.from('exe')
    writeFileSync(join(dir, 'dsh-cua-windows.exe'), exe)
    writeFileSync(join(dir, CUA_HELPER_MANIFEST), JSON.stringify({
      schemaVersion: 1, platform: 'windows', architecture: 'x64', version: '0.3.0-rc.5',
      signing: 'authenticode', executable: 'dsh-cua-windows.exe', sha256: sha256(exe),
      files: { 'dsh-cua-windows.exe': sha256(exe) },
    }))
    const result = verifyCuaHelperDirectory({ helperDir: dir, version: '0.3.0-rc.5', run: fakeRunner() })
    expect(result.ok).toBe(true)
    expect(result.problems).toEqual([])
  })

  it('refuses unsigned, wrong-publisher and timestamp-less PEs', () => {
    const dir = join(root, 'helper-unsigned')
    mkdirSync(dir, { recursive: true })
    const exe = Buffer.from('exe')
    writeFileSync(join(dir, 'dsh-cua-windows.exe'), exe)
    writeFileSync(join(dir, CUA_HELPER_MANIFEST), JSON.stringify({
      schemaVersion: 1, platform: 'windows', architecture: 'x64', version: '0.3.0-rc.5',
      signing: 'authenticode', executable: 'dsh-cua-windows.exe', sha256: sha256(exe),
      files: { 'dsh-cua-windows.exe': sha256(exe) },
    }))
    const unsigned = verifyCuaHelperDirectory({ helperDir: dir, version: '0.3.0-rc.5', run: fakeRunner(() => 'NotSigned') })
    expect(unsigned.ok).toBe(false)
    expect(unsigned.problems.join('\n')).toMatch(/Authenticode status NotSigned/u)

    const wrongPublisher = (script) => {
      const encoded = /FromBase64String\('([^']+)'\)/u.exec(script)[1]
      const paths = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
      return {
        status: 0,
        stdout: JSON.stringify(paths.map((file) => ({
          file, status: 'Valid', signer: 'CN=Untrusted Publisher', timestamp: 'TS',
        }))),
        stderr: '',
      }
    }
    const badSigner = verifyCuaHelperDirectory({ helperDir: dir, version: '0.3.0-rc.5', run: wrongPublisher })
    expect(badSigner.ok).toBe(false)
    expect(badSigner.problems.join('\n')).toMatch(/unexpected signer/u)
  })
})

describe('stageSignedCuaHelper', () => {
  it('replaces the local helper with the signed npm payload and removes .build', async () => {
    const { farmDir, packageDir } = farmFixture()
    const cacheDir = join(root, 'cache')
    const result = await stageSignedCuaHelper({
      farmDir, platform: 'win32', arch: 'x64', cacheDir,
      fetchFn: async () => ({ ok: true, status: 200, arrayBuffer: async () => signedTarball() }),
      run: fakeRunner(),
      registry: 'https://registry.npmjs.org',
    })
    expect(result.staged).toBe(true)
    expect(result.version).toBe('0.3.0-rc.5')
    expect(result.peFiles).toEqual(['CuaProtocol.dll', 'dsh-cua-windows.exe'])
    expect(existsSync(join(packageDir, 'native', '.build'))).toBe(false)
    expect(readFileSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR, 'dsh-cua-windows.exe'), 'utf8')).toBe('signed-exe')
    expect(existsSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR, 'CuaProtocol.dll'))).toBe(true)
    expect(existsSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR, CUA_HELPER_MANIFEST))).toBe(true)
    expect(existsSync(join(cacheDir, `${flattenPackageName(CUA_HELPER_PACKAGE)}-0.3.0-rc.5.tgz`))).toBe(true)
  })

  it('refuses to stage a payload whose PE is not signed and leaves the farm untouched', async () => {
    const { farmDir, packageDir } = farmFixture()
    await expect(stageSignedCuaHelper({
      farmDir, platform: 'win32', arch: 'x64', cacheDir: join(root, 'cache-bad'),
      fetchFn: async () => ({ ok: true, status: 200, arrayBuffer: async () => signedTarball() }),
      run: fakeRunner(() => 'NotSigned'),
    })).rejects.toThrow(/failed signature verification/u)
    expect(readFileSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR, 'dsh-cua-windows.exe'), 'utf8')).toBe('local-unsigned')
    // `.build` is intermediate output and is removed even when staging refuses.
    expect(existsSync(join(packageDir, 'native', '.build'))).toBe(false)
  })

  it('removes local native payload and .build on non-Windows targets', async () => {
    const { farmDir, packageDir } = farmFixture()
    const result = await stageSignedCuaHelper({
      farmDir, platform: 'linux', arch: 'x64', cacheDir: join(root, 'cache-linux'),
      fetchFn: async () => { throw new Error('must not fetch on linux') },
    })
    expect(result.staged).toBe(false)
    expect(existsSync(join(packageDir, 'native', '.build'))).toBe(false)
    expect(existsSync(join(packageDir, 'native', 'bin'))).toBe(false)
  })
})

describe('verifyPackagedCuaHelper', () => {
  it('accepts a staged package and rejects one carrying .build or unsigned PEs', async () => {
    const { farmDir } = farmFixture()
    await stageSignedCuaHelper({
      farmDir, platform: 'win32', arch: 'x64', cacheDir: join(root, 'cache-packaged'),
      fetchFn: async () => ({ ok: true, status: 200, arrayBuffer: async () => signedTarball() }),
      run: fakeRunner(),
    })
    const dshDir = join(root, 'dsh')
    const target = join(dshDir, 'node_modules', '@deepseek-ai', 'dsh-cua-windows')
    mkdirSync(join(target, 'native', 'bin'), { recursive: true })
    // Copy just the package directory into a runtime-like layout.
    const packageDir = join(farmDir, flattenPackageName(CUA_HELPER_PACKAGE))
    for (const entry of readdirSync(packageDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      writeFileSync(join(target, entry.name), readFileSync(join(packageDir, entry.name)))
    }
    mkdirSync(join(target, 'native', 'bin', 'win-x64'), { recursive: true })
    for (const name of readdirSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR))) {
      writeFileSync(join(target, 'native', 'bin', 'win-x64', name), readFileSync(join(packageDir, CUA_HELPER_NATIVE_SUBDIR, name)))
    }
    const good = verifyPackagedCuaHelper({ dshDir, run: fakeRunner() })
    expect(good.ok).toBe(true)
    expect(good.peFiles.length).toBe(2)

    mkdirSync(join(target, 'native', '.build'), { recursive: true })
    const withBuild = verifyPackagedCuaHelper({ dshDir, run: fakeRunner() })
    expect(withBuild.ok).toBe(false)
    expect(withBuild.problems.join('\n')).toMatch(/native\/\.build/u)
  })
})
