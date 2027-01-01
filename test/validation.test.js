import test from "node:test";
import assert from "node:assert/strict";
import { hashMatric, HttpError, normalizeMatric, validateBallot } from "../lib/validation.js";

test("normalizes matriculation numbers before lookup", () => {
  assert.equal(normalizeMatric(" de / 24 / 00123 "), "DE/24/00123");
  assert.equal(hashMatric("de/24/00123", "test-secret"), hashMatric(" DE/24/00123 ", "test-secret"));
});

test("rejects malformed or empty matriculation numbers", () => {
  for (const value of ["", "x", "DE/24/12?34", null, 123]) {
    assert.throws(() => normalizeMatric(value), HttpError);
  }
});

test("accepts exactly one valid choice for every position", () => {
  const positions = [{ id: "p1" }, { id: "p2" }];
  const choices = [{ positionId: "p1", candidateId: "c1" }, { positionId: "p2", candidateId: "c2" }];
  assert.deepEqual([...validateBallot(positions, choices)], [["p1", "c1"], ["p2", "c2"]]);
});

test("rejects missing, duplicate, or unrelated ballot positions", () => {
  const positions = [{ id: "p1" }, { id: "p2" }];
  for (const choices of [
    [{ positionId: "p1", candidateId: "c1" }],
    [{ positionId: "p1", candidateId: "c1" }, { positionId: "p1", candidateId: "c2" }],
    [{ positionId: "p1", candidateId: "c1" }, { positionId: "p3", candidateId: "c3" }]
  ]) {
    assert.throws(() => validateBallot(positions, choices), HttpError);
  }
});
