import assert from "node:assert/strict";
import test from "node:test";

import { CHANGE_LIMITS } from "../../src/lib/latex-change-marker/constants.mjs";
import { boundedMyers } from "../../src/lib/latex-change-marker/myers.mjs";

test("Myers returns a deterministic shortest edit script", () => {
  const before = ["A", "B", "C"];
  const after = ["A", "X", "C", "D"];
  const expected = [
    { type: "equal", beforeIndex: 0, afterIndex: 0 },
    { type: "delete", beforeIndex: 1, afterIndex: 1 },
    { type: "insert", beforeIndex: 2, afterIndex: 1 },
    { type: "equal", beforeIndex: 2, afterIndex: 2 },
    { type: "insert", beforeIndex: 3, afterIndex: 3 },
  ];

  assert.deepEqual(boundedMyers(before, after, { key: String }), expected);
  assert.deepEqual(boundedMyers(before, after, { key: String }), expected);
});

test("Myers uses normalized keys without mutating either input", () => {
  const before = Object.freeze([{ text: "Alpha" }]);
  const after = Object.freeze([{ text: "alpha" }]);

  assert.deepEqual(
    boundedMyers(before, after, { key: ({ text }) => text.toLowerCase() }),
    [{ type: "equal", beforeIndex: 0, afterIndex: 0 }],
  );
});

test("Myers counts every frontier update and fails before the next one", () => {
  assert.deepEqual(
    boundedMyers(["same"], ["same"], { key: String, maxOperations: 1 }),
    [{ type: "equal", beforeIndex: 0, afterIndex: 0 }],
  );
  assert.throws(
    () => boundedMyers(["same"], ["same"], { key: String, maxOperations: 0 }),
    (error) => error?.code === "comparison_operation_limit",
  );
});

test("Myers enforces the published 2,000,000-operation ceiling", () => {
  assert.equal(CHANGE_LIMITS.myersOperations, 2_000_000);
  const before = Array.from({ length: 1_000 }, (_, index) => `before-${index}`);
  const after = Array.from({ length: 1_000 }, (_, index) => `after-${index}`);

  assert.throws(
    () => boundedMyers(before, after, { key: String }),
    (error) => error?.code === "comparison_operation_limit",
  );
});

test("Myers can charge frontier updates to a shared stage budget", () => {
  let operations = 0;
  const consumeOperation = () => {
    if (operations >= 1) {
      const error = new Error("shared budget exhausted");
      error.code = "comparison_operation_limit";
      throw error;
    }
    operations += 1;
  };

  assert.deepEqual(
    boundedMyers(["same"], ["same"], { key: String, consumeOperation }),
    [{ type: "equal", beforeIndex: 0, afterIndex: 0 }],
  );
  assert.throws(
    () => boundedMyers(["same"], ["same"], { key: String, consumeOperation }),
    (error) => error?.code === "comparison_operation_limit",
  );
});
