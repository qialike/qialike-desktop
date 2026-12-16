/**
 * The protected-directory kernel patch, as this application applies it.
 *
 * The patch lives in the qialike CLI checkout (`apps/tui-bin/harness-patches/protected-roots.mjs`) and
 * is imported by path, the way `delete-constraint`, `policy-and-hygiene` and `no-self-kill` already
 * are: it is location-independent, so a copy here would duplicate a security-relevant edit set.
 *
 * WHAT IS THIS REPOSITORY'S TO PROVE, different from the CLI's own suite:
 *
 *   · the module still exports the interface `apply-patches` calls, and the farm this build
 *     assembles is the directory the patch is given (`.farm/packages/…`, not `apps/tui-bin/x`) —
 *     the anchors are the same because both carriers flatten package names identically;
 *   · the anchors still match the harness RELEASE this build pins. The fixture is the upstream
 *     checkout's own unpatched `lib/`, copied to a temp tree — not text remembered from a previous
 *     version, which is how an anchor test starts passing against a shape that no longer exists;
 *   · the two orderings the module documents are asserted as text, because both fail silently:
 *     a bwrap mask before the workspace bind is covered by it and leaks, and a Seatbelt deny before
 *     the allow rules is overridden by them;
 *   · the patch refuses to write inside the harness checkout, which is the rule that was broken
 *     once (harness `.gitignore`s `lib/`, so `git status` could not have caught it).
 */

import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { harnessRoot, qialikeRoot } from '../apps/desktop-bin/lib/paths.mjs'

/** Where the CLI keeps the shared patch module. */
const CLI_PATCH = join('apps', 'tui-bin', 'harness-patches', 'protected-roots.mjs')

const load = async () => {
  const path = join(qialikeRoot(), CLI_PATCH)
  if (!existsSync(path)) return undefined
  return import(pathToFileURL(path).href)
}
const mod = await load()

/** The upstream files the patch edits, unpatched. */
const UPSTREAM = {
  policy: join('packages', 'sandbox', 'sandbox-policy', 'lib', 'index.js'),
  sandboxLocal: join('packages', 'sandbox', 'sandbox-local', 'lib', 'index.js'),
  bwrap: join('packages', 'util', 'bwrap', 'lib', 'index.js'),
}

/** The farm's flattened names, which is what `patchProtectedRoots({root})` resolves. */
const FARM = {
  policy: '-deepseek-ai-dsh-sandbox-policy/lib/index.js',
  sandboxLocal: '-deepseek-ai-dsh-sandbox-local/lib/index.js',
  bwrap: '-deepseek-ai-dsh-util-bwrap/lib/index.js',
}

let root

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qialike-protected-roots-'))
  for (const [key, relative] of Object.entries(FARM)) {
    const source = join(harnessRoot(), UPSTREAM[key])
    if (!existsSync(source)) return
    mkdirSync(join(root, dirname(relative)), { recursive: true })
    cpSync(source, join(root, relative))
  }
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** SHA-256 of a file, for proving the upstream checkout was not written to. */
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

describe.skipIf(mod === undefined)('the shared module', () => {
  it('still exports what apply-patches calls', () => {
    expect(typeof mod.patchProtectedRoots).toBe('function')
    expect(mod.PROTECTED_POLICY_MARKER).toBeTypeOf('string')
    expect(mod.PROTECTED_SANDBOX_MARKER).toBeTypeOf('string')
  })
})

describe.skipIf(mod === undefined || !existsSync(join(harnessRoot(), UPSTREAM.policy)))(
  'the edit against this build\'s farm shape',
  () => {
    it('patches the policy service: field, setter, snapshot and the model-facing sentence', () => {
      const changed = mod.patchProtectedRoots({ root })
      expect(changed).toHaveLength(3)
      const policy = readFileSync(join(root, FARM.policy), 'utf8')
      expect(policy).toContain(mod.PROTECTED_POLICY_MARKER)
      // The runtime setter the security route and the row call.
      expect(policy).toContain('setProtectedRoots(paths)')
      // The sentence: without it the model learns the list only by being denied, which reads as a
      // broken filesystem and costs a round trip per session.
      expect(policy).toContain('off limits (a user ownership policy, not a sandbox mode)')
      // The wrapper, not a rewrite of the three mode sentences: those have changed spelling across
      // releases, and the wrapper is what kept this patch from needing an edit each time.
      expect(policy).toContain('return `${renderModeContext(policy)}${protectedRootsClause(policy)}`;')
    })

    it('masks the directory AFTER the workspace bind, which is the ordering that does not leak', () => {
      mod.patchProtectedRoots({ root })
      const bwrap = readFileSync(join(root, FARM.bwrap), 'utf8')
      const bind = bwrap.indexOf('for (const root of workspaceWritableRoots(policy)) args.push("--bind", root, root);')
      const mask = bwrap.indexOf('--tmpfs", root, "--remount-ro", root')
      expect(bind).toBeGreaterThan(-1)
      expect(mask).toBeGreaterThan(-1)
      // A bind of a parent path covers an earlier child mount, so a protected directory inside the
      // workspace would be re-exposed. Verified with real bwrap in the CLI; pinned as order here.
      expect(mask).toBeGreaterThan(bind)
      // And only existing directories are masked: a missing mask path fails the whole bwrap
      // invocation, so a directory the user deleted must simply stop being masked.
      expect(bwrap).toContain('return statSync(root).isDirectory();')
      // Harness 0.3.0 moved bwrap out of sandbox-local; the patch follows it there while
      // Seatbelt and Landlock stay in sandbox-local.
      expect(bwrap).toContain('import { statSync } from "node:fs"')
    })

    it('appends the Seatbelt deny AFTER the allow rules, which is SBPL last-match-wins', () => {
      mod.patchProtectedRoots({ root })
      const sandbox = readFileSync(join(root, FARM.sandboxLocal), 'utf8')
      const allow = sandbox.indexOf('forms.push(`(allow file-write*')
      const deny = sandbox.indexOf('forms.push(`(deny file-read* file-write*')
      expect(allow).toBeGreaterThan(-1)
      expect(deny).toBeGreaterThan(-1)
      expect(deny).toBeGreaterThan(allow)
    })

    it('leaves Landlock alone and says why', () => {
      mod.patchProtectedRoots({ root })
      const sandbox = readFileSync(join(root, FARM.sandboxLocal), 'utf8')
      // Landlock is an allow-list; a subtraction cannot be expressed. Silence here would read as an
      // oversight to the next person, so the patch records the gap.
      expect(sandbox).toMatch(/Landlock is an allow-list/u)
      expect(sandbox).toContain(`${mod.PROTECTED_SANDBOX_MARKER}: landlock`)
    })

    it('is idempotent, marker by marker', () => {
      mod.patchProtectedRoots({ root })
      const first = {
        policy: readFileSync(join(root, FARM.policy), 'utf8'),
        sandbox: readFileSync(join(root, FARM.sandboxLocal), 'utf8'),
        bwrap: readFileSync(join(root, FARM.bwrap), 'utf8'),
      }
      expect(mod.patchProtectedRoots({ root })).toEqual([])
      expect(readFileSync(join(root, FARM.policy), 'utf8')).toBe(first.policy)
      expect(readFileSync(join(root, FARM.sandboxLocal), 'utf8')).toBe(first.sandbox)
      expect(readFileSync(join(root, FARM.bwrap), 'utf8')).toBe(first.bwrap)
    })

    it('refuses to write inside the harness checkout, and leaves it untouched', () => {
      // The rule this patch broke once: a test pointed it at a fixture with an injected writer it
      // ignored, and it rewrote the upstream build output. Harness `lib/` is gitignored, so a clean
      // `git status` proved nothing. The guard is the fix; this asserts it still fires.
      const target = join(harnessRoot(), UPSTREAM.policy)
      const before = digest(target)
      expect(() => mod.patchProtectedRoots({
        root,
        dirs: {
          policy: target,
          sandboxLocal: join(root, FARM.sandboxLocal),
          bwrap: join(root, FARM.bwrap),
        },
      })).toThrow(/upstream deepseek-harness checkout/u)
      expect(digest(target)).toBe(before)
    })
  },
)
