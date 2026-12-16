/**
 * Checked accessors for the harness services this application reads.
 *
 * The booted context arrives as `Context` with `unknown` services (see
 * `types/harness.d.ts` for why the real augmentations are not imported). These
 * accessors narrow that to the shapes this application uses, and — because they
 * check at runtime — turn "the harness renamed a service" or "a row was disabled
 * by a patch this build applied" into a named error at the point of use, instead
 * of a property read on `undefined` somewhere further along the boot.
 *
 * @module @qialike/qialike-desktop-host/harness-context
 */

import type { Context } from '@deepseek-ai/cordis'

/**
 * `@deepseek-ai/dsh-host-webserver`: the bound HTTP server.
 *
 * `port` is read back rather than assumed: the profile may be configured to bind
 * port 0, and the shell's proxy has to forward to whatever was actually bound.
 */
export interface WebServerService {
  readonly port: number
  readonly host: string
  /**
   * The index-injection rows the browser client needs in order to start.
   *
   * THE PEER IS REQUIRED AGAIN IN 0.2.2-rc.1, and this signature has now changed three times: rc.3
   * required it, rc.5 dropped it, 0.2.2-rc.1 restored it. `dsh-api-remote-access` reads
   * `peer.principal` to choose which access snapshot to inject, so calling with no argument is not a
   * missing row — it is a boot crash.
   *
   * @param peer - the Peer the document speaks for; this application's own window is the owner.
   * @returns rows in subscriber activation order.
   */
  collectIndexInjections(peer: PeerScope): readonly unknown[]
}

/**
 * The subset of `PeerScope` this file needs.
 *
 * Declared structurally rather than imported so this type does not depend on how upstream factors
 * the class. Only `principal` is read by the injection collector, and only its `kind` decides which
 * access snapshot goes into the page — this application's own window is the owner.
 */
export interface PeerScope {
  readonly principal: { readonly kind: string }
}

/**

/**
 * One entry in the `webserver/entry-url` handshake.
 *
 * @property label - the name the plugin gives this entry, for logging.
 * @property url - the address, already carrying whatever credential the plugin mints.
 * @property open - whether the CLI would open a browser for it.
 */
export interface WebEntryUrl {
  readonly label: string
  readonly url: string
  readonly open?: boolean
}

/** Read a service, or fail with a message naming it and the likely causes. */
function service<T>(ctx: Context, name: string, check: (value: unknown) => value is T): T {
  const value = ctx[name]
  if (value === undefined) {
    throw new Error(
      `qialike-desktop-host: the profile provides no ${JSON.stringify(name)} service. `
      + 'The bundle row that provides it is missing or disabled — check the composed layers '
      + '(dsh-base, dsh-web-app, @qialike/qialike-desktop-app) and any patch row that disables it.',
    )
  }
  if (!check(value)) {
    throw new Error(
      `qialike-desktop-host: the ${JSON.stringify(name)} service does not have the shape this build `
      + 'expects. The harness changed it; update the accessor in apps/desktop-host/src/harness-context.ts '
      + 'and the declaration in apps/desktop-host/types/harness.d.ts to match.',
    )
  }
  return value
}

/** The bound HTTP server. */
export function webServerOf(ctx: Context): WebServerService {
  return service(ctx, 'webServer', (value): value is WebServerService => (
    typeof (value as WebServerService).collectIndexInjections === 'function'
    && typeof (value as WebServerService).port === 'number'
  ))
}

/**
 * Mint this process's entry URL by asking the plugins that own one.
 *
 * WHY NOT `connection.authenticatedUrl()`, WHICH THIS USED TO CALL. Harness 0.2.2-rc.5 put that method
 * back on `connection`; 0.3.0 removed it again and restored `dsh-host/authentication-token`, which
 * subscribes to `webserver/entry-url` and pushes `{ label: 'dsh web', url: auth.authenticatedUrl(baseUrl) }`
 * into a table the emitter supplies. The token minting still happens exactly where it did; only the way to
 * ask for it moved, from a direct call on a service we do not own to the event the harness publishes
 * for this purpose. Calling the old method now throws
 * `TypeError: ctx.get(...).authenticatedUrl is not a function` during boot.
 *
 * SYNCHRONOUS AND ONE-SHOT. The emit is a plain synchronous traversal, so the table is complete when
 * `emit` returns; nothing here awaits. A profile with no authentication plugin simply contributes no
 * entry, which is why an empty table is reported rather than assumed away.
 *
 * @param ctx - the host context.
 * @param baseUrl - the origin to mint for, without a trailing slash.
 * @returns the first entry that carries a credential, or undefined when no plugin supplied one.
 * @throws Error when the `webServer` service is absent, since the emit is delivered through it.
 */
export function entryUrlOf(ctx: Context, baseUrl: string): string | undefined {
  const webServer = webServerOf(ctx)
  const entries: WebEntryUrl[] = []
  ctx.emit(webServer, 'webserver/entry-url', baseUrl, entries)
  return entries.find((entry) => typeof entry?.url === 'string' && entry.url.length > 0)?.url
}
