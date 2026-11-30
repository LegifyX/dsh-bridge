/**
 * A human prompt hands the reply budget back.
 *
 * The brake stops two models confirming each other unattended. A person
 * stepping into either session is the event that re-authorises the exchange, so
 * it clears the reply budget and the rate-limit window for every pair that
 * session belongs to.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../lib/index.js";

const A = "session-aaaa";
const B = "session-bbbb";

function agent(id) {
  const messages = [];
  return {
    id,
    session: { id, status: "idle", header: { origin: "user", delegationDepth: 0 } },
    messages,
    followup(message) { messages.push(message); return Promise.resolve(); }
  };
}

/**
 * A host that captures event listeners, so the test can fire the inbox event
 * exactly as the agent loop does.
 */
function host(agents) {
  const dir = mkdtempSync(join(tmpdir(), "human-reset-"));
  const allowlist = join(dir, "bridge-scope.json");
  writeFileSync(allowlist, JSON.stringify({ groups: [{ name: "pair", sessions: [A, B], titles: [] }] }));

  const tools = [];
  const provided = new Map();
  const listeners = new Map();
  const ctx = {
    accessor() {},
    provide(name, value) { provided.set(name, value); },
    effect(callback) { return callback() ?? (() => {}); },
    get() { return undefined; },
    on(name, listener) {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
      return () => {};
    },
    tools: {
      register(definition) { tools.push(definition); return () => {}; },
      guard() { return () => {}; }
    },
    agents: {
      get(id) { return agents.find((row) => row.id === String(id)); },
      list() { return agents.map((row) => ({ session: row.session })); }
    },
    sessionPersistence: { async list() { return []; } },
    workspaceRegistry: { archivedSessionIds: [] }
  };
  apply(ctx, { scope: { path: allowlist } });
  return {
    tools,
    bridge: provided.get("dshBridge"),
    /** Fire the inbox event the agent loop emits for one appended message. */
    inbox(agentId, source) {
      const target = agents.find((row) => row.id === agentId);
      for (const listener of listeners.get("agent/inbox/inserted") ?? []) {
        listener({ agent: target, message: { role: "user", source, content: [] } });
      }
    }
  };
}

/** Send until the budget refuses, returning how many replies were allowed. */
async function exhaust(hosted, a, b) {
  const send = hosted.tools.find((definition) => definition.name === "session_send");
  const reply = hosted.tools.find((definition) => definition.name === "session_reply");
  await send.execute({ to: B, text: "work" }, { agent: a });
  let allowed = 0;
  for (let i = 0; i < 8; i += 1) {
    const [from, to] = i % 2 === 0 ? [b, a] : [a, b];
    try {
      await reply.execute({ text: `confirm ${i}` }, { agent: from });
      allowed += 1;
    } catch {
      return allowed;
    }
  }
  return allowed;
}

test("a human prompt in either session restores the reply budget", async () => {
  const a = agent(A);
  const b = agent(B);
  const hosted = host([a, b]);

  assert.equal(await exhaust(hosted, a, b), 3, "the budget is three automatic replies");
  const reply = hosted.tools.find((definition) => definition.name === "session_reply");
  await assert.rejects(() => reply.execute({ text: "again" }, { agent: a }), /loop control/);

  // The human types into B.
  hosted.inbox(B, { kind: "user" });

  // The exchange may continue: the budget is whole again.
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).autoReplies, 0);
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).inWindow, 0);
  await reply.execute({ text: "after the human spoke" }, { agent: a });
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).autoReplies, 1);
});

test("a human prompt also clears the pair rate-limit window", async () => {
  const a = agent(A);
  const b = agent(B);
  const hosted = host([a, b]);
  const send = hosted.tools.find((definition) => definition.name === "session_send");
  hosted.bridge.loop.reset();

  for (let i = 0; i < 8; i += 1) {
    const [from, to] = i % 2 === 0 ? [a, b] : [b, a];
    await send.execute({ to: to.id, text: `m${i}` }, { agent: from });
  }
  await assert.rejects(() => send.execute({ to: B, text: "blocked" }, { agent: a }), /8 messages/);

  hosted.inbox(A, { kind: "user" });
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).inWindow, 0);
  await send.execute({ to: B, text: "allowed now" }, { agent: a });
});

test("a bridge delivery is not a human prompt", async () => {
  const a = agent(A);
  const b = agent(B);
  const hosted = host([a, b]);

  assert.equal(await exhaust(hosted, a, b), 3);
  // The event fires for every inbox insertion, including the bridge's own.
  hosted.inbox(B, { kind: "plugin:dsh-bridge", form: "relay" });
  hosted.inbox(A, { kind: "plugin:dsh-bridge", form: "relay" });
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).autoReplies, 3, "still spent");
  const reply = hosted.tools.find((definition) => definition.name === "session_reply");
  await assert.rejects(() => reply.execute({ text: "still blocked" }, { agent: a }), /loop control/);
});

test("another producer's context does not reset the budget", async () => {
  const a = agent(A);
  const b = agent(B);
  const hosted = host([a, b]);
  assert.equal(await exhaust(hosted, a, b), 3);

  // An agent writing kind "user" would defeat the brake, so only the human
  // kinds are allowed; context injections carry their own kind.
  hosted.inbox(A, { kind: "time-context" });
  hosted.inbox(A, { kind: "runtime-context" });
  hosted.inbox(A, { kind: "agent-instructions" });
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).autoReplies, 3);

  hosted.inbox(A, { kind: "user" });
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).autoReplies, 0, "the human resets it");
});

test("a human prompt in an unrelated session leaves the pair alone", async () => {
  const a = agent(A);
  const b = agent(B);
  const other = agent("session-zzzz");
  const hosted = host([a, b, other]);
  assert.equal(await exhaust(hosted, a, b), 3);

  hosted.inbox("session-zzzz", { kind: "user" });
  assert.equal(hosted.bridge.loop.inspect({ a: A, b: B }).autoReplies, 3);
});

test("resetForSession clears only the pairs that session belongs to", () => {
  const a = agent(A);
  const b = agent(B);
  const other = agent("session-zzzz");
  const hosted = host([a, b, other]);
  const loop = hosted.bridge.loop;
  loop.record({ from: A, to: B, tool: "session_send" });
  loop.record({ from: A, to: "session-zzzz", tool: "session_send" });
  loop.record({ from: B, to: "session-wwww", tool: "session_send" });

  assert.equal(loop.resetForSession(A), 2, "both pairs of A are cleared");
  assert.equal(loop.inspect({ a: B, b: "session-wwww" }).closed, false);
  assert.equal(loop.inspect({ a: B, b: "session-wwww" }).inWindow, 1, "the untouched pair keeps its window");
  assert.equal(loop.resetForSession(""), 0, "no id clears nothing");
});
