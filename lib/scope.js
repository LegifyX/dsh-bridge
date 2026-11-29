/**
 * Session scope: confine `session_send` to explicitly paired sessions.
 *
 * dsh-bridge registers `session_send` for every session in the host, so any
 * session can message any other. This module installs one tool guard: a send is
 * refused unless the calling session AND the target are members of the SAME
 * group in the allowlist. Two groups never reach each other.
 *
 * It also serves the small RPC face the composer dock uses to read and edit the
 * allowlist, so pairing needs no hand-edited file.
 *
 * Allowlist (re-read at every guarded call, so an edit takes effect at once):
 *
 *   { "groups": [ { "name": "Release", "sessions": ["session-<id>"], "titles": [] } ] }
 *
 * A missing, unreadable, invalid, or empty file REFUSES every send. A flat
 * `{ sessions, titles }` pair from an early version still loads, as one group.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The tools this module guards. A reply is a send to the last inbound sender. */
const GUARDED_TOOLS = new Set(['session_send', 'session_reply'])

/** RPC namespace, served as POST /api/bridge-scope/<endpoint>. */
const API_CHANNEL = '/api'
const NAMESPACE = 'bridge-scope'
const ENDPOINTS = ['state', 'group/add', 'group/remove', 'group/leave']

/**
 * Resolve the allowlist path.
 * @param configured - `scope.path` configuration, when the deployment sets one.
 * @returns Absolute path to the allowlist file.
 */
export function resolveAllowlistPath(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  const envHome = typeof process.env['DSH_HOME'] === 'string' ? process.env['DSH_HOME'].trim() : ''
  const home = envHome !== '' ? envHome : join(homedir(), '.dsh')
  return join(home, 'bridge-scope.json')
}

/** Keep only the non-empty strings of a JSON value. */
function strings(value) {
  return (Array.isArray(value) ? value : [])
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/**
 * Read and normalise the allowlist.
 * @param file - Absolute allowlist path.
 * @returns `{ groups }` on success, `{ error }` when the file is unusable.
 */
export function loadAllowlist(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    return { error: `cannot read ${file} (${error?.code ?? error?.message ?? 'unknown error'})` }
  }
  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    return { error: `cannot parse ${file} (${error?.message ?? 'invalid JSON'})` }
  }
  const record = typeof data === 'object' && data !== null ? data : {}
  const raw = Array.isArray(record['groups'])
    ? record['groups']
    : // An early version stored one flat pair list; that is one group.
      [{ name: 'default', sessions: record['sessions'], titles: record['titles'] }]
  const groups = []
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry !== 'object' || entry === null) continue
    const ids = new Set(strings(entry['sessions']))
    const titles = new Set(strings(entry['titles']).map((title) => title.toLowerCase()))
    if (ids.size === 0 && titles.size === 0) continue
    groups.push({ name: typeof entry['name'] === 'string' ? entry['name'] : 'group', ids, titles })
  }
  return { groups }
}

/** Write one normalised group list back to the file. */
function saveAllowlist(file, groups) {
  const body = {
    groups: groups.map((group) => ({
      name: group.name,
      sessions: [...group.ids],
      titles: [...group.titles],
    })),
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
}

/** The group that holds this session, or undefined. */
function groupOf(groups, sessionId) {
  return groups.find((group) => group.ids.has(sessionId))
}

/**
 * Decide one guarded call.
 * @param input - Tool name, arguments, calling session id, file path, allowlist.
 * @returns a refusal reason, or undefined to let the call proceed.
 */
export function denialReason(input) {
  const { toolName, args, callerId, file, allowlist } = input ?? {}
  if (!GUARDED_TOOLS.has(toolName)) return undefined
  const prefix = `${toolName} refused by dsh-bridge scope:`
  if (allowlist?.error !== undefined) {
    return `${prefix} the allowlist is unusable: ${allowlist.error}. Fix ${file}, then retry.`
  }
  if (typeof callerId !== 'string' || callerId === '') {
    return `${prefix} the calling session has no id, so it cannot be on the allowlist (${file}).`
  }
  const group = groupOf(allowlist.groups ?? [], callerId)
  if (group === undefined) {
    return `${prefix} the calling session ${callerId} is in no group (${file}). Pair it with the composer dock first.`
  }
  const to = typeof args?.['to'] === 'string' ? args['to'].trim() : ''
  if (to === '') {
    return `${prefix} the target is empty. Name a session id or title from group "${group.name}".`
  }
  if (group.ids.has(to) || group.titles.has(to.toLowerCase())) return undefined
  const members = [...group.ids].join(', ') || '(none)'
  return `${prefix} the target "${to}" is not in group "${group.name}" with ${callerId} (${file}). Group members: ${members}.`
}

/** Whether one stored or live session belongs in the picker. */
function isListed(header) {
  if (header?.origin === 'subagent') return false
  if (typeof header?.delegationDepth === 'number' && header.delegationDepth > 0) return false
  return true
}

/** Every session that may appear in the picker: live first, then stored. */
async function listedSessions(ctx) {
  const ids = new Set()
  try {
    for (const agent of ctx?.agents?.list?.() ?? []) {
      const session = agent?.session
      if (!isListed(session?.header)) continue
      if (session?.id !== undefined) ids.add(String(session.id))
    }
  } catch {
    /* a missing agent list only narrows the picker */
  }
  try {
    const persistence = ctx?.sessionPersistence ?? ctx?.get?.('sessionPersistence')
    const snapshots = await persistence?.list?.()
    for (const snapshot of snapshots ?? []) {
      const header = snapshot?.header ?? snapshot
      if (!isListed(header)) continue
      if (header?.id !== undefined) ids.add(String(header.id))
    }
  } catch {
    /* stored sessions are optional for the picker */
  }
  return ids
}

/**
 * Install one JSON-RPC route on the host connection.
 * @param ctx - Cordis context carrying the optional `connection` service.
 * @param path - Endpoint path, `/<channel>/<endpoint>`.
 * @param handler - Receives the decoded payload, returns the RPC result value.
 * @returns a disposer, or undefined when this host has no fetch registry.
 */
function registerRoute(ctx, path, handler) {
  const connection = ctx?.get?.('connection') ?? ctx?.connection
  const register = connection?.fetch?.register
  if (typeof register !== 'function') return undefined
  return register.call(connection.fetch, {
    path,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try {
        body = await request.json()
      } catch {
        return new Response('body is not JSON', { status: 400 })
      }
      const rpcId = body?.rpcId
      let result
      try {
        result = { ok: true, value: await handler(body?.payload ?? {}) }
      } catch (error) {
        result = { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error) } }
      }
      return Response.json({ type: 'server-response', rpcId, result })
    },
  })
}

/** Run one setup callback through `ctx.effect`, or at once when absent. */
function withEffect(ctx, callback, label) {
  if (typeof ctx?.effect === "function") return ctx.effect(callback, label);
  const dispose = callback();
  return typeof dispose === "function" ? dispose : () => undefined;
}

/**
 * Mount the scope guard and the pairing RPC face.
 * @param ctx - Cordis context of the dsh-bridge row.
 * @param config - `scope` configuration; `path` overrides the allowlist file.
 * @param api - `lastInboundFrom(sessionId)` resolves the sender a reply answers.
 */
export function installScope(ctx, config = {}, api = {}) {
  const file = resolveAllowlistPath(config?.['path'])
  const read = () => loadAllowlist(file)
  const requireGroup = (sessionId) => {
    const allowlist = read()
    if (allowlist.error !== undefined) throw new Error(allowlist.error)
    return { allowlist, group: groupOf(allowlist.groups, sessionId) }
  }

  const dropIfTooSmall = (allowlist, group) => {
    if (group === undefined || group.ids.size >= 2) return
    const index = allowlist.groups.indexOf(group)
    if (index >= 0) allowlist.groups.splice(index, 1)
  }

  const handlers = {
    async state(payload) {
      const sessionId = String(payload?.sessionId ?? '')
      const allowlist = read()
      // The dock polls for the counts alone; listing sessions costs a scan, so
      // only the picker asks for candidates.
      const withCandidates = payload?.candidates !== false
      const listed = withCandidates ? await listedSessions(ctx) : new Set()
      const candidates = withCandidates ? [...listed].sort() : []
      if (allowlist.error !== undefined) {
        return { file, error: allowlist.error, group: null, peers: null, candidates }
      }
      const group = groupOf(allowlist.groups, sessionId)
      if (group === undefined) {
        return { file, error: null, group: null, peers: null, candidates }
      }
      const members = [...group.ids].sort()
      // One loop reading per peer, so the dock can show how much reply budget is
      // left before the brake refuses the next automatic answer.
      const peers = members
        .filter((id) => id !== sessionId)
        .map((id) => ({
          id,
          loop: typeof api.inspectLoop === 'function' ? api.inspectLoop(sessionId, id) : null,
        }))
      return {
        file,
        error: null,
        group: { name: group.name, members },
        peers,
        candidates,
      }
    },
    async 'group/add'(payload) {
      const sessionId = String(payload?.sessionId ?? '')
      const peerId = String(payload?.peerId ?? '')
      if (sessionId === '' || peerId === '' || sessionId === peerId) throw new Error('group/add needs two different session ids')
      const { allowlist, group } = requireGroup(sessionId)
      if (group === undefined) {
        allowlist.groups.push({ name: `pair ${allowlist.groups.length + 1}`, ids: new Set([sessionId, peerId]), titles: new Set() })
      } else {
        group.ids.add(peerId)
      }
      saveAllowlist(file, allowlist.groups)
      // Pairing is a deliberate human act, so it also clears any loop brake
      // left on this pair by an earlier exchange.
      if (typeof api.resetLoop === 'function') api.resetLoop(sessionId, peerId)
      return { saved: true }
    },
    async 'group/remove'(payload) {
      const sessionId = String(payload?.sessionId ?? '')
      const peerId = String(payload?.peerId ?? '')
      const { allowlist, group } = requireGroup(sessionId)
      if (group !== undefined) {
        group.ids.delete(peerId)
        dropIfTooSmall(allowlist, group)
        saveAllowlist(file, allowlist.groups)
      }
      return { saved: true }
    },
    async 'group/leave'(payload) {
      const sessionId = String(payload?.sessionId ?? '')
      const { allowlist, group } = requireGroup(sessionId)
      if (group !== undefined) {
        group.ids.delete(sessionId)
        dropIfTooSmall(allowlist, group)
        saveAllowlist(file, allowlist.groups)
      }
      return { saved: true }
    },
  }

  for (const endpoint of ENDPOINTS) {
    withEffect(
      ctx,
      () => registerRoute(ctx, `${API_CHANNEL}/${NAMESPACE}/${endpoint}`, handlers[endpoint]) ?? (() => undefined),
      `dsh-bridge scope: ${endpoint} route`,
    )
  }

  withEffect(ctx, () => {
    const register = ctx?.tools?.['guard']
    // A host with no guard seam keeps messaging; it simply cannot confine it.
    // Fail-closed belongs to the allowlist, not to a missing seam.
    if (typeof register !== 'function') return () => undefined
    const dispose = register.call(ctx.tools, (execution) => {
      const toolName = execution?.name
      if (!GUARDED_TOOLS.has(toolName)) return undefined
      const callerId = execution?.agent?.session?.id
      // A send names its target; a reply answers whoever last delivered here.
      const to = toolName === "session_send"
        ? (typeof execution?.arguments?.to === "string" ? execution.arguments.to : "")
        : (typeof api.lastInboundFrom === "function" ? api.lastInboundFrom(callerId) : undefined)
      if (to === undefined) return undefined
      return denialReason({
        toolName,
        args: { to },
        callerId,
        file,
        allowlist: read(),
      })
    })
    return typeof dispose === 'function' ? dispose : () => undefined
  }, 'dsh-bridge scope: send and reply group guard')

  return file
}
