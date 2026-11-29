<div align="center">

<img src="docs/assets/hero.svg" alt="DSH Bridge" width="100%" />

# DSH Bridge

[English](README.md) · [简体中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-bridge?style=flat-square&color=374151)](https://www.npmjs.com/package/dsh-bridge) [![License: MIT](https://img.shields.io/badge/License-MIT-374151?style=flat-square)](LICENSE) [![DSH plugin](https://img.shields.io/badge/DSH-plugin-374151?style=flat-square)](https://github.com/topics/dsh-plugin)

</div>

Let sessions in one DeepSeek Harness host discover each other and exchange messages. Bridge is the local foundation beneath Chat rooms and trusted Weave delivery.

## Four tools, one local host

| Tool | Purpose |
| --- | --- |
| `session_list` | Discover sessions and their current state. |
| `session_send` | Send by exact session ID or human-readable title. |
| `session_reply` | Answer the session that last delivered a message here. |
| `session_messages` | Read a bounded recent delivery log. |

A delivery arrives as a user message, so the receiving agent reads it in its own
conversation. Text that agent writes into that conversation stays there: only
`session_reply` or `session_send` reaches another session. Every delivered
message carries that reminder, so the receiver knows how to answer without
naming a target.

## Quick start

```bash
dsh plugin --profile web add dsh-bridge@latest
dsh web
```

Ask an agent to list sessions, then send a message to the intended session. Bridge adds tools directly; it has no separate settings page.

For `session_send`, `mode: auto` tries the ID before the title; `id` and `name` select one lookup method. Titles match case-insensitively. Ambiguous names return candidate IDs instead of choosing a recipient for you.

## Delivery that respects session state

```mermaid
flowchart LR
  Send[Send message] --> Resolve[Resolve target]
  Resolve --> Live[Live session]
  Resolve --> Cold[Resume persisted session]
  Live --> Queue[Queue follow-up]
  Cold --> Queue
```

- Idle agents wake; running agents receive queued work.
- Persisted sessions resume with their recorded preset and model.
- Concurrent requests to a cold session share one resume operation.
- Archived sessions reject delivery and are not woken.
- Cancelling during a cold resume prevents a late follow-up, even if the shared load finishes.

A delivery acknowledgement means the session accepted the follow-up. It does not mean the model has processed it or completed the task.

## Configuration

| Field | Default | Purpose |
| --- | --- | --- |
| `recentMessages` | `1000` | Retained messages per host. |
| `dedupeCapacity` | `10000` | Remembered external message IDs. |
| `maxMessagesPerRead` | `100` | Maximum messages returned per read. |

## Session scope (this fork)

Upstream registers `session_send` for every session in the host, so any session
can message any other by id or title. This fork adds a scope guard that requires
a caller and a target to be members of the SAME group. Two groups never reach
each other, and a session in no group cannot send at all.

| Field | Default | Purpose |
| --- | --- | --- |
| `scope.enabled` | `true` | `false` restores the unguarded upstream behaviour. |
| `scope.path` | `$DSH_HOME/bridge-scope.json` | The allowlist file. |

Pair from the GUI: a **Bridge** row sits under the composer in every session.
Select **+ Pair a session** and pick the peer. The peer becomes a chip; `×`
unpairs it. The allowlist is re-read at every send, so a click takes effect at
once. A missing, unreadable, invalid, or empty file refuses every send rather
than permitting it.

```json
{ "groups": [ { "name": "Release", "sessions": ["session-<id-a>", "session-<id-b>"], "titles": [] } ] }
```

A flat `{ "sessions": [], "titles": [] }` from an early version still loads, as
one group named `default`.

## Plugin integration

`ctx.dshBridge` is the public service. Trusted transports call `deliverExternal()` so local and external delivery share the same follow-up and audit path. Its optional `signal` carries cancellation through session resolution.

[DSH Weave](https://github.com/baixianger/dsh-weave) supplies cross-host transport; [DSH Chat](https://github.com/baixianger/dsh-chat) supplies rooms and a Web conversation view. Neither is required for local messaging.

## Retention & boundaries

Bridge operates within one host process. Its recent-message log and duplicate-ID table live in memory and reset on plugin unload or reload; they are not a durable mailbox. The old `ctx.sessionMessaging` accessor remains a temporary compatibility alias.

## Development & feedback

```bash
npm ci
npm run check
```

[Report an issue](https://github.com/baixianger/dsh-bridge/issues) · [Release notes](RELEASES.md) · [MIT license](LICENSE)
