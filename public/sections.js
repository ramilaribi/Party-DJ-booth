// Queue sections: the queue split into Now, Up next, Later and Played, so a long list stays easy
// to scan during the party. No side effects, so it runs the same in the browser and in tests.

// tracks: [{ id, playedOrder }] in list order. playedOrder is where the track last sits in the
// play history (bigger = more recent), or -1 when it hasn't played yet.
// options.upNext: track ids someone asked to play next, in order.
// options.turns: track ids of friends' picks, in the order they'll play.
// options.nextId: the song the booth will play next (it already follows the rules above).
// options.autoDj: whether Auto DJ picks the next song (otherwise the list order does).
//
// Returns { now, next, later, played }: now is a track id or null; next is [{ id, why }] where why
// is "asked", "turn", "auto" or "list"; later and played are track ids. Later keeps list order;
// played is most recent first. Every track shows up in exactly one section.
export function queueSections(tracks, { currentId = null, upNext = [], turns = [], nextId = null, autoDj = false } = {}) {
  const known = new Set(tracks.map((track) => track.id));
  const now = known.has(currentId) ? currentId : null;
  const placed = new Set(now ? [now] : []);
  const next = [];

  const add = (id, why) => {
    if (!known.has(id) || placed.has(id)) return;
    placed.add(id);
    next.push({ id, why });
  };

  upNext.forEach((id) => add(id, "asked"));
  turns.forEach((id) => add(id, "turn"));
  // The booth's own pick, when nobody asked for anything (or it lands after their songs).
  add(nextId, autoDj ? "auto" : "list");

  // The song that really plays next goes first, so the top of Up next is never wrong (a request
  // YouTube refused to play, say, stays listed but gets skipped).
  const realNext = next.findIndex((item) => item.id === nextId);
  if (realNext > 0) next.unshift(...next.splice(realNext, 1));

  const rest = tracks.filter((track) => !placed.has(track.id));
  const later = rest.filter((track) => !(track.playedOrder >= 0)).map((track) => track.id);
  const played = rest
    .filter((track) => track.playedOrder >= 0)
    .sort((a, b) => b.playedOrder - a.playedOrder)
    .map((track) => track.id);

  return { now, next, later, played };
}
