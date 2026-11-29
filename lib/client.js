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
      '.dsh-bs .bsChip{display:inline-flex;align-items:center;gap:4px;max-width:240px;padding:1px 4px 1px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#2a2a30);color:var(--dsw-alias-label-secondary,#c8c8cf)}',
      '.dsh-bs .bsChipName{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-bs .bsBudget{flex:none;padding:0 5px;border-radius:999px;font-size:10px;line-height:15px;background:var(--dsw-alias-bg-layer-1,#1c1c21);color:var(--dsw-alias-label-tertiary,#8b8b93)}',
      '.dsh-bs .bsWarn.bsBudget{color:var(--dsw-alias-state-warning-primary,#e0a33e)}',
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

    /** One short reading of the reply budget, for the dock chip. */
    function loopReading(loop) {
      if (loop === null || loop === undefined || loop.enabled === false) return null
      const max = Number(loop.maxAutoReplies ?? 0)
      const used = Number(loop.autoReplies ?? 0)
      const remaining = Number(loop.remaining ?? Math.max(0, max - used))
      const inWindow = Number(loop.inWindow ?? 0)
      const windowMax = Number(loop.maxPerWindow ?? 0)
      const minutes = Math.max(1, Math.round(Number(loop.windowMs ?? 0) / 60000))
      const detail = [
        loop.closed
          ? "The exchange is closed: this peer cannot answer automatically. A session_send reopens it."
          : `${remaining} of ${max} automatic replies left in this exchange.`,
        `${inWindow} of ${windowMax} messages in the last ${minutes} minutes.`,
        "Re-pairing clears the count.",
      ].join(" ")
      if (loop.closed === true) return { text: "closed", detail, tone: "warn" }
      if (remaining <= 0) return { text: "0 left", detail, tone: "warn" }
      // Warn before the rate limit bites, not after: the last two slots.
      const nearLimit = windowMax > 0 && inWindow >= windowMax - 2
      return { text: `${remaining} left`, detail, tone: nearLimit ? "warn" : "note" }
    }

    function BridgeDock(props) {
      const sessionId = String(props.sessionId ?? "")
      const rows = props.useSessions((state) => state.byId) ?? {}
      // Pair state and the candidate list are separate: the candidates cost a
      // session listing, so they are fetched only when the picker opens.
      const [pair, setPair] = React.useState(null)
      const [candidates, setCandidates] = React.useState([])
      const [failure, setFailure] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const pillRef = React.useRef(null)

      const call = React.useMemo(() => makeRpc(props.ctx), [props.ctx])

      const refresh = React.useCallback(async (withCandidates) => {
        try {
          const value = await call("state", withCandidates === true ? { sessionId, candidates: true } : { sessionId, candidates: false })
          setPair(value)
          if (withCandidates === true) setCandidates(Array.isArray(value.candidates) ? value.candidates : [])
          setFailure(null)
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error))
        }
      }, [call, sessionId])

      React.useEffect(() => {
        void refresh(false)
        // The counts move while an exchange runs, so keep them fresh. One
        // in-process call, no session listing.
        const timer = setInterval(() => void refresh(false), 8000)
        return () => clearInterval(timer)
      }, [refresh])

      const toggle = React.useCallback(() => {
        setOpen((value) => {
          const next = !value
          if (next) {
            if (pillRef.current !== null) {
              const rect = pillRef.current.getBoundingClientRect()
              const width = Math.min(380, window.innerWidth - 24)
              const right = Math.max(12, window.innerWidth - rect.right)
              // Open upward: the pill sits at the foot of the composer, so the
              // room above it is the only room the picker can use.
              const maxHeight = Math.max(120, Math.min(320, rect.top - 12))
              setAnchor({ right, bottom: Math.max(12, window.innerHeight - rect.top + 6), width, maxHeight })
            }
            void refresh(true)
          }
          return next
        })
      }, [refresh])

      const mutate = React.useCallback(async (endpoint, peerId) => {
        setBusy(true)
        try {
          await call(endpoint, { sessionId, peerId })
          if (endpoint === "group/add") setOpen(false)
          await refresh(endpoint === "group/add")
          setFailure(null)
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }, [call, refresh, sessionId])

      if (pair === null) {
        if (failure === null) return null
        return h("div", { className: "dsh-bs" },
          h("span", { className: "bsErr", title: failure }, `Bridge unavailable: ${failure}`))
      }

      // Peers come as { id, loop } from this host; an older host sends ids only.
      const peerRows = Array.isArray(pair.peers)
        ? pair.peers
        : (Array.isArray(pair.group?.members) ? pair.group.members : [])
            .filter((id) => id !== sessionId)
            .map((id) => ({ id, loop: null }))
      const peerIds = peerRows.map((peer) => peer.id)
      const choices = candidates.filter((id) => id !== sessionId && !peerIds.includes(id))

      const chips = peerRows.map((peer) => {
        const name = titleOf(rows, peer.id)
        const reading = loopReading(peer.loop)
        return h("span", { key: peer.id, className: "bsChip", title: reading === null ? peer.id : `${name}\n${reading.detail}` },
          h("span", { className: "bsChipName" }, name),
          reading === null
            ? null
            : h("span", { className: reading.tone === "warn" ? "bsBudget bsWarn" : "bsBudget", "aria-label": `Reply budget: ${reading.text}` }, reading.text),
          h("button", { className: "bsX", "aria-label": `Unpair ${name}`, disabled: busy, onClick: () => void mutate("group/remove", peer.id) }, "\u00d7"))
      })

      const header = h("div", { className: "dsh-bs", ref: pillRef },
        h("span", { className: "bsLabel" }, "Bridge"),
        pair.error
          ? h("span", { className: "bsWarn", title: pair.error }, "allowlist error")
          : peerRows.length === 0
            ? h("span", { className: "bsNote" }, "Not paired")
            : chips,
        h("button", { className: "bsAdd", disabled: busy, onClick: toggle, "aria-expanded": open ? "true" : "false" },
          open ? "Close" : peerRows.length === 0 ? "+ Pair a session" : "+"),
        peerRows.length > 0
          ? h("button", { className: "bsNote", disabled: busy, onClick: () => void mutate("group/leave", "") }, "unpair all")
          : null,
        failure !== null && pair.error === null
          ? h("span", { className: "bsErr", title: failure }, "save failed")
          : null)

      const row = h("div", { className: "dsh-bsPanel", style: anchor
        ? { right: anchor.right, bottom: anchor.bottom, width: anchor.width, maxHeight: anchor.maxHeight }
        : undefined },
        h("div", { className: "bsPanelHead" },
          h("span", {}, pair.group ? `Add to group "${pair.group.name}"` : "Pair with a new group"),
          h("span", {}, busy ? "saving…" : `${choices.length} sessions`)),
        h("div", { className: "bsList" },
          choices.length === 0
            ? h("div", { className: "bsNote" }, "No other session is available on this host.")
            : choices.map((id) => {
              const folder = folderOf(rows, id)
              return h("button", { key: id, className: "bsItem", disabled: busy, title: id, onClick: () => void mutate("group/add", id) },
                h("span", { className: "bsItemName" }, titleOf(rows, id)),
                folder === "" ? null : h("span", { className: "bsItemMeta" }, folder))
            })))

      const panel = !open
        ? null
        : createPortal !== null
          ? createPortal(row, document.body)
          : row

      return h(React.Fragment, null, header, panel)
    }

    return {
      // Test-only hook: the chip wording is asserted without a browser.
      __loopReading: loopReading,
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
