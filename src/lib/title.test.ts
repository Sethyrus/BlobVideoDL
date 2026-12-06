import test from "node:test";
import assert from "node:assert/strict";
import { suggestName } from "./title";

test("suggestName drops a trailing site suffix that matches the host", () => {
  assert.equal(suggestName("Some Video - Example", "https://www.example.com/watch"), "Some Video");
});

test("suggestName keeps a suffix that is not the site name", () => {
  assert.equal(suggestName("Movie - Part 2", "https://example.com/watch"), "Movie - Part 2");
});

test("suggestName falls back to the host without www when there is no title", () => {
  assert.equal(suggestName(undefined, "https://www.example.com/watch"), "example.com");
  assert.equal(suggestName("   ", "https://sub.example.com/x"), "sub.example.com");
});

test("suggestName treats em dashes and middle dots as separators", () => {
  assert.equal(suggestName("Clip — Example", "https://example.com/x"), "Clip");
  assert.equal(suggestName("Clip · Example", "https://example.com/x"), "Clip");
});
