const players = ['JOE', 'KIM'];

export function emptyBoard() {
  return {scores: [], cleared: {JOE: {}, KIM: {}}, revision: 0};
}

export function updateBests(board, runs, games, now) {
  let changed = false;
  for (const run of runs) {
    if (!run || !players.includes(run.player) || !games.has(run.gameId) ||
        !Number.isSafeInteger(run.score) || run.score <= 0 ||
        typeof run.id !== 'string' || !/^\d{13}-[a-z0-9-]{1,64}$/.test(run.id)) continue;
    const playedAt = Number(run.id.split('-')[0]);
    const cleared = board.cleared?.[run.player] || {};
    if (playedAt <= Math.max(cleared.all || 0, cleared[run.gameId] || 0) || playedAt > now + 300000) continue;

    const index = board.scores.findIndex(best => best.player === run.player && best.gameId === run.gameId);
    const previous = board.scores[index];
    const rule = previous || board.scores.find(best => best.gameId === run.gameId);
    const unit = rule?.unit || (run.gameId === 'kresson-golf' ? 'strokes' : run.unit === 'time_ms' ? 'time_ms' : 'points');
    const lowerIsBetter = rule?.lowerIsBetter ?? (unit !== 'points' || run.lowerIsBetter === true);
    if (previous && (lowerIsBetter ? run.score >= previous.score : run.score <= previous.score)) continue;

    const best = {id:run.id, gameId:run.gameId, player:run.player, score:run.score, unit, lowerIsBetter, savedAt:now};
    if (index < 0) board.scores.push(best);
    else board.scores[index] = best;
    changed = true;
  }
  return changed;
}

export function publicBoard(board) {
  const scores = board.scores.map(({gameId, player, score, unit, lowerIsBetter}) =>
    ({id:'best-' + gameId + '-' + player, gameId, player, score, unit, lowerIsBetter}));
  return {scores, cleared:board.cleared || {JOE:{}, KIM:{}}, revision:board.revision || 0};
}
