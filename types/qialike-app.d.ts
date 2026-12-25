/**
 * The qialike CLI surface this application consumes, declared explicitly.
 *
 * The same reasoning as `harness.d.ts`, for the same reason: the CLI is a
 * read-only checkout that this repository does not depend on at build time, so
 * `tsc` cannot resolve its declarations and must not be made to. Pointing
 * `tsconfig.paths` at the checkout would make `pnpm test` require a built CLI
 * before it could say why.
 *
 * WHY THE BUILT SUBPATH AND NOT `src/**`. The design consumes the CLI as a
 * *built* artifact (DESIGN §5.1): its own build already compiles `src/llm.ts`
 * with esbuild, and the result — `lib/llm.js` — is a single self-contained
 * module whose only remaining imports are `node:fs`, `yaml`, and four
 * `@deepseek-ai/*` packages the runtime tree already carries. Recompiling that
 * source here would duplicate the CLI's build and produce a second artifact that
 * can disagree with the one the CLI itself ships.
 *
 * WHAT THIS BUYS. This file is the complete list of CLI APIs this application
 * depends on, in one reviewable place. When the CLI moves, a changed signature
 * surfaces here as a mismatch against a declaration someone must intentionally
 * update, rather than as a runtime failure inside a boot. The build's patches
 * achieve the same for the files they edit by asserting their anchors; this
 * achieves it for the API surface.
 *
 * Keep each declaration to what is actually called. A speculative member is a
 * claim about the CLI that nothing verifies.
 *
 * Verified against `@qialike/qialike-app` 0.10.0 at CLI commit `~/deepseek/qialike`
 * (`e4960c4`), the build that followed the CLI's own harness 0.2.1-alpha.2 rebuild.
 *
 * That rebuild was a breaking release for the CLI (`5a13a70 feat!:`), so this file's
 * claim was re-checked rather than assumed: every member declared below is still
 * exported by 0.10.0, with the same kinds. The application does not consume the
 * members the rebuild added, so nothing here needed to change.
 *
 * Re-checked against 0.11.1, the patch release this application's 0.4.1 re-hosts.
 * All twelve `llm` members and the four gateway tables are still exported with the
 * same kinds. 0.11.1 adds `keyUrlFor` (a provider's console URL) and
 * `fetchDynamicModelInfo` (a gateway model's limits), neither of which is declared
 * or consumed here yet — the add-provider dialog has no key link and
 * `providers/src/discovery.ts` probes `/models` itself. Both are candidates, not
 * dependencies.
 *
 * RE-CHECKED AGAINST 0.16.1, AND THIS TIME A DECLARATION HAD TO GO. Every `llm`
 * member below still resolves, and `PROVIDER_TEMPLATES` is 44 (it was 47 in 0.16.0:
 * three rows went), but the package now exports **three** gateway tables instead of
 * four — `./azure` is gone from `exports`, together with the plugin and the config
 * section. Five provider rows were deleted in all (`azure`, `google-vertex`,
 * `databricks`, `snowflake-cortex`, `cloudflare-ai-gateway`), every one of them
 * because it shipped no endpoint for the region rule to classify.
 *
 * The failure this file cannot catch on its own, worth writing down: an ambient
 * `declare module` keeps `tsc` green for a subpath that no longer exists, and the
 * CLI's build leaves the previous `lib/azure.js` on disk, so a file-path import
 * keeps working too. The break only appears when the package is imported by
 * SPECIFIER through `exports` — which is what the build does, and what
 * `catalogue-expectation.mjs` was changed to do.
 *
 * RE-CHECKED AGAINST 0.16.4. The catalogue gained four mainland platforms, so
 * `PROVIDER_TEMPLATES` is 48 (44 in 0.16.1); the `exports` map gained `./security` and
 * lost nothing; every member declared below still resolves with the same kind. The
 * security subpath is NOT declared here: it is the CLI's TUI panel and imports Ink,
 * which is why this build compiles `src/security-paths.ts` instead of importing it
 * (see `apps/desktop-bin/lib/cli-policy.mjs`).
 *
 * RE-CHECKED AGAIN AGAINST 0.16.5, WITH NOTHING TO CHANGE. That release touches only
 * the CLI's own npm self-update (`self-update.ts`, `update-hint.ts`, `upgrade-policy.ts`,
 * `upgrade-command.ts`), so no catalogue count, no member shape and no `exports` entry
 * moved. Recorded rather than omitted because a re-check that silently found nothing and
 * one that never happened leave the same trace in a diff.
 *
 * RE-CHECKED AGAIN AGAINST 0.17.0, THE CLI'S ADAPTATION TO HARNESS 0.3.0-rc.3 (tag `v0.17.0` ->
 * `03b94d5`, history squashed onto 0.16.5; includes the two pre-release revisions `3baf239` /
 * `299af30`). The source diff touches the TUI entry/export/log modules, `region.ts` / `config.ts`,
 * the TUI launcher's `bin.ts` / `telemetry.ts`, the three shared harness patches (`no-self-kill.mjs`,
 * `protected-roots.mjs`, `root-agent-name.mjs`) and the version; `exports` is unchanged apart from
 * the version, `PROVIDER_TEMPLATES` stays 48 with the same routes, and every member declared below
 * still resolves with the same kind. `llm.js` is 157,843 bytes (159,638 at the first 0.17.0
 * revision — the difference is `region.ts`, whose default scope changed to global with an explicit
 * `region: cn` opt-in; the catalogue itself did not move). The TUI launcher's telemetry module is
 * not part of the staged `packages/qialike-app/lib`.
 *
 * RE-CHECKED AGAIN AGAINST 0.18.0 (tag `v0.18.0` -> `8ea164e`, the CLI's adaptation to harness
 * 0.3.0-rc.5). The diff touches `apps/tui-bin/build.mjs`, the TUI's `hero-layout` / `index` /
 * `conversation` / `version-footer`, and the version fields; the provider layer is untouched.
 * `PROVIDER_TEMPLATES` stays 48 with the same routes, `llm.js` is 157,843 bytes and `models.js`
 * 101,028 — the same bytes 0.17.0 already had — and `exports` is unchanged apart from the version,
 * so every member declared below still resolves with the same kind. The TUI's sidebar and hero
 * now print `qialike base: <version>` / `Base Ver: <version>` without a build-channel mark, and
 * `index.js` moves 381,970 -> 381,934 bytes; this application never mounts that entry.
 */

declare module '@qialike/qialike-app/llm' {
  import type { Context } from '@deepseek-ai/cordis'

  /**
   * Stable Cordis plugin name the CLI registers.
   *
   * The CLI calls this plugin `tui-llm`. This application re-hosts it under a row
   * whose id — and therefore whose settings namespace — is `qialike-llm`, so the
   * declared name here is the CLI's, not ours; see `src/llm.ts` for why the two
   * deliberately differ.
   */
  export const name: string

  /**
   * Services the plugin needs before it can register anything.
   *
   * Re-exported rather than restated: the adapter cannot register without the
   * same two services the CLI requires, and a hand-copied list here would drift.
   */
  export const inject: readonly string[]

  /**
   * The identifier the CLI's provider directory reports as `settingsNs`.
   *
   * This is the string that has to match a mounted settings namespace for the
   * Models page to treat those rows as configurable. The CLI chose it to be the
   * row id, so the desktop row below is named to match (DESIGN §7.2).
   */
  export const TUI_LLM_NS: string

  /** The route the CLI serves DeepSeek's own endpoint under. */
  export const DEEPSEEK_OFFICIAL_ROUTE: string

  /** The first of the Beat deployments — `.com`. Declared for completeness; pages want the list. */
  export const QIALIKE_BEE_ROUTE: string

  /**
   * BOTH Bee deployments, behind one switch.
   *
   * Bee ships as `qialike-bee` (`.com`) and `qialike-bee-cn` (mainland) from CLI 0.11.4, and a
   * single `bee.enabled` governs the pair — the CLI adds every route in this list to
   * `hiddenRoutes` when the switch is off. A page that named only the first would leave the
   * mainland row visible while the switch read "off".
   */
  export const QIALIKE_BEE_ROUTES: readonly string[]

  /** One model entry in a provider profile. */
  export interface TuiModelProfile {
    readonly id: string
    readonly name?: string
    readonly contextWindow?: number
    readonly maxTokens?: number
    readonly inputModalities?: readonly ('text' | 'image')[]
    readonly reasoningEfforts?: readonly {
      readonly id: string
      readonly name: string
      readonly description?: string
      readonly disablesThinking?: boolean
    }[]
  }

  /**
   * One provider route profile, as `qialike.json` stores it under `llm.providers`.
   *
   * Only the fields the settings page edits are declared. The real interface has
   * a dozen more (`modelsApi`, `excludeModelPrefixes`, `effortWire`, …) which this
   * application reads through the CLI's own helpers and never constructs by hand —
   * a speculative member here would be a claim nothing verifies.
   */
  export interface TuiProviderProfile {
    readonly displayName?: string
    readonly api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative'
    readonly baseURL: string
    readonly apiKeyEnv?: string
    readonly models?: readonly TuiModelProfile[]
  }

  /** A shipped provider template: a profile plus the route it is addressed by. */
  export interface TuiProviderTemplate extends TuiProviderProfile {
    readonly route: string
    readonly name: string
  }

  /**
   * The shipped provider catalogue, validated at module load by the CLI.
   *
   * Read-only, and the reason the desktop settings page can offer 48 templates
   * before the user has configured anything. It was 44 from CLI 0.16.1 (47 in
   * 0.16.0, when three of the five deleted endpointless rows lived here and the
   * other two in `foreign-gateways`; the fifth, `azure`, was a whole group that no
   * longer exists) and became 48 in 0.16.4 with Baidu Qianfan, Tencent Hunyuan,
   * iFlytek Spark and Baichuan. How many of those 48 a given machine may actually
   * use is the region rule's answer, not this table's; see the `region` note in
   * `packages/qialike-desktop-providers/src/index.ts`.
   */
  export const PROVIDER_TEMPLATES: readonly TuiProviderTemplate[]

  /**
   * Resolve one route's effective profile exactly as the adapter does: the
   * built-in DeepSeek route first, then a settings-provided override, then a
   * template route.
   */
  export function effectiveProfile(
    route: string,
    section: Record<string, TuiProviderProfile> | undefined,
    templates: readonly TuiProviderTemplate[],
  ): TuiProviderProfile | undefined

  /**
   * The reasoning metadata a route declares for one model, or `undefined` when it has none.
   *
   * Statically derived from the templates — no network. Added here because the desktop's provider
   * row labels the composer's model trigger from it without probing the gateway; the CLI exports it
   * (measured: `typeof modelReasoning === 'function'`) but this declaration file omitted it.
   */
  export function modelReasoning(
    profile: TuiProviderProfile | undefined,
    provider: string,
    model: string,
  ): {
    readonly defaultEffort?: string
    readonly efforts: readonly { readonly id: string, readonly name: string }[]
  } | undefined

  /**
   * Probe an OpenAI-compatible gateway's live catalog (`GET {baseURL}/models`).
   * @returns the model ids, or undefined when the endpoint is missing,
   *   unauthorized or slow. Cached per endpoint root with a TTL.
   */
  export function fetchDynamicModels(baseURL: string): Promise<readonly string[] | undefined>

  /** Apply a route's prefix rules to a discovered id list. */
  export function filterDynamicModels(
    ids: readonly string[],
    profile: TuiProviderProfile,
  ): readonly string[]

  /**
   * Register the OpenAI-compatible adapter and the configurable-provider
   * directory, and keep both in step with `qialike.json`.
   *
   * Returns early — without throwing — when `ctx.llm` is absent, so the row is
   * inert rather than fatal in a composition that has no LLM service.
   *
   * @param ctx - the host context the row is mounted in.
   */
  export function apply(ctx: Context): void
}

/**
 * The three loadable gateway groups.
 *
 * Each is a sibling plugin of `./llm` that registers its templates through the
 * `tuiLlmTemplates` service, and each reads its own switch from `qialike.json`.
 * Only the route lists are declared: the settings API needs them to know which
 * group a route belongs to, and `apply` is not called from here — the bundle's
 * patch rows mount these modules directly.
 *
 * THERE WERE FOUR UNTIL CLI 0.16.1, WHICH DELETED THE FOURTH. The `azure` group went
 * together with `google-vertex`, `databricks`, `snowflake-cortex` and
 * `cloudflare-ai-gateway`: none of them shipped a built-in endpoint, so the region
 * rule had nothing to classify, and the CLI removed the rows instead of guessing.
 * `./azure` is gone from the package's `exports`, so `import
 * '@qialike/qialike-app/azure'` now throws `ERR_PACKAGE_PATH_NOT_EXPORTED`. That is
 * the reason this declaration is gone as well — an ambient `declare module` for a
 * subpath that no longer exists is a claim nothing checks, and `tsc` would have
 * stayed green while the row failed to activate at boot.
 *
 * A stale `lib/azure.js` DOES survive in a checkout built before the deletion (the
 * CLI's build does not clean `lib/`), and it still exports the old table. Anything
 * that reaches the build output by FILE PATH rather than by package specifier will
 * therefore keep working against a subpath production cannot import — which is why
 * `apps/desktop-bin/lib/catalogue-expectation.mjs` resolves through `exports`
 * instead of naming `lib/*.js` directly.
 *
 * The switch keys are the CLI's `PluginSectionKey` spellings (`opencode`,
 * `china_gateways`, `foreign_gateways`), not the `qialike-*` namespace names that
 * predate harness 0.1.7.
 */
declare module '@qialike/qialike-app/opencode' {
  import type { TuiProviderTemplate } from '@qialike/qialike-app/llm'
  /** The two OpenCode routes this group adds. */
  export const OPENCODE_TEMPLATES: readonly TuiProviderTemplate[]
}

declare module '@qialike/qialike-app/china-gateways' {
  import type { TuiProviderTemplate } from '@qialike/qialike-app/llm'
  /** The Chinese gateway routes this group adds. */
  export const CHINA_GATEWAY_TEMPLATES: readonly TuiProviderTemplate[]
}

declare module '@qialike/qialike-app/foreign-gateways' {
  import type { TuiProviderTemplate } from '@qialike/qialike-app/llm'
  /** The Western gateway routes this group adds. */
  export const FOREIGN_GATEWAY_TEMPLATES: readonly TuiProviderTemplate[]
}
