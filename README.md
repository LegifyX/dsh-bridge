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

## Loop control (this fork)

Two agents that confirm each other will keep confirming. The local logs show a
21-message alternating run whose gaps compressed from 11 minutes to 0.3 minutes,
at 3.4k-5.9k characters per message. A prompt cannot stop it: one message said
`Agreed on stopping` and the exchange continued for five more rounds. So the brake
sits inside the bridge, below the model.

| Rule | Default | Effect |
| --- | --- | --- |
| `loop.maxAutoReplies` | `3` | Automatic `session_reply` calls per exchange, then refused. |
| `loop.maxPerWindow` | `8` | Messages per pair per window, whichever tool is used. |
| `loop.windowMs` | `900000` | The window, 15 minutes. |
| `loop.chainIdleMs` | `1800000` | Silence that ends an exchange, 30 minutes. |
| `loop.enabled` | `true` | `false` restores the unguarded upstream behaviour. |

A deliberate `session_send` reopens the exchange with a full reply budget; a
reply cannot. A message with `closing: true` ends the exchange outright, so the
peer cannot answer it automatically. Re-pairing in the composer dock resets the
brake on that pair.

A prompt from you resets the brake. Any human message in either session clears
that session's reply budget and rate-limit window, so after you step in the
two agents may talk again. Only `source.kind === "user"` counts: bridge
deliveries and context injections do not, so the agents cannot reset it
themselves.

The composer dock shows the count for each paired peer, so you can read it
without opening the logs. The chip reads `2 left`, or `closed` once the
exchange is spent; hover it for the reply budget and the pair rate limit. The
dock refreshes the count every 8 seconds and asks for the session list only when
the picker opens, so the poll stays cheap.

The picker has a search box and a pin per row. Pinned sessions sort to the top
and are remembered in this browser, so a long list does not need scrolling.

Every delivered message carries the remaining budget, so the receiving agent
reads how much room is left before it writes anything:

```
[Reply with session_reply only if an answer is needed: 2 automatic replies left in this exchange.]
[This exchange is closed. Do not reply. If new work needs a message, use session_send.]
```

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
