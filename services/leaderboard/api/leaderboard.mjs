import {createHmac, timingSafeEqual} from 'node:crypto';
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
function session(player, key) {
  const body = player+'.'+(Date.now()+90*86400000);
  return body+'.'+mac(body,key);
}
function authenticate(header, key) {
  const m = /^Bearer (JOE|KIM)\.(\d{13})\.([a-f0-9]{64})$/.exec(header || '');
  if (!m || Number(m[2]) <= Date.now() || !same(m[3],mac(m[1]+'.'+m[2],key))) return null;
  return m[1];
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
    return res.status(200).json({token:session(data.player,key)});
  }
  const player=authenticate(req.headers.authorization,key);
  if (!player) return res.status(401).end();
  try { return res.status(200).json(await change(player,data)); }
  catch (e) {
    const invalid = /^Invalid /.test(e.message);
    if (!invalid) console.error('Score storage failed', e.name);
    return res.status(invalid ? 400 : 503).json({error:'Could not update the board'});
  }
}
