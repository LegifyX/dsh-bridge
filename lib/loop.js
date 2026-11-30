/**
 * Loop control for one pair of sessions.
 *
 * Two agents that confirm each other's work will keep confirming. The local
 * logs show the cost: a 21-message alternating run whose gaps compressed from
 * 11 minutes to 0.3 minutes, at 3.4k-5.9k characters per message. A prompt
 * cannot stop it -- one message said "Agreed on stopping" and the exchange
 * continued for five more rounds. So the brake belongs here, below the model.
 *
 * Three rules, in the order a call meets them:
 *
 *   1. Pair rate limit -- a hard ceiling on messages per pair per window. This
 *      bounds any loop, including one that switches tool to dodge rule 2.
 *   2. Reply budget -- the automatic replies (`session_reply`) in one exchange
 *      are capped. After the cap the receiver must use `session_send`, which is
 *      deliberate, to continue.
 *   3. Closing flag -- a message marked `closing` ends the exchange: the peer
 *      cannot answer it automatically.
 *
 * State is per pair, in memory, and expires two ways: after `chainIdleMs` of
 * silence, or when a deliberate `session_send` reopens the exchange.
 */

/** Defaults; every one is overridable from `cordis.yml`. */
export const LOOP_DEFAULTS = Object.freeze({
  enabled: true,
  maxAutoReplies: 3,
  maxPerWindow: 8,
  windowMs: 15 * 60 * 1000,
  chainIdleMs: 30 * 60 * 1000,
})

/** Settings for this guard, with defaults applied. */
export function resolveLoopConfig(config = {}) {
  const pick = (key, fallback, floor) => {
    const value = config?.[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < floor) return fallback
    return value
  }
  return {
    enabled: config?.enabled !== false,
    maxAutoReplies: pick('maxAutoReplies', LOOP_DEFAULTS.maxAutoReplies, 1),
    maxPerWindow: pick('maxPerWindow', LOOP_DEFAULTS.maxPerWindow, 1),
    windowMs: pick('windowMs', LOOP_DEFAULTS.windowMs, 1000),
    chainIdleMs: pick('chainIdleMs', LOOP_DEFAULTS.chainIdleMs, 1000),
  }
}

/** Stable key for one unordered pair of sessions. */
export function pairKey(a, b) {
  const left = String(a)
  const right = String(b)
  return left < right ? `${left}|${right}` : `${right}|${left}`
}

/** Minutes for a message aimed at a person reading a refusal. */
function minutes(ms) {
  return Math.round(ms / 60000)
}

/**
 * Create the guard for one bridge instance.
 * @param config - `loop` configuration from the row.
 * @returns admit/preview/record/reset/inspect, all synchronous.
 */
export function createLoopGuard(config = {}) {
  const settings = resolveLoopConfig(config)
  /** pairKey -> { autoReplies, closed, lastAt, lastFrom } */
  const chains = new Map()
  /** pairKey -> timestamps inside the current window */
  const sent = new Map()

  /** The live chain for a pair, or undefined when it has expired. */
  function liveChain(key, now) {
    const chain = chains.get(key)
    if (chain === undefined) return undefined
    if (now - chain.lastAt > settings.chainIdleMs) {
      chains.delete(key)
      return undefined
    }
    return chain
  }

  /** Timestamps still inside the window, pruned in place. */
  function liveWindow(key, now) {
    const rows = (sent.get(key) ?? []).filter((at) => now - at <= settings.windowMs)
    if (rows.length === 0) sent.delete(key)
    else sent.set(key, rows)
    return rows
  }

  /**
   * Whether one send may proceed.
   * @param input - `from`, `to`, `tool` ("session_send" or "session_reply"), `now`.
   * @returns `{ ok: true }`, or `{ ok: false, reason }` with a model-readable reason.
   */
  function admit(input) {
    const { from, to, tool, now = Date.now() } = input ?? {}
    if (!settings.enabled) return { ok: true }
    if (typeof from !== 'string' || typeof to !== 'string' || from === '' || to === '') return { ok: true }

    const key = pairKey(from, to)
    const window = liveWindow(key, now)
    if (window.length >= settings.maxPerWindow) {
      return {
        ok: false,
        reason: `dsh-bridge loop control: this pair has sent ${window.length} messages in ${minutes(settings.windowMs)} minutes, the limit. Wait, or let the human send. Do not retry this message.`,
      }
    }

    const chain = liveChain(key, now)
    if (tool === 'session_reply' && chain !== undefined) {
      if (chain.closed) {
        return {
          ok: false,
          reason: 'dsh-bridge loop control: the exchange is closed. The last message needed no reply. Do not reply again.',
        }
      }
      if (chain.autoReplies >= settings.maxAutoReplies) {
        return {
          ok: false,
          reason: `dsh-bridge loop control: this exchange has already had ${chain.autoReplies} automatic replies, the limit. The conversation is over. Only a deliberate session_send can continue it.`,
        }
      }
    }
    return { ok: true }
  }

  /**
   * The one-line note appended to a delivered message, so the receiver knows
   * how much reply budget is left before it writes anything.
   */
  function preview(input) {
    const { from, to, tool, closing = false, now = Date.now() } = input ?? {}
    if (!settings.enabled) return ''
    const key = pairKey(from, to)
    const chain = liveChain(key, now)
    // This message closes the exchange, so the receiver may not answer it.
    if (closing === true || chain?.closed === true) {
      return '\n\n[This exchange is closed. Do not reply. If new work needs a message, use session_send.]'
    }
    // A deliberate send reopens the exchange, so it starts with a full budget.
    const used = tool === 'session_send' ? 0 : (chain?.autoReplies ?? 0) + (tool === 'session_reply' ? 1 : 0)
    const remaining = Math.max(0, settings.maxAutoReplies - used)
    if (remaining === 0) {
      return '\n\n[This exchange is closed. Do not reply. If new work needs a message, use session_send.]'
    }
    return `\n\n[Reply with session_reply only if an answer is needed: ${remaining} automatic ${remaining === 1 ? 'reply' : 'replies'} left in this exchange.]`
  }

  /**
   * Record one accepted send.
   * @param input - `from`, `to`, `tool`, `closing`, `now`.
   */
  function record(input) {
    const { from, to, tool, closing = false, now = Date.now() } = input ?? {}
    if (!settings.enabled) return
    if (typeof from !== 'string' || typeof to !== 'string' || from === '' || to === '') return

    const key = pairKey(from, to)
    // Prune first, then append to the array that is actually stored.
    const window = liveWindow(key, now)
    window.push(now)
    sent.set(key, window)

    if (tool === 'session_send') {
      // A deliberate send starts a fresh exchange, whatever came before.
      chains.set(key, { autoReplies: 0, closed: false, lastAt: now, lastFrom: from })
    } else {
      const chain = liveChain(key, now) ?? { autoReplies: 0, closed: false, lastAt: now, lastFrom: from }
      if (tool === 'session_reply') chain.autoReplies += 1
      chain.lastAt = now
      chain.lastFrom = from
      chains.set(key, chain)
    }

    if (closing) {
      const chain = chains.get(key)
      chain.closed = true
      chains.set(key, chain)
    }
  }

  /** Forget one pair, or every pair. Used by the dock's reset. */
  function reset(input) {
    if (input === undefined) {
      chains.clear()
      sent.clear()
      return
    }
    const { a, b } = input
    if (typeof a !== 'string' || typeof b !== 'string') return
    const key = pairKey(a, b)
    chains.delete(key)
    sent.delete(key)
  }

  /**
   * Forget every pair that involves one session.
   *
   * This is what a human prompt does. The brake exists to stop two models from
   * confirming each other unattended; a person stepping in is exactly the event
   * that should hand the budget back. Both the reply budget and the rate-limit
   * window are cleared, because the human has re-authorised the exchange.
   * @param sessionId - The session a human prompted.
   * @returns how many pairs were cleared.
   */
  function resetForSession(sessionId) {
    const id = String(sessionId ?? '')
    if (id === '') return 0
    let cleared = 0
    for (const key of [...chains.keys()]) {
      if (key.split('|').includes(id)) {
        chains.delete(key)
        cleared += 1
      }
    }
    for (const key of [...sent.keys()]) {
      if (key.split('|').includes(id)) sent.delete(key)
    }
    return cleared
  }

  /** Reading of one pair, for the dock and for diagnostics. */
  function inspect(input) {
    const { a, b, now = Date.now() } = input ?? {}
    const key = pairKey(a, b)
    const chain = liveChain(key, now)
    const window = liveWindow(key, now)
    return {
      enabled: settings.enabled,
      // `remaining` is the number the dock shows: automatic replies still open.
      remaining: Math.max(0, settings.maxAutoReplies - (chain?.autoReplies ?? 0)),
      autoReplies: chain?.autoReplies ?? 0,
      closed: chain?.closed ?? false,
      maxAutoReplies: settings.maxAutoReplies,
      inWindow: window.length,
      maxPerWindow: settings.maxPerWindow,
      windowMs: settings.windowMs,
    }
  }

  return { admit, preview, record, reset, resetForSession, inspect, settings }
}
