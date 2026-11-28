const players = ['JOE', 'KIM'];
const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function emptyBoard() { return {scores: [], cleared: {JOE: {}, KIM: {}}}; }
export function cutoff(board, player, game) { return Math.max(board.cleared[player].all || 0, board.cleared[player][game] || 0); }
function validGame(g) { return typeof g === 'string' && g !== 'all' && g !== 'constructor' && g.length <= 80 && keyPattern.test(g); }
function normalized(row, player, now) {
  if (!row || !validGame(row.gameId) || !Number.isSafeInteger(row.score) || row.score <= 0 ||
      typeof row.id !== 'string' || !/^\d{13}-[a-z0-9-]{1,64}$/.test(row.id)) return null;
  const created = Number(row.id.split('-')[0]);
  if (created > now + 300000) return null;
  const golf = row.gameId === 'kresson-golf';
  return {id:row.id, gameId:row.gameId, player, score:row.score, date:new Date(created).toISOString().slice(0,10),
    lowerIsBetter:golf || row.unit === 'time_ms' || row.lowerIsBetter === true,
    unit:golf ? 'strokes' : row.unit === 'time_ms' ? 'time_ms' : 'points',
    meta:typeof row.meta === 'string' ? row.meta.slice(0,120) : ''};
}
export function updateBoard(board, player, req, now = Date.now()) {
  if (!players.includes(player)) throw Error('Invalid player');
  if (req.action === 'reset') {
    if (req.game !== 'all' && !validGame(req.game)) throw Error('Invalid game');
    if (now <= cutoff(board, player, req.game)) return false;
    board.cleared[player][req.game] = now;
    board.scores = board.scores.filter(row => {
      if (row.player !== player || (req.game !== 'all' && req.game !== row.gameId)) return true;
      const playedAt = Number(row.id.split('-')[0]);
      return Math.min(playedAt, row.savedAt ?? playedAt) > now;
    });
    return true;
  }
  if (req.action !== 'sync' || !Array.isArray(req.scores) || req.scores.length > 64) throw Error('Invalid scores');
  let changed = false;
  for (const candidate of req.scores) {
    const row = normalized(candidate, player, now);
    if (!row || row.player !== candidate.player || Number(row.id.split('-')[0]) <= cutoff(board, player, row.gameId)) continue;
    const i = board.scores.findIndex(s => s.player === player && s.gameId === row.gameId);
    if (i < 0 && board.scores.length >= 256) throw Error('Board is full');
    const previous = board.scores[i];
    if (previous && (previous.lowerIsBetter ? row.score >= previous.score : row.score <= previous.score)) continue;
    row.savedAt = now;
    if (i < 0) board.scores.push(row); else board.scores[i] = row;
    changed = true;
  }
  return changed;
}
