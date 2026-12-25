/**
 * The signed Windows Computer Use helper that ships with the desktop runtime.
 *
 * WHY THIS MODULE EXISTS. `@deepseek-ai/dsh-cua-windows` carries a native
 * `dsh-cua-windows.exe` plus a set of DLLs. A local harness checkout builds that
 * helper with `dotnet publish` from source, which produces UNSIGNED binaries —
 * and Smart App Control blocks an unsigned executable outright (CodeIntegrity
 * 3033/3077/3118). The same package published to npm is built and signed by the
 * harness release pipeline: its `native/bin/win-x64` directory contains both a
 * valid Authenticode signature on every PE and a `cua-helper.json` manifest with
 * a SHA-256 for every file.
 *
 * So a Windows build does NOT use the checkout's compiled output. It fetches the
 * published package of the exact same version, verifies the manifest and every
 * PE signature, and replaces the farm package's `native/bin/win-x64` with it.
 * The local `native/.build` directory (dotnet intermediate output, which also
 * contains duplicate unsigned executables) is never copied into the farm and is
 * removed here if an older farm still carries it.
 *
 * THE SIGNATURE CHECK IS THE POINT. A manifest whose files do not match, a
 * missing `cua-helper.json`, an unsigned PE, a PE signed by an unexpected
 * publisher, or a PE without a timestamp is a refusal, not a warning. The rule
 * in `docs/desktop/windows/qialike-desktop-sign.md` §10 is that unsignable
 * third-party DLLs/PEs do not enter the build output, and this is where that
 * rule is enforced for the CUA helper.
 *
 * @module qialike-desktop/cua-helper
 */

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { flattenPackageName } from './harness-farm.mjs'

/** The npm package carrying the Windows CUA helper. */
export const CUA_HELPER_PACKAGE = '@deepseek-ai/dsh-cua-windows'

/** The manifest written beside the signed helper files. */
export const CUA_HELPER_MANIFEST = 'cua-helper.json'

/** The helper payload path inside the package. */
export const CUA_HELPER_NATIVE_SUBDIR = join('native', 'bin', 'win-x64')

/** The executable the runtime launches and the manifest names. */
export const CUA_HELPER_EXECUTABLE = 'dsh-cua-windows.exe'

/** Default npm registry; overridden by the usual npm configuration or our own. */
export const NPM_REGISTRY_ENV = 'QIALIKE_DESKTOP_NPM_REGISTRY'

/** PEs whose publisher is expected in this payload (first-party or pinned NuGet vendors). */
const ALLOWED_PE_PUBLISHERS = [
  /DeepSeek/iu,
  /Microsoft Corporation/iu,
  /\.NET(?: Foundation)?/iu,
  /Humanizer/iu,
]

/**
 * Build the registry tarball URL for a scoped/unscoped package at a version.
 *
 * @param name - package name.
 * @param version - exact version.
 * @param registry - registry base URL.
 * @returns the tarball URL npm would download for that package.
 */
export function cuaHelperTarballUrl(name, version, registry) {
  const base = registry.replace(/\/+$/u, '')
  if (!name.startsWith('@')) return `${base}/${name}/-/${name}-${version}.tgz`
  const [scope, bare] = name.slice(1).split('/')
  return `${base}/@${scope}/${bare}/-/${bare}-${version}.tgz`
}

/**
 * Resolve the registry from explicit options and the environment.
 *
 * @param env - process environment.
 * @returns the registry base URL.
 */
export function resolveNpmRegistry(env = process.env) {
  const explicit = (env[NPM_REGISTRY_ENV] ?? env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY ?? '').trim()
  return explicit.length > 0 ? explicit : 'https://registry.npmjs.org'
}

/**
 * Read an octal field from a tar header.
 *
 * @param buffer - tar header block.
 * @param offset - field start.
 * @param length - field length.
 * @returns the numeric value, or 0 when the field is blank.
 */
function readOctal(buffer, offset, length) {
  const text = buffer.subarray(offset, offset + length).toString('utf8').replace(/\0.*$/u, '').trim()
  return text === '' ? 0 : parseInt(text, 8)
}

/**
 * Read a NUL-terminated UTF-8 field.
 *
 * @param buffer - tar header block.
 * @param offset - field start.
 * @param length - field length.
 * @returns the field text.
 */
function readString(buffer, offset, length) {
  return buffer.subarray(offset, offset + length).toString('utf8').replace(/\0.*$/u, '').trim()
}

/**
 * Parse PAX extended header records (`<length> <key>=<value>\n`).
 *
 * @param body - PAX payload bytes.
 * @returns key/value pairs.
 */
function parsePax(body) {
  const out = new Map()
  const text = body.toString('utf8')
  let index = 0
  while (index < text.length) {
    const space = text.indexOf(' ', index)
    if (space < 0) break
    const length = Number(text.slice(index, space))
    if (!Number.isFinite(length) || length <= 0) break
    const record = text.slice(space + 1, index + length).replace(/\n$/u, '')
    const equals = record.indexOf('=')
    if (equals > 0) out.set(record.slice(0, equals), record.slice(equals + 1))
    index += length
  }
  return out
}

/**
 * Extract an npm-style `.tgz` into a directory, safely.
 *
 * Supports ustar headers (including the `prefix` field), PAX extended headers
 * and GNU long names. Only regular files and directories under the archive's
 * single `package/` root are accepted; absolute paths, traversal segments and
 * links are refused rather than sanitized, because this archive is executable
 * content about to be staged into a release.
 *
 * @param archive - the gzip-compressed tarball bytes.
 * @param destination - directory to extract into (created).
 * @returns the number of files written.
 * @throws Error on a malformed or unsafe archive.
 */
export function extractNpmTarball(archive, destination) {
  const tar = gunzipSync(archive)
  mkdirSync(destination, { recursive: true })
  let offset = 0
  let count = 0
  let pendingLongName
  let pendingPax = new Map()
  let globalPax = new Map()
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    let name = readString(header, 0, 100)
    const prefix = readString(header, 345, 155)
    if (prefix.length > 0) name = `${prefix}/${name}`
    const size = readOctal(header, 124, 12)
    const type = String.fromCharCode(header[156] || 48)
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) throw new Error('CUA helper tarball is truncated')
    const body = tar.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(size / 512) * 512

    if (type === 'x') { pendingPax = parsePax(body); continue }
    if (type === 'g') { globalPax = new Map([...globalPax, ...parsePax(body)]); continue }
    if (type === 'L') { pendingLongName = body.toString('utf8').replace(/\0.*$/u, ''); continue }
    if (type === 'K') continue

    const effectiveName = pendingLongName ?? pendingPax.get('path') ?? globalPax.get('path') ?? name
    pendingLongName = undefined
    pendingPax = new Map()
    if (!effectiveName.startsWith('package/')) {
      throw new Error(`CUA helper tarball entry is outside package/: ${JSON.stringify(effectiveName)}`)
    }
    const relativePath = effectiveName.slice('package/'.length)
    if (relativePath.length === 0) continue
    const parts = relativePath.split('/')
    if (relativePath.includes('\\') || parts.some((part) => part === '' || part === '.' || part === '..')) {
      throw new Error(`CUA helper tarball entry has an unsafe path: ${JSON.stringify(effectiveName)}`)
    }
    const target = join(destination, relativePath)
    if (type === '5') {
      mkdirSync(target, { recursive: true })
      continue
    }
    if (type === '0' || type === '\0') {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, body, { mode: readOctal(header, 100, 8) & 0o777 || 0o644 })
      count += 1
      continue
    }
    // Links, devices, fifos: never valid in a helper payload.
    throw new Error(`CUA helper tarball entry has unsupported type ${JSON.stringify(type)}: ${JSON.stringify(effectiveName)}`)
  }
  return count
}

/**
 * SHA-256 of a file, lowercase hex.
 *
 * @param path - file path.
 * @returns digest.
 */
function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * Verify a helper directory against its `cua-helper.json` and expected version.
 *
 * Checks, before any signature query: required fields, the exact file set, the
 * executable's own digest and every file's digest. A manifest listing a file
 * that is absent, a directory holding an extra PE, or any byte mismatch is a
 * refusal.
 *
 * @param options.helperDir - `native/bin/win-x64` directory to check.
 * @param options.version - package version the payload must declare.
 * @returns `{ manifest, files, peFiles }`.
 * @throws Error when the payload disagrees with its manifest.
 */
export function verifyCuaHelperFiles({ helperDir, version }) {
  if (!existsSync(helperDir)) throw new Error(`CUA helper directory is missing: ${helperDir}`)
  const manifestPath = join(helperDir, CUA_HELPER_MANIFEST)
  if (!existsSync(manifestPath)) throw new Error(`CUA helper manifest is missing: ${manifestPath}`)
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new Error(`CUA helper manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (manifest?.schemaVersion !== 1) throw new Error('CUA helper manifest schemaVersion must be 1')
  if (manifest?.platform !== 'windows' || manifest?.architecture !== 'x64') {
    throw new Error('CUA helper manifest is not for windows-x64')
  }
  if (manifest?.signing !== 'authenticode') {
    throw new Error(`CUA helper manifest does not declare authenticode signing (got ${JSON.stringify(manifest?.signing)})`)
  }
  if (manifest?.executable !== CUA_HELPER_EXECUTABLE) {
    throw new Error(`CUA helper manifest names unexpected executable ${JSON.stringify(manifest?.executable)}`)
  }
  if (version !== undefined && manifest?.version !== version) {
    throw new Error(
      `CUA helper manifest version ${JSON.stringify(manifest?.version)} does not match package version ${version}`,
    )
  }
  const declared = manifest?.files
  if (declared === null || typeof declared !== 'object' || Array.isArray(declared)) {
    throw new Error('CUA helper manifest has no file digest table')
  }
  if (typeof manifest?.sha256 !== 'string' || manifest.sha256.length !== 64) {
    throw new Error('CUA helper manifest has no executable sha256')
  }

  const actualFiles = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { walk(path); continue }
      if (!entry.isFile()) throw new Error(`CUA helper payload contains a non-file entry: ${path}`)
      actualFiles.push(relative(helperDir, path).split(sep).join('/'))
    }
  }
  walk(helperDir)

  const expectedFiles = Object.keys(declared).sort()
  const actualWithoutManifest = actualFiles.filter((name) => name !== CUA_HELPER_MANIFEST).sort()
  const extra = actualWithoutManifest.filter((name) => !expectedFiles.includes(name))
  const missing = expectedFiles.filter((name) => !actualWithoutManifest.includes(name))
  if (extra.length > 0) throw new Error(`CUA helper payload carries files not in its manifest: ${extra.join(', ')}`)
  if (missing.length > 0) throw new Error(`CUA helper payload is missing manifest files: ${missing.join(', ')}`)

  for (const name of expectedFiles) {
    const hash = sha256File(join(helperDir, ...name.split('/')))
    if (hash !== declared[name]) {
      throw new Error(`CUA helper file ${name} does not match its manifest sha256`)
    }
  }
  const executableHash = sha256File(join(helperDir, CUA_HELPER_EXECUTABLE))
  if (executableHash !== manifest.sha256 || declared[CUA_HELPER_EXECUTABLE] !== manifest.sha256) {
    throw new Error('CUA helper executable digest does not match manifest.sha256')
  }
  const peFiles = actualWithoutManifest.filter((name) => /\.(?:exe|dll)$/iu.test(name))
  if (peFiles.length === 0) throw new Error('CUA helper payload contains no PE files')
  return { manifest, files: actualWithoutManifest, peFiles }
}

/**
 * Query Authenticode status for a list of files through Windows PowerShell.
 *
 * @param files - absolute paths to inspect.
 * @param options.run - command runner, injected for tests.
 * @returns one record per path: `{ file, status, signer, timestamp }`.
 */
export function queryPeSignatures(files, { run = defaultPowerShellRun } = {}) {
  if (files.length === 0) return []
  const list = Buffer.from(JSON.stringify(files), 'utf8').toString('base64')
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${list}')) | ConvertFrom-Json`,
    '$rows = foreach ($path in @($paths)) {',
    '  $signature = Get-AuthenticodeSignature -LiteralPath $path',
    '  [pscustomobject]@{',
    '    file = [string]$path',
    '    status = [string]$signature.Status',
    '    signer = if ($signature.SignerCertificate) { [string]$signature.SignerCertificate.Subject } else { $null }',
    '    timestamp = if ($signature.TimeStamperCertificate) { [string]$signature.TimeStamperCertificate.Subject } else { $null }',
    '  }',
    '}',
    '@($rows) | ConvertTo-Json -Compress -Depth 4',
  ].join('\n')
  const result = run(script)
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}\n${result.stdout ?? ''}`.trim()
    throw new Error(`cannot query Authenticode signatures: ${detail || `PowerShell exited ${String(result.status)}`}`)
  }
  const text = (result.stdout ?? '').trim()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`Authenticode query returned unparseable output: ${text.slice(0, 300)}`)
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows.map((row) => ({
    file: String(row.file),
    status: String(row.status),
    signer: typeof row.signer === 'string' ? row.signer : undefined,
    timestamp: typeof row.timestamp === 'string' ? row.timestamp : undefined,
  }))
}

/** Default PowerShell runner. */
function defaultPowerShellRun(script) {
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], { encoding: 'utf8' })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/** Whether an Authenticode signer subject is one of the expected publishers. */
export function isAllowedPePublisher(subject) {
  return typeof subject === 'string' && ALLOWED_PE_PUBLISHERS.some((pattern) => pattern.test(subject))
}

/**
 * Verify every PE in a CUA helper payload is Authenticode-signed by an expected
 * publisher and carries a timestamp.
 *
 * @param options.helperDir - helper directory.
 * @param options.peFiles - helper-relative PE paths.
 * @param options.run - PowerShell runner, injected for tests.
 * @returns `{ ok, records, problems }`.
 */
export function verifyCuaHelperPeSignatures({ helperDir, peFiles, run = defaultPowerShellRun }) {
  const absolute = peFiles.map((name) => join(helperDir, ...name.split('/')))
  const records = queryPeSignatures(absolute, { run })
  const byPath = new Map(records.map((record) => [record.file, record]))
  const problems = []
  for (let index = 0; index < peFiles.length; index += 1) {
    const name = peFiles[index]
    const record = byPath.get(absolute[index]) ?? records[index]
    if (record === undefined) {
      problems.push(`${name}: no signature result`)
      continue
    }
    if (record.status !== 'Valid') {
      problems.push(`${name}: Authenticode status ${record.status}`)
      continue
    }
    if (!isAllowedPePublisher(record.signer)) {
      problems.push(`${name}: unexpected signer ${JSON.stringify(record.signer ?? null)}`)
    }
    if (record.timestamp === undefined || record.timestamp.trim() === '') {
      problems.push(`${name}: signature has no timestamp`)
    }
  }
  return { ok: problems.length === 0, records, problems }
}

/**
 * Full verification of a staged CUA helper directory: manifest + files + PEs.
 *
 * @param options.helperDir - `native/bin/win-x64`.
 * @param options.version - expected package version.
 * @param options.run - PowerShell runner, injected for tests.
 * @returns `{ ok, files, peFiles, manifest, problems }`.
 */
export function verifyCuaHelperDirectory({ helperDir, version, run = defaultPowerShellRun }) {
  const checked = verifyCuaHelperFiles({ helperDir, version })
  const signatures = verifyCuaHelperPeSignatures({ helperDir, peFiles: checked.peFiles, run })
  return {
    ok: signatures.ok,
    files: checked.files,
    peFiles: checked.peFiles,
    manifest: checked.manifest,
    problems: signatures.problems,
  }
}

/**
 * Download a tarball once into the workspace cache.
 *
 * @param options.url - tarball URL.
 * @param options.cacheFile - cache path.
 * @param options.fetchFn - fetch implementation, injected for tests.
 * @returns tarball bytes.
 */
async function loadTarball({ url, cacheFile, fetchFn }) {
  if (existsSync(cacheFile)) return readFileSync(cacheFile)
  mkdirSync(dirname(cacheFile), { recursive: true })
  let response
  try {
    response = await fetchFn(url, { redirect: 'follow' })
  } catch (error) {
    throw new Error(`cannot download signed CUA helper from ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (response === undefined || !response.ok) {
    throw new Error(`cannot download signed CUA helper from ${url}: HTTP ${String(response?.status)}`)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  writeFileSync(cacheFile, bytes)
  return bytes
}

/**
 * Stage the upstream-signed Windows CUA helper into the farm.
 *
 * For a win32-x64 target, replaces `native/bin/win-x64` of the farm's
 * `@deepseek-ai/dsh-cua-windows` with the signed payload from the npm release
 * of the same version, after verifying the manifest and every PE signature. The
 * local `native/.build` directory is removed. For any other target, removes the
 * unsigned local native payload and `.build` so no unsigned PE enters the
 * artifact.
 *
 * @param options.farmDir - composed farm root.
 * @param options.platform - target platform.
 * @param options.arch - target architecture.
 * @param options.cacheDir - where the downloaded tarball is cached.
 * @param options.fetchFn - fetch implementation, injected for tests.
 * @param options.run - PowerShell runner, injected for tests.
 * @param options.registry - npm registry base.
 * @param options.log - progress sink.
 * @returns summary, or undefined when the package is not in the farm.
 */
export async function stageSignedCuaHelper({
  farmDir,
  platform,
  arch,
  cacheDir,
  fetchFn = globalThis.fetch,
  run = defaultPowerShellRun,
  registry = resolveNpmRegistry(),
  log = () => {},
}) {
  const packageDir = join(farmDir, flattenPackageName(CUA_HELPER_PACKAGE))
  const manifestPath = join(packageDir, 'package.json')
  if (!existsSync(manifestPath)) return undefined
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const version = manifest.version
  const nativeDir = join(packageDir, 'native')
  const buildDir = join(nativeDir, '.build')
  if (existsSync(buildDir)) {
    rmSync(buildDir, { recursive: true, force: true })
    log('cua: removed local native/.build intermediate output')
  }

  if (platform !== 'win32' || arch !== 'x64') {
    const localBin = join(nativeDir, 'bin')
    if (existsSync(localBin)) {
      rmSync(localBin, { recursive: true, force: true })
      log(`cua: removed local unsigned helper for ${platform}-${arch} (only the signed win-x64 payload is staged)`)
    }
    return { packageName: CUA_HELPER_PACKAGE, version, staged: false, reason: `${platform}-${arch} does not use the win-x64 helper` }
  }

  const url = cuaHelperTarballUrl(CUA_HELPER_PACKAGE, version, registry)
  const cacheFile = join(cacheDir, `${flattenPackageName(CUA_HELPER_PACKAGE)}-${version}.tgz`)
  const work = mkdtempSync(join(tmpdir(), 'qialike-cua-helper-'))
  try {
    const hadCache = existsSync(cacheFile)
    let archive = await loadTarball({ url, cacheFile, fetchFn })
    // `extractNpmTarball` strips the archive's single `package/` root, so the
    // extracted package lives directly in `work`.
    const extracted = work
    try {
      extractNpmTarball(archive, work)
    } catch (error) {
      // A corrupt cache is recoverable by downloading once more.
      if (!hadCache) throw error
      rmSync(cacheFile, { force: true })
      archive = await loadTarball({ url, cacheFile, fetchFn })
      rmSync(work, { recursive: true, force: true })
      mkdirSync(work, { recursive: true })
      extractNpmTarball(archive, work)
    }

    const packedManifestPath = join(extracted, 'package.json')
    if (!existsSync(packedManifestPath)) throw new Error('signed CUA helper tarball has no package.json')
    const packed = JSON.parse(readFileSync(packedManifestPath, 'utf8'))
    if (packed.name !== CUA_HELPER_PACKAGE) {
      throw new Error(`signed CUA helper tarball names unexpected package ${JSON.stringify(packed.name)}`)
    }
    if (packed.version !== version) {
      throw new Error(
        `signed CUA helper tarball version ${JSON.stringify(packed.version)} does not match farm package ${version}`,
      )
    }
    const sourceHelper = join(extracted, CUA_HELPER_NATIVE_SUBDIR)
    const verified = verifyCuaHelperDirectory({ helperDir: sourceHelper, version, run })
    if (!verified.ok) {
      throw new Error(
        'the published CUA helper failed signature verification, so it cannot be staged:\n'
        + verified.problems.map((problem) => `      - ${problem}`).join('\n'),
      )
    }

    const destination = join(packageDir, CUA_HELPER_NATIVE_SUBDIR)
    rmSync(destination, { recursive: true, force: true })
    rmSync(join(nativeDir, 'bin'), { recursive: true, force: true })
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(sourceHelper, destination, { recursive: true, preserveTimestamps: true })
    log(
      `cua: staged signed ${CUA_HELPER_PACKAGE}@${version} helper `
      + `(${verified.peFiles.length} PE verified, ${verified.files.length} files, manifest sha256 ${verified.manifest.sha256.slice(0, 12)}…)`,
    )
    return {
      packageName: CUA_HELPER_PACKAGE,
      version,
      staged: true,
      source: url,
      files: verified.files.length,
      peFiles: verified.peFiles,
      manifestSha256: verified.manifest.sha256,
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/**
 * Verify the staged CUA helper inside a packaged `resources/dsh` tree.
 *
 * This is the post-packaging gate for the "resources/dsh PE signature" rule:
 * every PE under `@deepseek-ai/dsh-cua-windows/native/bin/win-x64` must still
 * be validly signed by an expected publisher with a timestamp, and must still
 * match `cua-helper.json`. A build that copied an unsigned local helper fails
 * here before any installer is published.
 *
 * @param options.dshDir - `resources/dsh` (or the assembled runtime tree).
 * @param options.run - PowerShell runner, injected for tests.
 * @returns `{ ok, helperDir, problems, version }`.
 */
export function verifyPackagedCuaHelper({ dshDir, run = defaultPowerShellRun }) {
  const packageDir = join(dshDir, 'node_modules', '@deepseek-ai', 'dsh-cua-windows')
  const manifestPath = join(packageDir, 'package.json')
  if (!existsSync(manifestPath)) {
    return { ok: false, helperDir: join(packageDir, CUA_HELPER_NATIVE_SUBDIR), problems: [`CUA package is missing: ${packageDir}`], version: undefined }
  }
  const version = JSON.parse(readFileSync(manifestPath, 'utf8')).version
  const helperDir = join(packageDir, CUA_HELPER_NATIVE_SUBDIR)
  const problems = []
  if (existsSync(join(packageDir, 'native', '.build'))) {
    problems.push('native/.build intermediate output is present in the packaged runtime')
  }
  let verified
  try {
    verified = verifyCuaHelperDirectory({ helperDir, version, run })
  } catch (error) {
    return {
      ok: false,
      helperDir,
      version,
      problems: [error instanceof Error ? error.message : String(error)],
    }
  }
  for (const problem of verified.problems) problems.push(problem)
  return { ok: problems.length === 0, helperDir, version, peFiles: verified.peFiles, problems }
}
