/**
 * The composer dock, rendered without a browser.
 *
 * A bug in this file shipped once and nothing caught it: a missing comma turned
 * two array elements into a tagged template (`"a" \`b\``), which is VALID syntax,
 * so `node --check` passed. The slot crashed at runtime with
 * "remainingmax is not a function" and the Bridge row vanished from the GUI.
 *
 * These tests run the real lib/client.js inside a stubbed module loader, call the
 * registered component with fake props, and inspect the tree it returns.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CLIENT = fileURLToPath(new URL("../lib/client.js", import.meta.url));

/**
 * Minimal React stand-in: the component only needs elements, hooks, and a
 * portal. `useState` replays `queue` so a test can render a chosen state.
 */
function makeReact() {
  let queue = [];
  const React = {
    Fragment: Symbol("Fragment"),
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useRef(initial) { return { current: initial }; },
    useMemo(factory) { return factory(); },
    useCallback(callback) { return callback; },
    useEffect() {},
    useState(initial) {
      const value = queue.length > 0 ? queue.shift() : initial;
      return [value, () => {}];
    },
  };
  return {
    React,
    setQueue(next) { queue = next; },
  };
}

/** Load the real client module with the loader the GUI provides. */
function loadClient() {
  let factory = null;
  // The dock inserts its stylesheet through `document`; a detached stub is enough.
  const styleNodes = [];
  globalThis.document = {
    head: {
      appendChild(node) { styleNodes.push(node); return node; },
    },
    createElement: (tag) => ({ tag, attrs: {}, setAttribute(name, value) { this.attrs[name] = value; }, remove() {} }),
    querySelector: () => null,
    body: {},
  };
  globalThis.window = {
    __ModuleLoader__: {
      load(options) {
        assert.equal(options.id, "dsh-bridge");
        factory = options.factory;
      },
    },
  };
  const source = readFileSync(CLIENT, "utf8");
  // The file is a plain script that registers itself on window.
  new Function(source)();
  assert.ok(typeof factory === "function", "the module registers a factory");
  return factory;
}

/** Render one dock component with the given state. */
function render({ useStateQueue, pair, slots, sessionId = "session-aaaa" }) {
  const { React, setQueue } = makeReact();
  setQueue(useStateQueue);
  const factory = loadClient();
  const module = factory((specifier) => {
    if (specifier === "react") return React;
    if (specifier === "react-dom") return { createPortal: (node) => node };
    throw new Error(`unexpected require: ${specifier}`);
  });

  assert.equal(typeof module.apply, "function");
  let component = null;
  const ctx = {
    get: (name) => (name === "connection" ? slots ?? { rpc: { call: async () => ({ ok: true, value: pair }) } } : undefined),
    effect: (callback) => callback() ?? (() => {}),
    slots: {
      inject: (name, callback) => callback(),
      register: (_target, fn) => { component = fn; return () => {}; },
    },
  };
  module.apply(ctx);
  assert.ok(typeof component === "function", "the dock registers a component");

  const props = {
    sessionId,
    ctx,
    useSessions: (selector) => selector({ byId: {} }),
  };
  // The registered entry is a wrapper element around the dock component, so
  // render it the way React would: one level of element expansion.
  const outer = component(props);
  const tree = typeof outer?.type === "function" ? outer.type(outer.props) : outer;
  return { tree, module, React };
}

/** Every string in a rendered tree, so a test can search the text. */
function texts(node, out = []) {
  if (node === null || node === undefined) return out;
  if (typeof node === "string") { out.push(node); return out; }
  if (Array.isArray(node)) { for (const child of node) texts(child, out); return out; }
  if (typeof node === "object") {
    for (const child of node.children ?? []) texts(child, out);
    return out;
  }
  return out;
}

test("an unpaired session renders nothing at all while loading", () => {
  const { tree } = render({ useStateQueue: [null, [], null, false, null, false], pair: null });
  assert.equal(tree, null, "a dock with no reading renders no row");
});

test("a paired session renders the chip with its budget", () => {
  const pair = {
    error: null,
    group: { name: "pair 1", members: ["session-aaaa", "session-bbbb"] },
    peers: [{ id: "session-bbbb", loop: { enabled: true, remaining: 2, autoReplies: 1, closed: false, maxAutoReplies: 3, inWindow: 3, maxPerWindow: 8, windowMs: 900000 } }],
    candidates: [],
  };
  const { tree } = render({ useStateQueue: [pair, [], null, false, null, false], pair });
  const all = texts(tree).join(" | ");
  assert.match(all, /Bridge/, "the label is present");
  assert.match(all, /2 left/, "the budget is on the chip");
  assert.doesNotMatch(all, /Not paired/);
});

test("a spent exchange reads as closed", () => {
  const pair = {
    error: null,
    group: { name: "pair 1", members: ["session-aaaa", "session-bbbb"] },
    peers: [{ id: "session-bbbb", loop: { enabled: true, remaining: 0, autoReplies: 3, closed: true, maxAutoReplies: 3, inWindow: 4, maxPerWindow: 8, windowMs: 900000 } }],
    candidates: [],
  };
  const { tree } = render({ useStateQueue: [pair, [], null, false, null, false], pair });
  const all = texts(tree).join(" | ");
  assert.match(all, /closed/);
});

test("an unpaired session shows the pairing affordance", () => {
  const pair = { error: null, group: null, peers: null, candidates: [] };
  const { tree } = render({ useStateQueue: [pair, [], null, false, null, false], pair });
  const all = texts(tree).join(" | ");
  assert.match(all, /Not paired/);
  assert.match(all, /\+ Pair a session/);
});

test("the chip wording does not crash on a host that sends ids only", () => {
  // An older host has no `peers`; the dock must fall back to `group.members`.
  const pair = { error: null, group: { name: "pair 1", members: ["session-aaaa", "session-bbbb"] }, candidates: [] };
  const { tree } = render({ useStateQueue: [pair, [], null, false, null, false], pair });
  const all = texts(tree).join(" | ");
  assert.match(all, /Bridge/);
});

test("the reading is refused when loop control is off", () => {
  const { module } = render({ useStateQueue: [null, [], null, false, null, false], pair: null });
  assert.equal(module.__loopReading({ enabled: false, remaining: 2 }), null);
  assert.equal(module.__loopReading(null), null);
});

test("the reading warns before the rate limit bites", () => {
  const { module } = render({ useStateQueue: [null, [], null, false, null, false], pair: null });
  const calm = module.__loopReading({ enabled: true, remaining: 2, maxAutoReplies: 3, inWindow: 1, maxPerWindow: 8, windowMs: 900000, closed: false });
  assert.equal(calm.text, "2 left");
  assert.equal(calm.tone, "note");
  assert.match(calm.detail, /2 of 3 automatic replies left/);
  assert.match(calm.detail, /1 of 8 messages in the last 15 minutes/);

  const near = module.__loopReading({ enabled: true, remaining: 1, maxAutoReplies: 3, inWindow: 7, maxPerWindow: 8, windowMs: 900000, closed: false });
  assert.equal(near.tone, "warn", "two slots from the limit warns");

  const closed = module.__loopReading({ enabled: true, remaining: 0, maxAutoReplies: 3, inWindow: 2, maxPerWindow: 8, windowMs: 900000, closed: true });
  assert.equal(closed.text, "closed");
  assert.match(closed.detail, /cannot answer automatically/);
});
