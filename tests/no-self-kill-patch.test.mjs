/**
 * The self-kill guard, as this application receives it.
 *
 * The patch itself lives in the qialike CLI checkout and is imported by path, the
 * way `delete-constraint` and `policy-and-hygiene` already are — it is
 * location-independent, so a copy here would duplicate a security-relevant edit
 * set. What THIS repository therefore has to prove is different from what the CLI
 * repo proves:
 *
 *   · the module still exports the interface `apply-patches` calls, and
 *     `applyHarnessPatches` actually registers and calls it (a registry entry with
 *     no call is how the "seven patches" count drifted before);
 *   · the anchors still match the farm THIS build assembles (`.farm/packages/…`,
 *     which is a different directory from the CLI's `apps/tui-bin/x`);
 *   · the decision is right for the image this application actually runs as.
 *
 * That last point is the one worth stating in a test rather than in a comment.
 * The Host is `spawn(process.execPath, …)` with `ELECTRON_RUN_AS_NODE=1`, so it
 * runs as **`qialike-desktop.exe`** — the same image as the window the user is
 * looking at. A process-name pattern for `qialike` matches it, and so does the
 * literal `qialike-desktop`; both must be refused here, while the CLI (image
 * `qialike`) must keep allowing the documented desktop cleanup.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { ROOT, qialikeRoot } from '../apps/desktop-bin/lib/paths.mjs'

const APPLY_PATCHES = join(ROOT, 'apps', 'desktop-bin', 'lib', 'apply-patches.mjs')
const FARM = join(ROOT, '.farm', 'packages')

/** Where the CLI keeps the shared patch modules. */
const CLI_PATCH = join('apps', 'tui-bin', 'harness-patches', 'no-self-kill.mjs')

/** Load the shared module the way the build does: by absolute path. */
const load = async () => {
  const path = join(qialikeRoot(), CLI_PATCH)
  if (!existsSync(path)) return undefined
  return import(pathToFileURL(path).href)
}

const mod = await load()

/** The host this build runs as, and the CLI's image, side by side. */
const CLI_IMAGE = 'qialike'
const DESKTOP_IMAGE = 'qialike-desktop'

/** The command that killed two CLI sessions on 2026-11-29. */
const FIELD_COMMAND = 'Get-Process | Where-Object { $_.ProcessName -match '
  + "'qialike' } | Stop-Process -Force -ErrorAction SilentlyContinue"

describe.skipIf(mod === undefined)('the shared module', () => {
  it('still exports what apply-patches calls', () => {
    expect(typeof mod.patchNoSelfKill).toBe('function')
    expect(typeof mod.hostSelfKillTarget).toBe('function')
  })

  it('refuses the field command in both deployments', () => {
    // From the CLI, `qialike` IS the host …
    expect(mod.hostSelfKillTarget(FIELD_COMMAND, CLI_IMAGE, [4242])).toBe('qialike')
    // … and here it matches the Host, because the pattern is unanchored.
    expect(mod.hostSelfKillTarget(FIELD_COMMAND, DESKTOP_IMAGE, [4242])).toBe('qialike')
  })

  it('refuses the desktop literal from inside the desktop app', () => {
    // The command the docs teach for `EPERM: unlink …` is correct FROM A CLI, and
    // is suicide from here: image == target. This is the transition that makes one
    // guard serve both deployments without a per-product constant.
    const cleanup = 'Get-Process qialike-desktop | Stop-Process -Force'
    expect(mod.hostSelfKillTarget(cleanup, DESKTOP_IMAGE, [4242])).toBe('qialike-desktop')
    expect(mod.hostSelfKillTarget(cleanup, CLI_IMAGE, [4242])).toBeUndefined()
  })

  it('leaves an explicit PID alone unless it is the host', () => {
    expect(mod.hostSelfKillTarget('taskkill /PID 14608 /F', DESKTOP_IMAGE, [4242])).toBeUndefined()
    expect(mod.hostSelfKillTarget('taskkill /PID 4242 /F', DESKTOP_IMAGE, [4242])).toBe('4242')
  })
})

/**
 * A stand-in for one emitted tool module, in the two shapes the farm carries.
 *
 * Module scope rather than inside a `describe`, because two suites need the SAME pre-patch
 * text: the transform test drives it through `applyNoSelfKill`, and the write-through test
 * writes it to a temporary farm. It must be unpatched — the release chain builds before it
 * tests, so a copy taken from `.farm/` is already guarded.
 */
const toolModule = (shape) => {
  const tabs = shape === 'tabs'
  const unit = tabs ? '\t' : '    '
  const lines = [
    'import { ToolArgsError } from "@deepseek-ai/dsh-tools";',
    'function validatePwshArgs(args) {',
    `${unit}if (args.command.trim().length === 0) throw new ToolArgsError(["invalid command"]);`,
    '}',
    'const tool = {',
    `${unit}async execute(args, exec) {`,
    `${unit}${unit}validatePwshArgs(args);`,
    tabs ? `${unit}${unit}${unit}dshEnv: ctx.shellEnv.collect(exec),` : `${unit}${unit}const dshEnv = ctx.shellEnv.collect(exec);`,
    `${unit}${unit}return run(dshEnv);`,
    `${unit}}`,
    '};',
    'export { tool };',
    '',
  ]
  return lines.join('\n')
}

describe.skipIf(mod === undefined)('the edit against this build\'s farm shapes', () => {
  for (const shape of ['tabs', 'spaces']) {
    it(`installs the refusal before the command can run (${shape})`, () => {
      const patched = mod.applyNoSelfKill(toolModule(shape), 'Pwsh')
      const callAt = patched.indexOf('qialikeRefuseHostSelfKill(args.command);')
      expect(callAt).toBeGreaterThan(-1)
      expect(callAt).toBeLessThan(patched.indexOf('return run(dshEnv);'))
      expect(patched).toMatch(/validatePwshArgs\(args\);\n[\t ]+qialikeRefuseHostSelfKill\(args\.command\);/)
      // The host identity rides `dshEnv`, which the executor spreads into the child.
      expect(patched).toContain('...qialikeHostIdentityEnv()')
    })
  }

  it('is idempotent, so a rebuilt farm is not double-patched', () => {
    const once = mod.applyNoSelfKill(toolModule('tabs'), 'Pwsh')
    expect(mod.applyNoSelfKill(once, 'Pwsh')).toBe(once)
  })

  it('inserts after a multi-line validator call, which harness 0.3.0 emits', () => {
    // 0.3.0 passes an options object to the validator, so the call spans three lines. Inserting
    // after the opening line puts the guard inside the object literal and the bundle stops parsing.
    const multiline = [
      'function validatePwshArgs(args, options) {}',
      'const tool = {',
      '\tasync execute(args, exec) {',
      '\t\tvalidatePwshArgs(args, {',
      '\t\t\tescalation: modes.length > 0,',
      '\t\t\tbackground: enabled',
      '\t\t});',
      '\t\tconst dshEnv = ctx.shellEnv.collect(exec);',
      '\t\treturn run(dshEnv);',
      '\t}',
      '};',
      '',
    ].join('\n')
    const patched = mod.applyNoSelfKill(multiline, 'Pwsh')
    expect(patched).toMatch(/\t\t\}\);\n\t\tqialikeRefuseHostSelfKill\(args\.command\);\n\t\tconst dshEnv/u)
    // It has to be parseable, not merely string-shaped.
    expect(() => new Function(patched.replace(/^export .*$/mu, ''))).not.toThrow()
  })
})

describe.skipIf(mod === undefined)('this build\'s wiring', () => {
  const SOURCE = readFileSync(APPLY_PATCHES, 'utf8')

  it('registers the module in the CLI patch table with the export it needs', () => {
    expect(SOURCE).toContain("relativePath: 'apps/tui-bin/harness-patches/no-self-kill.mjs'")
    expect(SOURCE).toContain("requiredExports: ['patchNoSelfKill']")
  })

  it('calls it, not merely lists it', () => {
    // The registry entry and the call are separate edits; a patch listed but never
    // called is exactly the drift the file's own header warns about.
    expect(SOURCE).toMatch(/applied\['no-self-kill'\]\s*=\s*noSelfKill\.patchNoSelfKill\(\{\s*root: farmDir,/)
  })

  it('patches the farm the build assembles', () => {
    // `.farm/packages` for this build, `apps/tui-bin/x` for the CLI: same flattened
    // package names, so the module's relative paths resolve here too.
    const targets = [
      '-deepseek-ai-dsh-tool-pwsh/lib/index.js',
      '-deepseek-ai-dsh-tool-pwsh/lib/types/index.js',
      '-deepseek-ai-dsh-tool-bash/lib/index.js',
      '-deepseek-ai-dsh-tool-bash/lib/types/index.js',
    ]
    for (const relative of targets) {
      const file = join(FARM, ...relative.split('/'))
      if (!existsSync(file)) continue // no farm yet: nothing to assert against
      const patched = mod.applyNoSelfKill(readFileSync(file, 'utf8'), relative.includes('bash') ? 'Bash' : 'Pwsh')
      expect(patched).toContain('qialikeRefuseHostSelfKill(args.command);')
      expect(patched).toContain(mod.NO_SELF_KILL_MARKER)
    }
  })

  it('writes through the module and reports only what it changed', () => {
    const root = mkdtempSync(join(tmpdir(), 'qialike-desktop-noselfkill-'))
    const file = join(root, '-deepseek-ai-dsh-tool-pwsh', 'lib', 'index.js')
    try {
      mkdirSync(join(root, '-deepseek-ai-dsh-tool-pwsh', 'lib'), { recursive: true })
      // An UNPATCHED module. Reading the farm here would measure the no-op path instead:
      // the release chain builds before it tests, so by now the build has already run this
      // patch over every file in `.farm/`.
      writeFileSync(file, toolModule('tabs'))
      const changed = mod.patchNoSelfKill({ root, log: () => {} })
      expect(changed).toHaveLength(1)
      expect(readFileSync(file, 'utf8')).toContain('qialikeRefuseHostSelfKill(args.command);')
      // A second run must be a no-op even though the first one changed the file.
      expect(mod.patchNoSelfKill({ root, log: () => {} })).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports nothing for a farm the build has already guarded', () => {
    // The real tree the chain leaves behind. This is the state that made the write-through
    // test above fail when it copied from `.farm/`: the correct answer here is "nothing
    // changed", and a module that reported every file as modified would look identical
    // through `applyNoSelfKill` alone.
    const farmFile = join(FARM, '-deepseek-ai-dsh-tool-pwsh', 'lib', 'index.js')
    if (!existsSync(farmFile)) return // no farm yet: nothing to assert against
    const root = mkdtempSync(join(tmpdir(), 'qialike-desktop-noselfkill-'))
    try {
      mkdirSync(join(root, '-deepseek-ai-dsh-tool-pwsh', 'lib'), { recursive: true })
      writeFileSync(join(root, '-deepseek-ai-dsh-tool-pwsh', 'lib', 'index.js'), readFileSync(farmFile))
      expect(mod.patchNoSelfKill({ root, log: () => {} })).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
