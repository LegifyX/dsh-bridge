/**
 * The loop guard: a pair of sessions that confirm each other must be stopped,
 * and a pair doing real work must not be.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createLoopGuard, pairKey, resolveLoopConfig } from "../lib/loop.js";

const A = "session-aaaa";
const B = "session-bbbb";
const SEND = "session_send";
const REPLY = "session_reply";

/** Admit and record one message, the way the bridge does. */
function say(guard, { from, to, tool, at, closing = false }) {
  const admission = guard.admit({ from, to, tool, now: at });
  if (!admission.ok) return { delivered: false, reason: admission.reason };
  guard.record({ from, to, tool, closing, now: at });
  return { delivered: true };
}

test("a pair key is stable whichever side starts", () => {
  assert.equal(pairKey(A, B), pairKey(B, A));
  assert.notEqual(pairKey(A, B), pairKey(A, "session-cccc"));
});

test("config falls back to the defaults and refuses nonsense", () => {
  const defaults = resolveLoopConfig();
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.maxAutoReplies, 3);
  assert.equal(defaults.maxPerWindow, 8);
  // A negative, infinite, or non-number value must not disable the brake.
  const broken = resolveLoopConfig({ maxAutoReplies: -1, maxPerWindow: Number.NaN, windowMs: 0 });
  assert.equal(broken.maxAutoReplies, 3);
  assert.equal(broken.maxPerWindow, 8);
  assert.equal(broken.windowMs, 15 * 60 * 1000);
  assert.equal(resolveLoopConfig({ enabled: false }).enabled, false);
});

test("automatic replies stop at the budget, and the refusal explains itself", () => {
  const guard = createLoopGuard({ maxAutoReplies: 3, chainIdleMs: 60 * 60 * 1000 });
  let now = 1_000_000;

  // A opens the exchange deliberately.
  assert.equal(say(guard, { from: A, to: B, tool: SEND, at: now }).delivered, true);

  // Three automatic replies are allowed, each one a turn apart.
  for (let i = 0; i < 3; i += 1) {
    now += 60_000;
    assert.equal(say(guard, { from: i % 2 === 0 ? B : A, to: i % 2 === 0 ? A : B, tool: REPLY, at: now }).delivered, true);
  }

  // The fourth is refused.
  now += 60_000;
  const refused = say(guard, { from: A, to: B, tool: REPLY, at: now });
  assert.equal(refused.delivered, false);
  assert.match(refused.reason, /loop control/);
  assert.match(refused.reason, /3 automatic replies, the limit/);
  assert.match(refused.reason, /Only a deliberate session_send can continue/);
});

test("a deliberate session_send reopens the exchange and resets the budget", () => {
  const guard = createLoopGuard({ maxAutoReplies: 2, chainIdleMs: 60 * 60 * 1000 });
  let now = 1_000_000;
  say(guard, { from: A, to: B, tool: SEND, at: now });
  for (let i = 0; i < 2; i += 1) {
    now += 60_000;
    say(guard, { from: B, to: A, tool: REPLY, at: now });
  }
  now += 60_000;
  assert.equal(say(guard, { from: B, to: A, tool: REPLY, at: now }).delivered, false);

  // Deliberate send: allowed, and the reply budget comes back.
  now += 60_000;
  assert.equal(say(guard, { from: A, to: B, tool: SEND, at: now }).delivered, true);
  assert.equal(guard.inspect({ a: A, b: B, now }).autoReplies, 0);
  now += 60_000;
  assert.equal(say(guard, { from: B, to: A, tool: REPLY, at: now }).delivered, true);
});

test("the pair rate limit bounds the loop even when it switches tool", () => {
  const guard = createLoopGuard({ maxPerWindow: 4, maxAutoReplies: 99, windowMs: 60_000 });
  let now = 1_000_000;
  for (let i = 0; i < 4; i += 1) {
    assert.equal(say(guard, { from: A, to: B, tool: SEND, at: now }).delivered, true);
    now += 1_000;
  }
  // A fifth message is refused whatever tool it uses, so switching cannot dodge it.
  now += 1_000;
  const bySend = say(guard, { from: A, to: B, tool: SEND, at: now });
  const byReply = say(guard, { from: B, to: A, tool: REPLY, at: now });
  assert.equal(bySend.delivered, false);
  assert.equal(byReply.delivered, false);
  assert.match(bySend.reason, /4 messages in 1 minutes/);

  // The window slides: after it passes, the pair may talk again.
  now += 61_000;
  assert.equal(say(guard, { from: A, to: B, tool: SEND, at: now }).delivered, true);
});

test("closing ends the exchange: the peer cannot answer automatically", () => {
  const guard = createLoopGuard({ chainIdleMs: 60 * 60 * 1000 });
  const now = 1_000_000;
  assert.equal(say(guard, { from: A, to: B, tool: SEND, at: now, closing: true }).delivered, true);
  assert.equal(guard.inspect({ a: A, b: B, now }).closed, true);

  const reply = say(guard, { from: B, to: A, tool: REPLY, at: now + 1_000 });
  assert.equal(reply.delivered, false);
  assert.match(reply.reason, /the exchange is closed/);

  // A deliberate send still works, and reopens it.
  assert.equal(say(guard, { from: B, to: A, tool: SEND, at: now + 2_000 }).delivered, true);
  assert.equal(guard.inspect({ a: A, b: B, now: now + 2_000 }).closed, false);
});

test("silence longer than chainIdleMs starts a fresh exchange", () => {
  const guard = createLoopGuard({ maxAutoReplies: 1, chainIdleMs: 10 * 60_000 });
  let now = 1_000_000;
  say(guard, { from: A, to: B, tool: SEND, at: now });
  now += 1_000;
  assert.equal(say(guard, { from: B, to: A, tool: REPLY, at: now }).delivered, true);
  now += 1_000;
  assert.equal(say(guard, { from: A, to: B, tool: REPLY, at: now }).delivered, false);

  // 11 minutes later the chain is gone, so the budget is whole again.
  now += 11 * 60_000;
  assert.equal(say(guard, { from: A, to: B, tool: REPLY, at: now }).delivered, true);
});

test("two different pairs never share a budget", () => {
  const guard = createLoopGuard({ maxAutoReplies: 1 });
  const now = 1_000_000;
  say(guard, { from: A, to: B, tool: SEND, at: now });
  say(guard, { from: A, to: "session-cccc", tool: SEND, at: now });
  say(guard, { from: B, to: A, tool: REPLY, at: now + 1 });
  assert.equal(say(guard, { from: B, to: A, tool: REPLY, at: now + 2 }).delivered, false, "A-B is spent");
  assert.equal(say(guard, { from: "session-cccc", to: A, tool: REPLY, at: now + 3 }).delivered, true, "A-C is fresh");
});

test("the delivered note states the remaining budget", () => {
  const guard = createLoopGuard({ maxAutoReplies: 3 });
  const now = 1_000_000;
  assert.match(guard.preview({ from: A, to: B, tool: SEND, now }), /3 automatic replies left/);
  say(guard, { from: A, to: B, tool: SEND, at: now });
  say(guard, { from: B, to: A, tool: REPLY, at: now + 1 });
  assert.match(guard.preview({ from: A, to: B, tool: REPLY, now: now + 2 }), /1 automatic reply left/);
  assert.match(guard.preview({ from: A, to: B, tool: SEND, now: now + 2 }), /3 automatic replies left/, "a send reopens");
});

test("the note says stop once the budget is spent", () => {
  const guard = createLoopGuard({ maxAutoReplies: 1 });
  const now = 1_000_000;
  say(guard, { from: A, to: B, tool: SEND, at: now });
  say(guard, { from: B, to: A, tool: REPLY, at: now + 1 });
  assert.match(guard.preview({ from: A, to: B, tool: REPLY, now: now + 2 }), /exchange is closed\. Do not reply/);
});

test("reset clears one pair or every pair", () => {
  const guard = createLoopGuard({ maxAutoReplies: 1 });
  const now = 1_000_000;
  say(guard, { from: A, to: B, tool: SEND, at: now });
  say(guard, { from: B, to: A, tool: REPLY, at: now + 1 });
  assert.equal(say(guard, { from: A, to: B, tool: REPLY, at: now + 2 }).delivered, false);

  guard.reset({ a: A, b: B });
  assert.equal(say(guard, { from: A, to: B, tool: REPLY, at: now + 3 }).delivered, true);
  guard.reset();
  assert.equal(guard.inspect({ a: A, b: B, now }).inWindow, 0);
});

test("the whole guard switches off, and then nothing is refused", () => {
  const guard = createLoopGuard({ enabled: false, maxAutoReplies: 1, maxPerWindow: 1 });
  let now = 1_000_000;
  for (let i = 0; i < 20; i += 1) {
    assert.equal(say(guard, { from: i % 2 ? A : B, to: i % 2 ? B : A, tool: REPLY, at: now }).delivered, true);
    now += 1;
  }
  assert.equal(guard.preview({ from: A, to: B, tool: REPLY, now }), "");
});
