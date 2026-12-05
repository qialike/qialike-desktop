/**
 * The Security settings API: the list behind `/security`, its directory browser, and the
 * push that carries the list to the kernel layer.
 *
 * WHY THIS IS IN THE POLICY PACKAGE. One package owns the promise end to end: the list is
 * read by the compiled tool fence (`security-paths.js`), pushed by this module onto
 * `sandboxPolicy` for the kernel mask, and edited through the route registered here. Split
 * across packages, the stored list and the enforced one could disagree — the failure this
 * product has already had once with the region rule and the provider page.
 *
 * WHAT IS THE CLI'S AND WHAT IS OURS. The policy is the CLI's, verbatim: `checkProtectedPath`
 * owns every refusal (root, home, anything covering the workspace, a path that is not a
 * directory), `readProtectedPaths` / `writeProtectedPaths` own the file and its
 * canonicalisation, and `protectedRootOf` / `covers` own the containment relation. What this
 * file adds is the HTTP surface and the directory browser. The browser is a small second
 * implementation by necessity — the CLI's lives inside `security.tsx`, which imports Ink and
 * React — and it follows the CLI's 0.16.4 rule exactly: subdirectories only, `../` whenever a
 * parent exists, and at a WINDOWS DRIVE ROOT the parent slot carries the other drives, because
 * a drive has no common ancestor with another one.
 *
 * WHY THE DIRECTORY LISTING RUNS ON THE HOST. The browser must see the machine's filesystem, and
 * that is the Host's side of the boundary. It also keeps the drive enumeration where
 * `process.platform` is the truth rather than where the renderer's user agent guesses.
 *
 * @module @qialike/qialike-desktop-policy/security-api
 */

import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, posix, sep, win32 } from 'node:path'
import {
  canonicalize,
  checkProtectedPath,
  covers,
  expandHome,
  protectedRootOf,
  readProtectedPaths,
  writeProtectedPaths,
} from './security-paths.js'

/** The one route this row serves. */
export const SECURITY_API_PATH = '/api/qialike/security'

/** `path` in the dialect a platform really uses; test seams rely on it. */
function dialectOf(platform) {
  return platform === 'win32' ? win32 : posix
}

/**
 * Whether `dir` names the ROOT of its tree — `/` on POSIX, `C:\` on Windows.
 *
 * Expressed through `parse().root` rather than `dirname(dir) === dir`, because the two
 * questions differ on Windows: `dirname` answers "is there a parent", `root` answers "which
 * tree is this". Windows has ONE ROOT PER DRIVE with no common ancestor, so a browser that
 * only asked the first question stops at `C:\` and can never see `E:\` — the defect CLI
 * 0.16.4 fixed.
 *
 * @param dir - a path to test.
 * @param platform - the dialect to read it in.
 * @returns true when `dir` is a root and therefore has no `../`.
 */
export function isRootPath(dir, platform = process.platform) {
  return dialectOf(platform).parse(dir).root === dir
}

/**
 * The Windows drive roots that currently exist.
 *
 * Probing the 26 letters is portable and needs no PowerShell, no `wmic` and no child process;
 * a letter with no ready volume (an empty card slot, a dropped network share) throws and is
 * skipped rather than listed as a dead entry.
 *
 * @returns the existing drive roots, in alphabetical scan order.
 */
export function windowsDrives() {
  if (process.platform !== 'win32') return []
  const drives = []
  for (let letter = 65; letter <= 90; letter += 1) {
    const root = `${String.fromCharCode(letter)}:\\`
    try {
      if (statSync(root).isDirectory()) drives.push(root)
    } catch {
      // No such volume, or none that is ready right now: not a browse target.
    }
  }
  return drives
}

/**
 * Read one directory level for the browser.
 *
 * Subdirectories only — the guarded tools judge paths, not file contents, so files would be
 * rows that can be highlighted and then do nothing. `.`-entries are listed (a dimmed
 * `.config` is a likelier target than its absence) and `../` leads whenever a parent exists.
 * Symbolic links are listed WITHOUT being resolved: entering one is an ordinary `readdirSync`,
 * so a broken link or a link loop lands in `error` instead of throwing out of a render.
 *
 * @param dir - the directory to list.
 * @param options - test seams (platform, drive enumeration).
 * @returns the parent, the other drives, the entries, or an `error` when it cannot be read.
 */
export function browseDirectory(dir, options = {}) {
  const platform = options.platform ?? process.platform
  const dialect = dialectOf(platform)
  const listing = { dir, parent: undefined, drives: [], entries: [] }
  if (!isRootPath(dir, platform)) {
    listing.parent = dialect.dirname(dir)
  } else if (platform === 'win32') {
    const root = dialect.parse(dir).root
    listing.drives = (options.drives ?? windowsDrives)()
      // The drive being browsed is already "here": listing it would be a row that reloads
      // the same directory under a different spelling.
      .filter((drive) => drive.toLowerCase() !== root.toLowerCase())
  }
  let names
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
  } catch (error) {
    return { ...listing, error: error instanceof Error ? error.message : String(error) }
  }
  names.sort((left, right) => left.localeCompare(right))
  listing.entries = names.map((name) => ({
    name,
    path: dialect.join(dir, name),
    hidden: name.startsWith('.'),
  }))
  return listing
}

/**
 * `~`-shortened form for display only; nothing is ever written back in this spelling.
 *
 * @param path - an absolute path.
 * @param home - the home directory to shorten against.
 * @returns the display form, or the path unchanged when it is not under `home`.
 */
export function displayPath(path, home = homedir()) {
  if (path === home) return '~'
  const prefix = home.endsWith(sep) ? home : home + sep
  return path.startsWith(prefix) ? `~${sep}${path.slice(prefix.length)}` : path
}

/**
 * The live policy service, when the profile mounts one.
 *
 * Read through `ctx.get` rather than `inject` because this module is also called from the
 * route, which is registered behind its own `inject(['connection'])`.
 * @param ctx - the plugin context.
 * @returns the service, or undefined.
 */
function policyOf(ctx) {
  try {
    return ctx.get('sandboxPolicy')
  } catch {
    return undefined
  }
}

/**
 * Push the current list onto the sandbox policy, so the kernel mask follows an edit.
 *
 * A host whose policy predates `setProtectedRoots` (an unpatched build) keeps the tool-layer
 * fence and must not crash: the list still refuses file tools and shell text there.
 *
 * @param ctx - the plugin context.
 */
export function pushProtectedRoots(ctx) {
  try {
    policyOf(ctx)?.setProtectedRoots?.(readProtectedPaths())
  } catch {
    // The tool fence is the layer that always holds; a failed push must not take the row down.
  }
}

/**
 * The page's whole state, optionally with one directory listing.
 *
 * @param ctx - the plugin context.
 * @param dir - the directory to list, or undefined for the list alone.
 * @returns the snapshot.
 */
export function snapshot(ctx, dir) {
  const policy = policyOf(ctx)
  let resolved = {}
  try {
    resolved = policy?.resolve?.({}) ?? {}
  } catch {
    // A policy whose configured root is invalid reports no workspace; the page stays usable.
    resolved = {}
  }
  const paths = readProtectedPaths()
  const browse = dir === undefined ? undefined : browseDirectory(dir)
  return {
    ok: true,
    platform: process.platform,
    home: homedir(),
    workspaceRoot: typeof resolved.workspaceRoot === 'string' ? resolved.workspaceRoot : undefined,
    mode: typeof resolved.mode === 'string' ? resolved.mode : undefined,
    paths: paths.map((path) => ({ path, display: displayPath(path) })),
    browse: browse === undefined
      ? undefined
      : {
        ...browse,
        display: displayPath(browse.dir),
        parentDisplay: browse.parent === undefined ? undefined : displayPath(browse.parent),
      },
  }
}

/**
 * Add one directory to the list, through the CLI's single gate.
 *
 * @param ctx - the plugin context.
 * @param input - the path the user named (`~` allowed).
 * @returns `{ok:true, added}` or `{ok:false, message}` with the refusal's own words.
 */
export function addProtected(ctx, input) {
  const workspaceRoot = (() => {
    try {
      const root = policyOf(ctx)?.resolve?.({})?.workspaceRoot
      return typeof root === 'string' && root !== '' ? root : undefined
    } catch {
      return undefined
    }
  })()
  // `checkProtectedPath` is the single gate: the root, `$HOME`, any path that covers the
  // workspace, and non-directories are refused there, with the reason the user needs to read
  // (a typo MUST NOT look like a working protection).
  const checked = checkProtectedPath(typeof input === 'string' ? input : '', { workspaceRoot })
  if (!checked.ok) return { ok: false, message: checked.rejection.reason }
  const current = readProtectedPaths()
  const covering = protectedRootOf(current, checked.path)
  if (covering !== undefined) {
    return {
      ok: false,
      message: `${displayPath(checked.path)} is already off limits (covered by ${displayPath(covering)})`,
    }
  }
  if (!writeProtectedPaths([...current, checked.path])) {
    return { ok: false, message: 'not saved: the qialike config file is not writable' }
  }
  pushProtectedRoots(ctx)
  return { ok: true, added: checked.path, display: displayPath(checked.path) }
}

/**
 * Remove the entry a request names.
 *
 * EXACT FIRST, because `remove` must act on the entry the user named whenever there is one.
 * A CHILD path removes the entry that covers it only when that path really exists: removing
 * `~/test/typo` must not unprotect `~/test` on lexical containment alone. Same rule as the
 * CLI's `removeProtected`.
 *
 * @param ctx - the plugin context.
 * @param input - the path the user named.
 * @returns `{ok:true, removed}` or `{ok:false, message}`.
 */
export function removeProtected(ctx, input) {
  const target = canonicalize(expandHome(typeof input === 'string' ? input : ''))
  const current = readProtectedPaths()
  const exact = current.findIndex((entry) => covers(entry, target) && covers(target, entry))
  let index = exact
  if (index < 0) {
    if (!isDirectory(target)) return { ok: false, message: `${displayPath(target)} is not protected` }
    index = current.findIndex((entry) => covers(entry, target))
  }
  if (index < 0) return { ok: false, message: `${displayPath(target)} is not protected` }
  const entry = current[index]
  if (!writeProtectedPaths(current.filter((_, position) => position !== index))) {
    return { ok: false, message: 'not saved: the qialike config file is not writable' }
  }
  pushProtectedRoots(ctx)
  return { ok: true, removed: entry, display: displayPath(entry) }
}

/** Whether `path` is an existing directory (the list only ever stores those). */
function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** JSON response helper. */
function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/** Read a JSON body, or a message naming what was wrong with it. */
async function readBody(request) {
  try {
    const body = await request.json()
    return typeof body === 'object' && body !== null ? body : 'the request body is not an object'
  } catch {
    return 'the request body is not JSON'
  }
}

/**
 * Register the settings route.
 *
 * Registered through `ctx.inject(['connection'])` at the call site rather than a hard `inject`
 * entry: a profile without a browser surface has no route to serve, and the row should stay
 * mountable there rather than being held pending forever.
 *
 * @param ctx - a context carrying the `connection` service.
 */
export function registerSecurityApi(ctx) {
  const connection = ctx.get('connection')
  if (connection?.fetch?.register === undefined) return
  ctx.effect(() => connection.fetch.register({
    path: SECURITY_API_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        if (request.method === 'GET') {
          const dir = new URL(request.url).searchParams.get('dir')
          if (dir === null || dir === '') return json(snapshot(ctx, undefined))
          // The browser only ever sends an absolute path; anything else is a hand-written request,
          // and resolving it against the Host's cwd would list a directory nobody asked about.
          if (!isAbsolute(dir)) return json({ ok: false, message: 'dir must be an absolute path' }, 400)
          return json(snapshot(ctx, dir))
        }
        const body = await readBody(request)
        if (typeof body === 'string') return json({ ok: false, message: body }, 400)
        const op = body.op
        if (op === 'add') {
          const result = addProtected(ctx, body.path)
          return json(result.ok ? { ...result, ...snapshot(ctx, undefined) } : result)
        }
        if (op === 'remove') {
          const result = removeProtected(ctx, body.path)
          return json(result.ok ? { ...result, ...snapshot(ctx, undefined) } : result)
        }
        return json({ ok: false, message: `unknown op "${String(op)}"` })
      } catch (error) {
        return json({ ok: false, message: error instanceof Error ? error.message : String(error) }, 500)
      }
    },
  }), 'qialike-security: settings API')
}
