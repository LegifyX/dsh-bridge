/**
 * Every tool's declared output schema must describe the value its `execute`
 * returns.
 *
 * DSH validates a tool result against the tool's own `output.schema` AFTER
 * `execute` has run. A schema that declares fewer properties than `execute`
 * returns therefore reports a failure for work that already succeeded. For
 * `session_reply` that meant the message was delivered, the tool reported an
 * error, and the calling agent retried -- duplicating every reply.
 *
 * These tests drive the real tool definitions with a stubbed host, then check
 * each real return value against its own declared schema. No DSH process is
 * needed and no network I/O happens.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { LocalSessionMessagingImpl, apply } from "../lib/index.js";

/** A live session whose injected user messages are captured. */
function agent(id) {
  const messages = [];
  return {
    id,
    status: "idle",
    session: { id, status: "idle", header: { origin: "user", delegationDepth: 0 } },
    messages,
    followup(message) {
      messages.push(message);
      return Promise.resolve();
    },
  };
}

/**
 * The smallest host that `apply` accepts.
 *
 * `effects` runs an effect callback at once, and `guard` records the guard so
 * the test can prove the row installed one. Neither is exercised by these
 * tests beyond being present.
 */
function host(live) {
  const captured = [];
  const guards = [];
  const provided = new Map();
  const ctx = {
    accessor() {},
    provide(name, value) { provided.set(name, value); },
    effect(callback) { return callback() ?? (() => {}); },
    get() { return undefined; },
    tools: {
      register(definition) { captured.push(definition); return () => {}; },
      guard(fn) { guards.push(fn); return () => {}; }
    },
    agents: {
      get(id) { return live.find((row) => row.id === String(id)); },
      list() { return live.map((row) => ({ session: row.session })); }
    },
    sessionPersistence: { async list() { return []; } },
    workspaceRegistry: { archivedSessionIds: [] }
  };
  apply(ctx);
  return { tools: captured, guards, bridge: provided.get("dshBridge"), ctx };
}

/**
 * Validate one value against a tool output schema.
 *
 * DSH's tool schemas use `required: true` on the property itself rather than a
 * JSON-Schema `required` array, and `additionalProperties: false` means every
 * key must be declared. The messages below match the wording DSH reports, so a
 * failure here reads like the real one.
 */
function validate(schema, value, path = "value") {
  const problems = [];
  if (schema === undefined || schema === null) return problems;

  if (Array.isArray(schema)) {
    if (!Array.isArray(value)) return [`${path} must be a list`];
    for (const [index, item] of value.entries()) problems.push(...validate(schema[0], item, `${path}[${index}]`));
    return problems;
  }

  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path} must be an object`];
    const properties = schema.properties ?? {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) problems.push(`"${path}.${key}" is not a declared property (additionalProperties: false)`);
      }
    }
    for (const [key, property] of Object.entries(properties)) {
      const present = Object.hasOwn(value, key) && value[key] !== undefined;
      if (property?.required === true && !present) {
        problems.push(`"${path}.${key}" is required`);
        continue;
      }
      if (present) problems.push(...validate(property, value[key], `${path}.${key}`));
    }
    return problems;
  }

  if (schema.type === "array") {
    if (!Array.isArray(value)) return [`${path} must be a list`];
    for (const [index, item] of value.entries()) problems.push(...validate(schema.items, item, `${path}[${index}]`));
    return problems;
  }

  if (schema.type === "string" && typeof value !== "string") problems.push(`${path} must be a string`);
  if (schema.type === "number" && typeof value !== "number") problems.push(`${path} must be a number`);
  if (schema.type === "boolean" && typeof value !== "boolean") problems.push(`${path} must be a boolean`);
  return problems;
}

/** Run one tool for real and return the value DSH would then validate. */
async function callTool(hosted, name, args, owner) {
  const tool = hosted.tools.find((definition) => definition.name === name);
  assert.ok(tool, `tool ${name} is registered`);
  return tool.execute(args, { agent: owner });
}

test("session_reply declares every property it returns", () => {
  const hosted = host([agent("sender")]);
  const tool = hosted.tools.find((definition) => definition.name === "session_reply");
  const properties = tool.output.schema.properties;
  // `messaging.send` returns all four; a schema that omits one rejects the
  // delivery after it has already happened.
  for (const key of ["messageId", "from", "to", "delivered"]) {
    assert.ok(Object.hasOwn(properties, key), `session_reply declares "${key}"`);
  }
});

test("session_reply reports success after it delivers", async () => {
  const receiver = agent("receiver");
  const sender = agent("sender");
  const hosted = host([receiver, sender]);
  // Put one message into the receiver so it has a sender to answer.
  await hosted.bridge.deliver({ id: "inbound-1", from: "sender", to: "receiver", text: "question" });

  const returned = await callTool(hosted, "session_reply", { text: "answer" }, receiver);
  const schema = hosted.tools.find((definition) => definition.name === "session_reply").output.schema;
  assert.deepEqual(validate(schema, returned), [], "the value session_reply returns satisfies its own schema");
  assert.equal(returned.to, "sender");
  assert.equal(returned.delivered, true);
  // And the answer really did land.
  assert.equal(sender.messages.length, 1);
});

test("every tool's output schema accepts the value its execute returns", async () => {
  const receiver = agent("target-b");
  const sender = agent("source-a");
  const hosted = host([sender, receiver]);
  await hosted.bridge.deliver({ id: "inbound-2", from: "source-a", to: "target-b", text: "hello" });

  // One real invocation per tool, with arguments each accepts.
  const calls = [
    ["session_list", {}, sender],
    ["session_send", { to: "target-b", text: "direct" }, sender],
    ["session_reply", { text: "reply" }, receiver],
    ["session_messages", {}, sender]
  ];

  const failures = [];
  for (const [name, args, owner] of calls) {
    const returned = await callTool(hosted, name, args, owner);
    const tool = hosted.tools.find((definition) => definition.name === name);
    const problems = validate(tool.output.schema, returned);
    if (problems.length > 0) failures.push(`tool "${name}" returned invalid output: ${problems.join("; ")}`);
  }

  assert.deepEqual(failures, [], "no tool reports a failure for its own return value");
});

test("the scope guard is installed by the same row", () => {
  const hosted = host([agent("one"), agent("two")]);
  assert.equal(hosted.guards.length, 1, "one guard covers send and reply");
  assert.ok(hosted.bridge, "the dshBridge service is provided");
});
