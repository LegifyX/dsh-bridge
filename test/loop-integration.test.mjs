/**
 * The loop brake, exercised through the real tools on a real bridge instance.
 *
 * The unit tests in loop.test.mjs prove the rules in isolation. These drive the
 * tools an agent actually calls, so a wiring mistake cannot pass unnoticed.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { LocalSessionMessagingImpl, apply } from "../lib/index.js";

/** A live session whose injected user messages are captured. */
function agent(id) {
  const messages = [];
  return {
    id,
    session: { id, status: "idle", header: { origin: "user", delegationDepth: 0 } },
    messages,
    followup(message) {
      messages.push(message);
      return Promise.resolve();
    }
  };
}

/** The smallest host that registers the tools and provides the service. */
function host(live) {
  const tools = [];
  const provided = new Map();
  const ctx = {
    accessor() {},
    provide(name, value) { provided.set(name, value); },
    effect(callback) { return callback() ?? (() => {}); },
    get() { return undefined; },
    tools: {
      register(definition) { tools.push(definition); return () => {}; },
      guard() { return () => {}; }
    },
    agents: {
      get(id) { return live.find((row) => row.id === String(id)); },
      list() { return live.map((row) => ({ session: row.session })); }
    },
    sessionPersistence: { async list() { return []; } },
    workspaceRegistry: { archivedSessionIds: [] }
  };
  apply(ctx);
  return { tools, bridge: provided.get("dshBridge"), ctx };
}

/** Call one tool by name, returning its value. */
async function call(hosted, name, args, owner) {
  const tool = hosted.tools.find((definition) => definition.name === name);
  assert.ok(tool, `tool ${name} is registered`);
  return tool.execute(args, { agent: owner });
}

test("a confirming pair is stopped after the reply budget", async () => {
  const a = agent("session-aaaa");
  const b = agent("session-bbbb");
  const hosted = host([a, b]);

  // A opens with a deliberate send.
  await call(hosted, "session_send", { to: "session-bbbb", text: "work item" }, a);
  assert.equal(b.messages.length, 1, "the first message lands");

  // B answers, A confirms, B confirms: three automatic replies are allowed.
  await call(hosted, "session_reply", { text: "done" }, b);
  await call(hosted, "session_reply", { text: "confirmed" }, a);
  await call(hosted, "session_reply", { text: "also confirmed" }, b);
  const deliveredBefore = a.messages.length + b.messages.length;

  // The next confirmation is refused, and nothing is delivered.
  await assert.rejects(
    () => call(hosted, "session_reply", { text: "agreed, stopping" }, a),
    /loop control: this exchange has already had 3 automatic replies/,
  );
  assert.equal(
    a.messages.length + b.messages.length,
    deliveredBefore,
    "a refused reply does not deliver a message",
  );
});

test("the delivered text warns the receiver how much budget is left", async () => {
  const a = agent("session-aaaa");
  const b = agent("session-bbbb");
  const hosted = host([a, b]);

  await call(hosted, "session_send", { to: "session-bbbb", text: "one" }, a);
  assert.match(b.messages[0].content[0].text, /3 automatic replies left/);

  await call(hosted, "session_reply", { text: "two" }, b);
  assert.match(a.messages[0].content[0].text, /2 automatic replies left/);
});

test("a closing message stops the peer from answering at all", async () => {
  const a = agent("session-aaaa");
  const b = agent("session-bbbb");
  const hosted = host([a, b]);

  await call(hosted, "session_send", { to: "session-bbbb", text: "final", closing: true }, a);
  assert.equal(b.messages.length, 1);
  assert.match(b.messages[0].content[0].text, /exchange is closed\. Do not reply/);

  await assert.rejects(
    () => call(hosted, "session_reply", { text: "ok" }, b),
    /loop control: the exchange is closed/,
  );
  assert.equal(a.messages.length, 0, "the closed exchange delivered nothing back");
});

test("the pair rate limit stops a loop that switches to session_send", async () => {
  const a = agent("session-aaaa");
  const b = agent("session-bbbb");
  const hosted = host([a, b]);
  hosted.bridge.loop.reset();

  // Eight is the window limit; the ninth is refused whatever tool it uses.
  for (let i = 0; i < 8; i += 1) {
    const [from, to] = i % 2 === 0 ? [a, b] : [b, a];
    await call(hosted, "session_send", { to: to.id, text: `m${i}` }, from);
  }
  await assert.rejects(
    () => call(hosted, "session_send", { to: "session-bbbb", text: "again" }, a),
    /loop control: this pair has sent 8 messages in 15 minutes/,
  );
});

test("real work is not throttled: a fresh pair exchanges normally", async () => {
  const a = agent("session-aaaa");
  const b = agent("session-bbbb");
  const hosted = host([a, b]);
  hosted.bridge.loop.reset();

  await call(hosted, "session_send", { to: "session-bbbb", text: "question" }, a);
  await call(hosted, "session_reply", { text: "answer" }, b);
  await call(hosted, "session_send", { to: "session-aaaa", text: "next question" }, b);
  await call(hosted, "session_reply", { text: "next answer" }, a);

  assert.equal(b.messages.length, 2);
  assert.equal(a.messages.length, 2);
});

test("loop control can be switched off from the row config", async () => {
  const a = agent("session-aaaa");
  const b = agent("session-bbbb");
  const tools = [];
  const provided = new Map();
  const ctx = {
    accessor() {},
    provide(name, value) { provided.set(name, value); },
    effect(callback) { return callback() ?? (() => {}); },
    get() { return undefined; },
    tools: { register(definition) { tools.push(definition); return () => {}; }, guard() { return () => {}; } },
    agents: {
      get(id) { return [a, b].find((row) => row.id === String(id)); },
      list() { return [a, b].map((row) => ({ session: row.session })); }
    },
    sessionPersistence: { async list() { return []; } },
    workspaceRegistry: { archivedSessionIds: [] }
  };
  apply(ctx, { loop: { enabled: false } });

  const send = tools.find((definition) => definition.name === "session_send");
  for (let i = 0; i < 12; i += 1) {
    const [from, to] = i % 2 === 0 ? [a, b] : [b, a];
    await send.execute({ to: to.id, text: `m${i}` }, { agent: from });
  }
  assert.equal(a.messages.length + b.messages.length, 12, "nothing was refused");
});

test("the same instance keeps the shipped behaviour when no loop config is given", () => {
  const bridge = new LocalSessionMessagingImpl({
    agents: { list: () => [] },
    workspaceRegistry: { archivedSessionIds: [] },
    sessionPersistence: { async list() { return []; } },
    get: () => undefined
  });
  assert.equal(bridge.loop.settings.enabled, true);
  assert.equal(bridge.loop.settings.maxAutoReplies, 3);
  assert.equal(bridge.loop.settings.maxPerWindow, 8);
});
