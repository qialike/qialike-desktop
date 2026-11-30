/**
 * The Host child process: spawn it, read its readiness, and stop it cleanly.
 *
 * The shell runs the Host as the **Electron binary in Node mode** rather than as
 * `node`. That is what lets the application require no Node installation: the
 * runtime is already there, and the Host gets the same V8 and the same
 * Node-API ABI the packaged tree's native addons were built against.
 *
 * The protocol is deliberately small — a handful of JSON messages over the
 * child's `ipc` descriptor — and every inbound message is validated structurally
 * before it is trusted. A Host is not a hostile peer, but it is a peer that can
 * be replaced by a different build, and a message whose shape is assumed is how a
 * version skew becomes an `undefined` deep inside the shell.
 *
 * @module @qialike/desktop/host-process
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { PROFILE_BUNDLES } from './paths.ts'

/** The protocol generation the shell and the Host must agree on. */
export const HOST_PROTOCOL_VERSION = 1

/** How long a Host may take to report readiness. */
export const READY_TIMEOUT_MS = 120_000

/** How long a graceful shutdown may take before the shell escalates. */
export const SHUTDOWN_TIMEOUT_MS = 10_000

/**
 * How long the shell waits for a killed Host to actually be gone.
 *
 * SIGKILL cannot be caught, so this expires only for a process the kernel has not
 * released — uninterruptible I/O, most often a stuck network or FUSE mount. It exists
 * so that the quit waiting on {@link stopHost} always completes; see the wait it bounds.
 */
export const EXIT_TIMEOUT_MS = 5_000

/** Readiness: the Host bound its port and can serve. */
export interface HostReadyEvent {
  readonly type: 'ready'
  readonly url: string
  readonly injections: readonly unknown[]
}

/** Startup failure, carrying the Host's own inspected error. */
export interface HostFatalEvent {
  readonly type: 'fatal'
  readonly message: string
  readonly diagnostic?: string
}

/** The Host finished tearing its tree down. */
export interface HostShutdownEvent {
  readonly type: 'shutdown-complete'
}

/** Every message the Host may send. */
export type HostEvent = HostReadyEvent | HostFatalEvent | HostShutdownEvent

/**
 * Validate one inbound message.
 *
 * A structural check rather than a cast, and it rejects rather than ignores: an
 * unrecognised message means the two sides disagree about the protocol, and
 * continuing would run a Host the shell cannot control.
 */
export function isHostEvent(value: unknown): value is HostEvent {
  if (typeof value !== 'object' || value === null || !('type' in value)) return false
  const candidate = value as Record<string, unknown>
  switch (candidate.type) {
    case 'ready':
      return typeof candidate.url === 'string'
        && candidate.url.length > 0
        && Array.isArray(candidate.injections)
    case 'fatal':
      return typeof candidate.message === 'string'
      // The diagnostic is optional: a Host that failed before it could inspect
      // the error still reports the message.
      && (candidate.diagnostic === undefined || typeof candidate.diagnostic === 'string')
    case 'shutdown-complete':
      return true
    default:
      return false
  }
}

/**
 * The machine's own language answers, as named fields rather than one list.
 *
 * NAMED BECAUSE POSITION WAS THE BUG. A flat list was deduplicated by the caller; on a host where
 * `getLocale` and `getSystemLocale` are the same value (`en-US`) they collapsed into one entry, and the
 * second slot then held a *preference* — `zh-Hans-CN` — which the promotion treated as the system
 * locale and scoped an English machine to the mainland catalogue. Measured on the packaged build, which
 * reported `LANGUAGE=zh_Hans_CN:en_US` on an English host and served 20 routes instead of 60.
 */
export interface MachineLanguages {
  /** The OS interface / resource language — the answer the compliance rule is about. */
  readonly interfaceLanguage?: string | undefined
  /** The OS system locale (the language of non-Unicode programs). */
  readonly systemLocale?: string | undefined
  /** The user's display-language preference list, in their own order. */
  readonly preferred?: readonly string[] | undefined
}

/**
 * The variables a POSIX locale arrives in — the ones the qialike CLI reads, in this order, before
 * it falls back to ICU.
 */
const POSIX_LOCALE_VARS = ['LC_ALL', 'LC_MESSAGES', 'LANG'] as const

/**
 * The `LANGUAGE` value that tells the Host what language the MACHINE is in.
 *
 * COMPLIANCE, NOT PREFERENCE, AND THE DISTINCTION IS THE WHOLE POINT. The rule this application
 * must satisfy is: when the computer running it has a Simplified-Chinese system language, foreign
 * models are not offered. The rule itself is the CLI's (`systemLanguageIsSimplifiedChinese`), and it
 * is the only implementation — this file does not re-decide anything. What this file does is make
 * sure that rule receives the machine's actual language instead of an unrelated setting.
 *
 * WHY IT DOES NOT, ON ITS OWN. The CLI reads `LC_ALL`/`LC_MESSAGES`/`LANG`, then `LANGUAGE`, and only
 * then ICU's default locale. A launch from Explorer sets none of the first three, so the answer comes
 * from ICU — and on Windows ICU follows the *regional format*, not the system's display language.
 * Those are different settings and they are commonly different values. Measured on the packaged
 * build: the renderer reported `navigator.languages === ['en-US','zh-Hans-CN']` for a machine whose
 * regional format is English, which is exactly the shape that would leave a mainland user looking at
 * a catalogue their compliance rules forbid.
 *
 * WHY THE OS INTERFACE LANGUAGE AND NOT THIS APPLICATION'S. Two different things share the word
 * "interface language" here. The one that matters is the OPERATING SYSTEM's — the MUI/resource language
 * of Windows, which is a fact about the machine. The other is Settings → Language in this window
 * (中文 / English), a preference of the reader; it is never consulted, and changing it must not move the
 * region.
 *
 * WHY `LANGUAGE` AND NOT `LANG`. It is the member of that chain that affects message translation only,
 * and it is consulted only when no POSIX locale is set — so this FILLS A GAP and never overrules a
 * locale the user launched with. It also cannot disturb the encoding of the shells the agent spawns,
 * which read `LANG`/`LC_CTYPE` and never this.
 *
 * THE JUDGEMENT IS THE INTERFACE LANGUAGE, WHICH IS WHAT THE REQUIREMENT NAMES. A Chinese Windows can
 * legitimately carry three different answers at once, and the machine this fix was made for does:
 *
 *   · UI / MUI language       `zh-CN`                ← 中文界面，只有 zh-CN 语言包
 *   · regional format (Get-Culture)  `en-US`          ← 英文日期/数字格式
 *   · preference list         `['en-US','zh-Hans-CN']` ← 英文排在第一位
 *
 * The compliance rule is about the language the machine's interface is IN, so `en-US` from the second
 * and third lines must not decide it. Reading the preference list's first entry — which an earlier
 * version of this file did — therefore announced that machine as English and offered every foreign
 * provider.
 *
 * WHY THE THREE ANSWERS ARRIVE AS NAMED FIELDS RATHER THAN AS ONE LIST. A flat list plus "promote one of
 * the first two entries" was wrong in a way that shipped and had to be measured: the caller deduplicated
 * it, on this English host `getLocale` and `getSystemLocale` are both `en-US` so they collapsed to one
 * entry, and the SECOND slot then held a *preference* (`zh-Hans-CN`) which was promoted — scoping an
 * English machine to the mainland catalogue. Named fields make that mistake impossible: only
 * `interfaceLanguage` and `systemLocale` can be promoted, and a preference can never occupy one of
 * those slots.
 *
 * @param base - the environment the Host would otherwise inherit.
 * @param machine - the machine's own answers (see {@link MachineLanguages}).
 * @returns the value to set, or undefined when nothing should be written.
 */
function systemLanguageOf(base: NodeJS.ProcessEnv, machine: MachineLanguages | undefined): string | undefined {
  // An environment that already names a locale wins: it is both what the CLI would otherwise read and
  // what the renderer is already following, so overriding it would create a second answer.
  const named = [...POSIX_LOCALE_VARS, 'LANGUAGE'].some((name) => (base[name] ?? '').trim().length > 0)
  if (named) return undefined
  const given = [
    machine?.interfaceLanguage,
    machine?.systemLocale,
    ...(machine?.preferred ?? []),
  ].filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
  if (given.length === 0) return undefined
  // Only the two answers that describe the MACHINE are eligible; the preference order is not.
  const uiSignals = [machine?.interfaceLanguage, machine?.systemLocale]
    .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
  const promoted = uiSignals.find((tag) => isSimplifiedChinese(tag))
  const ordered = promoted === undefined ? given : [promoted, ...given.filter((tag) => tag !== promoted)]
  // BCP 47 to the underscore form this variable is conventionally written in (`zh-Hant-TW` →
  // `zh_Hant_TW`). The CLI parses either, so this is for the environment's other readers.
  return [...new Set(ordered.map((tag) => tag.replace(/-/gu, '_')))].join(':')
}

/**
 * Whether a BCP 47 tag names Simplified Chinese.
 *
 * THIS IS THE CLI'S TABLE, AND IT IS HERE FOR ONE NARROW REASON: choosing which of the machine's own
 * answers to surface first, not deciding the region. The CLI's `isSimplifiedChinese` is not exported,
 * and the alternative — handing the CLI a list whose first entry might be the *format* language — is
 * the defect this function exists to prevent.
 *
 * The rules, matching the CLI: the language subtag must be `zh`; an explicit script wins (`Hans` yes,
 * `Hant` no); a Traditional region (`tw` / `hk` / `mo`) says no; a Simplified region (`cn` / `sg` /
 * `my`) says yes; and a bare `zh` with neither counts as Simplified, which is the CLI's own default.
 *
 * @param tag - a BCP 47 tag, in either separator style.
 * @returns whether the tag is Simplified Chinese.
 */
function isSimplifiedChinese(tag: string): boolean {
  const parts = tag.trim().toLowerCase().replace(/_/gu, '-').split('-').filter((part) => part.length > 0)
  if (parts[0] !== 'zh') return false
  if (parts.some((part) => part === 'hans')) return true
  if (parts.some((part) => part === 'hant')) return false
  const region = parts.slice(1).find((part) => /^[a-z]{2}$/u.test(part))
  if (region === undefined) return true
  if (['tw', 'hk', 'mo'].includes(region)) return false
  return ['cn', 'sg', 'my'].includes(region)
}

/**
 * The environment the Host runs with.
 *
 * `ELECTRON_RUN_AS_NODE=1` is what turns the Electron binary into a Node
 * process; without it the child would try to open a window. The variable is
 * removed from the *renderer's* environment by Electron itself, so it cannot be
 * inherited by anything the agent later spawns.
 *
 * The machine's language is passed on for the reason {@link systemLanguageOf} records: the region
 * rule is the CLI's, and it can only be right if the language it reads is the machine's. The shared
 * `region` key in `qialike.json` still outranks it — that is the CLI's own precedence and this file
 * does not change it — so a machine the rule gets wrong is corrected in the settings page, in the
 * file, or in the terminal.
 *
 * @param base - the environment to inherit.
 * @param machine - the machine's own answers (see {@link MachineLanguages}).
 */
export function hostEnvironment(base: NodeJS.ProcessEnv = process.env, machine?: MachineLanguages): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ELECTRON_RUN_AS_NODE: '1' }
  const language = systemLanguageOf(base, machine)
  if (language !== undefined) env.LANGUAGE = language
  // THE SHELL'S OWN ANSWER, FOR THE NEXT TIME THIS GOES WRONG. A machine whose interface language is
  // Chinese but which is not scoped is a question about which signal was surfaced, and that question
  // could previously only be answered by rebuilding with a print. Reported as the three named answers,
  // so a reader can see which one was there — including which one was ABSENT, which a flat list of
  // surviving tags cannot show. Reported, never consulted.
  if (machine !== undefined) {
    const parts = [
      `interface=${machine.interfaceLanguage ?? ''}`,
      `system=${machine.systemLocale ?? ''}`,
      `preferred=${(machine.preferred ?? []).join('/')}`,
    ]
    env.QIALIKE_SHELL_LOCALES = parts.join(' ')
  }
  return env
}

/**
 * How long each step of the shutdown ladder waits.
 *
 * INJECTABLE SO THE LADDER CAN BE TESTED AT ALL. Every step after the graceful request
 * is a timeout, so with the real values a test of the escalation path spends fifteen
 * seconds proving what a hundred milliseconds proves — which is why the suite did not
 * cover the ladder, and why the bound at its end went in unnoticed until a shell was
 * found still running thirteen hours after it was asked to close. A caller that supplies
 * nothing gets the real deadlines.
 */
export interface ShutdownTimeouts {
  /** How long the Host has to acknowledge before it is signalled. */
  readonly gracefulMs: number
  /** How long to wait for SIGTERM to work before sending SIGKILL. */
  readonly termMs: number
  /** How long a killed Host has to be gone before the shell stops waiting. */
  readonly exitMs: number
}

/** The deadlines a real quit uses. */
export const SHUTDOWN_TIMEOUTS: ShutdownTimeouts = {
  gracefulMs: SHUTDOWN_TIMEOUT_MS,
  termMs: 5_000,
  exitMs: EXIT_TIMEOUT_MS,
}

/** What a caller may ask of {@link DesktopHost.stop}. */
export interface StopOptions {
  /**
   * Fail instead of escalating, for the paths that must not lose a session log.
   *
   * An update, and a relaunch, both need the Host to have flushed; a quit does not, so
   * only a quit accepts the escalation.
   */
  readonly requireGraceful?: boolean
  /** Override the ladder's deadlines; the test seam described on {@link ShutdownTimeouts}. */
  readonly timeouts?: Partial<ShutdownTimeouts>
}

/**
 * A running Host.
 */
export interface DesktopHost {
  readonly child: ChildProcess
  readonly url: string
  readonly injections: readonly unknown[]
  /** Stop the Host, escalating if it does not acknowledge in time. */
  stop(options?: StopOptions): Promise<void>
  /**
   * The tail of the Host's stderr, for a crash report.
   *
   * A function rather than a value because the point of reading it is usually that
   * the Host has *stopped* writing, and the interesting lines are the last ones.
   */
  stderrTail(lines?: number): string
}

/**
 * What the shell learns when the Host dies after startup.
 *
 * WHY THIS EXISTS AT ALL, AND WHY IT IS NOT OPTIONAL. `waitForReady` detaches every
 * listener once readiness arrives, and after that the only thing watching the child
 * is `stopHost` — which runs when the shell *asked* it to stop. So a Host that died
 * on its own mid-session was observed by nothing: the window stayed open, kept
 * rendering, and every request into it failed, with no dialog, no log line and no
 * non-zero exit anywhere. The user's report would be "it stopped working", and the
 * diagnostic that would explain it — the child's own stderr — had already been
 * discarded with the process.
 *
 * `expected` distinguishes the two cases, and getting it wrong in either direction
 * is bad: report a crash on every quit and the dialog becomes noise people click
 * through, while never reporting one is the silence above.
 */
export interface HostExit {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  /** True when the shell asked the Host to stop, so this is not a crash. */
  readonly expected: boolean
}

/**
 * Start the Host and wait for it to report readiness.
 *
 * @param options.paths - resolved application paths.
 * @param options.port - bind port; 0 lets the OS choose.
 * @param options.env - environment overrides, for development.
 * @param options.machine - the machine's own language answers; see `MachineLanguages`.
 *   Handed to the Host so the region rule reads the language of the MACHINE; see `systemLanguageOf`.
 * @param options.onExit - called when the Host exits *after* readiness, including
 *   on an intentional stop, so the caller can tell the two apart and report only
 *   what it should. See `HostExit`.
 * @returns the running Host.
 * @throws Error carrying the Host's own diagnostic when startup fails.
 */
export async function startHost(options: {
  runtime: string
  profile: string
  port: number
  env?: NodeJS.ProcessEnv
  machine?: MachineLanguages
  readyTimeoutMs?: number
  onExit?: (exit: HostExit) => void
}): Promise<DesktopHost> {
  const entry = join(options.runtime, 'node_modules', '@qialike', 'qialike-desktop-host', 'lib', 'index.js')
  const child = spawn(process.execPath, [
    entry,
    options.runtime,
    options.profile,
    '--port', String(options.port),
    '--bundles', PROFILE_BUNDLES.join(','),
  ], {
    cwd: options.profile,
    env: hostEnvironment(options.env ?? process.env, options.machine),
    // `ipc` is the channel the readiness message and control messages use.
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })

  // The Host's stderr is kept for the failure message: a startup failure often
  // prints something more specific than the inspected error it reports over IPC.
  // It is kept for the whole session, not just startup, because the crash report
  // needs the lines a dying Host wrote last — and by then there is nothing left to
  // ask.
  let stderr = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => { stderr += chunk })
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => { process.stdout.write(chunk) })

  const ready = await waitForReady(child, () => stderr, options.readyTimeoutMs ?? READY_TIMEOUT_MS)

  // `stopHost` sets this before signalling, so the observer below can tell an
  // intentional stop from a crash without inspecting the exit code — a Host that
  // exits 0 on its own is still a Host that died mid-session, and a Host killed
  // with SIGKILL after a graceful stop was asked for is still an expected exit.
  let stopping = false
  child.on('exit', (code, signal) => {
    options.onExit?.({ code, signal, expected: stopping })
  })

  return {
    child,
    url: ready.url,
    injections: ready.injections,
    stderrTail: (lines = 40) => stderr.split('\n').slice(-lines).join('\n'),
    stop: async (stopOptions) => {
      stopping = true
      await stopHost(child, stopOptions)
    },
  }
}

/**
 * Await `ready`, `fatal`, or an early exit, whichever comes first.
 *
 * All three are terminal for startup, and an early exit is the case a
 * message-only wait would hang on: a Host that dies before it can send anything
 * leaves nothing to match.
 */
function waitForReady(child: ChildProcess, stderrText: () => string, timeoutMs: number): Promise<HostReadyEvent> {
  return new Promise((resolve, reject) => {
    const finish = (action: () => void): void => {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('exit', onExit)
      child.off('error', onError)
      action()
    }
    const timer = setTimeout(() => {
      finish(() => {
        child.kill('SIGKILL')
        reject(new Error(
          `qialike desktop: the Host did not report readiness within ${String(timeoutMs)}ms.\n`
          + `Host output:\n${stderrText().slice(-2000)}`,
        ))
      })
    }, timeoutMs)

    const onMessage = (message: unknown): void => {
      const event = isUnknownHostEvent(message)
      if (event === 'unknown') {
        finish(() => {
          child.kill('SIGKILL')
          reject(new Error(
            `qialike desktop: the Host sent a message this shell does not understand (protocol ${String(HOST_PROTOCOL_VERSION)}): `
            + `${JSON.stringify(message)?.slice(0, 500)}`,
          ))
        })
        return
      }
      if (event.type === 'fatal') {
        finish(() => reject(new Error(
          `qialike desktop: the Host failed to start: ${event.message}\n${event.diagnostic ?? stderrText().slice(-2000)}`,
        )))
        return
      }
      if (event.type === 'ready') finish(() => resolve(event))
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      finish(() => reject(new Error(
        `qialike desktop: the Host exited during startup (code ${String(code)}, signal ${String(signal)}).\n`
        + `Host output:\n${stderrText().slice(-2000)}`,
      )))
    }
    const onError = (error: Error): void => { finish(() => reject(error)) }

    child.on('message', onMessage)
    child.on('exit', onExit)
    child.on('error', onError)
  })
}

/** Distinguish a message that is an event from one that is not. */
function isUnknownHostEvent(message: unknown): HostEvent | 'unknown' {
  return isHostEvent(message) ? message : 'unknown'
}

/**
 * Stop the Host: ask, then escalate.
 *
 * A Host that acknowledges has torn its Cordis tree down and flushed its session
 * log. One that does not is killed, because a shell that waits forever on a
 * wedged child is worse than one that loses the tail of a log — but the
 * escalation is reported so it is not mistaken for a clean exit.
 */
async function stopHost(child: ChildProcess, options: StopOptions = {}): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return

  const limits: ShutdownTimeouts = { ...SHUTDOWN_TIMEOUTS, ...options.timeouts }

  const acknowledged = new Promise<boolean>((resolve) => {
    const onMessage = (message: unknown): void => {
      if (isHostEvent(message) && message.type === 'shutdown-complete') {
        child.off('message', onMessage)
        resolve(true)
      }
    }
    child.on('message', onMessage)
    child.once('exit', () => resolve(false))
  })

  try {
    child.send({ type: 'shutdown' })
  } catch {
    // The channel is already gone; the exit below is all that is left to await.
  }

  const graceful = await Promise.race([
    acknowledged,
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), limits.gracefulMs)),
  ])

  if (!graceful) {
    if (options.requireGraceful === true) {
      throw new Error(
        `qialike desktop: the Host did not acknowledge shutdown within ${String(limits.gracefulMs)}ms. `
        + 'A running task may not have been flushed to its session log.',
      )
    }
    child.kill('SIGTERM')
    await new Promise((resolve) => setTimeout(resolve, limits.termMs))
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }

  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return }
    // BOUNDED ON PURPOSE, and this is the only await in the ladder that was not. Every
    // step above has a deadline except the one that waits for the process to actually
    // go away — and that one is the step the shell cannot proceed without, because the
    // quit that called `stop()` is waiting on this promise. An unkillable child (a
    // process wedged in uninterruptible I/O ignores SIGKILL until the kernel lets go)
    // would therefore hold the quit open indefinitely, which is how a shell that was
    // asked to close stays on the desktop holding its single-instance lock.
    //
    // Resolving is the right answer rather than waiting: the caller is a quit, and a
    // quit that never completes is worse than one that reports what it could not
    // finish. The report is what keeps it from being mistaken for a clean exit.
    const settled = (): boolean => child.exitCode !== null || child.signalCode !== null
    const timer = setTimeout(() => {
      if (settled()) { resolve(); return }
      console.error(
        `qialike desktop: the Host was killed but has not exited ${String(limits.exitMs)}ms later; `
        + 'continuing to quit. It may still hold the profile lock, in which case the next launch '
        + 'will refuse to start until that process is gone.',
      )
      resolve()
    }, limits.exitMs)
    child.once('exit', () => { clearTimeout(timer); resolve() })
  })
}

