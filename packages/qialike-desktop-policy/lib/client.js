/**
 * The Security settings page — the browser half of `@qialike/qialike-desktop-policy`.
 *
 * HAND-WRITTEN, NOT BUILT, for the reason the providers page states: the harness's client-bundle
 * preset is unpublished, and the artifact contract it produces is small enough to write directly
 * (`window.__ModuleLoader__.load({ id, factory })`, plus `React.createElement` and no JSX).
 *
 * WHY A DIRECTORY BROWSER AND NOT JUST A TEXT FIELD. The directories worth protecting are usually
 * the ones the workspace does NOT contain (`~/client-work`, `~/.ssh`), and an absolute path typed
 * from memory is exactly how a protection quietly protects nothing. The CLI's `/security` opens a
 * browser for that reason; its own two keys map onto this page as two buttons — `protect` on a row
 * (the CLI's `space`) and `Protect this directory` (its `a`). The text field stays as the escape
 * hatch the CLI also has (`/security <path>`).
 *
 * WHERE THE LIST LIVES. `qialike.json` → `security.protected_paths`, the same file and section the
 * CLI reads and writes. Nothing here holds state of its own: every mutation is a round trip whose
 * answer is the whole list, so a second surface (the CLI, a hand edit) cannot be silently overwritten
 * from a stale copy.
 *
 * WHAT THE FOOTER MUST KEEP SAYING. The protection is enforced by the file tools everywhere, by a
 * command-text check in every mode, and by a kernel mask only on Linux/macOS outside full access.
 * The three paragraphs below state each gap; shortening them into a promise the mechanism cannot
 * keep is the failure mode this page exists to avoid. The texts mirror the CLI's README table.
 *
 * @module @qialike/qialike-desktop-policy/client
 */

window.__ModuleLoader__.load({
  id: '@qialike/qialike-desktop-policy',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement

    /**
     * The Host route that reads and writes the protected list.
     *
     * DOCUMENT-RELATIVE, with no leading slash: the served document carries `<base href="./">` and
     * every browser-side app route is spelled this way. A root-absolute literal breaks the moment
     * the surface is mounted under a prefix.
     */
    const API = 'api/qialike/security'

    /** This plugin's dictionary namespace. */
    const NS = 'qialike-security'

    const en = {
      'nav': 'Security',
      'intro': 'Directories listed here are off limits to the model: the file tools refuse every path inside them, and no sandbox mode lifts that. The list lives in qialike.json (security.protected_paths), the file the qialike CLI reads.',
      'loading': 'Loading protected directories…',
      'reload': 'Reload',
      'empty': 'No directory is off limits yet. Add one below.',
      'protectedTitle': 'Off limits',
      'remove': 'Remove',
      'removeConfirm': 'Confirm removal',
      'removeCancel': 'Cancel',
      'removed': (path) => `Unprotected ${path}.`,
      'added': (path) => `Protected ${path}.`,
      'browseOpen': 'Browse directories',
      'browseClose': 'Close browser',
      'protectHere': 'Protect this directory',
      'up': 'Parent directory',
      'drives': 'Other drives',
      'protect': 'Protect',
      'manualLabel': 'Or name a path',
      'manualHint': 'An absolute path, or one starting with ~.',
      'manualPlaceholder': '~/client-work',
      'manualAction': 'Protect this path',
      'browseError': (message) => `Cannot read this directory: ${message}`,
      'boundaryTools': 'The file tools refuse reads and writes inside these directories on every platform, and no sandbox mode lifts that.',
      'boundaryShell': 'A shell command that NAMES one of these directories is refused too, in every mode — that check reads the command text, not the sandbox, so a path assembled at runtime can still get through.',
      'boundaryFullAccess': 'In full access no kernel mask is installed, so only the command-text check stands between a shell command and these directories. The file tools stay blocked.',
      'boundaryWindows': 'Windows: there is no kernel mask for these directories. Reads and writes are refused by the file tools, and a shell command that names one is refused too — but a protected directory inside the workspace stays shell-writable.',
      'boundaryKernel': 'Linux/macOS: the kernel mask covers shell reads and writes too — except on a Landlock-only Linux host, where the sandbox cannot mask a path.',
      'boundaryExcluded': 'MCP tools, plugin tools and code run under PTC mode are outside the path table and are not covered by any of this.',
    }

    const zh = {
      'nav': '安全',
      'intro': '此处的目录对模型是禁区：文件工具会拒绝其中的任何路径，任何沙箱模式都不会解除。列表存放在 qialike.json 的 security.protected_paths 中——也就是 qialike CLI 读的同一个文件。',
      'loading': '正在读取受保护目录…',
      'reload': '重新加载',
      'empty': '还没有受保护目录。在下面添加一个。',
      'protectedTitle': '禁区',
      'remove': '移除',
      'removeConfirm': '确认移除',
      'removeCancel': '取消',
      'removed': (path) => `已解除保护：${path}`,
      'added': (path) => `已保护：${path}`,
      'browseOpen': '浏览目录',
      'browseClose': '关闭浏览',
      'protectHere': '保护当前目录',
      'up': '上级目录',
      'drives': '其他盘符',
      'protect': '保护',
      'manualLabel': '或直接填写路径',
      'manualHint': '绝对路径，或以 ~ 开头。',
      'manualPlaceholder': '~/client-work',
      'manualAction': '保护此路径',
      'browseError': (message) => `无法读取该目录：${message}`,
      'boundaryTools': '在任何平台上，文件工具都会拒绝这些目录内的读写，且没有任何沙箱模式能解除。',
      'boundaryShell': '点名这些目录的 shell 命令在每种模式下都会被拒绝——这项检查读的是命令文本而不是沙箱，因此运行时拼出来的路径仍可能绕过。',
      'boundaryFullAccess': '完全访问模式下不安装内核掩码：shell 命令与这些目录之间只剩命令文本检查这一道。文件工具仍然拒绝。',
      'boundaryWindows': 'Windows：这些目录没有内核掩码。读写由文件工具拒绝，点名它们的 shell 命令也会被拒绝——但工作区内部的受保护目录对 shell 仍可写。',
      'boundaryKernel': 'Linux/macOS：内核掩码同样覆盖 shell 的读写——仅回落到 Landlock 的 Linux 主机例外，那里的沙箱无法把某个路径从允许列表里减掉。',
      'boundaryExcluded': 'MCP 工具、插件工具以及 PTC 模式下运行的代码不走路径参数表，不在上述任何一层之内。',
    }

    // The theme's alias tokens only; no hardcoded colour fallback (see the providers bundle's note
    // and `tests/client-tokens.test.mjs`, which rejects a `var(--token, #hex)` pair outright).
    const muted = { color: 'var(--dsw-alias-label-secondary)' }
    const styles = {
      section: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '4px 0', fontSize: '13px' },
      intro: { ...muted, lineHeight: '1.5', margin: 0 },
      bar: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      list: { display: 'flex', flexDirection: 'column', gap: '6px' },
      row: {
        display: 'flex', gap: '10px', alignItems: 'center', padding: '8px 10px',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '6px', background: 'var(--dsw-alias-bg-layer-1)',
      },
      name: { fontWeight: 600 },
      path: { fontFamily: 'ui-monospace, monospace', wordBreak: 'break-all' },
      grow: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' },
      meta: { ...muted, fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      form: {
        display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px',
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '6px',
      },
      field: { display: 'flex', flexDirection: 'column', gap: '3px' },
      label: { fontWeight: 600, fontSize: '12px' },
      hint: { ...muted, fontSize: '11px' },
      input: {
        font: 'inherit', padding: '5px 8px', borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary, inherit)',
      },
      button: {
        font: 'inherit', cursor: 'pointer', padding: '4px 10px', borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)',
      },
      primary: {
        font: 'inherit', cursor: 'pointer', padding: '4px 10px', borderRadius: '6px',
        border: '1px solid transparent',
        background: 'var(--dsw-alias-button-primary-fill)', color: 'var(--dsw-alias-label-primary-foreground)',
      },
      rowButton: {
        font: 'inherit', cursor: 'pointer', textAlign: 'left', padding: '6px 8px',
        borderRadius: '6px', border: '1px dashed var(--dsw-alias-border-l2)',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)',
      },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px' },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: '12px', lineHeight: '1.5', margin: 0 },
      notice: { ...muted, fontSize: '12px' },
    }

    /** One labelled field. */
    function field(label, hint, control) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        control,
        hint === undefined ? null : h('span', { style: styles.hint }, hint))
    }

    /**
     * The page.
     *
     * One component, because the browser and the list are one subject and splitting them would mean
     * two copies of the round-trip state. `state.data` is the Host's snapshot and is replaced
     * wholesale by every answer, so what is rendered is what the file says.
     */
    function SecuritySection(props) {
      const t = props.t
      const [state, setState] = React.useState({ status: 'loading' })
      const [browse, setBrowse] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [pendingRemove, setPendingRemove] = React.useState(null)
      const [manual, setManual] = React.useState('')

      /**
       * Read the snapshot, optionally with one directory listing.
       *
       * @param dir - the directory to list, or undefined to close the browser.
       */
      const load = React.useCallback((dir) => {
        const suffix = dir === undefined ? '' : `?dir=${encodeURIComponent(dir)}`
        return fetch(`${API}${suffix}`, { headers: { accept: 'application/json' } })
          .then((response) => response.json())
          .then((data) => {
            setState({ status: 'ready', data })
            setBrowse(data.browse ?? null)
          })
          .catch((error) => { setState({ status: 'error', message: String(error) }) })
      }, [])

      React.useEffect(() => { load() }, [load])

      /** One mutation, reported by its own answer rather than assumed. */
      const post = React.useCallback(async (body) => {
        setBusy(true)
        try {
          const response = await fetch(API, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(body),
          })
          return await response.json()
        } catch (error) {
          return { ok: false, message: String(error) }
        } finally {
          setBusy(false)
        }
      }, [])

      const addPath = async (path) => {
        const result = await post({ op: 'add', path })
        if (result.ok !== true) { setNotice({ kind: 'error', text: result.message }); return }
        setNotice({ kind: 'ok', text: t('added')(result.display) })
        await load(browse === null ? undefined : browse.dir)
      }

      const removePath = async (path) => {
        const result = await post({ op: 'remove', path })
        setPendingRemove(null)
        if (result.ok !== true) { setNotice({ kind: 'error', text: result.message }); return }
        setNotice({ kind: 'ok', text: t('removed')(result.display) })
        await load(browse === null ? undefined : browse.dir)
      }

      if (state.status === 'loading') {
        return h('div', { style: styles.section }, h('p', { style: styles.intro }, t('loading')))
      }
      if (state.status === 'error') {
        return h('div', { style: styles.section },
          h('p', { style: styles.error }, state.message),
          h('div', { style: styles.bar },
            h('button', { style: styles.button, onClick: () => { load() } }, t('reload'))))
      }

      const data = state.data
      const paths = Array.isArray(data.paths) ? data.paths : []

      /** One protected entry: the display form, and a two-step removal. */
      const pathRow = (entry) => h('div', { style: styles.row, key: entry.path },
        h('div', { style: styles.grow },
          h('span', { style: { ...styles.name, ...styles.path } }, entry.display)),
        pendingRemove === entry.path
          ? h('div', { style: styles.bar },
            h('button', {
              style: styles.primary,
              disabled: busy,
              onClick: () => { removePath(entry.path) },
            }, t('removeConfirm')),
            h('button', {
              style: styles.button,
              onClick: () => { setPendingRemove(null) },
            }, t('removeCancel')))
          : h('button', {
            style: styles.button,
            // A removal is destructive and the list is a security promise, so it takes two
            // presses — the same contract as the CLI's Ctrl+D twice.
            onClick: () => { setNotice(null); setPendingRemove(entry.path) },
          }, t('remove')))

      /** One browser row: open it, or protect it in place. */
      const browseRow = (entry) => h('div', { style: styles.row, key: entry.path },
        h('div', { style: styles.bar },
          h('button', {
            style: { ...styles.name, ...styles.button },
            onClick: () => { load(entry.path) },
          }, `${entry.name}/`),
          h('button', {
            style: styles.button,
            disabled: busy,
            onClick: () => { addPath(entry.path) },
          }, t('protect'))))

      const browser = browse === null ? null : h('div', { style: styles.form },
        h('div', { style: styles.bar },
          browse.parent === undefined ? null : h('button', {
            style: styles.button,
            onClick: () => { load(browse.parent) },
          }, `.. ${t('up')}`),
          h('span', { style: { ...styles.hint, ...styles.path } }, browse.display),
          h('button', {
            style: styles.primary,
            disabled: busy,
            onClick: () => { addPath(browse.dir) },
          }, t('protectHere'))),
        (browse.drives ?? []).length === 0 ? null : h('div', { style: styles.bar },
          h('span', { style: styles.hint }, t('drives')),
          ...(browse.drives ?? []).map((drive) => h('button', {
            key: drive,
            style: styles.button,
            onClick: () => { load(drive) },
          }, drive))),
        browse.error === undefined ? null : h('p', { style: styles.error }, t('browseError')(browse.error)),
        (browse.entries ?? []).length === 0
          ? h('p', { style: styles.hint }, t('empty'))
          : h('div', { style: styles.list }, ...(browse.entries ?? []).map(browseRow)))

      return h('div', { style: styles.section },
        h('p', { style: styles.intro }, t('intro')),

        h('span', { style: styles.name }, t('protectedTitle')),
        paths.length === 0
          ? h('p', { style: styles.intro }, t('empty'))
          : h('div', { style: styles.list }, ...paths.map(pathRow)),

        notice === undefined || notice === null ? null : h('p', {
          style: notice.kind === 'error' ? styles.error : styles.notice,
        }, notice.text),

        h('div', { style: styles.bar },
          h('button', {
            style: styles.button,
            onClick: () => {
              if (browse === null) load(data.home)
              else { setBrowse(null); load() }
            },
          }, browse === null ? t('browseOpen') : t('browseClose')),
          h('button', { style: styles.button, disabled: busy, onClick: () => { load() } }, t('reload'))),

        browser,

        h('div', { style: styles.form },
          field(t('manualLabel'), t('manualHint'), h('input', {
            style: styles.input,
            value: manual,
            placeholder: t('manualPlaceholder'),
            spellCheck: false,
            onChange: (event) => { setManual(event.target.value) },
          })),
          h('div', { style: styles.bar },
            h('button', {
              style: styles.primary,
              disabled: busy || manual.trim().length === 0,
              onClick: async () => {
                await addPath(manual.trim())
                setManual('')
              },
            }, t('manualAction')))),

        // THE BOUNDARY, in the order the user must read it. `mode` and `platform` come from the
        // Host, which is the only side that knows them; the sentences are the CLI's README table.
        h('p', { style: styles.hint }, t('boundaryTools')),
        h('p', { style: styles.hint }, t('boundaryShell')),
        // ALWAYS STATED, NOT ONLY WHEN THE DEFAULT MODE IS FULL ACCESS. This page is not a session:
        // `sandboxPolicy.resolve({})` answers the deployment default, while a session can be switched
        // to `danger-full-access` from the composer and the page would never see it. A conditional
        // footer would therefore be silent in exactly the case it warns about, so the sentence names
        // the mode it is about instead of claiming the current one. (The CLI's panel can read its
        // session's mode and does show it conditionally; this surface cannot.)
        h('p', { style: styles.warn }, t('boundaryFullAccess')),
        data.platform === 'win32'
          ? h('p', { style: styles.warn }, t('boundaryWindows'))
          : h('p', { style: styles.hint }, t('boundaryKernel')),
        h('p', { style: styles.hint }, t('boundaryExcluded')))
    }

    /** Services this plugin needs before it can register anything. */
    const inject = ['slots', 'locale']

    /**
     * Register the dictionary and the settings section.
     *
     * TWO DICTIONARIES, AND THE LIST IS CLOSED — this product has exactly two interface languages,
     * and the region is a different question from the language the interface is read in.
     *
     * `order: 25` places Security after Providers (20) and before Update (30): both are pages about
     * what the model may reach, and they belong together.
     *
     * @param ctx - the client root context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'qialike-security: dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'qialike-security',
        order: 25,
        // A thunk, resolved per projection, so the nav row follows the locale without the entry
        // being re-registered.
        label: () => t('nav'),
        locale: NS,
      }, SecuritySection))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
