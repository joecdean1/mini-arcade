import {createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {get, put, BlobNotFoundError, BlobPreconditionFailedError} from '@vercel/blob';
import {emptyBoard, updateBoard} from '../board.mjs';

const origin = 'https://joecdean1.github.io';
// Preview deployments have separate session keys, credentials and score records.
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
const failed = new Map();
function verifier(code) {
  let h = 2166136261;
  for (const ch of String(code).trim().toLowerCase()) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 0x10000000).toString(16);
}
function mac(text, key) { return createHmac('sha256',key).update(text).digest('hex'); }
function same(a,b) { return typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a),Buffer.from(b)); }
const day = 86400000;
function issueSession(player, key, scoresOnly=false) {
  function sign(prefix, days) {
    const body = prefix + player + '.' + (Date.now() + days * day);
    return body + '.' + mac(body,key);
  }
  return {token:sign(scoresOnly?'sync.':'',90), remember:sign(scoresOnly?'score-device.':'device.',365)};
}
function authenticate(header, key, allowDevice=false) {
  const match = /^Bearer ((?:(sync|device|score-device)\.)?(JOE|KIM)\.(\d{13}))\.([a-f0-9]{64})$/.exec(header || '');
  if (!match || Number(match[4]) <= Date.now() || !same(match[5],mac(match[1],key))) return null;
  const kind = match[2] || 'account';
  if (!allowDevice && kind.endsWith('device')) return null;
  return {player:match[3], scoresOnly:kind==='sync' || kind==='score-device'};
}
const fingerprint = value => createHash('sha256').update(value).digest('hex');
async function upgradeProfile(data) {
  const {player, ticket, browser} = data;
  if (!['JOE','KIM'].includes(player) || typeof browser !== 'string' || !/^[a-f0-9]{64}$/.test(browser) ||
      typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) return false;
  const grants = JSON.parse(process.env.ARCADE_PROFILE_UPGRADES || '{}');
  const digest = fingerprint(ticket);
  if (!(grants.until > Date.now()) || !same(digest,grants[player])) return false;
  const prefix = production ? 'arcade/profile-upgrades/' : 'checks/' + deployment + '/profile-upgrades/';
  const file = prefix + digest + '.json';
  const owner = fingerprint(browser);
  try {
    await put(file, JSON.stringify({owner}), {access:'private', contentType:'application/json',
      addRandomSuffix:false, allowOverwrite:false, ttlDays:7});
    return true;
  } catch (e) {
    if (!(e instanceof BlobPreconditionFailedError) && !/already exists/i.test(e.message)) throw e;
    const previous = await get(file, {access:'private',useCache:false});
    return previous && same((await new Response(previous.stream).json()).owner, owner);
  }
}
async function change(player, action) {
  const receivedAt = Date.now();
  for (let attempt=0; attempt<6; attempt++) {
    let current;
    try { current = await get(pathname, {access:'private',useCache:false}); }
    catch (e) { if (!(e instanceof BlobNotFoundError)) throw e; }
    const board = current ? await new Response(current.stream).json() : emptyBoard();
    if (!updateBoard(board, player, action, receivedAt)) return board;
    board.revision=(board.revision||0)+1;
    try {
      await put(pathname,JSON.stringify(board),{access:'private',contentType:'application/json',addRandomSuffix:false,
        ...(production ? {} : {ttlDays:1}),
        ...(current ? {ifMatch:current.blob.etag,allowOverwrite:true} : {allowOverwrite:false})});
      return board;
    } catch (e) {
      if (!(e instanceof BlobPreconditionFailedError) && !/already exists/i.test(e.message)) throw e;
    }
  }
  throw Error('Try again');
}
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Vary','Origin');
  if (!allowedOrigin(req.headers.origin)) return res.status(403).end();
  res.setHeader('Access-Control-Allow-Origin',req.headers.origin || origin);
  res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age','600');
  if (req.method==='OPTIONS') return res.status(204).end();
  if (req.method!=='POST') return res.status(405).end();
  const key=process.env.ARCADE_SESSION_KEY, hash=process.env.ARCADE_CODE_HASH;
  if (!key||!hash||!process.env.VERCEL_ENV) return res.status(503).json({error:'Board unavailable'});
  let data;
  try { data = typeof req.body==='string' ? JSON.parse(req.body) : req.body; }
  catch { return res.status(400).end(); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || JSON.stringify(data).length>32000) return res.status(400).end();
  if (data.action==='login') {
    const ip=String(req.headers['x-vercel-forwarded-for']||req.socket?.remoteAddress||'').split(',')[0];
    const now=Date.now(), record=failed.get(ip);
    if (record && record.until>now && record.count>=12) return res.status(429).json({error:'Try again shortly'});
    if (!['JOE','KIM'].includes(data.player)||typeof data.code!=='string'||data.code.length>128||!same(verifier(data.code),hash)) {
      if (failed.size>4096) for (const [k,v] of failed) if(v.until<=now) failed.delete(k);
      failed.set(ip,{count:record && record.until>now ? record.count+1 : 1,until:record && record.until>now ? record.until : now+600000});
      return res.status(401).json({error:'Incorrect arcade code'});
    }
    failed.delete(ip);
    return res.status(200).json(issueSession(data.player,key));
  }
  const verified=authenticate(req.headers.authorization,key,data.action==='resume');
  if (data.action==='resume') {
    if (!verified || verified.player !== data.player) return res.status(401).end();
    return res.status(200).json(issueSession(verified.player,key,verified.scoresOnly));
  }
  if (data.action==='upgrade') {
    try {
      if (!await upgradeProfile(data)) return res.status(403).end();
      return res.status(200).json(issueSession(data.player,key,true));
    } catch { return res.status(503).json({error:'Please try again'}); }
  }
  if (!verified) return res.status(401).end();
  if (verified.scoresOnly && data.action!=='sync') return res.status(403).end();
  try { return res.status(200).json(await change(verified.player,data)); }
  catch (e) {
    const invalid = /^Invalid /.test(e.message);
    if (!invalid) console.error('Score storage failed', e.name);
    return res.status(invalid ? 400 : 503).json({error:'Could not update the board'});
  }
}
