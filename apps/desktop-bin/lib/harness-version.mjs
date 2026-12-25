/**
 * The deepseek-harness compatibility gate.
 *
 * This application composes harness bundles at the *row* level: it disables
 * base rows by id, inserts its own, and relies on harness services whose shape
 * is not part of any published contract. A harness release this build was never
 * validated against must therefore fail loudly at build time rather than
 * half-work at runtime.
 *
 * The bounds are held here rather than imported from the qialike CLI: that
 * repository does not export them, and duplication fails in the safe direction
 * (we reject an unvalidated harness). Raising `MAX` is a deliberate act that
 * follows re-validating this application against the newer harness.
 *
 * @module qialike-desktop/harness-version
 * rc.1 -> rc.3 (1,574 commits) CARRIED NO INTERFACE REVERSALS, WHICH IS THE FIRST TIME THAT HAS BEEN
 * TRUE. `collectIndexInjections(peer)`, `PROFILE_TEMPLATES` in `dsh-official-bundles` and the
 * composite `writableRoots` are all exactly as rc.1 left them, so the three adaptations made for that
 * bump needed no edit. The `writable-roots-windows` patch applied against the composite form without
 * being touched, which is what it was made dual-form for.
 *
 * WHAT DID BREAK WAS THE PATCH MECHANISM ITSELF. rc.3 began shipping its CLIENT bundles minified —
 * whitespace gone, `"…"` replaced by `` `…` ``, operator spacing gone. The identifiers survive, so
 * every one of these was a formatting difference and not a change of shape, but six patches matched
 * literal text and all six failed:
 *   · brand-title, hero-headline, office-engine-message and app-version needed their patterns to
 *     accept backticked values (and, for app-version, a verification that had hard-coded the pretty
 *     `version: "x"` form it then failed to find in its own output);
 *   · session-list-parity and model-catalog-eager-load now carry a LIST of accepted spellings per
 *     anchor and require exactly one to match, so a genuine rewrite still fails loudly.
 * The tests needed the same treatment: assertions about upstream CSS and bundles had to stop
 * naming one spelling of a declaration that upstream writes two ways.
 *
 * ONE REAL API CHANGE DID LAND. `connection.authenticatedUrl()` is gone — token minting moved behind
 * the `webserver/entry-url` event, where `dsh-authentication-token` pushes a ready-made URL into a
 * table the emitter supplies. The Host now calls `entryUrlOf()`, and the seven probe scripts that
 * authenticated themselves the old way were migrated with it; each failed with
 * `ctx.get(...).authenticatedUrl is not a function` before it could report anything.
 *
 * TWO UPSTREAM CHANGES REACHED THE PRODUCT SURFACE:
 *   · `dsh-base` gained a second account row, `ui-account-notifications`, alongside the
 *     `ui-settings-account` this bundle already disables. The desktop posture showed an account
 *     surface it is supposed to have none of until the row was excluded too;
 *   · the theme gained 148 alias tokens across toast, tooltip, hovercard, illustration, json-tree
 *     and chart families. 44 were unmapped. The hovercard family is declared against STATIC colours
 *     and joined `FIXED_DARK_SURFACES`; the rest were assigned to the nearest role by kind. Coverage
 *     is 0.953 with no token mapped that the harness does not define.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import semver from 'semver'
import { DSH_HARNESS_ENV } from './paths.mjs'

/**
 * Oldest harness this application is validated against.
 *
 * Kept equal to the qialike CLI's floor so the two products can share one
 * `$DSH_HOME` and one session store without one of them silently writing a
 * format the other cannot read.
 */
export const HARNESS_VERSION_MIN = '0.1.0-rc.7'

/**
 * Newest harness this application is validated against.
 *
 * Raising this is only correct after re-checking every id-targeted patch row in
 * `packages/qialike-desktop-app/cordis.patch.yml` and every build-time patch
 * anchor against the newer checkout.
 *
 * THAT RE-CHECK WAS DONE FOR 0.2.0-rc.2, and its evidence is in
 * `~/qialike/qialike-desktop-upgrade-plan.md` §2. In outline: all four build-time patch anchors still
 * match verbatim; all seven upstream rows this application overrides still exist and still live in
 * the same bundle; the two rows upstream deleted (`schedule`, `time-context`, `ui-schedule` — web-app)
 * were never referenced here; the Web dist kept the shape the document template depends on; and the
 * five client slots this application registers into are all still provided upstream.
 *
 * THAT RE-CHECK WAS DONE AGAIN FOR 0.2.1-alpha.2, and its evidence is in
 * `docs/desktop/update/2026-10-12-harness-0.2.0-rc.2-to-0.2.1-alpha.2.md`. In outline:
 *
 *   · All SEVEN build-time patch anchors still match, each exactly once. `session-list-parity`'s
 *     eight anchors are the strictest of these (six in the client bundle, two in the host
 *     controller) and all eight still occur exactly once. The `writable-roots-windows` anchors are
 *     multi-line literals containing TABS, and both still match byte-for-byte.
 *   · All seven upstream rows this application overrides still exist AND still live in the same
 *     bundle. That check is not ceremony: `0.2.1-alpha.1`'s `experimental-package-composition`
 *     upgrade guide states that a row this build overrides may have been REMOVED upstream, in which
 *     case the patch entry silently changes nothing. None was removed.
 *   · Upstream's row churn this time was `skill-badge` + `tool-ralph` removed and `working-directory`
 *     added (base), `tool-ralph` removed and `schedule` + `ui-schedule` added (web-app). Note that
 *     `schedule` and `ui-schedule` are the very rows the 0.2.0-rc.2 re-check saw DELETED — upstream
 *     has since restored them, which is why this check is run rather than remembered. Neither they
 *     nor `skill-badge`/`tool-ralph` are referenced here.
 *   · The shell-facing harness API is unchanged: `RunProfileOptions` still takes exactly the five
 *     fields `apps/desktop-host` passes, and the five `dsh-app-boot` exports it imports still exist
 *     with the same signatures. The preset roster is unchanged.
 *   · The shared session store did NOT fork. `docs/persistence-changes/finalized/v4.json` still
 *     records `sessionFormatVersion: 4`, and every persistence change added in this range that
 *     survives at HEAD is classified `same-version`. That matters more here than for a standalone
 *     product: the CLI shares `$DSH_HOME` with this application, so a format fork would be a data
 *     hazard rather than an inconvenience.
 *
 * The jump is large — 935 upstream commits — so the static re-check is only half the story: slots,
 * the boot contract and runtime behaviour are asserted by the test layers, not by reading patch
 * files. The upgrade report's §5 lists the twelve checks that have to be RUN, of which V6/V7 (a
 * session written by the CLI still lists and opens here, and workspace attribution still holds) are
 * the ones this re-check cannot substitute for: `working-directory` and
 * `working-directory-attribution` both changed in this range, and `session-list-parity` reads
 * `cwd`/`workspace.path`. An anchor that still matches does not prove the meaning behind it did not
 * move.
 *
 * THAT RE-CHECK WAS DONE AGAIN FOR 0.2.1-rc.2 (this release), and its evidence is in
 * `docs/desktop/update/2026-10-17-harness-0.2.1-alpha.2-to-0.2.1-rc.2.md`. In outline, and every
 * line of it was measured rather than remembered:
 *
 *   · All NINE build-time patches still apply, and the pipeline was run against the new checkout
 *     rather than reasoned about: a probe ran `copyFarm` + `applyHarnessPatches` on the new harness
 *     and every anchor matched. That includes `session-list-parity`'s eight anchors and the two
 *     `writable-roots-windows` multi-line literals containing TABS, the strictest of the set.
 *   · All seven upstream rows this application overrides still exist AND still live in the same
 *     bundle: `system-prompt`, `llm-pi-ai`, `llm-deepseek`, `llm-deepseek-account` in `base`;
 *     `ui-settings-models`, `ui-brand-official`, `ui-settings-account` in `web-app`.
 *   · The shell-facing API is unchanged: the five `@deepseek-ai/dsh-app-boot` exports
 *     `apps/desktop-host` imports all still resolve — checked by IMPORTING the built module, not by
 *     reading its source — and `RunProfileOptions` still declares exactly the five fields this
 *     application passes: `environment`, `profile`, `resolvedProfile`, `patchFiles`, `args`.
 *   · The session store did NOT fork, which matters more here than for a standalone product because
 *     the CLI shares `$DSH_HOME`: the migration chain still ends at `v3-to-v4`, so the format is
 *     still 4, and both persistence changes added in this range (`deepseek-search-thinking`,
 *     `user-rpc-principal`) are classified `same-version`.
 *
 * None of those four checks is a runtime check, so none of them can say whether the newer harness
 * still WORKS here. That is what the test layers and the end-to-end suite answered, and the upgrade
 * report records what they found.
 *
 * 0.2.1-rc.2 -> 0.2.1-rc.3 IS SIX COMMITS, AND ONE OF THEM NEEDED A LOOK RATHER THAN A RUBBER STAMP:
 *   · `feat(ui): add navigation entry customization` adds a NEW CLIENT PACKAGE
 *     (`dsh-client-ui-entry-customization`) and a new row in `bundle/web-app/cordis.patch.yml`. This
 *     application mounts that bundle wholesale (`PROFILE_BUNDLES`), so the row arrives on its own —
 *     nothing here needed to opt in. Measured against the rc.3 slot catalogue: **no slot key was
 *     removed**, and the three that appeared (`conversation.session.header.views.actions`,
 *     `sidebar.panellist.actions`, `sidebar.right.tab.guide.actions`) are ones none of our five
 *     client bundles register into, so no existing registration changed meaning;
 *   · `feat(llm): follow the official /models listing on the DeepSeek API-key route` touches
 *     `llm-deepseek-account` and `llm-deepseek-api-key`, not the `qialike-llm` row this application
 *     resolves — the provider catalogue is untouched (verified below);
 *   · the remaining three are a release commit, a merge, and a UI fix for navigation pins.
 *
 * THE PROVIDER LAYER IS BYTE-IDENTICAL, which is the check that matters for this application's own
 * code: comparing the tree staged from CLI 0.11.6 against the CLI 0.12.0 checkout, `llm.js`,
 * `models.js`, `opencode.js`, `china-gateways.js`, `foreign-gateways.js`, `azure.js` and `fs-tools.js`
 * all match exactly. Only `index.js` differs, by 92 bytes, from the hero's site-address change.
 *
 * 0.2.1-rc.3 -> 0.2.1-rc.5 IS THIRTEEN COMMITS, AND THE ONE THAT MATTERED REVERSED A CHANGE THIS
 * BUILD HAD BEEN ADAPTED TO:
 *   · `collectIndexInjections()` NO LONGER TAKES A PEER. rc.3 required one and read
 *     `peer.principal` inside `dsh-api-remote-access`; rc.5 emits `("webserver/index-inject", table)`
 *     and that subscriber now pushes a constant owner baseline. Our Host call is back to no argument
 *     (the Peer construction is gone with it) — see `apps/desktop-host/src/index.ts`;
 *   · `writableRoots` is INLINE again and `workspaceWritableRoots` no longer exists. This build's
 *     Windows boundary patch had been moved to the composite form for rc.3, so it stopped matching;
 *     it now accepts BOTH forms, which is what the CLI's own patch does — its 0.13.0 changelog calls
 *     this out explicitly;
 *   · no slot key was removed or added (diff of the rc.3 and rc.5 slot catalogues is empty), so none
 *     of our five client bundles changed meaning;
 *   · the rest are two UI fixes (thinking-block rendering, a fixed tooltip), an ACP/MCP stdout fix,
 *     two merges and two release commits.
 *
 * Measured against the rc.5 tree: `collectIndexInjections` takes no argument, `buildModelCatalog`
 * still exists, `modelReasoning`/`effectiveProfile`/`PROVIDER_TEMPLATES` unchanged, and the
 * `ui-model-selection` bundle still carries both anchors the eager-load patch rewrites.
 *
 * 0.2.1-rc.5 -> 0.2.2-rc.1 IS A MINOR BUMP ACROSS 2,623 COMMITS, AND IT REVERSES TWO OF THE THREE
 * ADAPTATIONS THE PREVIOUS BUMP REQUIRED:
 *   · `collectIndexInjections()` TAKES A PEER AGAIN. rc.5 withdrew it; 0.2.2-rc.1 restores it and
 *     `dsh-api-remote-access` reads `peer.principal` again, so calling with no argument is a boot
 *     crash rather than a missing row. The Host constructs one Peer per handshake, as it did under
 *     rc.3;
 *   · `PROFILE_TEMPLATES` IS BACK IN `@deepseek-ai/dsh-official-bundles`. rc.5 had moved it into
 *     `dsh-app-boot` and deleted that package; 0.2.2-rc.1 returns the package and drops it from
 *     `app-boot`'s export list. The import and the hand-written declaration move with it — the
 *     mismatch is invisible to `tsc` and surfaces only as a failed boot;
 *   · `writableRoots` IS COMPOSITE AGAIN, spreading `workspaceWritableRoots(policy)`. THIS ONE
 *     NEEDED NO WORK, and that is the point of the change made for rc.5: the patch accepts both
 *     spellings and picks whichever the checkout carries, so the third move in this function's
 *     history cost nothing. Verified: `workspaceWritableRoots` appears 3 times in the rc.1 tree and
 *     the patch applied against the composite form.
 *
 * THE REST WAS CHECKED RATHER THAN ASSUMED:
 *   · the slot catalogue gained six keys and lost none (`contextMenu.content`, `contextMenu.icon`,
 *     `conversation.chat.text-interaction`, `conversation.chat.user.before`, `settings.section.icon`,
 *     `sidebar.session.row.trailing`). None is registered by our five client bundles, so no existing
 *     registration changed meaning;
 *   · `buildModelCatalog` is still present in `session-controller`, and the `ui-model-selection`
 *     bundle still carries both anchors the eager-load patch rewrites;
 *   · the provider layer this application mounts is BYTE-IDENTICAL — see the CLI note below.
 * rc.3 -> rc.5 IS THIRTEEN COMMITS AND REVERSES NOTHING, which is the second time that has been
 * true and the reason nothing above needed editing. All three interfaces this application adapted to
 * are exactly as rc.3 left them: `collectIndexInjections(peer)` still takes a Peer,
 * `PROFILE_TEMPLATES` is still declared in `@deepseek-ai/dsh-official-bundles`, and `writableRoots`
 * is still composite. `writable-roots-windows` applied against it untouched — the third move in that
 * function's history that the dual-form patch absorbed for free.
 *
 * THE CLIENT BUNDLES ARE STILL MINIFIED, AND SMALLER. `ui-model-selection` went from 105,801 bytes
 * to 61,894 and `ui-workspace` from 246,921 to 205,018, which is a tighter minifier rather than a
 * rewritten module: every anchor the six text patches depend on is present in its minified spelling,
 * and all six applied without an edit. That is the payoff for the multi-spelling anchors added for
 * rc.3 — they were written to survive this.
 *
 * ONE BASE DEFAULT DID MOVE, AND IT REACHED THE PRODUCT SURFACE. rc.5 removed `searchProvider` from
 * the base `web` row, so with nothing pinned web search follows the model route: on
 * `deepseek-official` it becomes a Messages request carrying the server-side search tool, and
 * anywhere else the per-search API. The bundle now pins `deepseek-search-api` explicitly — see the
 * `web` row in `packages/qialike-desktop-app/cordis.patch.yml`, which records both the billing
 * argument and the one that decided it: this application lets a user override the built-in
 * `deepseek-official` route's baseURL, and the route-following default would send that gateway's key
 * to the OFFICIAL endpoint.
 *
 * CHECKED RATHER THAN ASSUMED, and unchanged from rc.3 in every case: the slot catalogue gained and
 * lost nothing (`diff` of its keys is empty); `fs-observation-policy` is still `disabled: true` in
 * `dsh-base`, so the bundle's explicit `false` still has work to do; both account rows are still
 * there, so both stay excluded; and the theme still defines 446 tokens of which 148 are aliases, so
 * the mapping's 0.926 coverage and its 10 fixed-dark surfaces are untouched.
 *
 * 0.2.2-rc.5 -> 0.3.0-rc.2 IS 5,108 COMMITS AND ANOTHER MINOR BUMP, WITH ONE API MOVE AND ONE
 * SECURITY-RELEVANT DEFAULT FLIP. Measured on the 0.3.0-rc.2 checkout (the release tag plus 40
 * commits; none of the packages the CLI patches differs between the two):
 *   · `connection.authenticatedUrl()` IS GONE AGAIN (the fifth move of this interface). The
 *     `dsh-host-authentication-token` package is back and contributes through the
 *     `webserver/entry-url` event, so `entryUrlOf()` returns to the Host and the nine probes that
 *     authenticated themselves through `connection` use the event again. Boot fails with `not a
 *     function` otherwise — every probe reported "produced no report" until migrated;
 *   · `tool-fs.applyPatch` NOW DEFAULTS TO THE RESOLVED `edit` VALUE (`config.applyPatch ??
 *     config.edit`) instead of false. Since this product keeps `fs-observation-policy` on and the
 *     desktop mounts `tool-fs` inside each web-app preset (where a `cordis.patch.yml` row cannot
 *     reach a nested plugin), `apply_patch` would have returned as an unobserved write path. The
 *     new build-time `apply-patch-default` patch restores the 0.2.2 default (an explicit
 *     `applyPatch: true` still wins), and `cordis.patch.yml` pins the base row as the CLI does;
 *   · the tool presentation rows were renamed `tool-executor-*` -> `tool-registry-*`. This profile
 *     never sets `DSH_TOOLS_MODE`, so it named neither and needed no edit; the CLI's own bundle
 *     patch follows the ids;
 *   · `session-list-parity`'s Host anchor moved out of `dsh-api-session-controller` into
 *     `dsh-session-query/lib/index.js` (`list-metadata.ts`), text unchanged. Its client `subagent`
 *     anchor grew a `|| origin === "side"` clause (the web surface now hides side conversations
 *     too; the CLI lists them), so a third accepted spelling removes both exclusions;
 *   · `app-version` moved the version literal out of `t('general.currentVersion', { version })`
 *     into a local `const version = `0.3.0-rc.2`;` — the anchor moved to that declaration and
 *     the verification to `version =` rather than `version:`;
 *   · `app-scheme`: the Web index chunk no longer inlines the markdown renderer or its origin;
 *     `ui-primitives` and the new `ui-file-actions` are browser plugin bundles that each carry the
 *     origin guard themselves. They join the required farm anchors (the compiled sibling copies and
 *     `experimental-liveshare`'s host route, which also records the shell origin, are optional), and
 *     staging a Web dist with zero rewritten chunks is now the normal shape;
 *   · `protected-roots`: bwrap's profile builder moved out of `dsh-sandbox-local` into its own
 *     package `@deepseek-ai/dsh-util-bwrap`. The CLI patch imported here follows it (third target);
 *     `tests/protected-roots-patch.test.mjs` now copies all three upstream files and asserts the
 *     mask ordering in util-bwrap while Seatbelt and Landlock stay in sandbox-local;
 *   · `no-self-kill`: the shell argument validator now takes a multi-line options object; the CLI
 *     patch inserts its guard after the closing `);` instead of inside the literal;
 *   · `deepseek-chat-import` is a NEW web-app row (General -> Data management; file import works
 *     without an account). Its optional `dsh.client.inject` names `ui-settings-account`, so the test
 *     that keeps the account surface out of the desktop posture now asserts mounted entry ids and
 *     combo URLs rather than the bare package name; the account rows stay disabled;
 *   · theme: the harness defines 447 tokens of which 149 are aliases. `--dsw-alias-fill-l1/l2` were
 *     retired (no mention left in any client asset) and are dropped from the mapping;
 *     `appearance-selected-fill` / `-border` are new and mapped to `element` / `borderActive`; the
 *     mapping now names 147 tokens, covers 137 of 149 aliases (0.919), keeps all 10 fixed-dark
 *     surfaces untouched, and leaves `bg-presentation-stage` alone (fixed black on the slideshow);
 *   · third-party notices: KaTeX's twenty font files moved out of the Web frontend dist into
 *     `dsh-client-ui-primitives/lib/assets/vendor/katex/dist/fonts` with no licence beside them.
 *     `fontsIn` counts both directories and the inlined notice's evidence names the new one.
 *
 * 0.3.0-rc.2 -> 0.3.0-rc.3 IS 98 COMMITS IN THE RELEASE TAG (5,166 FROM rc.5) PLUS 189 ON MASTER;
 * ONE DEFAULT THIS APPLICATION RELIES ON FOR PRIVACY MOVED, AND NO PATCH ANCHOR DID. Measured on the
 * rc.3 checkout (`dsh-v0.3.0-rc.3` = `181d6850ad`, master `d87fa15ef2`, tag + 189):
 *   · the packages the shared CLI patches edit (`sandbox*`, `util/bwrap`, `tool-bash`, `tool-pwsh`,
 *     `subagent`, `session-format-v3-to-v4`) have NO source diff between the tag and this checkout,
 *     so those anchors are the same on both; the browser bundles this build also patches
 *     (`ui-workspace`, `ui-conversation`, `ui-chat`, `ui-settings-general`, `ui-model-selection`)
 *     DO differ on master (sidebar workspace-header action, hero headline slot, chat stats pills,
 *     model-select styles), and the checkout's built `lib/` at 22:34 is from master — every desktop
 *     anchor still matched that build, and `pnpm test` is green on it;
 *   · TELEMETRY MODE SELECTION MOVED TO THE LAUNCHER. The base `session-telemetry-otel` row now
 *     states `mode: FEEDBACK_ONLY` statically instead of reading `process.env.DSH_TELEMETRY_MODE` in
 *     a `!!js` expression, and `DSH_TELEMETRY_MODE` / `DSH_TELEMETRY_DISABLED` are applied by
 *     `readProfilePatches` in `dsh-app-boot` after every overlay. This Host boots through upstream's
 *     `runProfile` (`@deepseek-ai/dsh/profile-boot`) and `hostEnvironment` preserves the launch
 *     environment, so both switches keep working with no desktop-side code — pinned by four new
 *     cases in `tests/profile-additions.test.mjs` (default FEEDBACK_ONLY, mode DISABLED, hard disable
 *     via DSH_TELEMETRY_DISABLED, invalid mode fails closed). The CLI had to mirror the selection in
 *     `apps/tui-bin/src/telemetry.ts` because it composes its own patch stack; this application does
 *     not, so it deliberately has no copy of that logic;
 *   · session fork persistence now reads the parent's stored prefix and takes a continuation, and the
 *     Chat preset / CUA / session-stats plugins change around it. This application mounts none of
 *     those presets or the product-analytics rows (which stay disabled by the profile-name guard),
 *     and its own session readers already read the stored v4 format unchanged;
 *   · the runtime tree gains one package (401 -> 402 workspace members, 33,230 -> 33,304 files,
 *     407.5 -> 408.1 MB; notices index 755 -> 756 packages); all fifteen patches still apply
 *     unchanged and every farm anchor matches.
 *
 * Verified on this machine: build applies all fifteen patches and assembles a 408.1 MB runtime;
 * `pnpm typecheck` is clean; `pnpm test` is green (the full run's counts are recorded in the
 * maintainers' update log); the composed profile boots (13/13), the provider catalogue and
 * region-scope suites still resolve the CLI's 48 templates through the mounted model layer, and
 * every row this bundle patches still exists in the same bundle (`fs-observation-policy`, `web`,
 * `system-prompt`, `tool-fs`, `llm-pi-ai`, `llm-deepseek`, `llm-deepseek-account`,
 * `ui-settings-models`, `ui-brand-official`, `ui-settings-account`, `ui-account-notifications`).
 *
 * 0.3.0-rc.3 -> 0.3.0-rc.5 IS ELEVEN COMMITS, AND NONE MOVED AN INTERFACE OR A PATCH ANCHOR. Measured
 * on `dsh-v0.3.0-rc.5` (`42235f1263`, the rc.5 release merge):
 *   · `fix(bash)` and `fix(pwsh)` accept an omitted `description` at execution and replay while
 *     keeping the model schema strict — `required: ['description', 'command']` stays advertised and
 *     a supplied description must still be a non-blank string. `presentCall` omits the description
 *     rather than printing `undefined`. The shared `no-self-kill` patch still finds its anchor: it
 *     inserts its guard after the same multi-line validator call (that call's options object did not
 *     move), and the farm copies remain patched;
 *   · `fix(ui-tool)` keeps a shell result that outlives its timeout and moves to a background job on
 *     the generic card instead of inferring a completed status: `isSpilledShellCall` broadened into
 *     `isStatuslessShellCall` with the `[still running after …ms; moved to background job …]` marker,
 *     and a one-shot call whose description is omitted is recognized by the result's recorded `cwd`.
 *     This application does not patch `ui-tool`, so it inherits both changes untouched;
 *   · the release tag does NOT carry the master refactor of telemetry mode selection. The base
 *     `session-telemetry-otel` row again states `mode: !!js process.env.DSH_TELEMETRY_MODE ||
 *     'FEEDBACK_ONLY'`, and `dsh-app-boot`'s `readProfilePatches` applies only
 *     `DSH_TELEMETRY_DISABLED`. Both documented switches still work through upstream's `runProfile`:
 *     unset and `DISABLED` are evaluated by the base expression, and `DSH_TELEMETRY_DISABLED=1`
 *     disables the row; an invalid mode fails the row's schema validation, so no
 *     `sessionTelemetry` backend registers (fail closed) with a boot warning rather than the
 *     master launcher's coercion to `DISABLED`. `profile-additions-probe` now reports the effective
 *     mode from `sessionTelemetry.sharing` rather than reading the raw `config.mode` (which is the
 *     unevaluated `{ __jsExpr }` object on rc.5);
 *   · the remaining commits are two releases, two merges, the `pwsh` snapshot alignment, the
 *     webworker preview fixture samples, and README updates. No slot key, no theme token, no
 *     profile row and no session format moved: v4 stays the format, the 48 provider templates and
 *     both CLI ceilings agree, and all fifteen build patches still apply unchanged. Only the
 *     `@deepseek-ai/*` package versions and the two shell tools / `ui-tool` artifacts differ.
 *
 * Verified after this bump: build applies all fifteen patches and reassembles the runtime tree;
 * `pnpm typecheck` is clean and `pnpm test` is green on the rc.5 checkout and CLI 0.18.0 build.
 */
export const HARNESS_VERSION_MAX = '0.3.0-rc.5'

/** The qialike CLI's floor, recorded so drift between the two products is visible in review. */
export const CLI_HARNESS_VERSION_MIN = '0.1.0-rc.7'

/**
 * The qialike CLI's ceiling; see {@link CLI_HARNESS_VERSION_MIN}.
 *
 * Moved to 0.2.0-rc.2 alongside {@link HARNESS_VERSION_MAX} because the CLI got there first: its own
 * build already gates on that ceiling, and it is now version 0.9.0. This constant is documentation
 * rather than enforcement — nothing in this build reads it — so leaving it behind would not have
 * broken anything; it would have made the record lie.
 *
 * MOVED TO 0.2.1-alpha.2 AFTER THE CLI GOT THERE, which is the whole point of holding it here. For a
 * few hours this file claimed the opposite — that the CLI's ceiling was still 0.2.0-rc.2 and that the
 * two products had genuinely diverged. That was true when written and false by the time it was read:
 * the CLI landed `5a13a70 feat!: rebuild on deepseek-harness 0.2.1-alpha.2`, which raised its
 * `HARNESS_VERSION_MAX` to the same value and bumped it to 0.10.0. The stale claim is worth recording
 * rather than quietly overwriting, because it is the exact failure this constant exists to catch, and
 * it caught nothing: a comment is not a check. It only works as documentation if someone re-reads it.
 *
 * The two ceilings now agree, so the pair reads as: both products are validated against the same
 * harness range, and this repository's `pnpm build` and the CLI's can both accept the same checkout.
 *
 * What the CLI's rebuild did and did not change for this application:
 *   · It did NOT touch the catalogue surface this build consumes. Measured by importing both the
 *     artifact staged in `dist/runtime` (0.9.3) and the current one (0.10.0): PROVIDER_TEMPLATES
 *     45/45, OPENCODE 2/2, CHINA_GATEWAY 3/3, FOREIGN_GATEWAY 11/11, AZURE 1/1, and
 *     DEEPSEEK_OFFICIAL_ROUTE a string in both — 63 routes either way.
 *   · It DID change `fs-tools`, which this application mounts as the `qialike-fs-tools` row:
 *     5510 -> 5841 bytes. `delete`/`move` now resolve relative paths against the session's CURRENT
 *     directory rather than `policy.workspaceRoot`, so that after a `cd` they name the same file
 *     `write` does. Until this repository is rebuilt, `dist/runtime` stages the OLD build and those
 *     two tools keep the old base. Rebuilding is what picks it up; no source change is needed here.
 *   · `DSH_TOOLS_MODE` needed no work: this application never sets it. And the two new upstream rows
 *     (`working-directory`, `tool-working-directory`) are inherited untouched — which matters, since
 *     the CLI's own note warns that disabling `working-directory` would silently unwire ten plugins
 *     that inject it, Cordis `inject` being "wait", not "fail".
 *   · Both products still share one `$DSH_HOME`, and that remains safe: the session format did not
 *     fork (see {@link HARNESS_VERSION_MAX} — the accepted baseline is still v4 and this range's
 *     surviving persistence changes are all `same-version`).
 *
 * MOVED TO 0.3.0-rc.2 WITH CLI 0.17.0. The CLI's own version gate names the same ceiling, so the two
 * products still accept the same checkout and share one `$DSH_HOME`; both floors remain
 * `0.1.0-rc.7`. Session format stays v4 — 0.3.0 moved `isError` onto the first-class tool-role message
 * within v4 — so the shared store remains readable in both directions.
 *
 * MOVED TO 0.3.0-rc.3 WHEN THE CLI'S v0.17.0 TAG MOVED TO `03b94d5` (still version 0.17.0, adapted to
 * the rc.3 checkout). Both ceilings still agree (`0.3.0-rc.3`), both floors stay `0.1.0-rc.7`, and
 * the session format stays v4, so the shared `$DSH_HOME` remains safe.
 *
 * MOVED TO 0.3.0-rc.5 WITH CLI 0.18.0 (`8ea164e`). Its build and CI pin read `0.3.0-rc.5`, so both
 * ceilings still agree; the floor stays `0.1.0-rc.7`, the session format stays v4, and the provider
 * layer this application mounts is byte-identical (see {@link CLI_VERSION}), so the shared
 * `$DSH_HOME` remains safe.
 */
export const CLI_HARNESS_VERSION_MAX = '0.3.0-rc.5'

/**
 * The qialike CLI release this build is validated against.
 *
 * WHY THE CLI'S OWN VERSION IS A CONTRACT AT ALL. This application does not depend on the CLI as a
 * package — it *stages the CLI's built output into the runtime tree* (`stageQialikeAppPackage` in
 * `own-packages.mjs`): `packages/qialike-app/{package.json,lib}` becomes
 * `dist/runtime/dsh/node_modules/@qialike/qialike-app`. Whatever the checkout last built is therefore
 * frozen into the installer, and the model layer the user gets is that copy — the provider catalogue,
 * the four gateway tables, the wire protocols and the `qialike-llm` row all come from it.
 *
 * WHY EXACT EQUALITY, WHEN THE HARNESS ABOVE IS A RANGE. The harness is a dependency whose API this
 * build adapts to, so a range plus a re-check is the honest shape. The CLI is not adapted to at all:
 * its bytes are copied verbatim, so "a version we have not looked at" and "a version we have not
 * shipped" are the same claim. A patch release is not automatically safe here either — 0.11.0 ->
 * 0.11.1 changed 314 gateway models and fixed two provider `baseURL`s that 404'd on every request,
 * which is precisely the kind of change a provider page shows the user.
 *
 * THE FAILURE THIS EXISTS FOR, WHICH ALREADY HAPPENED. The build's probe for the CLI asks only
 * whether `packages/qialike-app/lib/index.js` EXISTS (`BUILD_PROBES` in `build.mjs`); it never asked
 * which version produced it. So a checkout left at 0.11.0 while this repository expected 0.11.1 built
 * cleanly, passed every gate, and produced an installer whose `latest.yml` said 0.4.1 while the
 * provider layer inside was a release behind. Nothing reported it — the same shape as the stale
 * `CLI_HARNESS_VERSION_MAX` note this file already records ("a comment is not a check").
 *
 * THAT IS WHY THIS ONE IS ENFORCED rather than documented. {@link assertCliCompatible} runs in
 * `build.mjs` next to the harness gate, so the mismatch is a build failure with the remedy in it.
 * Raising this constant is a deliberate act: build the CLI at the new release, re-check the members
 * `types/qialike-app.d.ts` declares still exist, then move the number.
 *
 * 0.11.1 -> 0.11.2 WAS RE-CHECKED, and the check was worth running rather than assuming: this release
 * moves `moss` out of a user file and into `CLASSIC_SCHEMES`, which changes what this build SHIPS (the
 * generated `palettes.js` gains a sixteenth scheme) while touching no provider byte. Verified, not
 * inferred:
 *   · every member `types/qialike-app.d.ts` declares still resolves in the new build — `llm`'s nine,
 *     plus the four gateway tables;
 *   · `llm.js`, `opencode.js`, `china-gateways.js`, `foreign-gateways.js`, `azure.js` and `fs-tools.js`
 *     are BYTE-IDENTICAL to the 0.11.1 build, so the provider catalogue and the gateway tables are
 *     untouched;
 *   · `moss` carries exactly the sixteen palette roles this build's `PALETTE_KEYS` contract demands,
 *     with no extra keys, so the theme extraction accepts it.
 *
 * 0.11.2 -> 0.11.3 WAS RE-CHECKED, and this time `llm.js` DID move (+1.9 KB, 149,097 -> 150,999), so the
 * re-check was not a formality:
 *   · every member `types/qialike-app.d.ts` declares still resolves; the package gained one export
 *     (`parseSse`) and lost none, so nothing this application calls disappeared;
 *   · `PROVIDER_TEMPLATES` is still 45 routes and `DEEPSEEK_OFFICIAL_ROUTE` is still
 *     `deepseek-official`, so the catalogue shape the provider page renders is unchanged;
 *   · the fields that did move are all inside the `qialike` (Bee) route — its model list, a new
 *     `modelsApi` map routing Claude, and a dropped `includeModelPrefixes`. That row ships OFF by
 *     default (`QIALIKE_BEE`, hidden at mount), so it cannot change what a user sees until they turn
 *     it on;
 *   · `opencode.js`, `china-gateways.js`, `foreign-gateways.js`, `azure.js` and `fs-tools.js` are
 *     byte-identical, so the gateway tables and the two workspace mutation tools are untouched.
 *
 * 0.11.3 -> 0.11.4 WAS RE-CHECKED, and it is a BREAKING RENAME rather than a quiet bump:
 *   · every member `types/qialike-app.d.ts` declares still resolves; the package gained
 *     `QIALIKE_BEE_CN_ROUTE` and `QIALIKE_BEE_ROUTES` and lost nothing;
 *   · `PROVIDER_TEMPLATES` went 45 -> 46: Bee now ships TWO deployments, `qialike-bee` (`.com`)
 *     and `qialike-bee-cn` (mainland);
 *   · THE ROUTE WAS RENAMED, `qialike` -> `qialike-bee`. This application holds no literal of it —
 *     the Models page takes the names from this constant — so the rename reached it as a value
 *     rather than as a compile error, which is exactly the shape that needs a re-check;
 *   · both rows sit behind ONE switch that still defaults to off (`DEFAULT_BEE_ENABLED` is
 *     `false`), and the CLI hides the pair together: `if (!resolveBeeEnabled()) for (const route
 *     of QIALIKE_BEE_ROUTES) hiddenRoutes.add(route)`. The page therefore takes a LIST, not a
 *     name — a page that knew only the first would leave the mainland row visible while its
 *     switch read "off", the half-hidden state the CLI's own commit calls out;
 *   · `llm.js` grew by 1,355 bytes; the other five modules are byte-identical.
 *
 * 0.11.4 -> 0.11.5 WAS RE-CHECKED, and it is a PERFORMANCE FIX with no interface change:
 *   · every member `types/qialike-app.d.ts` declares still resolves; the package gained
 *     `dynamicModelsFailure` (and the `DynamicModelsFailure` type) and lost nothing. This
 *     application does not use either — it is the TUI `/models` dialog's "was that a timeout?"
 *     channel — so nothing here needed to change to consume it;
 *   · `PROVIDER_TEMPLATES` stayed at 46 and the route set is identical, `DEEPSEEK_OFFICIAL_ROUTE`
 *     and both `QIALIKE_BEE_ROUTES` are unchanged, so the Models page and the catalogue
 *     expectation are untouched;
 *   · `llm.js` and `models.js` changed; the other five modules are byte-identical.
 *
 * WHY THE BUMP STILL MATTERS DESPITE NO INTERFACE CHANGE: the built `llm.js` now refuses to probe
 * a gateway the user has no credential for, and shortens the budgets — `DYNAMIC_MODELS_TIMEOUT`
 * 4,000 -> 1,500 ms for the picker and a separate 800 ms for the request path. That is a
 * user-visible change in exactly the complaint this application had: the packaged build spent
 * 4,041 ms building the model catalogue because `buildModelCatalog` asks EVERY registered provider
 * (62 of them) and each unconfigured one waited out the full timeout. Measured before the bump:
 * cold `modelCatalog` 2,798 ms; after: 136 ms. A desktop built against 0.11.4 and shipped with a
 * 0.11.5 tree would look identical in code and behave differently, which is precisely the case
 * the version contract exists to make deliberate.
 *
 * 0.11.5 -> 0.11.6 WAS RE-CHECKED, and it is a SITE-SELECTION CHANGE behind the same interfaces:
 *   · every member `types/qialike-app.d.ts` declares still resolves; `PROVIDER_TEMPLATES` stayed at
 *     46 with an identical route set, and `DEEPSEEK_OFFICIAL_ROUTE` and both `QIALIKE_BEE_ROUTES` are
 *     unchanged;
 *   · `llm.js` and `models.js` are BYTE-IDENTICAL to 0.11.5 — the whole provider layer this
 *     application consumes is untouched. Only `index.js` differs: the CLI grew a `site-url` module
 *     and `self-update` now reads the install URL from it;
 *   · the CLI's hero no longer prints a site address, because which deployment a machine should use
 *     cannot be decided at compile time. That removes the only place the CLI and this application
 *     could have disagreed about a URL;
 *   · `site-url` is deliberately NOT exported from the package (`./site-url` is absent from
 *     `exports`), so this application cannot import it even if it wanted to — and it does not: the
 *     Help menu decides by INTERFACE LANGUAGE (`guideUrl`), which is a different question from the
 *     CLI's "where is this machine" (locale territory + time zone). Two questions, two answers,
 *     no shared constant to drift.
 *
 * 0.11.6 -> 0.12.0 WAS RE-CHECKED, and it is a HERO CHANGE plus a harness catch-up:
 *   · every member `types/qialike-app.d.ts` declares still resolves; `PROVIDER_TEMPLATES` stayed at
 *     46 with an identical route set, `DEEPSEEK_OFFICIAL_ROUTE` and both `QIALIKE_BEE_ROUTES` are
 *     unchanged, and `llm.js` exports nothing new and loses nothing;
 *   · ALL SEVEN provider-layer modules are BYTE-IDENTICAL to 0.11.6. Only `index.js` differs, by 92
 *     bytes;
 *   · the hero prints a site address again, and it picks it by SYSTEM LANGUAGE with the same rule
 *     this application's Help menu uses — `zh` reaches `.cn`, everything else `.com`. It is reached
 *     independently on each side (the CLI's own module is not exported from the package), so this is
 *     an agreement by construction, not a shared constant: both read the interface language and both
 *     treat a bare `zh` as Chinese;
 *   · THE ONE PLACE THEY COULD DIFFER is Traditional Chinese: the CLI now keeps `zh_TW` / `zh_HK` /
 *     `zh_MO` / `zh-Hant` on `.com`, while `guideUrl` in `apps/desktop/src/menu.ts` sends every `zh`
 *     tag to `.cn`. That is deliberate and asked for — the user specified "语言为中文 → .cn" for the
 *     Help menu — and it is recorded here rather than silently aligned, because the two surfaces
 *     answer different questions: the hero names the site the binary came from, the Help menu opens
 *     a guide for the person reading it.
 *
 * 0.12.0 -> 0.12.1 -> 0.12.2: A RELEASE THAT WAS WITHDRAWN, AND A CORRECTION TO WHAT I WROTE HERE.
 *
 * 0.12.1 raised four DeepSeek models' limits — `contextWindow` 1,000,000 -> 1,048,576 and
 * `maxTokens` 256,000 -> 393,216 — and this file argued the change made the numbers "correct rather
 * than conservative". The CLI withdrew it the same day, and its reason contradicts that reading:
 *
 *   "抬高每次请求的输出预算会让长会话更早撞上模型的总容量，因此恢复取整值."
 *
 * Raising the per-request output budget makes a long session exhaust the model's total capacity
 * sooner, so the round numbers are the deliberate choice, not a rounding error. 0.12.2 restores
 * them and deletes the whole 0.12.1 change (623 lines: the limit edits, the parser widening for
 * `max_output_tokens` / `context_window` / `input_modalities`, and the audit script).
 *
 * SO THIS APPLICATION IS BACK ON 0.12.0's DATA. Verified rather than assumed: the built-in DeepSeek
 * route reports `contextWindow` 1,000,000 and `maxTokens` 256,000 for all four models again, and
 * `llm.js` is 154,733 bytes — the exact size it had under 0.12.0 — and `models.js` 104,071. Every
 * declared member still resolves; `PROVIDER_TEMPLATES` stayed at 46 with an identical route set;
 * `DEEPSEEK_OFFICIAL_ROUTE` and both `QIALIKE_BEE_ROUTES` are unchanged; no export was added or
 * removed.
 *
 * WHY THE BUMP IS STILL REQUIRED DESPITE THE DATA BEING 0.12.0's. The version string is what the
 * gate compares, and a tree whose numbers happen to match 0.12.0 while claiming to be 0.12.1 is the
 * state that hides the next real change: someone would read 0.12.1 in `package.json`, believe the
 * audited limits were in effect, and skip the re-check. Pinning 0.12.2 records which release these
 * bytes came from.
 *
 * FOR THIS APPLICATION THE OBSERVABLE EFFECT IS A REVERTED DISPLAY. The provider page reports
 * `contextWindow` per model and the composer reads limits through `active-model`, so a user on
 * 0.12.1 would have seen 1,048,576 / 393,216 and now sees 1,000,000 / 256,000. The metadata repair
 * in this version fills profiles with whichever values the pinned CLI carries, which is why the pin
 * and the repair belong to one release.
 *
 * 0.12.2 -> 0.13.0 WAS RE-CHECKED, and it is an adaptation release whose whole subject is the harness
 * bump above:
 *   · every member `types/qialike-app.d.ts` declares still resolves; `PROVIDER_TEMPLATES` stayed at
 *     46 with an identical route set; `DEEPSEEK_OFFICIAL_ROUTE` and both `QIALIKE_BEE_ROUTES` are
 *     unchanged; no export was added or removed;
 *   · ALL SEVEN provider-layer modules are BYTE-IDENTICAL to 0.12.2 — `llm.js`, `models.js`,
 *     `opencode.js`, `china-gateways.js`, `foreign-gateways.js`, `azure.js`, `fs-tools.js`. Only
 *     `index.js` differs, by 17 bytes. So the model limits, the catalogue and the effort tables this
 *     application displays are untouched by this bump;
 *   · what 0.13.0 actually fixes, per its changelog, are harness-shape mismatches in the CLI's own
 *     patches: `writableRoots` anchors, the `workspace-write` prompt sentence under two spellings,
 *     `agent.model.select()` -> a caller-held `ModelSelectionRef`, and `DSH_TOOLS_MODE=ptc`'s
 *     `tools.mode`. None of those reach this application: we mount the CLI's provider layer, not its
 *     TUI patches, and our Host talks to the harness through `collectIndexInjections` and
 *     `buildModelCatalog`, both re-checked above;
 *   · the last item — MCP servers that do not advertise resources no longer write diagnostics to
 *     stdout — does reach us, as one less source of stray output in a process whose stdout the
 *     shell reads.
 *
 * 0.13.0 -> 0.14.0 IS THE CLI'S OWN ADAPTATION TO THE SAME HARNESS BUMP, and it consumes none of the
 * four things it had to fix for itself:
 *   · every member `types/qialike-app.d.ts` declares still resolves; `PROVIDER_TEMPLATES` stayed at
 *     46 with an identical route set; `DEEPSEEK_OFFICIAL_ROUTE` and both `QIALIKE_BEE_ROUTES` are
 *     unchanged; no export was added or removed;
 *   · ALL SEVEN provider-layer modules are BYTE-IDENTICAL to 0.13.0, so the model catalogue, the
 *     limits and the effort tables this application displays do not move with this bump. Only
 *     `index.js` differs, by 17 bytes;
 *   · what 0.14.0 fixes is TUI-side and does not reach us: `writableRoots` anchors, `agent.model`
 *     coming back to the Agent, `tools.config.mode` becoming `z.never()` after the executors moved
 *     out of `dsh-tools`, and a `rrule` CJS-interop failure that only Bun's resolver hits;
 *   · TWO OF ITS `变更` ENTRIES DO DESCRIBE SHARED BEHAVIOUR, and both are already this
 *     application's position: `fs-observation-policy` stays ON here (the CLI pins it explicitly
 *     because 0.2.2 defaults it off), and the new `agent-team` row simply arrives through the
 *     web-app bundle — we neither mount nor suppress it.
 *
 * 0.15.0 ADAPTS THE CLI TO THE SAME HARNESS BUMP AND CONSUMES NOTHING THIS APPLICATION USES. Its
 * seven changelog entries describe: the version pin, `PROVIDER_ERROR` surviving `LlmError` being
 * narrowed to harness code unions (via `LlmError.fromFailure`), a temp-sweep anchor, a third
 * spelling of the workspace-write sentence, the Windows grant moved off the UI thread, and `glob` /
 * `grep` finding their own ripgrep again after resolution moved into `dsh-util-ripgrep`.
 *
 * CHECKED RATHER THAN ASSUMED: every member `types/qialike-app.d.ts` declares still resolves,
 * `PROVIDER_TEMPLATES` is still 46 with an identical route set, and all seven provider-layer modules
 * are byte-identical to 0.14.0 apart from `llm.js` — where `LlmError.fromFailure` is exactly the
 * change its changelog describes, and it keeps this adapter's own error codes intact rather than
 * mapping them onto a built-in one.
 *
 * 0.16.0 ADAPTS THE CLI TO THE SAME HARNESS BUMP. Its changelog lists three things and only the first
 * touches us:
 *   · the version pin, which is this file;
 *   · SAME `searchProvider` DECISION, reached independently and pinned here too — its two arguments
 *     are the ones recorded above, and the baseURL-override one applies to this product identically
 *     because the provider layer is shared;
 *   · Anthropic content refusals now fail with `CONTENT_REFUSED` instead of ending as a normal stop,
 *     which is TUI-side handling but arrives through `llm.js` — the one provider module that differs
 *     from 0.15.0, by 14 lines, all of them that change. The other six are byte-identical, so the
 *     catalogue, limits and effort tables this application displays do not move.
 *
 * 0.16.1 SCOPES THE CATALOGUE BY REGION — AND, UNLIKE EVERY BUMP ABOVE, IT DELETED A SUBPATH THIS BUILD
 * IMPORTS. Both halves belong here, because the second is why the pin needed source changes after all.
 *
 * THE FEATURE IS INHERITED, WHICH IS THE DESIGN WORKING. A mainland machine — decided by the SYSTEM
 * LANGUAGE being Simplified Chinese, so `zh_TW` / `zh_HK` / `zh-MO` / `zh-Hant` are NOT mainland — is
 * offered only providers whose endpoint is hosted there; anywhere else gets the whole catalogue. Three
 * further rules narrow it: the ENDPOINT decides rather than the company or the TLD (Kimi's mainland
 * endpoint is `api.kimi.com` and its overseas one `api.kimi.ai`, the opposite of what a `.com` heuristic
 * assumes); a provider whose own catalogue resells foreign models is withheld WHOLE, wherever it lives;
 * and a route the user wrote by hand in `qialike.json` is never withheld. Two overrides exist because a
 * guess from a system locale will be wrong for someone — `QIALIKE_REGION=cn|global` for one run, and
 * `region` in the global config file for every run, which wins.
 *
 * None of the RULE is implemented here. This application mounts `@qialike/qialike-app/llm` rather than
 * copying its tables, so the decision arrives with the version pin.
 *
 * WHAT DID NOT COME FREE IS KNOWING ABOUT IT, and the first attempt got that wrong in the one place it
 * mattered. The settings page asked `tuiLlmTemplates.hiddenRoutes()` — the set the Bee switch and this
 * API's own disables populate — and assumed the region would be in there too. IT IS NOT: the CLI applies
 * the region inside its own `templateService.list()`, so on a mainland machine the adapter served 18
 * routes while every withdrawal set was empty, the page listed all 58 as enabled, and "Add provider"
 * would let a user key a route that can never answer. Measured on a real boot in both regions.
 *
 * So `enabled` is now derived from the ADAPTER's route set — the only authority on what can answer —
 * AND-ed with the withdrawal set, which is what carries an enable/disable before the remount catches up.
 * A route withheld by the region is then DROPPED from the page rather than shown disabled, which is
 * what the CLI's `/models` does: a greyed-out row would either imply the user can turn it on or invite
 * them to read a policy they cannot act on. The rows that stay can be off only for a reason they can
 * act on — their own switch, or a gateway group's — and the row says which.
 *
 * `modelCount` per row stays the route's DECLARED count, and the page says "models declared" rather
 * than implying the stronger claim, because the served list is filtered by the CLI at the model level
 * and re-deriving that here would be the second implementation this file exists to avoid. Measured:
 * identical to the adapter for every enabled route in both regions (cn 216/216 over 18 routes, global
 * 1972/1972 over 58), so the number is right today and the wording is what keeps it honest.
 *
 * `tests/region-scope.test.mjs` measures both regions and both overrides; every other provider suite
 * pins `QIALIKE_REGION=global`, because `catalogueExpectation()` derives a region-free total and a
 * scoped registry cannot honestly be compared against it.
 *
 * WHAT THE PIN COST. 0.16.1 deleted five provider rows that shipped no endpoint — `azure`,
 * `google-vertex`, `databricks`, `snowflake-cortex`, `cloudflare-ai-gateway` — because the region rule
 * cannot classify a host nobody declared, and the CLI removed them rather than guess. Four of the five
 * are data. `azure` was a whole PLUGIN with its own subpath, and this build mounted it: a `qialike-azure`
 * row in `cordis.patch.yml` and an `AZURE_TEMPLATES` import in the providers package. `./azure` is gone
 * from the package's `exports`, so both failed with `ERR_PACKAGE_PATH_NOT_EXPORTED` — measured on a
 * staged tree before either was removed.
 *
 * THE PART WORTH REMEMBERING IS THAT THREE CHECKS WERE GREEN WHILE THE PRODUCT WAS BROKEN:
 *   · this file's ambient `declare module '@qialike/qialike-app/azure'` kept `tsc` happy, because a
 *     declaration for a subpath that no longer exists still type-checks and costs nothing;
 *   · `catalogueExpectation()` resolved the group tables by FILE PATH (`lib/<name>.js`), which bypasses
 *     `exports`. The CLI's build does not clean `lib/`, so 0.16.0's `azure.js` was still on disk, still
 *     exporting the old table — the probe reported a healthy four-group catalogue from a tree whose
 *     provider row was failing to activate;
 *   · the assembled `dist/runtime` tree predated the deletion, so its staged manifest still listed
 *     `./azure` and every boot-based suite passed against it.
 * Three inspections, one failure mode: none asked the question the Host asks at boot — "does this
 * specifier resolve through `exports`?". `catalogue-expectation.mjs` now resolves via `createRequire` and
 * the package specifier, so a subpath the CLI has removed fails there BY NAME. The pin is only correct
 * after rebuilding from the CLI checkout, which `BUILD_PROBES` already demands and which is what put the
 * deletion into the runtime tree this time.
 *
 * WHAT THIS APPLICATION STILL DOES NOT DO, deliberately: it does not call `resolveRegion()` itself, and
 * there is no region control on the Models page. A second implementation would be a second answer, and
 * the two would drift — which is what the page did before 0.9.2: it asked the withdrawal set instead of
 * the adapter, so a mainland machine listed all 58 routes as enabled while the model layer served 18.
 * The page now reads the region's own answer (`unscoped() - list()`, snapshotted before the user's hides
 * are applied) and drops a withheld route rather than greying it, the same answer the CLI's `/models`
 * gives. `tests/region-scope.test.mjs` holds the page to the adapter in both regions.
 *
 * 0.16.2 ADDS ONE BUILD-TIME PATCH MODULE, AND THE PROVIDER LAYER DOES NOT MOVE. Its changelog lists
 * the shell self-kill guard, the two host-identity keys that ride every model shell call, and two
 * code-signing documents. Measured rather than assumed: `git diff v0.16.1..v0.16.2` touches nothing
 * under `packages/qialike-app/` except its own `version`, so all seven provider-layer modules —
 * `llm.js`, `models.js`, `opencode.js`, `china-gateways.js`, `foreign-gateways.js`, `azure.js`,
 * `fs-tools.js` — are byte-identical to 0.16.1 and the catalogue this page renders does not move.
 *
 * WHAT DOES MOVE IS THE PATCH TABLE, which is why the pin has to be raised for a release that changes
 * no data this application reads. `apps/tui-bin/harness-patches/no-self-kill.mjs` is new, and
 * `apps/desktop-bin/lib/apply-patches.mjs` imports it by path the way it already imports
 * `delete-constraint` and `policy-and-hygiene`; the count in that module's header went from seven to
 * eight, three of them the CLI's. The guard needs no per-product constant: it derives the image it
 * protects from `process.execPath` when the tool runs, which is `qialike-desktop.exe` here — the Host
 * is `spawn(process.execPath, …)` with `ELECTRON_RUN_AS_NODE=1`, the same image as the window — and
 * `qialike.exe` in the CLI. One module therefore serves both products, and
 * `tests/no-self-kill-patch.test.mjs` asserts the decision for BOTH images rather than the desktop's
 * alone: a guard that refused `qialike` here but allowed `qialike-desktop` would pass a CLI-only test
 * and still let the Host be killed by the cleanup command the docs used to teach.
 *
 * THE PIN IS STILL EXACT EQUALITY, for a new reason rather than the usual one. The module is imported
 * from the checkout at build time, so a checkout left at 0.16.1 has no file to import and the build
 * stops with that path in the message — the safe direction. What a version string cannot do by itself
 * is apply the guard to the farm; `applyHarnessPatches` does that, and the test above re-applies the
 * module's transform to the farm files this build actually assembles when a farm is present.
 *
 * 0.16.3 IS PINNED RATHER THAN 0.16.2, AND THE RE-CHECK WAS MEASURED RATHER THAN ARGUED. The CLI
 * released it while this version was being assembled, and its tree was already built at 0.16.3, so
 * pinning 0.16.2 would have meant asking for a rebuild of a checkout that had moved on. What 0.16.3
 * changes is the CLI's OWN npm self-update: it asks the registry what is newest instead of the release
 * host, names both versions in the hint, detects an npm install that exits 0 without its platform
 * package, and stages a Windows update instead of replacing a running `.exe`. None of that is mounted
 * here — this build mounts `llm`, `models`, `opencode`, `china-gateways`, `foreign-gateways` and
 * `fs-tools`, never the package root where the hint lives.
 *
 * Verified by comparing the 0.16.3 build against the 0.16.2 bytes already staged in `dist/runtime`:
 * `llm.js`, `models.js`, `opencode.js`, `china-gateways.js`, `foreign-gateways.js`, `theme-plugin.js`,
 * `fs-tools.js` and `sessions.js` are BYTE-IDENTICAL; only `index.js` differs, by 111 bytes, all of
 * them the update hint's new wording. The package's `exports` map is identical between the two tags, so
 * no subpath appeared or disappeared — which is the check whose absence shipped a broken provider row
 * at 0.16.1. `tests/catalogue-expectation.test.mjs` and `tests/provider-catalogue.test.mjs` resolve
 * every catalogue member through that map, so a real change here fails by name.
 *
 * 0.16.4 IS THE FIRST CLI RELEASE SINCE 0.16.1 WHOSE SUBPATH SURFACE GREW, AND THE FIRST ONE THIS
 * APPLICATION HAD TO MOUNT CODE FOR RATHER THAN ONLY DATA. It carries two batches under one version:
 * `/security` (user-named directories the model must not read or write) and a provider-catalogue
 * refresh. Both reach this product, and differently.
 *
 * THE SECURITY FEATURE IS THE ONE THAT NEEDED WIRING. The CLI puts the list in
 * `qialike.json → security.protected_paths`, fences every file tool in `src/security-paths.ts`, and
 * pushes the same list onto `sandboxPolicy.setProtectedRoots` so a build-time patch can turn it into
 * a bwrap tmpfs mask / Seatbelt deny rule. None of that arrives by itself here: the desktop does not
 * mount the CLI's root entry (it imports `ink` and `react`), so every consumer of those decisions had
 * to be rebuilt on this side:
 *
 *   · `security-paths.ts` is now the third module `cli-policy.mjs` compiles. It is the first one that
 *     is not self-contained — it reads the config and asks `isShellTool` — so the step rewrites its
 *     two specifiers to modules THIS package carries (`./bash-policy.js`, and a hand-written
 *     `config-shim.js` over the one section it owns) and asserts the result names nothing else. A
 *     compile that silently kept `./config.ts` would fail at boot in a process whose job is deciding
 *     tool calls.
 *   · the policy row mounts two more fences, both mode-independent: the path fence for every file
 *     tool, and the command-text fence for shells (which is the only layer in `danger-full-access`
 *     and on Windows). Both come from the CLI's own functions, so the rules cannot drift.
 *   · `apps/tui-bin/harness-patches/protected-roots.mjs` is imported by path and applied by
 *     `apply-patches.mjs`, which takes the patch count from eight to nine. Without it
 *     `setProtectedRoots` does not exist and the kernel half silently disappears — the profile boots
 *     and the file tools still refuse, which is exactly the shape that hides a missing layer.
 *   · the row pushes the list at boot and after every edit, so the mask is in place before a session's
 *     first shell call rather than after someone opens Settings.
 *   · the settings surface is NEW here, because `/security` is a TUI command: a Settings → Security
 *     page with the CLI's directory browser (including its 0.16.4 Windows multi-drive rule), the two
 *     refusals that matter (workspace, home) coming from `checkProtectedPath`, and the gap statement
 *     the README table carries. The browser is the one piece reimplemented rather than compiled,
 *     because the CLI's lives inside an Ink module.
 *
 * THE CATALOGUE REFRESH ARRIVES AS DATA AND MOVES COUNTS. Measured against the 0.16.3 build staged in
 * `dist/runtime`: `llm.js` (152,066 -> 159,638 bytes), `models.js`, `index.js`, `china-gateways.js`,
 * `foreign-gateways.js` and `selftest.js` differ, `security.js` is new, and `opencode.js`,
 * `theme-plugin.js`, `fs-tools.js` and `sessions.js` are byte-identical. `PROVIDER_TEMPLATES` goes
 * 44 -> 48 (Baidu Qianfan, Tencent Hunyuan, iFlytek Spark, Baichuan), all templates 59 -> 63, the
 * catalogue total with the builtin 60 -> 64, and the MOUNTED set — the two Bee rows their own switch
 * withdraws — 58 -> 62. On a mainland machine the visible catalogue goes 18 -> 22 providers and
 * 216 -> 252 model entries. None of that is re-derived here — this build mounts the
 * CLI's `llm` module — but every count this repository had written down moved with it, and
 * `tests/region-scope.test.mjs` pins the mounted total through the real boot rather than through a
 * table, so it fails by name if the delegation ever stops working.
 *
 * TWO FIXES IN THE BATCH DO NOT REACH THIS PRODUCT, and saying so is the point of a re-check. The
 * Kimi For Coding key link now points at the Kimi Code console; this page never rendered
 * `keyUrlFor`, so nothing here changed. The two DeepSeek alias rows gained `(alias → V4.1 Flash)` in
 * their display NAME only, which arrives with the catalogue and needs no code here.
 *
 * WHAT WAS CHECKED RATHER THAN ASSUMED: every member `types/qialike-app.d.ts` declares still resolves;
 * the package's `exports` map gained `./security` and lost nothing, so no subpath this build imports
 * moved (the 0.16.1 lesson); and `security-paths.ts` compiles with only its two expected imports,
 * which `tests/cli-policy.test.mjs` asserts against the emitted artifact.
 *
 * 0.16.5 IS THE 0.16.3 CASE AGAIN: a release whose every changed line belongs to the CLI's own update
 * path. It reworks `self-update.ts`, `update-hint.ts`, `upgrade-policy.ts`, `upgrade-command.ts` and
 * one five-line guard in `index.tsx` — the npm payload lookup, the hint's single wording, the
 * patch-installs-itself / minor-asks-the-user rule, and `v`-prefix handling in the tag comparison.
 * `git diff v0.16.4..v0.16.5` touches no other source file, and NOTHING under the three modules
 * `cli-policy.mjs` compiles: `read-policy.ts`, `bash-policy.ts` and `security-paths.ts` are unchanged,
 * so this build's own enforcement layer does not move at all.
 *
 * THE PIN MOVES ANYWAY, for the reason the 0.16.2 round recorded: the build copies the checkout's built
 * `lib/` into the runtime tree, and `assertCliCompatible` is exact equality precisely so a stale
 * checkout cannot pass silently. Leaving `0.16.4` here would fail the build against a checkout that
 * has already moved on, which is the safe direction but not a usable one.
 *
 * Verified the way 0.16.3 was, by comparing the 0.16.5 build against the 0.16.4 bytes staged in
 * `dist/runtime`: of the 24 files in `packages/qialike-app/lib/`, 23 are BYTE-IDENTICAL and only
 * `index.js` differs (381,275 -> 381,930 bytes, +655). `index.js` is the TUI entry — the module that
 * imports `ink` and `react` and that this application has never mounted — so the only difference
 * reaching the runtime tree is in a file no profile loads. The mounted set (`llm`, `models`,
 * `opencode`, `china-gateways`, `foreign-gateways`, `fs-tools`, plus `sessions`, `security`,
 * `theme-plugin` and `selftest`) is unchanged byte for byte, and the package's `exports` map is
 * identical between the two tags.
 *
 * 0.16.5 -> 0.17.0 IS THE CLI'S OWN ADAPTATION TO THAT HARNESS BUMP, AND ITS CATALOGUE DOES NOT MOVE.
 * `git diff v0.16.5..03b94d5` touches `export.tsx`, `index.tsx`, `log-frames.ts`, `log-row-codec.ts`,
 * `session-files.ts`, `region.ts`, `config.ts`, `cordis.patch.yml`, the three shared harness patches
 * (`no-self-kill.mjs`, `protected-roots.mjs`, `root-agent-name.mjs`) and the version; `llm.ts`,
 * `models.ts`, `opencode.ts`, `china-gateways.ts`, `foreign-gateways.ts`, `fs-tools.ts`,
 * `read-policy.ts`, `bash-policy.ts` and `security-paths.ts` are untouched. Measured on the built
 * package: `PROVIDER_TEMPLATES` stays 48 with the same route set (48 core / 64 total / 62 mounted),
 * `DEEPSEEK_OFFICIAL_ROUTE` and both `QIALIKE_BEE_ROUTES` are unchanged, the `exports` map is
 * identical apart from the version, and every member `types/qialike-app.d.ts` declares still
 * resolves. `llm.js` is 157,843 bytes and `models.js` 101,028 (159,638 / 102,823 at the first 0.17.0
 * revision): the bytes differ because `region.ts` is bundled into both, not because a route or
 * template moved.
 *
 * THE 0.17.0 REVISION THAT MOVED ITS TAG BEFORE RELEASE (`779e3fe` -> `299af30` -> `03b94d5`, still version 0.17.0)
 * ADDED TWO CHANGES THIS REPOSITORY HAD TO SYNC:
 *   · **Region default reversed** (user call, 2026-12-16: 简体中文系统默认显示所有模型供应商).
 *     Every machine now shows the full catalogue whatever its system language; scoping is an explicit
 *     opt-in through `{"region": "cn"}` in `qialike.json` or `QIALIKE_REGION=cn` (`global` states the
 *     default; an unrecognised value falls back to `global`). The CLI's `region.ts` no longer reads
 *     the locale; accordingly the desktop shell stops passing `LANGUAGE` to the Host and drops the
 *     `MachineLanguages` / `QIALIKE_SHELL_LOCALES` plumbing plus the language diagnostics in the
 *     provider payload. `tests/region-scope.test.mjs`, `providers-api-probe`/`packaged-behaviour-probe`,
 *     the provider comments and both READMEs assert the new default;
 *   · **Root agent name** (user call, 2026-12-16): the model-facing name of the root agent changes
 *     from upstream's `lead` to `qialike` through the CLI's new build-time patch
 *     `apps/tui-bin/harness-patches/root-agent-name.mjs` (8 vendored files: subagent constant/guard/
 *     naming, `lib/types/names.js`, tool-subagent and OAR descriptions, session-format-v3-to-v4
 *     reserved-name validator). This build imports that patch by path as the fifth CLI shared patch
 *     and applies it to the farm in `apply-patches.mjs`; `tests/root-agent-name-patch.test.mjs` pins
 *     the anchors, the rewrite and the wiring.
 *   The CLI recorded both in its maintainers' update log only, deliberately not in its `CHANGELOG`;
 *   the desktop `CHANGELOG` likewise stays unchanged (recorded here and in the update log instead).
 *
 * THE FINAL 0.17.0 REVISION (`03b94d5`, harness 0.3.0-rc.3 — the history was squashed onto 0.16.5
 * and the same version string kept) ADDS ONLY THE HARNESS-BUMP MECHANICS TO WHAT IS RECORDED ABOVE.
 * `git diff v0.16.5..03b94d5` is the same source set plus `apps/tui-bin/src/telemetry.ts` and its
 * `bin.ts` wiring (the CLI's own launcher mirroring the harness launcher's `DSH_TELEMETRY_MODE`
 * selection, because the CLI composes its own patch stack). That module lives in `apps/tui-bin` and
 * never ships in `packages/qialike-app/lib`, which this build stages: the staged package's mounted
 * files are byte-for-byte what 0.17.0 already was (`llm.js` 157,843, `models.js` 101,028,
 * `index.js` 381,970; `PROVIDER_TEMPLATES` 48 with the same routes; `exports` unchanged apart from
 * the version). The CLI's gate and CI pin now read `0.3.0-rc.3`; `packages/qialike-app/lib` was
 * rebuilt at 22:41 and the `harness-version.ts` constant (`0.3.0-rc.3`) is embedded only in the TUI
 * launcher's generated config, not in the mounted package.
 *
 * THE TWO CLI CHANGES FROM THE FIRST 0.17.0 REVISION ARE recorded under {@link HARNESS_VERSION_MAX}:
 * the protected-roots patch now also edits `@deepseek-ai/dsh-util-bwrap` (harness 0.3.0 moved bwrap
 * there), and the self-kill patch finds its multi-line validator's closing line. The CLI's own
 * `export.tsx` also learned the v4 `message.isError` flag; this application's session export has its
 * own fold and reads that flag too. Its `index.tsx`/log modules are TUI-only and never mounted here.
 *
 * WORTH KNOWING FOR THE NEXT READER: the rule these fixes encode — a patch installs itself, a minor or
 * major asks the user — is the CLI's, and lives in `upgrade-policy.ts`, which this build does not
 * mount. It does NOT govern this application's updater. The desktop shell has no version-class gate at
 * all: `UpdateCoordinator` hands the feed to `electron-updater`, which compares with `semver.gt` and
 * nothing else, so a 0.10.0 there takes the same path a 0.9.4 does and installs on quit. Reading the
 * CLI's changelog is how one would wrongly assume otherwise.
 *
 * 0.17.0 -> 0.18.0 IS THE CLI'S ADAPTATION TO HARNESS 0.3.0-rc.5 PLUS A TUI-ONLY VERSION DISPLAY CHANGE.
 * `git diff v0.17.0..v0.18.0` (`03b94d5` -> `8ea164e`) touches `apps/tui-bin/build.mjs` (the pinned bun
 * devDependency fallback), `packages/qialike-app/src/{hero-layout,index,panels/conversation,
 * version-footer}.ts(x)` and the version fields; `llm.ts`, `models.ts`, `opencode.ts`,
 * `china-gateways.ts`, `foreign-gateways.ts`, `fs-tools.ts`, `read-policy.ts`, `bash-policy.ts`,
 * `security-paths.ts` and the shared harness patches are untouched. The built package confirms it:
 * `llm.js` is still 157,843 bytes, `models.js` 101,028, `fs-tools.js` 5,841, and `PROVIDER_TEMPLATES`
 * stays 48 with the same route set, `DEEPSEEK_OFFICIAL_ROUTE` and both `QIALIKE_BEE_ROUTES` unchanged;
 * `exports` is unchanged apart from the version, and every member declared in `types/qialike-app.d.ts`
 * still resolves with the same kind. Only `index.js` moved (381,970 -> 381,934 bytes): the TUI footer
 * now reads `qialike base: <version>`, the hero caption `Base Ver: <version>`, and the beta/dev build
 * channel is no longer printed. No desktop surface mounts that TUI entry, so neither change reaches
 * this application's UI; the CLI records the bump in its own changelog, and the desktop inherits no
 * provider or catalogue change.
 */
export const CLI_VERSION = '0.18.0'

/** Read and parse a JSON file, with the path in the failure. */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`qialike-desktop: cannot read ${file}: ${error.message}`)
  }
}

/**
 * Detect the harness version of a checkout.
 *
 * The nearest git tag wins so a checkout sitting between releases reports the
 * release it descends from, matching the CLI's behaviour. A checkout with no
 * tags falls back to the root manifest.
 *
 * @param harnessRoot - absolute checkout path.
 * @returns the version string, with any `dsh-v` tag prefix stripped.
 * @throws Error when neither source yields a version.
 */
export function detectHarnessVersion(harnessRoot, run = defaultRun) {
  try {
    const tag = run('git', ['-C', harnessRoot, 'describe', '--tags', '--abbrev=0']).trim()
    if (tag.length > 0) return tag.replace(/^dsh-v/, '')
  } catch {
    // Not a git checkout, or it carries no tags: fall through to the manifest.
  }
  const manifest = join(harnessRoot, 'package.json')
  if (!existsSync(manifest)) {
    throw new Error(`qialike-desktop: no harness checkout at ${harnessRoot} (no package.json)`)
  }
  const version = readJson(manifest).version
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error(`qialike-desktop: ${manifest} declares no version`)
  }
  return version.replace(/^dsh-v/, '')
}

/** Run a command, throwing on a non-zero exit; injected so tests need no git. */
function defaultRun(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited ${String(result.status)}`)
  return result.stdout ?? ''
}

/**
 * Assert a detected version is inside the validated range.
 *
 * @param version - the version {@link detectHarnessVersion} returned.
 * @returns the version, for chaining.
 * @throws Error explaining both the range and how to proceed.
 */
export function assertVersionInRange(version) {
  if (!semver.valid(version) && !semver.valid(semver.coerce(version))) {
    throw new Error(
      `qialike-desktop: deepseek-harness reports version ${JSON.stringify(version)}, which is not `
      + `a semantic version. Point ${DSH_HARNESS_ENV} at a release checkout.`,
    )
  }
  const normalized = semver.valid(version) ?? String(semver.coerce(version))
  // Explicit gte/lte rather than a range string: a range bound carrying a
  // pre-release only matches same-tuple pre-releases, so `>=0.1.0-rc.7` would
  // wrongly reject every historical 0.1.x release. The CLI documents the same
  // trap; this keeps the two implementations agreeing.
  if (!(semver.gte(normalized, HARNESS_VERSION_MIN) && semver.lte(normalized, HARNESS_VERSION_MAX))) {
    const direction = semver.gt(normalized, HARNESS_VERSION_MAX) ? 'newer' : 'older'
    throw new Error(
      `qialike-desktop: deepseek-harness ${normalized} is outside the validated range `
      + `(${HARNESS_VERSION_MIN} .. ${HARNESS_VERSION_MAX}). This checkout is ${direction} than any `
      + 'release this application was checked against.\n'
      + '  · To use it anyway: re-validate the id-targeted rows in '
      + 'packages/qialike-desktop-app/cordis.patch.yml and the build-time patch anchors, '
      + 'then raise HARNESS_VERSION_MAX in apps/desktop-bin/lib/harness-version.mjs.\n'
      + `  · Otherwise: point ${DSH_HARNESS_ENV} at a checkout inside the range.`,
    )
  }
  return normalized
}

/**
 * Detect the harness version and assert it is in range.
 * @param harnessRoot - absolute checkout path.
 * @returns the validated version.
 */
export function assertHarnessCompatible(harnessRoot, run) {
  return assertVersionInRange(detectHarnessVersion(harnessRoot, run))
}

/** The CLI package directory, relative to its checkout. One definition, three readers. */
export const CLI_APP_DIR = join('packages', 'qialike-app')

/**
 * Read the version of the CLI's app package in a checkout.
 *
 * The *built* package's manifest, not the checkout's root one: `stageQialikeAppPackage` copies
 * `packages/qialike-app/{package.json,lib}`, so this is the version that ends up in the runtime tree
 * and is shown to nobody until a provider row misbehaves. Reading the root manifest would compare
 * against a number that never reaches the artifact.
 *
 * @param cliRoot - absolute path to the qialike checkout.
 * @returns the version string.
 * @throws Error when the package or its version is missing.
 */
export function detectCliVersion(cliRoot) {
  const manifest = join(cliRoot, CLI_APP_DIR, 'package.json')
  if (!existsSync(manifest)) {
    throw new Error(`qialike-desktop: no qialike CLI app package at ${manifest} (no package.json)`)
  }
  const version = readJson(manifest).version
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error(`qialike-desktop: ${manifest} declares no version`)
  }
  return version
}

/**
 * Assert the CLI checkout is the release this build was validated against.
 *
 * Enforced rather than documented, because the failure it catches is invisible in the artifact: the
 * installer carries the staged copy, so a stale checkout produces a correctly-numbered build (see
 * {@link CLI_VERSION}).
 *
 * @param cliRoot - absolute path to the qialike checkout.
 * @param detect - version reader, injected so tests need no checkout.
 * @returns the validated version, for the build's log line.
 * @throws Error naming both versions and the remedy.
 */
export function assertCliCompatible(cliRoot, detect = detectCliVersion) {
  const version = detect(cliRoot)
  if (version === CLI_VERSION) return version
  const direction = semver.gt(version, CLI_VERSION) ? 'newer' : 'older'
  throw new Error(
    `qialike-desktop: the qialike CLI checkout is ${version}, but this build is validated against `
    + `${CLI_VERSION} (${direction}).\n`
    + `  · Its built output is copied into the runtime tree, so an installer built here would ship a `
    + `provider layer that is not the one this application was checked against.\n`
    + `  · To use ${version}: re-check the members types/qialike-app.d.ts declares still exist, then `
    + 'raise CLI_VERSION in apps/desktop-bin/lib/harness-version.mjs.\n'
    + `  · Otherwise: build the checkout at ${CLI_VERSION} — cd into it and run its own build, because `
    + 'lib/ is what gets staged and a version string without a rebuild changes nothing.',
  )
}
