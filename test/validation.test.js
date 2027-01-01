import test from "node:test";
import assert from "node:assert/strict";
import { defaultPositions } from "../lib/defaults.js";
import { hashMatric, HttpError, normalizeMatric, validateBallot, validateNewPassword, validateSupportMessage } from "../lib/validation.js";

test("provides all requested default election positions in order", () => {
  assert.deepEqual(defaultPositions, [
    "President",
    "Vice President",
    "Secretary General",
    "Assistant Secretary General",
    "Director of Information",
    "Assistant Director of Information",
    "Director of Welfare",
    "Assistant Director of Welfare",
    "Director of Socials",
    "Assistant Director of Socials",
    "Treasurer",
    "Director of Sports",
    "Assistant Director of Sports",
    "Director of Academics",
    "Assistant Director of Academics",
    "Financial Secretary",
    "Assistant Financial Secretary",
    "Chief Librarian",
    "Assistant Chief Librarian"
  ]);
});

test("normalizes matriculation numbers before lookup", () => {
  assert.equal(normalizeMatric(" de / 24 / 00123 "), "DE/24/00123");
  assert.equal(normalizeMatric("FSS/23/24309763"), "FSS/23/24309763");
  assert.equal(hashMatric("de/24/00123", "test-secret"), hashMatric(" DE/24/00123 ", "test-secret"));
});

test("rejects malformed or empty matriculation numbers", () => {
  for (const value of ["", "x", "DE/24/12?34", null, 123]) {
    assert.throws(() => normalizeMatric(value), HttpError);
  }
});

test("requires a sufficiently long administrator password", () => {
  assert.equal(validateNewPassword("x".repeat(14)), "x".repeat(14));
  const password = "long-secure-password";
  assert.equal(validateNewPassword(password), password);
  for (const value of ["x".repeat(13), "x".repeat(201), null]) {
    assert.throws(() => validateNewPassword(value), HttpError);
  }
});

test("validates and trims student support messages", () => {
  assert.equal(validateSupportMessage("  Please help me sign in.  "), "Please help me sign in.");
  for (const value of ["", "   ", "x".repeat(2001), null]) {
    assert.throws(() => validateSupportMessage(value), HttpError);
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
