// Friends' turns: everyone's picks play round and round, one per friend, so nobody can fill the
// night with their own songs. No side effects, so it runs the same in the browser and in tests.

// How many songs one friend can have waiting at a time.
export const pickLimit = 3;

// picks: [{ trackId, friendId, at }], where `at` is when the song was picked.
// lastPlayed: { friendId: time their last pick started playing }.
// Returns the picks in the order they'll play. The friend who has waited longest since their last
// song goes first (never played counts as longest), ties go to whoever picked first, and each
// friend's own picks keep the order they were picked in.
export function turnOrder(picks, lastPlayed = {}) {
  const queues = new Map();
  [...picks].sort((a, b) => a.at - b.at).forEach((pick) => {
    if (!queues.has(pick.friendId)) queues.set(pick.friendId, []);
    queues.get(pick.friendId).push(pick);
  });

  const played = { ...lastPlayed };
  let clock = Math.max(0, ...Object.values(played));
  const order = [];

  while (queues.size) {
    let next = null;
    for (const [friendId, waiting] of queues) {
      const last = played[friendId] ?? -Infinity;
      if (!next || last < next.last || (last === next.last && waiting[0].at < next.first)) {
        next = { friendId, last, first: waiting[0].at };
      }
    }

    const waiting = queues.get(next.friendId);
    order.push(waiting.shift());
    // As if that song just played, so this friend goes to the back of the line.
    clock += 1;
    played[next.friendId] = clock;
    if (!waiting.length) queues.delete(next.friendId);
  }

  return order;
}

export function waitingFor(picks, friendId) {
  return picks.filter((pick) => pick.friendId === friendId).length;
}
