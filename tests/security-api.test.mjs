/**
 * The protected-directory guard and the Security settings API, on this build's own modules.
 *
 * WHY THIS SUITE IS SEPARATE FROM `policy-surface`. That one boots the profile and proves the
 * listener and the route are MOUNTED; this one drives the compiled guard and the API's pure
 * functions directly, where the interesting cases are cheap to state — the Windows drive-root
 * rule, the separator boundary, the three refusals, and the exact/child asymmetry of a removal.
 * A boot can only demonstrate the cases a fake session can reach; a unit can state all of them.
 *
 * WHY THE MODULES COME FROM THE RUNTIME TREE. `security-paths.js` is compiled from the CLI's
 * sources and imports `config-shim.js`, which resolves `@deepseek-ai/dsh-home-paths` — a package
 * this repository's own `node_modules` does not carry. Loading the assembled copy is also the
 * artifact a user runs, which is the thing worth testing.
 *
 * EVERYTHING HERE RUNS AGAINST A THROWAWAY `$DSH_HOME`. The guard caches the list keyed by the
 * config file's stat, so a real home would both pollute and be polluted by this suite.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { DIST_DIR } from '../apps/desktop-bin/lib/paths.mjs'

const POLICY_LIB = join(DIST_DIR, 'runtime', 'dsh', 'node_modules', '@qialike', 'qialike-desktop-policy', 'lib')
const assembled = existsSync(join(POLICY_LIB, 'security-paths.js')) && existsSync(join(POLICY_LIB, 'security-api.js'))

const load = async (file) => (assembled ? import(pathToFileURL(join(POLICY_LIB, file)).href) : undefined)
const api = await load('security-api.js')
const guard = await load('security-paths.js')

/** The throwaway home, and the two trees the cases need. */
const home = mkdtempSync(join(tmpdir(), 'qialike-security-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home
const workspace = join(home, 'workspace')
const outside = join(home, 'outside')
mkdirSync(join(workspace, 'src'), { recursive: true })
mkdirSync(outside, { recursive: true })
writeFileSync(join(workspace, 'src', 'index.ts'), 'export {}\n')
writeFileSync(join(home, 'qialike.json'), '{}\n')

/** What the route pushes to, recorded so the "file and policy together" claim is checkable. */
const pushed = []
const policy = {
  resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }),
  setProtectedRoots: (paths) => { pushed.push([...paths]) },
}
const ctx = { get: (name) => (name === 'sandboxPolicy' ? policy : undefined) }

/** The persisted list, read straight from the file the CLI shares. */
const storedPaths = () => (JSON.parse(readFileSync(join(home, 'qialike.json'), 'utf8')).security?.protected_paths ?? [])

beforeEach(() => {
  writeFileSync(join(home, 'qialike.json'), '{}\n')
  pushed.length = 0
})

afterAll(() => {
  // Restored rather than left pointing at a deleted tree: a vitest worker process may be reused
  // for another suite, and a leaked `DSH_HOME` would make that suite read the wrong home.
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(home, { recursive: true, force: true })
})

describe.skipIf(!assembled)('the directory browser', () => {
  it('lists subdirectories only, with a parent row and dot-entries flagged', () => {
    // Files are rows that can be highlighted and then do nothing: the guarded tools judge paths,
    // not contents.
    const listing = api.browseDirectory(workspace, { platform: 'posix' })
    expect(listing.error).toBeUndefined()
    expect(listing.parent).toBe(join(home))
    expect(listing.entries.map((entry) => entry.name)).toEqual(['src'])
    expect(listing.entries[0].path).toBe(join(workspace, 'src'))
    expect(listing.entries[0].hidden).toBe(false)
  })

  it('reports a directory it cannot read instead of throwing out of a render', () => {
    const listing = api.browseDirectory(join(home, 'gone'), { platform: 'posix' })
    expect(listing.error).toBeDefined()
    expect(listing.entries).toEqual([])
  })

  it('has no parent at a POSIX root', () => {
    expect(api.isRootPath('/', 'posix')).toBe(true)
    expect(api.isRootPath('/work', 'posix')).toBe(false)
    expect(api.browseDirectory('/', { platform: 'posix' }).parent).toBeUndefined()
  })

  it('reaches every Windows drive from a drive root (CLI 0.16.4)', () => {
    // THE DEFECT THIS PINS. Windows has one root per drive and no common ancestor, so a browser
    // that only walked `dirname()` stopped at `C:\` and every other volume was unreachable. At a
    // root the parent slot carries the other drives instead; the current one is omitted because
    // listing it would reload the same directory under a different spelling.
    expect(api.isRootPath('C:\\', 'win32')).toBe(true)
    expect(api.isRootPath('E:\\work', 'win32')).toBe(false)
    const listing = api.browseDirectory('C:\\', {
      platform: 'win32',
      drives: () => ['C:\\', 'D:\\', 'E:\\'],
    })
    expect(listing.parent).toBeUndefined()
    expect(listing.drives).toEqual(['D:\\', 'E:\\'])
  })

  it('keeps an ordinary Windows directory below a root unchanged', () => {
    const listing = api.browseDirectory('C:\\work', {
      platform: 'win32',
      drives: () => ['C:\\', 'E:\\'],
    })
    expect(listing.parent).toBe('C:\\')
    expect(listing.drives).toEqual([])
  })
})

describe.skipIf(!assembled)('adding a protected directory', () => {
  it('stores the canonical path, writes the file and pushes the live policy', () => {
    const result = api.addProtected(ctx, outside)
    expect(result.ok).toBe(true)
    expect(storedPaths()).toEqual([outside])
    expect(api.snapshot(ctx).paths.map((entry) => entry.path)).toEqual([outside])
    // The kernel half follows the edit in the same call. A route that only wrote the file would
    // leave the mask one boot behind.
    expect(pushed.at(-1)).toEqual([outside])
  })

  it('refuses the root, the home directory, and anything that would cover the workspace', () => {
    // The three cases a protection would present as "the agent is broken" rather than as a
    // boundary. Every sentence comes from the CLI's `checkProtectedPath`.
    expect(api.addProtected(ctx, '/').ok).toBe(false)
    expect(api.addProtected(ctx, homedir()).message).toMatch(/home directory/u)
    // `home` here is a temp tree that CONTAINS the workspace: protecting it would take the
    // project away from the model.
    const covering = api.addProtected(ctx, home)
    expect(covering.ok).toBe(false)
    expect(covering.message).toMatch(/covers the workspace/u)
  })

  it('refuses a typo, which is the case a silent protection would hide', () => {
    const result = api.addProtected(ctx, join(home, 'no-such-directory'))
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/does not exist/u)
    expect(api.addProtected(ctx, 'relative/path').ok).toBe(false)
  })

  it('says when the directory is already off limits', () => {
    expect(api.addProtected(ctx, outside).ok).toBe(true)
    mkdirSync(join(outside, 'nested'), { recursive: true })
    const again = api.addProtected(ctx, join(outside, 'nested'))
    // The second is covered by the first and adds nothing; claiming success would make the list
    // look like it holds two statements when it holds one.
    expect(again.ok).toBe(false)
    expect(again.message).toMatch(/already off limits/u)
    expect(storedPaths()).toEqual([outside])
  })
})

describe.skipIf(!assembled)('removing one', () => {
  it('acts on the entry the user named', () => {
    api.addProtected(ctx, outside)
    const result = api.removeProtected(ctx, outside)
    expect(result.ok).toBe(true)
    expect(storedPaths()).toEqual([])
    expect(pushed.at(-1)).toEqual([])
  })

  it('accepts a CHILD path only when it really exists, so a typo cannot unprotect its parent', () => {
    api.addProtected(ctx, outside)
    // `outside/real` exists: this is the user pointing at a directory they can see.
    mkdirSync(join(outside, 'real'), { recursive: true })
    expect(api.removeProtected(ctx, join(outside, 'real')).ok).toBe(true)
    expect(storedPaths()).toEqual([])

    api.addProtected(ctx, outside)
    const typo = api.removeProtected(ctx, join(outside, 'reaal'))
    expect(typo.ok).toBe(false)
    expect(typo.message).toMatch(/not protected/u)
    expect(storedPaths()).toEqual([outside])
  })

  it('says so when the path names nothing on the list', () => {
    const result = api.removeProtected(ctx, join(home, 'workspace', 'src'))
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/not protected/u)
  })
})

describe.skipIf(!assembled)('the compiled guard itself', () => {
  const context = () => guard.realGuardContext([outside], home)

  it('denies a path inside a root and allows a separator-boundary neighbour', () => {
    const inside = guard.protectedPathDecision(
      { name: 'read', arguments: { file_path: join(outside, 'key.txt') } },
      context(),
    )
    expect(inside.kind).toBe('deny')
    expect(inside.reason).toMatch(/off limits/u)
    // `outside-notes` shares the string prefix and is NOT inside `outside`.
    const neighbour = guard.protectedPathDecision(
      { name: 'read', arguments: { file_path: `${outside}-notes/x` } },
      context(),
    )
    expect(neighbour).toBeUndefined()
  })

  it('refuses a recursive tool whose base is a parent of the root', () => {
    // `glob`'s pattern is a glob, not a path: its literal base is what ripgrep would walk.
    const decision = guard.protectedPathDecision(
      { name: 'glob', arguments: { pattern: `${home}/**/*.txt` } },
      context(),
    )
    expect(decision.kind).toBe('deny')
    expect(decision.reason).toMatch(/contains/u)
  })

  it('refuses shell spellings of the root, on the host and across platforms', () => {
    // The home spellings are derived from the ROOT's separator, not the host's — the defect
    // 0.16.4 fixed, which made every Windows root unreachable on a Linux host.
    expect(guard.protectedShellDecision({ name: 'bash', arguments: { command: 'cat ~/test/key.txt' } }, [join(homedir(), 'test')], home)).toBeDefined()
    expect(guard.protectedShellDecision({ name: 'bash', arguments: { command: 'Get-ChildItem E:\\test' } }, ['E:\\test'], 'C:\\work', 'C:\\Users\\me')).toBeDefined()
    // The boundary holds here too: `E:\test-notes` is a different directory.
    expect(guard.protectedShellDecision({ name: 'bash', arguments: { command: 'Get-ChildItem E:\\test-notes' } }, ['E:\\test'], 'C:\\work', 'C:\\Users\\me')).toBeUndefined()
  })

  it('takes no sandbox mode, which is what makes the denial final', () => {
    // The CLI states this as an arity fact: mode is a file-effect knob for writes, and the user's
    // ownership statement must not be something Tab can revoke.
    expect(guard.protectedPathDecision.length).toBe(2)
    expect(guard.protectedShellDecision.length).toBe(3)
  })
})
