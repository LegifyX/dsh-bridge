window.__ModuleLoader__.load({
  id: 'dsh-bridge',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    // The docked composer clips its children, so the picker opens in a portal
    // on <body> with a fixed anchor above the pill. Without react-dom the
    // picker falls back to the dock's own flow, which still works.
    let createPortal = null
    try {
      const ReactDOM = require('react-dom')
      if (typeof ReactDOM?.createPortal === 'function') createPortal = ReactDOM.createPortal
    } catch {
      createPortal = null
    }

    const API_CHANNEL = '/api'
    const NAMESPACE = 'bridge-scope'
    const STYLE_ATTR = 'data-dsh-bridge-scope-style'

    /** Short label for a session id when the picker has no title. */
    function shortId(id) {
      const text = String(id ?? '')
      return text.length > 14 ? `${text.slice(0, 13)}…` : text || '(unknown)'
    }

    /** The row's readable title, from the same fields the sidebar uses. */
    function titleOf(rows, id) {
      const row = rows?.[id]
      if (row && typeof row.displayTitle === 'string' && row.displayTitle !== '') return row.displayTitle
      if (row && typeof row.title === 'string' && row.title !== '') return row.title
      if (row && typeof row.label === 'string' && row.label !== '') return row.label
      return shortId(id)
    }

    /** The workspace folder shown beside a candidate title. */
    function folderOf(rows, id) {
      const cwd = rows?.[id]?.cwd
      if (typeof cwd !== 'string' || cwd === '') return ''
      const parts = cwd.split(/[\\/]/).filter(Boolean)
      return parts.length === 0 ? '' : parts[parts.length - 1]
    }

    const CSS = [
      '.dsh-bs{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:1.4}',
      '.dsh-bs .bsLabel{color:var(--dsw-alias-label-tertiary,#8b8b93);letter-spacing:.02em;font-size:10px}',
      '.dsh-bs .bsChip{display:inline-flex;align-items:center;gap:4px;max-width:220px;padding:1px 4px 1px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#2a2a30);color:var(--dsw-alias-label-secondary,#c8c8cf)}',
      '.dsh-bs .bsChipName{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-bs button{font:inherit;color:inherit;border:0;padding:0;background:transparent;cursor:pointer}',
      '.dsh-bs button:disabled{opacity:.5;cursor:default}',
      '.dsh-bs .bsX{border-radius:999px;width:16px;height:16px;line-height:14px;color:var(--dsw-alias-label-tertiary,#8b8b93)}',
      '.dsh-bs .bsX:hover{background:var(--dsw-alias-interactive-bg-hover,#3a3a41);color:var(--dsw-alias-label-primary,#fff)}',
      '.dsh-bs .bsAdd{border:1px dashed var(--dsw-alias-border-secondary,#4a4a52);border-radius:999px;padding:1px 10px;color:var(--dsw-alias-label-tertiary,#8b8b93)}',
      '.dsh-bs .bsAdd:hover{color:var(--dsw-alias-label-primary,#fff);border-color:var(--dsw-alias-border-primary,#6a6a74)}',
      '.dsh-bs .bsNote{color:var(--dsw-alias-label-tertiary,#8b8b93)}',
      '.dsh-bs .bsWarn{color:var(--dsw-alias-state-warning-primary,#e0a33e)}',
      '.dsh-bs .bsErr{color:var(--dsw-alias-state-error-primary,#e66)}',
      '.dsh-bsPanel{position:fixed;z-index:2147483000;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-secondary,#3a3a42);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#232329);box-shadow:0 10px 30px rgba(0,0,0,.35);font-size:12px;overflow:hidden}',
      '.dsh-bsPanel .bsPanelHead{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;color:var(--dsw-alias-label-tertiary,#8b8b93)}',
      '.dsh-bsPanel .bsList{overflow:auto;display:flex;flex-direction:column;padding:0 6px 6px}',
      '.dsh-bsPanel .bsItem{display:flex;align-items:baseline;gap:8px;padding:5px 8px;border-radius:6px;text-align:left;width:100%;font:inherit;color:inherit;border:0;background:transparent;cursor:pointer}',
      '.dsh-bsPanel .bsItem:hover{background:var(--dsw-alias-interactive-bg-hover,#33333b)}',
      '.dsh-bsPanel .bsItem:disabled{opacity:.5;cursor:default}',
      '.dsh-bsPanel .bsItemName{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary,#e8e8ec)}',
      '.dsh-bsPanel .bsItemMeta{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8b8b93);font-size:11px;white-space:nowrap}',
      '.dsh-bsPanel .bsNote{color:var(--dsw-alias-label-tertiary,#8b8b93);padding:8px}',
    ].join('\n')

    /** Call one bridge-scope endpoint through the client connection service. */
    function makeRpc(ctx) {
      const connection = ctx.get('connection')
      const call = connection?.rpc?.call
      if (typeof call !== 'function') throw new Error('the client connection service is unavailable')
      return async (endpoint, payload) => {
        const envelope = await call.call(connection.rpc, API_CHANNEL, `${NAMESPACE}/${endpoint}`, payload)
        if (!envelope || typeof envelope !== 'object') throw new Error('malformed RPC reply')
        if (!envelope.ok) throw new Error(envelope.error?.message ?? 'bridge-scope request failed')
        return envelope.value
      }
    }

    function BridgeDock(props) {
      const sessionId = String(props.sessionId ?? '')
      const rows = props.useSessions((state) => state.byId) ?? {}
      const [state, setState] = React.useState({ phase: 'loading', data: null, error: null })
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const pillRef = React.useRef(null)

      const call = React.useMemo(() => makeRpc(props.ctx), [props.ctx])

      const refresh = React.useCallback(async () => {
        try {
          const value = await call('state', { sessionId })
          setState({ phase: 'ready', data: value, error: null })
        } catch (error) {
          setState({ phase: 'error', data: null, error: error instanceof Error ? error.message : String(error) })
        }
      }, [call, sessionId])

      React.useEffect(() => {
        void refresh()
      }, [refresh])

      const toggle = React.useCallback(() => {
        setOpen((value) => {
          const next = !value
          if (next && pillRef.current) {
            const rect = pillRef.current.getBoundingClientRect()
            const width = Math.min(380, window.innerWidth - 24)
            const right = Math.max(12, window.innerWidth - rect.right)
            // Open upward: the pill sits at the foot of the composer, so the room
            // above it is the only room the picker can use.
            const maxHeight = Math.max(120, Math.min(320, rect.top - 12))
            setAnchor({ right, bottom: Math.max(12, window.innerHeight - rect.top + 6), width, maxHeight })
          }
          return next
        })
      }, [])

      const mutate = React.useCallback(async (endpoint, peerId) => {
        setBusy(true)
        try {
          await call(endpoint, { sessionId, peerId })
          if (endpoint === 'group/add') setOpen(false)
          setState((current) => ({ ...current, error: null }))
          await refresh()
        } catch (error) {
          setState((current) => ({ ...current, error: error instanceof Error ? error.message : String(error) }))
        } finally {
          setBusy(false)
        }
      }, [call, refresh, sessionId])

      const data = state.data
      if (data === null) {
        if (state.phase !== 'error') return null
        return h('div', { className: 'dsh-bs' },
          h('span', { className: 'bsErr' }, `Bridge unavailable: ${state.error}`))
      }

      const members = Array.isArray(data.group?.members) ? data.group.members : []
      const peers = members.filter((id) => id !== sessionId)
      const candidates = (Array.isArray(data.candidates) ? data.candidates : [])
        .filter((id) => id !== sessionId && !members.includes(id))

      const chips = peers.map((id) => h('span', { key: id, className: 'bsChip', title: id },
        h('span', { className: 'bsChipName' }, titleOf(rows, id)),
        h('button', { className: 'bsX', 'aria-label': `Unpair ${titleOf(rows, id)}`, disabled: busy, onClick: () => void mutate('group/remove', id) }, '\u00d7')))

      const header = h('div', { className: 'dsh-bs', ref: pillRef },
        h('span', { className: 'bsLabel' }, 'Bridge'),
        data.error
          ? h('span', { className: 'bsWarn', title: data.error }, 'allowlist error')
          : peers.length === 0
            ? h('span', { className: 'bsNote' }, 'Not paired')
            : chips,
        h('button', { className: 'bsAdd', disabled: busy, onClick: toggle, 'aria-expanded': open ? 'true' : 'false' },
          open ? 'Close' : peers.length === 0 ? '+ Pair a session' : '+'),
        peers.length > 0
          ? h('button', { className: 'bsNote', disabled: busy, onClick: () => void mutate('group/leave', '') }, 'unpair all')
          : null,
        state.error && !data.error ? h('span', { className: 'bsErr', title: state.error }, 'save failed') : null)

      const row = h('div', { className: 'dsh-bsPanel', style: anchor
        ? { right: anchor.right, bottom: anchor.bottom, width: anchor.width, maxHeight: anchor.maxHeight }
        : undefined },
        h('div', { className: 'bsPanelHead' },
          h('span', {}, data.group ? `Add to group "${data.group.name}"` : 'Pair with a new group'),
          h('span', {}, busy ? 'saving…' : `${candidates.length} sessions`)),
        h('div', { className: 'bsList' },
          candidates.length === 0
            ? h('div', { className: 'bsNote' }, 'No other session is available on this host.')
            : candidates.map((id) => {
              const folder = folderOf(rows, id)
              return h('button', { key: id, className: 'bsItem', disabled: busy, title: id, onClick: () => void mutate('group/add', id) },
                h('span', { className: 'bsItemName' }, titleOf(rows, id)),
                folder === '' ? null : h('span', { className: 'bsItemMeta' }, folder))
            })))

      const panel = !open
        ? null
        : createPortal !== null
          ? createPortal(row, document.body)
          : row

      return h(React.Fragment, null, header, panel)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          let style = document.querySelector(`style[${STYLE_ATTR}]`)
          if (style === null) {
            style = document.createElement('style')
            style.setAttribute(STYLE_ATTR, '')
            document.head.appendChild(style)
          }
          style.textContent = CSS
          return () => {
            const node = document.querySelector(`style[${STYLE_ATTR}]`)
            if (node !== null) node.remove()
          }
        }, 'bridge-scope: dock styles')
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'bridge-scope', order: 40 },
            (props) => h(BridgeDock, { ...props, ctx }),
          )), 'bridge-scope: composer dock')
      },
    }
  },
})
