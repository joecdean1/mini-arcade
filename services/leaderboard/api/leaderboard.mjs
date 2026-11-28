import {get, put, BlobNotFoundError, BlobPreconditionFailedError} from '@vercel/blob';
import {emptyBoard, updateBests, publicBoard} from '../board.mjs';

const origin = 'https://joecdean1.github.io';
// Each preview stores its own scores.
const production = process.env.VERCEL_ENV === 'production';
const deployment = (process.env.VERCEL_URL || 'local').split('.')[0];
const pathname = production ? 'arcade/bests.json' : 'checks/' + deployment + '.json';

function allowedOrigin(candidate) {
  if (!candidate || candidate === origin) return true;
  if (production) return false;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  } catch { return false; }
}

let catalog;
let catalogUntil = 0;

async function publishedGames() {
  if (catalog && Date.now() < catalogUntil) return catalog;
  const response = await fetch(origin + '/mini-arcade/games.js', {signal:AbortSignal.timeout(5000)});
  if (!response.ok) throw Error('Game list unavailable');
  const listing = (await response.text()).match(/window\.ARCADE_GAMES\s*=\s*(\[[\s\S]*\])\s*;?\s*$/);
  if (!listing) throw Error('Missing game list');
  catalog = new Set(JSON.parse(listing[1]).map(game => game.id));
  catalogUntil = Date.now() + 60000;
  return catalog;
}

async function scoreBoard(runs) {
  const receivedAt = Date.now();
  const games = runs.length ? await publishedGames() : null;
  for (let attempt = 0; attempt < 6; attempt++) {
    let current;
    try { current = await get(pathname, {access:'private', useCache:false}); }
    catch (error) { if (!(error instanceof BlobNotFoundError)) throw error; }
    const board = current ? await new Response(current.stream).json() : emptyBoard();
    if (!runs.length || !updateBests(board, runs, games, receivedAt)) return publicBoard(board);
    board.revision = (board.revision || 0) + 1;
    try {
      await put(pathname, JSON.stringify(board), {
        access:'private', contentType:'application/json', addRandomSuffix:false,
        ...(production ? {} : {ttlDays:1}),
        ...(current ? {ifMatch:current.blob.etag, allowOverwrite:true} : {allowOverwrite:false})
      });
      return publicBoard(board);
    } catch (error) {
      if (!(error instanceof BlobPreconditionFailedError) && !/already exists/i.test(error.message)) throw error;
    }
  }
  throw Error('Board is busy');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');
  if (!allowedOrigin(req.headers.origin)) return res.status(403).end();
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).end();

  let runs = [];
  if (req.method === 'POST') {
    let data;
    try { data = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).end(); }
    if (!['scores', 'sync'].includes(data?.action) || !Array.isArray(data.scores) ||
        data.scores.length > 64 || JSON.stringify(data).length > 32000) return res.status(400).end();
    runs = data.scores;
  }
  try { return res.status(200).json(await scoreBoard(runs)); }
  catch (error) {
    console.error('Scoreboard unavailable', error.name);
    return res.status(503).json({error:'Please try again'});
  }
}
