/**
 * The qialike policy row: the CLI's tool fences, mounted on the host plane.
 *
 * WHAT IT GUARDS, AND WHY IT HAS TO EXIST HERE. The harness's `SandboxMode`
 * promises FILE EFFECTS only, and every backend grants the whole host root
 * read-only — so nothing below the tool layer stops a model, or an injected page
 * driving one, from reading the user's secrets or a directory the user put off limits.
 * The CLI closes that with a `tools/pre-execute` listener inside its app entry. This
 * profile does not mount that entry (it statically imports `ink` and `react`), so
 * without this row the product ships with **no** such guard at all while DESIGN §7.5
 * says it has one. Four rules are mounted, in the CLI's own words:
 *
 *   · **the secrets read guard** — `.env`-family files, `.git` internals and the
 *     credential document are never readable. It is a *confidentiality* rule, not
 *     a file-effect boundary: it is mode-INDEPENDENT, so `danger-full-access` does
 *     not lift it and neither does any escalation.
 *   · **the protected-directory fence** (CLI 0.16.4) — a path inside a directory the
 *     user named in Settings → Security is refused for every file tool, by SEPARATOR
 *     rather than string prefix, and recursive tools also refuse a PARENT of one
 *     because ripgrep would descend into it. Mode-independent for the same reason as
 *     the secrets guard: protecting a directory is a statement about ownership, and
 *     the Tab key must not be able to revoke it.
 *   · **the protected-directory shell fence** (CLI 0.16.4) — a command whose TEXT names
 *     one of those directories is refused in every mode, including
 *     `danger-full-access` and on Windows, where no kernel mask exists. It is a
 *     heuristic and its own denial says so; a path assembled at runtime defeats it.
 *   · **the shell fences** — `read-only` denies mutating shell commands with an
 *     actionable reason instead of an opaque OS failure, and a host whose shell
 *     executor applies no kernel confinement asks for approval on every shell call
 *     rather than letting it run with the user's full authority.
 *
 * THE KERNEL LAYER IS PART OF THIS ROW, NOT AN OPTION. A tool-layer check cannot stop
 * a process the model spawns, so the same list is pushed onto the sandbox policy
 * (`setProtectedRoots`, which the build-time `protected-roots` patch adds) at boot and
 * after every edit. The bwrap / Seatbelt builders then mask the directories for confined
 * shell calls. The gaps — `danger-full-access`, Windows reads, Landlock-only hosts,
 * MCP/plugin/PTC tools — are stated in the README and on the settings page rather than
 * papered over.
 *
 * WHY THE HOST PLANE IS THE CORRECT PLANE. The web surface moves the *agent* plane
 * behind per-session presets, so `read`/`write`/`bash` register into a preset's
 * layer. A registry of this shape is host+per-scope layered: a row outside any
 * preset registers into the **global** layer, and each agent reads the merged
 * catalog its scope chain selects. Registering here is therefore both what makes
 * the guard reach every session and what keeps it from colliding with a preset's
 * own rows — it adds a *listener*, not a tool name. The settings API and the browser
 * half ride on the same row: one package owns the list, the fence that enforces it and
 * the surface that edits it, so the three cannot disagree about where it is stored.
 *
 * WHAT IS NOT REIMPLEMENTED. The decisions, the list's persistence and every refusal
 * are the CLI's own functions, compiled from its sources by
 * `apps/desktop-bin/lib/cli-policy.mjs`. There is no second implementation to drift: if
 * the CLI changes a rule, this row changes with it. What IS this repository's is the
 * wiring — which service the mode comes from, which plane the listener mounts on, and
 * the directory browser behind the settings page (the CLI's lives inside an Ink module
 * this profile must not import).
 *
 * @module @qialike/qialike-desktop-policy
 */

import { blockedReadDecision } from './read-policy.js'
import { isShellTool, readOnlyBashDecision, unconfinedShellAskDecision } from './bash-policy.js'
import {
  protectedPathDecision,
  protectedShellDecision,
  readProtectedPaths,
  realGuardContext,
} from './security-paths.js'
import { pushProtectedRoots, registerSecurityApi } from './security-api.js'

/** The row's id, and the name the profile patch inserts it under. */
export const name = 'qialike-policy'

/**
 * Services this row reads.
 *
 * `tools` is where the listener hangs from. `sandboxPolicy` is the harness's own
 * service for "which mode applies to this call" — it outranks a session's last
 * `sandbox/mode` event, which outranks the deployment default — and reading it
 * rather than a private copy is what keeps this fence consistent with the fs
 * sandbox that fences the same calls.
 *
 * `connection` is NOT in this list: the security settings route is registered through
 * `ctx.inject`, so a profile without a browser surface still mounts the fences instead
 * of holding the whole row until a web server exists.
 */
export const inject = ['tools', 'sandboxPolicy']

/**
 * The effective sandbox mode for one call.
 *
 * Resolved per call through the harness's service and keyed by the calling
 * session, exactly as `dsh-tool-bash` resolves its own policy: a deployment
 * default, a session override, and an approved explicit override are three
 * different answers, and only the service knows which one this call gets.
 *
 * @param ctx - the plugin context.
 * @param exec - the tool execution under decision.
 * @returns the mode in effect for that call.
 */
function effectiveMode(ctx, exec) {
  const session = exec?.agent?.session
  return ctx.sandboxPolicy.resolve(session === undefined ? {} : { session }).mode
}

/**
 * The directory one call's relative paths resolve against.
 *
 * Mirrors the CLI's `resolutionCwdFor`: harness 0.2.1 moved the session's directory into
 * the `workingDirectory` service, which the model can change mid-session, so the guard
 * MUST resolve against the same base the tool itself will use — otherwise `read notes/x`
 * would be judged in the launch directory while the tool opens it relative to a directory
 * the model just changed, and a path could slip past the protected-root check by first
 * `cd`-ing next to it. Reading the service is synchronous and does no I/O.
 *
 * @param ctx - the plugin context.
 * @param exec - the tool execution supplying the calling agent.
 * @returns the absolute directory to resolve relative paths against.
 */
function resolutionCwd(ctx, exec) {
  const session = exec?.agent?.session
  if (session === undefined) return process.cwd()
  try {
    const directory = ctx.get('workingDirectory')?.get?.(session)
    if (typeof directory === 'string' && directory !== '') return directory
  } catch {
    // A session the service cannot resolve yet: fall through to the header.
  }
  const cwd = session?.header?.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd()
}

/**
 * Register the fences, the kernel push and the settings API.
 *
 * @param ctx - the plugin context.
 */
export function apply(ctx) {
  // THE KERNEL LIST IS PUSHED AT BOOT, and re-pushed after an edit by the API. Two
  // entry points on purpose, exactly as the CLI does it: the direct call covers the
  // ordinary boot, where the policy service is already mounted, and `inject` covers a
  // profile whose rows load this one first — without it the mask would stay empty until
  // the user opened the settings page, and a fresh session's first shell call would run
  // against the unmasked profile.
  pushProtectedRoots(ctx)
  ctx.inject(['sandboxPolicy'], () => { pushProtectedRoots(ctx) })

  // The Settings → Security route. Registered on its own `inject` so the absence of a
  // browser surface costs the API and nothing else.
  ctx.inject(['connection'], (scope) => { registerSecurityApi(scope) })

  ctx.on('tools/pre-execute', async (exec, next) => {
    // THE READ GUARD IS EVALUATED FIRST, and deliberately so. It is mode-independent
    // — a confidentiality rule no sandbox mode widens — so it must not depend on the
    // sandbox services answering. Nothing below this line runs for a blocked read;
    // on a host where the mode cannot be resolved, the credential document is still
    // refused. The CLI orders these the other way because its mode comes from a
    // store it already holds; here the order is also the independence.
    const blocked = blockedReadDecision(exec)
    if (blocked !== undefined) return blocked

    // THE USER'S OWN ROOTS, ALSO MODE-INDEPENDENT, AND FOR EVERY TOOL rather than
    // shells only. `readProtectedPaths()` is cheap after the first call (a stat plus a
    // cached list), which is what lets it sit on the pre-execute path at all.
    const roots = readProtectedPaths()
    if (roots.length > 0) {
      const cwd = resolutionCwd(ctx, exec)
      const protectedPath = protectedPathDecision(exec, realGuardContext(roots, cwd))
      if (protectedPath !== undefined) return protectedPath
      // The SHELL fence: for the modes and platforms where no kernel mask exists
      // (`danger-full-access` everywhere, Windows in every mode). It is a TEXT check and
      // says so in its denial; it fails closed for the ordinary spellings.
      return shellDecision(ctx, exec, roots, cwd, next)
    }

    // The two mode-dependent shell fences, and neither applies to a non-shell tool, so
    // the resolution is confined to the calls that consume it. A failure here propagates
    // rather than falling through: an unresolved boundary on a shell call must not become
    // an unguarded one.
    return shellDecision(ctx, exec, roots, undefined, next)
  })
}

/**
 * The shell half of the waterfall: the read-only rule, the protected-directory text
 * fence, and the unconfined-host approval.
 *
 * @param ctx - the plugin context.
 * @param exec - the tool execution under decision.
 * @param roots - the protected roots (empty when none).
 * @param cwd - the resolution directory, or undefined to resolve it here.
 * @param next - the waterfall continuation.
 * @returns the decision, or whatever `next()` returns.
 */
function shellDecision(ctx, exec, roots, cwd, next) {
  if (!isShellTool(exec?.name)) return next()
  const permission = effectiveMode(ctx, exec)
  const shellConfines = ctx.get('shell')?.sandboxMode !== undefined
  return readOnlyBashDecision(exec, permission)
    ?? (roots.length === 0
      ? undefined
      : protectedShellDecision(exec, roots, cwd ?? resolutionCwd(ctx, exec)))
    ?? unconfinedShellAskDecision(exec, { permission, shellConfines })
    ?? next()
}
