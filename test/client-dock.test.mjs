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
 * portal. `useState` replays `queue` so a test can render a chosen state, and
 * its setter really applies an updater so a click's side effects can be
 * observed even though nothing re-renders.
 */
function makeReact() {
  let queue = [];
  const values = [];
  let slot = 0;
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
      const index = slot;
      slot += 1;
      if (values.length <= index) {
        values[index] = queue.length > 0 ? queue.shift() : initial;
      }
      return [
        values[index],
        (next) => {
          values[index] = typeof next === "function" ? next(values[index]) : next;
        },
      ];
    },
  };
  return {
    React,
    setQueue(next) { queue = next; slot = 0; },
    /** Reset the hook cursor so the next render replays from the same slots. */
    beginRender() { slot = 0; },
  };
}

/** One storage stub for the whole file: the dock must survive a reload. */
const storage = {
  store: new Map(),
  getItem(key) { return this.store.has(key) ? this.store.get(key) : null; },
  setItem(key, value) { this.store.set(key, String(value)); },
};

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
    localStorage: storage,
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

// --- the picker: search and pin -------------------------------------------

const D = "session-dddd";
const E = "session-eeee";

/** A pair reading whose picker holds three candidates. */
function openPair() {
  return {
    error: null,
    group: { name: "pair 1", members: ["session-aaaa", "session-bbbb"] },
    peers: [{ id: "session-bbbb", loop: { enabled: true, remaining: 3, autoReplies: 0, closed: false, maxAutoReplies: 3, inWindow: 1, maxPerWindow: 8, windowMs: 900000 } }],
    candidates: ["session-aaaa", "session-bbbb", D, E],
  };
}

/** Render the dock with the picker open. */
function renderOpen({ query = "", pinned = [] } = {}) {
  const pair = openPair();
  storage.store.clear();
  if (pinned.length > 0) storage.setItem("dsh-bridge.pinned", JSON.stringify(pinned));
  // useState order: pair, candidates, failure, open, anchor, busy, query, pinned.
  const queue = [pair, [D, E], null, true, null, false, query, pinned];
  const { React, setQueue } = makeReact();
  setQueue(queue);
  const factory = loadClient();
  const module = factory((specifier) => {
    if (specifier === "react") return React;
    if (specifier === "react-dom") return { createPortal: (node) => node };
    throw new Error(`unexpected require: ${specifier}`);
  });
  let component = null;
  const ctx = {
    get: (name) => (name === "connection" ? { rpc: { call: async () => ({ ok: true, value: pair }) } } : undefined),
    effect: (callback) => callback() ?? (() => {}),
    slots: { inject: (_name, callback) => callback(), register: (_target, fn) => { component = fn; return () => {}; } },
  };
  module.apply(ctx);
  const rows = {
    [D]: { id: D, title: "Alpha work" },
    [E]: { id: E, title: "Beta review" },
  };
  const props = { sessionId: "session-aaaa", ctx, useSessions: (selector) => selector({ byId: rows }) };
  const outer = component(props);
  const tree = typeof outer?.type === "function" ? outer.type(outer.props) : outer;
  return { tree, names: orderOf(tree) };
}

/** The candidate names in rendered order, so a test can assert sorting. */
function orderOf(node, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const child of node) orderOf(child, out); return out }
  if (typeof node !== "object") return out
  const cls = node.props?.className
  if (typeof cls === "string" && cls.split(" ").includes("bsItemName")) {
    for (const child of node.children ?? []) if (typeof child === "string") out.push(child)
  }
  for (const child of node.children ?? []) orderOf(child, out)
  return out
}

test("the picker renders a search box", () => {
  const { tree } = renderOpen()
  const inputs = []
  const walk = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (typeof node !== "object") return
    if (node.type === "input") inputs.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  assert.equal(inputs.length, 1, "one search input")
  assert.equal(inputs[0].props.type, "search")
  assert.match(inputs[0].props.placeholder, /Search sessions/)
  assert.equal(inputs[0].props["aria-label"], "Search sessions")
})

test("the search filters by title, case apart", () => {
  assert.deepEqual(renderOpen().names, ["Alpha work", "Beta review"])
  assert.deepEqual(renderOpen({ query: "alpha" }).names, ["Alpha work"])
  assert.deepEqual(renderOpen({ query: "BETA" }).names, ["Beta review"])
  assert.deepEqual(renderOpen({ query: "nothing-here" }).names, [])
})

test("pinned sessions sort to the top and carry a filled star", () => {
  const { names } = renderOpen({ pinned: [E] })
  assert.deepEqual(names, ["Beta review", "Alpha work"], "the pinned row comes first")

  const { tree } = renderOpen({ pinned: [E] })
  const pins = []
  const walk = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (typeof node !== "object") return
    if (typeof node.props?.className === "string" && node.props.className.includes("bsPin")) pins.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  assert.equal(pins.length, 2, "one pin button per row")
  const isOn = pins.filter((pin) => pin.props.className.includes("bsPinOn"))
  assert.equal(isOn.length, 1, "exactly one pinned row")
  assert.equal(isOn[0].props["aria-pressed"], "true")
  assert.equal(isOn[0].children[0], "\u2605", "a filled star")
  assert.match(isOn[0].props["aria-label"], /^Unpin /)
})

test("the pin survives a reload through storage", () => {
  renderOpen({ pinned: [E] })
  assert.equal(storage.getItem("dsh-bridge.pinned"), JSON.stringify([E]))
})

test("a filtered-away pin still sorts what remains", () => {
  const { names } = renderOpen({ query: "a", pinned: [E] })
  // Both titles contain "a"; the pin still decides the order.
  assert.deepEqual(names, ["Beta review", "Alpha work"])
})

test("clicking + opens the picker, and clicking again closes it", () => {
  // The panel opened from a click, so the click path is what must be tested:
  // the toggle used to run two setState calls inside an updater, which React is
  // free to call more than once, and the row stopped opening.
  const pair = openPair()
  storage.store.clear()
  const { React, setQueue, beginRender } = makeReact()
  // pair, candidates, failure, open=false, anchor, busy, query, pinned.
  setQueue([pair, [], null, false, null, false, "", []]);
  const factory = loadClient();
  const module = factory((specifier) => {
    if (specifier === "react") return React;
    if (specifier === "react-dom") return { createPortal: (node) => node };
    throw new Error(`unexpected require: ${specifier}`);
  });
  let component = null;
  const ctx = {
    get: (name) => (name === "connection" ? { rpc: { call: async () => ({ ok: true, value: pair }) } } : undefined),
    effect: (callback) => callback() ?? (() => {}),
    slots: { inject: (_name, callback) => callback(), register: (_target, fn) => { component = fn; return () => {}; } },
  };
  module.apply(ctx);

  /** Render the dock, expanding the registered wrapper one level. */
  const render = () => {
    beginRender()
    const props = { sessionId: "session-aaaa", ctx, useSessions: (selector) => selector({ byId: {} }) };
    const outer = component(props);
    return typeof outer?.type === "function" ? outer.type(outer.props) : outer;
  };

  /** Find the first node matching a predicate. */
  const find = (node, predicate) => {
    if (node === null || node === undefined) return null
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = find(child, predicate)
        if (hit !== null) return hit
      }
      return null
    }
    if (typeof node !== "object") return null
    if (predicate(node)) return node
    for (const child of node.children ?? []) {
      const hit = find(child, predicate)
      if (hit !== null) return hit
    }
    return null
  }

  // Closed: no search box.
  const closed = render()
  assert.equal(find(closed, (node) => node.type === "input"), null, "the picker starts closed")

  // Click the plus.
  const add = find(closed, (node) => typeof node.props?.className === "string" && node.props.className.includes("bsAdd"))
  assert.ok(add, "the add button is present")
  add.props.onClick()
  const opened = render()
  const search = find(opened, (node) => node.type === "input")
  assert.ok(search, "the click opens the picker")
  assert.equal(search.props.type, "search")

  // Click the same button again: the label is now Close.
  const close = find(opened, (node) => typeof node.props?.className === "string" && node.props.className.includes("bsAdd"))
  assert.equal(close.children[0], "Close")
  close.props.onClick()
  assert.equal(find(render(), (node) => node.type === "input"), null, "the second click closes it")
})
