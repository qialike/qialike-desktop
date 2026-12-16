/**
 * The root-agent-name patch, as this application receives it.
 *
 * WHY THIS SUITE EXISTS. The name reaches the model through the `subagent:identity`
 * runtime context, `list_agents`, and `send_message` / `interrupt_agent` addressing.
 * A harness revision that moves one of the literals would leave the desktop quietly
 * calling itself `lead` again while every other check stayed green.
 *
 * The patch module lives in the qialike CLI checkout (`apps/tui-bin/harness-patches/root-agent-name.mjs`)
 * and is imported by path, like the other shared patches. What THIS repository has to prove
 * is that its interface is still what `apply-patches` calls, that the anchors still match
 * the harness release this build pins (using the pristine upstream `lib/` as fixtures),
 * that applying it to the farm renames every occurrence and is idempotent, and that the
 * build actually calls it.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ROOT, harnessRoot, qialikeRoot } from '../apps/desktop-bin/lib/paths.mjs'

const CLI_PATCH = join('apps', 'tui-bin', 'harness-patches', 'root-agent-name.mjs')
const APPLY_PATCHES = join(ROOT, 'apps', 'desktop-bin', 'lib', 'apply-patches.mjs')
const FARM = join(ROOT, '.farm', 'packages')

const load = async () => {
  const path = join(qialikeRoot(), CLI_PATCH)
  if (!existsSync(path)) return undefined
  return import(pathToFileURL(path).href)
}
const mod = await load()

/** Vendored file path → the pristine harness file it mirrors. */
const PRISTINE_FILES = {
  '-deepseek-ai-dsh-subagent/lib/index.js': 'packages/subagent/subagent/lib/index.js',
  '-deepseek-ai-dsh-subagent/lib/types/names.js': 'packages/subagent/subagent/lib/types/names.js',
  '-deepseek-ai-dsh-tool-subagent/lib/index.js': 'packages/subagent/tool-subagent/lib/index.js',
  '-deepseek-ai-dsh-tool-subagent/lib/types/index.js': 'packages/subagent/tool-subagent/lib/types/index.js',
  '-deepseek-ai-dsh-experimental-tool-subagent-oar/lib/index.js': 'packages/experimental/tool-subagent-oar/lib/index.js',
  '-deepseek-ai-dsh-experimental-tool-subagent-oar/lib/types/index.js': 'packages/experimental/tool-subagent-oar/lib/types/index.js',
  '-deepseek-ai-dsh-session-format-v3-to-v4/lib/index.js': 'packages/session/session-format-v3-to-v4/lib/index.js',
  '-deepseek-ai-dsh-session-format-v3-to-v4/lib/types/validation.js': 'packages/session/session-format-v3-to-v4/lib/types/validation.js',
}

let root
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'qialike-root-name-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

/** Copy pristine harness files into the temp farm. */
function seedPristine() {
  for (const [vendored, source] of Object.entries(PRISTINE_FILES)) {
    const from = join(harnessRoot(), source)
    if (!existsSync(from)) return false
    const target = join(root, vendored)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, readFileSync(from, 'utf8'))
  }
  return true
}

describe.skipIf(mod === undefined)('the shared module', () => {
  it('still exports what apply-patches calls', () => {
    expect(typeof mod.patchRootAgentName).toBe('function')
    expect(typeof mod.rootAgentNameEdits).toBe('function')
    expect(mod.QIALIKE_ROOT_AGENT_NAME).toBe('qialike')
  })

  it('every anchor matches the pristine harness sources exactly once', () => {
    if (!seedPristine()) return
    for (const { file, edits } of mod.rootAgentNameEdits()) {
      const source = readFileSync(join(root, file), 'utf8')
      for (const edit of edits) {
        expect(source.split(edit.anchor).length - 1, `${file}: ${edit.name} anchor`).toBe(1)
      }
    }
  })
})

describe.skipIf(mod === undefined)('applying the patch to a farm', () => {
  it('renames the constant, guards, descriptions and the format validator', () => {
    if (!seedPristine()) return
    const changed = mod.patchRootAgentName({ root, log: () => {} })
    expect(changed).toHaveLength(Object.keys(PRISTINE_FILES).length)

    const subagent = readFileSync(join(root, '-deepseek-ai-dsh-subagent/lib/index.js'), 'utf8')
    expect(subagent).toContain(`const ROOT_AGENT_NAME = "${mod.QIALIKE_ROOT_AGENT_NAME}";`)
    expect(subagent).toContain(`value !== "${mod.QIALIKE_ROOT_AGENT_NAME}"`)
    expect(subagent).toContain(`name === "${mod.QIALIKE_ROOT_AGENT_NAME}"`)
    expect(subagent).not.toContain('const ROOT_AGENT_NAME = "lead";')

    const names = readFileSync(join(root, '-deepseek-ai-dsh-subagent/lib/types/names.js'), 'utf8')
    expect(names).toContain(`export const ROOT_AGENT_NAME = '${mod.QIALIKE_ROOT_AGENT_NAME}';`)

    for (const relative of [
      '-deepseek-ai-dsh-tool-subagent/lib/index.js',
      '-deepseek-ai-dsh-tool-subagent/lib/types/index.js',
      '-deepseek-ai-dsh-experimental-tool-subagent-oar/lib/index.js',
      '-deepseek-ai-dsh-experimental-tool-subagent-oar/lib/types/index.js',
    ]) {
      const text = readFileSync(join(root, relative), 'utf8')
      expect(text, relative).toContain(`${mod.QIALIKE_ROOT_AGENT_NAME} is reserved for the root agent`)
      expect(text, relative).not.toContain('lead is reserved for the root agent')
    }

    const validator = readFileSync(join(root, '-deepseek-ai-dsh-session-format-v3-to-v4/lib/index.js'), 'utf8')
    expect(validator).toContain(`value["name"] === "${mod.QIALIKE_ROOT_AGENT_NAME}"`)
    const validatorTypes = readFileSync(join(root, '-deepseek-ai-dsh-session-format-v3-to-v4/lib/types/validation.js'), 'utf8')
    expect(validatorTypes).toContain(`value['name'] === '${mod.QIALIKE_ROOT_AGENT_NAME}'`)
  })

  it('is idempotent and fails loudly when an anchor moved', () => {
    if (!seedPristine()) return
    mod.patchRootAgentName({ root, log: () => {} })
    expect(mod.patchRootAgentName({ root, log: () => {} })).toEqual([])
    const file = join(root, '-deepseek-ai-dsh-subagent/lib/index.js')
    writeFileSync(file, readFileSync(file, 'utf8').replace('const ROOT_AGENT_NAME = "qialike";', 'const ROOT_AGENT_NAME = "x";'))
    expect(() => mod.patchRootAgentName({ root, log: () => {} })).toThrow(/anchor not found exactly once/u)
  })
})

describe.skipIf(mod === undefined)('this build\'s wiring', () => {
  const SOURCE = readFileSync(APPLY_PATCHES, 'utf8')

  it('registers the module in the CLI patch table with the export it needs', () => {
    expect(SOURCE).toContain("relativePath: 'apps/tui-bin/harness-patches/root-agent-name.mjs'")
    expect(SOURCE).toContain("requiredExports: ['patchRootAgentName']")
  })

  it('calls it, not merely lists it', () => {
    expect(SOURCE).toMatch(/applied\['root-agent-name'\]\s*=\s*rootAgentName\.patchRootAgentName\(\{\s*root: farmDir,/)
  })

  it('the assembled farm carries qialike as the root agent name', () => {
    const file = join(FARM, '-deepseek-ai-dsh-subagent', 'lib', 'index.js')
    if (!existsSync(file)) return
    const text = readFileSync(file, 'utf8')
    expect(text).toContain(`const ROOT_AGENT_NAME = "${mod.QIALIKE_ROOT_AGENT_NAME}";`)
    expect(text).not.toContain('const ROOT_AGENT_NAME = "lead";')
  })
})
