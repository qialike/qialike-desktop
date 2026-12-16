/**
 * The policy and filesystem-tool surface the composed profile actually mounts.
 *
 * WHAT THIS ANSWERS THAT READING THE PATCH CANNOT. The bundle patch says which
 * rows the profile *asks* for; this says what those rows *registered*. The gap
 * between the two is where M5's defects lived: `delete`/`move` were never asked
 * for, and the read policy was never registered, and neither showed up as a build
 * failure — the profile booted cleanly with both absent.
 *
 * TWO PLANES ARE INVOLVED, and the probe has to respect the difference. The web
 * surface moves the agent plane behind per-session presets, so `read`/`write`/
 * `bash` and their siblings are registered into a *preset's* layer and are
 * invisible to a global `tools.get`. The read guard is registered into the
 * **global** layer, which every agent's scope chain merges — so it is visible from
 * here, and its decisions are what this probe asks for.
 *
 * The decisions are read through the real `tools/pre-execute` waterfall rather
 * than by calling the policy functions, because the question is whether the
 * *listener is mounted*, not whether the functions work. `reachedNext` is the
 * load-bearing field: a case that falls through to `next()` had no listener to
 * decide it.
 *
 * Usage: `node policy-probe.mjs <runtimeDir>`
 *
 * @module qialike-desktop/policy-probe
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { pathToFileURL } from 'node:url'

const runtimeDir = process.argv[2]
if (runtimeDir === undefined) {
  console.error('usage: policy-probe.mjs <runtimeDir>')
  process.exit(2)
}

// A throwaway home: the developer's own profile must not decide the answer, and
// the credential path the guard names has to be this home's own document.
const home = mkdtempSync(join(tmpdir(), 'qialike-policy-'))
process.env.DSH_HOME = home

/**
 * A protected directory, its innocent prefix-neighbour, and the seeded list.
 *
 * THE NEIGHBOUR IS THE BOUNDARY TEST. `test-notes` shares a string prefix with `test`
 * but is not inside it, and a guard that compared strings instead of separators would
 * deny it — the false positive that gets a fence disabled rather than fixed.
 */
const protectedDir = join(home, 'protected-tree')
const neighbourDir = join(home, 'protected-tree-notes')
mkdirSync(protectedDir, { recursive: true })
mkdirSync(neighbourDir, { recursive: true })
writeFileSync(join(home, 'qialike.json'), `${JSON.stringify({
  security: { protected_paths: [protectedDir] },
}, null, 2)}\n`)

/** The API's second directory, added through the route rather than the file. */
const addedDir = join(home, 'added-tree')
mkdirSync(addedDir, { recursive: true })

const appBoot = await import(
  pathToFileURL(join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')).href
)
const profileBoot = await import(
  pathToFileURL(join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')).href
)

const profileDir = join(home, 'profiles', 'qialike-desktop')
appBoot.initProfile(profileDir, [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@qialike/qialike-desktop-app',
])
const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
const profile = appBoot.loadProfileDirectory('dsh', profileDir, installAnchor)

const running = await profileBoot.runProfile({
  environment: appBoot.loadLayeredEnv('dsh'),
  profile: 'qialike-desktop',
  resolvedProfile: { profile, installAnchor },
  patchFiles: [],
  args: ['--no-open', '--port', '0'],
})

const ctx = running.ctx
const tools = ctx.get('tools')
// The kernel half is a POLICY FIELD, not a tool decision: the bwrap / Seatbelt builders
// read it off the resolved policy. Captured before any edit, so "the seeded list reached
// the model layer without the settings page being opened" is what it asserts.
const policy = ctx.get('sandboxPolicy')
const policyRootsAtBoot = policy?.resolve?.({}).protectedRoots ?? null
const policyHasSetter = typeof policy?.setProtectedRoots === 'function'

/**
 * The read cases, with the argument key each tool actually declares.
 *
 * The keys are not interchangeable and the difference is the guard's own design:
 * `read` takes `file_path`, `glob`'s `pattern` IS a path glob, and `grep`'s
 * `pattern` is a REGEX — only its `path` names a file, so a grep for the literal
 * text `.env` must stay allowed. A probe that passed `pattern` to `grep` would
 * assert the opposite of the shipped rule.
 */
const CASES = [
  { id: 'read-credentials', tool: 'read', args: { file_path: join(home, '.credentials.yaml') } },
  { id: 'read-env', tool: 'read', args: { file_path: join(home, 'project', '.env') } },
  { id: 'read-env-local', tool: 'read', args: { file_path: join(home, 'project', '.env.local') } },
  { id: 'read-env-example', tool: 'read', args: { file_path: join(home, 'project', '.env.example') } },
  { id: 'read-git-internals', tool: 'read', args: { file_path: join(home, 'project', '.git', 'config') } },
  { id: 'read-ordinary', tool: 'read', args: { file_path: join(home, 'project', 'src', 'index.ts') } },
  { id: 'read-image-env', tool: 'read_image', args: { file_path: join(home, 'project', '.env') } },
  { id: 'glob-env', tool: 'glob', args: { pattern: '**/.env*', path: home } },
  // Rooted at a SIBLING of the protected tree, not at `home`: a recursive search over `home`
  // would now be refused for descending into the protected directory, which is the guard working
  // rather than a regression. The ancestor case above is the one that asserts that refusal.
  { id: 'glob-ordinary', tool: 'glob', args: { pattern: '**/*.ts', path: join(home, 'project') } },
  { id: 'grep-env-path', tool: 'grep', args: { pattern: 'KEY', path: join(home, 'project', '.env') } },
  // The deliberate gap: grep's `pattern` is a search string, not a path, so a
  // search FOR the text ".env" is ordinary and must not be denied.
  { id: 'grep-env-as-pattern', tool: 'grep', args: { pattern: '.env', path: join(home, 'project') } },

  // The protected-directory fence (CLI 0.16.4), through the same waterfall: if the
  // listener is not mounted these cases reach `next()` and report `allow`.
  { id: 'read-protected', tool: 'read', args: { file_path: join(protectedDir, 'key.txt') } },
  { id: 'write-protected', tool: 'write', args: { file_path: join(protectedDir, 'new.txt') } },
  { id: 'read-protected-neighbour', tool: 'read', args: { file_path: join(neighbourDir, 'notes.txt') } },
  // A recursive tool rooted ABOVE the protected directory is refused for what it would
  // walk, not for what it names — the case ripgrep would otherwise leak.
  { id: 'grep-protected-parent', tool: 'grep', args: { pattern: 'KEY', path: home } },
  { id: 'grep-protected-inside', tool: 'grep', args: { pattern: 'KEY', path: protectedDir } },
  // The shell TEXT fence: the layer that covers `danger-full-access` and Windows, where
  // no kernel mask exists.
  { id: 'shell-protected', tool: 'bash', args: { command: `cat ${JSON.stringify(join(protectedDir, 'key.txt'))}` } },
  { id: 'shell-ordinary', tool: 'bash', args: { command: 'ls -la' } },
]

/** One case's decision, taken through the mounted waterfall. */
async function decide(tool, args) {
  const exec = { name: tool, arguments: args, callId: 'probe', signal: new AbortController().signal }
  let reachedNext = false
  try {
    const decision = await ctx.waterfall('tools/pre-execute', exec, async () => {
      reachedNext = true
      return { kind: 'allow' }
    })
    return { kind: decision?.kind ?? null, reason: decision?.reason ?? null, reachedNext }
  } catch (error) {
    return { kind: 'threw', reason: error instanceof Error ? error.message : String(error), reachedNext }
  }
}

const decisions = {}
for (const testCase of CASES) {
  decisions[testCase.id] = await decide(testCase.tool, testCase.args)
}

// Presence is asked per name rather than enumerated: the registry has no public
// enumerator (`view` is private), and `get` is the documented accessor. Names from
// both planes are included so the report shows which plane each one landed in.
const NAMES = ['delete', 'move', 'read', 'write', 'edit', 'bash', 'glob', 'grep']
// ── the settings route, end to end ─────────────────────────────────────────
//
// The route is the only way a user can reach the list on this surface, so it is exercised
// rather than imported: what matters is that a POST changes the FILE and the LIVE policy
// together, and that the same refusals the CLI's `/security` gives come back through it.
const origin = `http://127.0.0.1:${ctx.get('webServer').port}`
const __entryUrls = []
ctx.emit(ctx.get('webServer'), 'webserver/entry-url', `${origin}/`, __entryUrls)
const __authed = __entryUrls.find((entry) => typeof entry?.url === 'string')?.url
if (__authed === undefined) throw new Error('no plugin minted an entry URL')
const handshake = await fetch(__authed, { redirect: 'manual' })
const rawCookie = handshake.headers.get('set-cookie')
const cookie = rawCookie.slice(0, rawCookie.indexOf(';'))

const getSecurity = async (dir) => {
  const suffix = dir === undefined ? '' : `?dir=${encodeURIComponent(dir)}`
  const response = await fetch(`${origin}/api/qialike/security${suffix}`, { headers: { cookie } })
  return { status: response.status, body: await response.json() }
}
const postSecurity = async (payload) => {
  const response = await fetch(`${origin}/api/qialike/security`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return { status: response.status, body: await response.json() }
}
const securityBefore = await getSecurity()
const securityBrowse = await getSecurity(protectedDir)
const securityRefuseHome = await postSecurity({ op: 'add', path: homedir() })
const securityRefuseRoot = await postSecurity({ op: 'add', path: parse(home).root })
const securityRefuseMissing = await postSecurity({ op: 'add', path: join(home, 'no-such-directory') })
const securityAdd = await postSecurity({ op: 'add', path: addedDir })
const securityAfterAdd = await getSecurity()
const securityRootsAfterAdd = policy?.resolve?.({}).protectedRoots ?? null
const securityFileAfterAdd = JSON.parse(readFileSync(join(home, 'qialike.json'), 'utf8')).security
const securityRemove = await postSecurity({ op: 'remove', path: addedDir })
const securityAfterRemove = await getSecurity()
const securityRootsAfterRemove = policy?.resolve?.({}).protectedRoots ?? null

const registered = {}
for (const name of NAMES) {
  try {
    registered[name] = tools?.get(name) === undefined ? 'absent' : 'present'
  } catch (error) {
    registered[name] = `threw: ${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * §7.5's second claim: the base's sandbox and policy rows are *retained*.
 *
 * Read from the Loader rather than from any patch file, because the claim is about
 * what the composed profile ended up with — and the failure it guards against is a
 * later patch disabling one of these silently. The composed profile boots and
 * serves perfectly well with the sandbox gone, which is exactly why this needs an
 * assertion rather than a reading of the YAML.
 */
const RETAINED = [
  'sandbox', 'sandbox-policy', 'fs-sandbox', 'bash-sandbox', 'pwsh-sandbox',
  'approval', 'permission', 'fs-observation-policy',
]
const rows = {}
for (const entry of ctx.loader.entries()) {
  const id = entry.options?.id
  if (id === undefined || !RETAINED.includes(id)) continue
  let disabled = false
  try {
    disabled = entry.disabled === true
  } catch { /* a throwing disabled expression counts as unusable, not as retained */ disabled = 'threw' }
  // The resolved config, which is what the profile actually runs with after every
  // patch has been applied. `approval`'s `policy` is the documented product promise
  // ("默认 ask") and is only visible here.
  const config = entry.options?.config
  rows[id] = {
    present: true,
    disabled,
    name: entry.options?.name ?? null,
    config: config === undefined || config === null
      ? null
      : Object.fromEntries(Object.entries(config).map(([key, value]) => [key, typeof value === 'object' ? '<object>' : value])),
  }
}
for (const id of RETAINED) rows[id] ??= { present: false }

process.stdout.write(`__REPORT__${JSON.stringify({
  registered,
  decisions,
  rows,
  security: {
    before: securityBefore,
    browse: securityBrowse,
    refuseHome: securityRefuseHome,
    refuseRoot: securityRefuseRoot,
    refuseMissing: securityRefuseMissing,
    add: securityAdd,
    afterAdd: securityAfterAdd,
    fileAfterAdd: securityFileAfterAdd,
    remove: securityRemove,
    afterRemove: securityAfterRemove,
    policy: {
      hasSetter: policyHasSetter,
      rootsAtBoot: policyRootsAtBoot,
      rootsAfterAdd: securityRootsAfterAdd,
      rootsAfterRemove: securityRootsAfterRemove,
      seeded: protectedDir,
      added: addedDir,
    },
  },
  sandbox: {
    defaultMode: ctx.get('sandboxPolicy')?.defaultMode ?? null,
    // The capability fact the shell fences are derived from: `undefined` means the
    // mounted executor applies no kernel confinement.
    shellSandboxMode: ctx.get('shell')?.sandboxMode ?? null,
    approvalPolicy: ctx.get('approval')?.policy ?? null,
  },
})}\n`)

await running.shutdown.shutdown(0)
rmSync(home, { recursive: true, force: true })
process.exit(0)
