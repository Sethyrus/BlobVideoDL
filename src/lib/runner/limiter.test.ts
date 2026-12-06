import test from "node:test";
import assert from "node:assert/strict";
import { createLimiter } from "./limiter";

test("createLimiter hands out at most max slots", () => {
  const limiter = createLimiter(2);
  assert.equal(limiter.tryAcquire(), true);
  assert.equal(limiter.tryAcquire(), true);
  assert.equal(limiter.tryAcquire(), false);
  assert.equal(limiter.active, 2);
});

test("createLimiter frees a slot on release", () => {
  const limiter = createLimiter(1);
  assert.equal(limiter.tryAcquire(), true);
  assert.equal(limiter.tryAcquire(), false);
  limiter.release();
  assert.equal(limiter.active, 0);
  assert.equal(limiter.tryAcquire(), true);
});

test("createLimiter never goes negative", () => {
  const limiter = createLimiter(1);
  limiter.release();
  limiter.release();
  assert.equal(limiter.active, 0);
});

test("createLimiter rejects a non-positive max", () => {
  assert.throws(() => createLimiter(0));
  assert.throws(() => createLimiter(-1));
  assert.throws(() => createLimiter(1.5));
});
