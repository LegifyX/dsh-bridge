/**
 * The dock's `state` route must report the loop reading per peer, and must be
 * able to skip the session listing for its poll.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../lib/index.js";

const A = "session-aaaa";
const B = "session-bbbb";
const C = "session-cccc";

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
 * A host whose connection service records each fetch route, so the test can
 * call the dock's RPC exactly as the browser does.
 */
function host(agents, allowlistPath) {
  const routes = new Map();
  const tools = [];
  const provided = new Map();
  const connection = {
    fetch: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      }
    }
  };
  const ctx = {
    accessor() {},
    provide(name, value) { provided.set(name, value); },
    effect(callback) { return callback() ?? (() => {}); },
    get(name) { return name === "connection" ? connection : undefined; },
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
  apply(ctx, { scope: { path: allowlistPath } });
  return { tools, bridge: provided.get("dshBridge"), routes };
}

/** POST one endpoint the way the client connection service does. */
async function rpc(hosted, endpoint, payload) {
  const route = hosted.routes.get(`/api/bridge-scope/${endpoint}`);
  assert.ok(route, `route ${endpoint} is registered`);
  const request = new Request("http://localhost/api/bridge-scope/" + endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "r1", method: `bridge-scope/${endpoint}`, payload })
  });
  const response = await route.fetch(request);
  const body = await response.json();
  assert.equal(body.ok ?? body.result?.ok, true, `rpc ${endpoint} failed: ${JSON.stringify(body)}`);
  return body.result?.value ?? body.result;
}

function allowlistWith(ids) {
  const dir = mkdtempSync(join(tmpdir(), "dock-state-"));
  const file = join(dir, "bridge-scope.json");
  writeFileSync(file, JSON.stringify({ groups: [{ name: "pair", sessions: ids, titles: [] }] }));
  return file;
}

test("state reports one loop reading per peer", async () => {
  const file = allowlistWith([A, B]);
  const hosted = host([agent(A), agent(B)], file);

  const value = await rpc(hosted, "state", { sessionId: A });
  assert.equal(value.group.name, "pair");
  assert.deepEqual(value.peers.map((peer) => peer.id), [B]);

  const loop = value.peers[0].loop;
  assert.equal(loop.enabled, true);
  assert.equal(loop.maxAutoReplies, 3);
  assert.equal(loop.remaining, 3);
  assert.equal(loop.closed, false);
  assert.equal(loop.maxPerWindow, 8);
});

test("the reading moves as replies are sent", async () => {
  const file = allowlistWith([A, B]);
  const a = agent(A);
  const b = agent(B);
  const hosted = host([a, b], file);

  const send = hosted.tools.find((definition) => definition.name === "session_send");
  const reply = hosted.tools.find((definition) => definition.name === "session_reply");
  await send.execute({ to: B, text: "question" }, { agent: a });
  await reply.execute({ text: "answer" }, { agent: b });

  const value = await rpc(hosted, "state", { sessionId: A });
  assert.equal(value.peers[0].loop.autoReplies, 1);
  assert.equal(value.peers[0].loop.remaining, 2);
});

test("a spent exchange reads as closed for the peer", async () => {
  const file = allowlistWith([A, B]);
  const a = agent(A);
  const b = agent(B);
  const hosted = host([a, b], file);
  const send = hosted.tools.find((definition) => definition.name === "session_send");
  await send.execute({ to: B, text: "final", closing: true }, { agent: a });

  const value = await rpc(hosted, "state", { sessionId: A });
  assert.equal(value.peers[0].loop.closed, true);
  assert.match(value.peers[0].loop.remaining >= 0 ? "ok" : "bad", /ok/);
});

test("candidates are listed only when asked", async () => {
  const file = allowlistWith([A, B]);
  const hosted = host([agent(A), agent(B), agent(C)], file);

  const polled = await rpc(hosted, "state", { sessionId: A, candidates: false });
  assert.deepEqual(polled.candidates, [], "the poll skips the listing");

  const opened = await rpc(hosted, "state", { sessionId: A, candidates: true });
  assert.deepEqual(opened.candidates.sort(), [A, B, C].sort(), "opening the picker lists sessions");
});

test("an unpaired session reports no peers, and still no error", async () => {
  const file = allowlistWith([B, C]);
  const hosted = host([agent(A), agent(B)], file);
  const value = await rpc(hosted, "state", { sessionId: A });
  assert.equal(value.group, null);
  assert.equal(value.peers ?? null, null);
});

test("pairing resets the brake on that pair", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dock-reset-"));
  const file = join(dir, "bridge-scope.json");
  writeFileSync(file, JSON.stringify({ groups: [{ name: "pair", sessions: [A, B], titles: [] }] }));
  const a = agent(A);
  const b = agent(B);
  const hosted = host([a, b], file);

  const send = hosted.tools.find((definition) => definition.name === "session_send");
  await send.execute({ to: B, text: "final", closing: true }, { agent: a });
  assert.equal((await rpc(hosted, "state", { sessionId: A })).peers[0].loop.closed, true);

  // Adding an already-paired peer is a deliberate act, so it clears the brake.
  await rpc(hosted, "group/add", { sessionId: A, peerId: B });
  assert.equal((await rpc(hosted, "state", { sessionId: A })).peers[0].loop.closed, false);
});
