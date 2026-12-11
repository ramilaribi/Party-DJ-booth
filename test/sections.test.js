import assert from "node:assert/strict";
import { test } from "node:test";
import { queueSections } from "../public/sections.js";

const track = (id, playedOrder = -1) => ({ id, playedOrder });
const ids = (next) => next.map((item) => item.id);

test("splits the queue into now, up next, later and played", () => {
  const tracks = [track("a", 0), track("b", 1), track("c"), track("d"), track("e")];
  const sections = queueSections(tracks, { currentId: "b", nextId: "c" });
  assert.equal(sections.now, "b");
  assert.deepEqual(sections.next, [{ id: "c", why: "list" }]);
  assert.deepEqual(sections.later, ["d", "e"]);
  assert.deepEqual(sections.played, ["a"]);
});

test("requests come before friends' turns, then the booth's own pick", () => {
  const tracks = ["a", "b", "c", "d", "e", "f"].map((id) => track(id));
  const sections = queueSections(tracks, {
    currentId: "a",
    upNext: ["e"],
    turns: ["c", "f"],
    nextId: "e",
    autoDj: true,
  });
  assert.deepEqual(sections.next, [
    { id: "e", why: "asked" },
    { id: "c", why: "turn" },
    { id: "f", why: "turn" },
  ]);
  assert.deepEqual(sections.later, ["b", "d"]);
});

test("Auto DJ's pick is labelled as its own", () => {
  const tracks = ["a", "b", "c"].map((id) => track(id));
  const sections = queueSections(tracks, { currentId: "a", nextId: "c", autoDj: true });
  assert.deepEqual(sections.next, [{ id: "c", why: "auto" }]);
  assert.deepEqual(sections.later, ["b"]);
});

test("every track lands in exactly one section, even when lists overlap", () => {
  const tracks = ["a", "b", "c", "d"].map((id, index) => track(id, index < 2 ? index : -1));
  const sections = queueSections(tracks, {
    currentId: "a",
    upNext: ["a", "c", "c", "gone"],
    turns: ["c", "d"],
    nextId: "c",
  });
  const all = [sections.now, ...ids(sections.next), ...sections.later, ...sections.played];
  assert.deepEqual([...all].sort(), ["a", "b", "c", "d"]);
  assert.deepEqual(ids(sections.next), ["c", "d"]);
});

test("the song that really plays next is always on top", () => {
  // "x" was asked for but YouTube refused it, so the booth skips to "y".
  const tracks = ["a", "x", "y"].map((id) => track(id));
  const sections = queueSections(tracks, { currentId: "a", upNext: ["x", "y"], nextId: "y" });
  assert.deepEqual(ids(sections.next), ["y", "x"]);
});

test("played songs show most recent first", () => {
  const tracks = [track("a", 3), track("b", 0), track("c", 7), track("d")];
  const sections = queueSections(tracks, { currentId: "d" });
  assert.deepEqual(sections.played, ["c", "a", "b"]);
  assert.deepEqual(sections.next, []);
});

test("an empty queue or a missing current song is fine", () => {
  assert.deepEqual(queueSections([]), { now: null, next: [], later: [], played: [] });
  const sections = queueSections([track("a")], { currentId: "gone", nextId: "a" });
  assert.equal(sections.now, null);
  assert.deepEqual(ids(sections.next), ["a"]);
});
