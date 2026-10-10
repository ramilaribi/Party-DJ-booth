import assert from "node:assert/strict";
import { test } from "node:test";
import { pickLimit, turnOrder, waitingFor } from "../public/turns.js";

const pick = (trackId, friendId, at) => ({ trackId, friendId, at });
const tracks = (order) => order.map((item) => item.trackId);

test("friends take turns instead of first come, first served", () => {
  const picks = [pick("r1", "rami", 1), pick("r2", "rami", 2), pick("r3", "rami", 3), pick("s1", "sami", 4)];
  assert.deepEqual(tracks(turnOrder(picks)), ["r1", "s1", "r2", "r3"]);
});

test("round and round with four friends", () => {
  const picks = [
    pick("r1", "rami", 1), pick("r2", "rami", 2),
    pick("s1", "sami", 3), pick("s2", "sami", 4),
    pick("i1", "ines", 5),
    pick("y1", "yass", 6), pick("y2", "yass", 7),
  ];
  assert.deepEqual(tracks(turnOrder(picks)), ["r1", "s1", "i1", "y1", "r2", "s2", "y2"]);
});

test("whoever heard their song most recently goes last", () => {
  const picks = [pick("r1", "rami", 10), pick("s1", "sami", 11), pick("i1", "ines", 12)];
  // Rami's song just played and Sami's before that; Ines hasn't had a turn yet.
  assert.deepEqual(tracks(turnOrder(picks, { rami: 900, sami: 800 })), ["i1", "s1", "r1"]);
});

test("a friend's own picks keep their order", () => {
  const picks = [pick("b", "rami", 2), pick("a", "rami", 1), pick("c", "rami", 3)];
  assert.deepEqual(tracks(turnOrder(picks)), ["a", "b", "c"]);
});

test("no picks, no turns", () => {
  assert.deepEqual(turnOrder([]), []);
});

test("counts what a friend has waiting", () => {
  const picks = [pick("r1", "rami", 1), pick("r2", "rami", 2), pick("s1", "sami", 3)];
  assert.equal(waitingFor(picks, "rami"), 2);
  assert.equal(waitingFor(picks, "ines"), 0);
  assert.equal(pickLimit, 3);
});
