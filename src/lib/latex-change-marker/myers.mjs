import {
  CHANGE_LIMITS,
  changeMarkerDiagnostic,
} from "./constants.mjs";

function frontierValue(frontier, distance, diagonal) {
  if (
    distance < 0 ||
    diagonal < -distance ||
    diagonal > distance ||
    (diagonal + distance) % 2 !== 0
  ) {
    return Number.NEGATIVE_INFINITY;
  }
  return frontier[(diagonal + distance) / 2];
}

function operation(type, beforeIndex, afterIndex) {
  return Object.freeze({ type, beforeIndex, afterIndex });
}

function backtrack(trace, beforeLength, afterLength) {
  const reversed = [];
  let beforeIndex = beforeLength;
  let afterIndex = afterLength;

  for (let distance = trace.length - 1; distance > 0; distance -= 1) {
    const previous = trace[distance - 1];
    const diagonal = beforeIndex - afterIndex;
    const insertion =
      diagonal === -distance ||
      (diagonal !== distance &&
        frontierValue(previous, distance - 1, diagonal - 1) <
          frontierValue(previous, distance - 1, diagonal + 1));
    const previousDiagonal = insertion ? diagonal + 1 : diagonal - 1;
    const previousBefore = frontierValue(
      previous,
      distance - 1,
      previousDiagonal,
    );
    const previousAfter = previousBefore - previousDiagonal;

    while (beforeIndex > previousBefore && afterIndex > previousAfter) {
      beforeIndex -= 1;
      afterIndex -= 1;
      reversed.push(operation("equal", beforeIndex, afterIndex));
    }

    if (insertion) {
      afterIndex -= 1;
      reversed.push(operation("insert", beforeIndex, afterIndex));
    } else {
      beforeIndex -= 1;
      reversed.push(operation("delete", beforeIndex, afterIndex));
    }
  }

  while (beforeIndex > 0 && afterIndex > 0) {
    beforeIndex -= 1;
    afterIndex -= 1;
    reversed.push(operation("equal", beforeIndex, afterIndex));
  }

  return Object.freeze(reversed.reverse());
}

export function boundedMyers(
  before,
  after,
  {
    key = (value) => value,
    maxOperations = CHANGE_LIMITS.myersOperations,
    consumeOperation,
  } = {},
) {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    throw new TypeError("Myers inputs must be arrays");
  }
  if (typeof key !== "function") throw new TypeError("Myers key must be a function");
  if (!Number.isSafeInteger(maxOperations) || maxOperations < 0) {
    throw new RangeError("Myers maxOperations must be a non-negative safe integer");
  }
  if (consumeOperation !== undefined && typeof consumeOperation !== "function") {
    throw new TypeError("Myers consumeOperation must be a function");
  }

  const beforeKeys = before.map((value, index) => key(value, index, "before"));
  const afterKeys = after.map((value, index) => key(value, index, "after"));
  const maximumDistance = before.length + after.length;
  const trace = [];
  let operations = 0;

  for (let distance = 0; distance <= maximumDistance; distance += 1) {
    const previous = trace[distance - 1];
    const frontier = new Int32Array(distance + 1);

    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      if (operations >= maxOperations) {
        throw changeMarkerDiagnostic(
          "comparison_operation_limit",
          `The comparison exceeded ${maxOperations.toLocaleString("en-US")} alignment operations.`,
        );
      }
      consumeOperation?.();
      operations += 1;

      let beforeIndex;
      if (distance === 0) {
        beforeIndex = 0;
      } else if (
        diagonal === -distance ||
        (diagonal !== distance &&
          frontierValue(previous, distance - 1, diagonal - 1) <
            frontierValue(previous, distance - 1, diagonal + 1))
      ) {
        beforeIndex = frontierValue(previous, distance - 1, diagonal + 1);
      } else {
        beforeIndex = frontierValue(previous, distance - 1, diagonal - 1) + 1;
      }
      let afterIndex = beforeIndex - diagonal;

      while (
        beforeIndex < before.length &&
        afterIndex < after.length &&
        Object.is(beforeKeys[beforeIndex], afterKeys[afterIndex])
      ) {
        beforeIndex += 1;
        afterIndex += 1;
      }

      frontier[(diagonal + distance) / 2] = beforeIndex;
      if (beforeIndex >= before.length && afterIndex >= after.length) {
        trace.push(frontier);
        return backtrack(trace, before.length, after.length);
      }
    }

    trace.push(frontier);
  }

  throw new Error("Unreachable Myers alignment state");
}
