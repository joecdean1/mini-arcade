(() => {
  const AUTH_KEY = 'jk-arcade-auth-user';
  const SCORES_KEY = 'jk-arcade-scores';
  const ALLOWED_USERS = ['JOE', 'KIM'];
  // Lightweight hash of the secret code so it isn't exposed in plain text in the UI
  const CODE_HASH = 'e4707b2';

  function hashCode(str) {
    const s = String(str || '').trim().toLowerCase();
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 0x10000000).toString(16);
  }

  function safeParse(raw, fallback) {
    try {
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function normalizeUser(name) {
    const clean = String(name || '').trim().toUpperCase();
    return ALLOWED_USERS.includes(clean) ? clean : null;
  }

  function getSignedInUser() {
    try {
      return normalizeUser(localStorage.getItem(AUTH_KEY));
    } catch {
      return null;
    }
  }

  function isSignedIn() {
    return Boolean(getSignedInUser());
  }

  function getPlayers() {
    return [...ALLOWED_USERS];
  }

  function getActivePlayer() {
    return getSignedInUser();
  }

  function signIn(name, secretCode) {
    const user = normalizeUser(name);
    if (!user) {
      return { ok: false, error: 'Only 3-letter names JOE or KIM can sign in.' };
    }
    if (hashCode(secretCode) !== CODE_HASH) {
      return { ok: false, error: 'Incorrect secret code.' };
    }
    try {
      localStorage.setItem(AUTH_KEY, user);
    } catch {}

    loginAttempt++;
    pendingLogin = SHARED_URL ? {player:user,code:secretCode} : null;
    connected=false;
    syncMessage='';

    // If a run finished right before signing in, save it automatically now!
    let savedPending = null;
    if (pendingScore) {
      const toSave = pendingScore;
      pendingScore = null;
      savedPending = persistScore({ ...toSave, player: user });
    }

    notifyChange();
    requestSync(true);
    return { ok: true, user, savedPending };
  }

  function signOut() {
    try {
      loginAttempt++;pendingLogin=null;connected=false;syncMessage='';clearTimeout(retryTimer);
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(UPGRADE_KEY);
      localStorage.removeItem(AUTH_KEY);
    } catch {}
    notifyChange();
  }

  const SHARED_URL = 'https://joe-kim-arcade-scores.vercel.app/api/leaderboard';
  const TOKEN_KEY = 'jk-arcade-score-session-v1';
  const UPGRADE_KEY = 'jk-arcade-profile-upgrade';
  const BOARD_KEY = 'jk-arcade-shared-bests-v1';
  let busy = false, again = false, dirty = false, connected = false, syncMessage = '';
  let retryTimer = 0, lastSync = 0;
  function read(key, fallback) {
    try { return safeParse(localStorage.getItem(key), fallback); } catch { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  }
  function tokenFor(player) {
    const session = read(TOKEN_KEY, {});
    return player && session.player === player ? session.token : null;
  }
  function acceptBoard(board) {
    if (!Array.isArray(board?.scores) || !board.cleared || (board.revision||0)<(read(BOARD_KEY,{}).revision||0)) return false;
    write(BOARD_KEY,board);return true;
  }
  function archiveCutoff(board, row) {
    const removed = board.cleared?.[row.player] || {};
    return Math.max(removed.all || 0, removed[row.gameId] || 0);
  }
  function storedRuns() {
    const rows = read(SCORES_KEY, []);
    return Array.isArray(rows) ? rows.filter(r => r && normalizeUser(r.player) && typeof r.gameId==='string' && Number.isSafeInteger(r.score) && r.score>0).map(r=>({...r,player:normalizeUser(r.player)})) : [];
  }
  function compareRuns(a, b) {
    const smaller = a.gameId === 'kresson-golf' || a.unit === 'time_ms' || a.lowerIsBetter;
    return (smaller ? a.score - b.score : b.score - a.score) ||
      String(a.id).localeCompare(String(b.id));
  }
  function personalBests(rows) {
    const best = new Map();
    for (const row of rows) {
      const key = row.gameId + '/' + row.player;
      if (!best.has(key) || compareRuns(row,best.get(key)) < 0) best.set(key,row);
    }
    return [...best.values()];
  }

  function coveredByBoard(row, board) {
    const best = board.scores?.find(s => s.player === row.player && s.gameId === row.gameId);
    if (!best) return false;
    return best.lowerIsBetter ? best.score <= row.score : best.score >= row.score;
  }

  function scoresToSend(player, catalog, board) {
    const local = storedRuns().filter(row => row.player === player && catalog.has(row.gameId)
      && Number(String(row.id).split('-')[0]) > archiveCutoff(board, row));
    const waiting = local.filter(row => row.pendingSync);
    const historical = personalBests(local.filter(row => !row.pendingSync && !coveredByBoard(row, board)));
    return waiting.concat(historical);
  }

  function acknowledgeScores(player, sent, board) {
    const delivered = new Set(sent.map(row => row.gameId + '/' + row.id));
    const queued = [], history = new Map();
    for (const row of storedRuns()) {
      if (row.player !== player) { queued.push(row); continue; }
      if (Number(String(row.id).split('-')[0]) <= archiveCutoff(board, row)) continue;
      if (row.pendingSync && delivered.has(row.gameId + '/' + row.id) && coveredByBoard(row, board)) {
        delete row.pendingSync;
      }
      if (row.pendingSync) { queued.push(row); continue; }
      if (!history.has(row.gameId)) history.set(row.gameId, []);
      history.get(row.gameId).push(row);
    }
    for (const runs of history.values()) queued.push(...runs.sort(compareRuns).slice(0,25));
    write(SCORES_KEY, queued);
  }
  async function remote(data, token) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const headers = {'Content-Type':'application/json'};
      if (token) headers.Authorization = 'Bearer ' + token;
      const response = await fetch(SHARED_URL,{method:'POST',headers,body:JSON.stringify(data),signal:controller.signal,credentials:'omit',cache:'no-store'});
      if (!response.ok) throw Object.assign(new Error('Score service unavailable'),{status:response.status});
      return await response.json();
    } finally { clearTimeout(timeout); }
  }
  let loginAttempt = 0, pendingLogin = null;
  let profileNotice = '';
  const day = 86400000;
  function takeProfileLink() {
    const match = /^#arcade-profile=(JOE|KIM)\.([a-f0-9]{64})$/.exec(location.hash);
    if (!match) return false;
    if (getSignedInUser() !== match[1]) {
      history.replaceState(null,'',location.pathname+location.search);
      profileNotice = 'Open this link in the browser where ' + match[1] + ' is signed in.';
      return true;
    }
    profileNotice = '';
    syncMessage = 'Syncing your saved scores…';
    const saved = read(UPGRADE_KEY,{});
    if (saved.player !== match[1] || saved.ticket !== match[2]) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const browser = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
      write(UPGRADE_KEY,{player:match[1],ticket:match[2],browser});
      if (read(UPGRADE_KEY,{}).browser !== browser) {
        profileNotice = 'This browser could not save your login. Allow site storage, then reload this page.';
        return true;
      }
    }
    history.replaceState(null,'',location.pathname+location.search);
    return true;
  }
  async function scoreSession(player, current) {
    const stored = read(TOKEN_KEY,{});
    const saved = stored.player === player ? stored : {};
    const now = Date.now();
    const expiry = token => typeof token === 'string' ? Number(token.split('.').at(-2)) || 0 : 0;
    const accessUntil = expiry(saved.token), rememberUntil = expiry(saved.remember);
    if (!pendingLogin && accessUntil > now + 7*day && rememberUntil > now + 30*day) {
      if (read(UPGRADE_KEY,{}).player === player) write(UPGRADE_KEY,{});
      return saved.token;
    }
    const proof = rememberUntil > now ? saved.remember : accessUntil > now ? saved.token : null;
    let session;
    if (pendingLogin?.player === player) {
      session = await remote({action:'login',player,code:pendingLogin.code});
    } else if (proof) {
      try { session = await remote({action:'resume',player},proof); }
      catch(error) {
        if (error.status !== 401) throw error;
        if (!current()) return null;
        write(TOKEN_KEY,{});
      }
    }
    if (!current()) return null;
    const grant = read(UPGRADE_KEY,{});
    if (!session && grant.player === player) {
      try { session = await remote({action:'upgrade',...grant}); }
      catch(error) {
        if (error.status !== 403) throw error;
        if (!current()) return null;
        write(UPGRADE_KEY,{});
        syncMessage = 'This link has expired or was used in another browser. Your scores are saved here.';
        return null;
      }
    }
    if (!current() || !session) return null;
    if (!session.token || !session.remember) throw new Error('Score session unavailable');
    write(TOKEN_KEY,{player,token:session.token,remember:session.remember});
    if (tokenFor(player) !== session.token) {
      syncMessage = 'This browser could not remember your login. Allow site storage to keep scores in sync.';
      return null;
    }
    if (grant.player === player) write(UPGRADE_KEY,{});
    pendingLogin=null;syncMessage='';
    return session.token;
  }
  async function requestSync(force = false) {
    const player = getSignedInUser(), attempt = loginAttempt;
    if (!SHARED_URL || !player) return;
    const current = () => attempt === loginAttempt && player === getSignedInUser();
    if (busy) { if (force) again=true; return; }
    if (!force && Date.now()-lastSync<20000) return;
    busy=true;lastSync=Date.now();
    let token;
    try {
      token = await scoreSession(player,current);
      if (!current()) return;
      if (!token) {connected=false;notifyChange();return;}
      const catalog = new Set(getKnownGames().map(game => game.id));
      const board = read(BOARD_KEY,{});
      const sent = scoresToSend(player, catalog, board).slice(0,64);
      const scores = sent.map(({id, gameId, player, score, unit, lowerIsBetter, meta}) =>
        ({id, gameId, player, score, unit, lowerIsBetter, meta:String(meta || '').slice(0,120)}));
      const received = await remote({action:'sync',scores},token);
      if (!current() || token !== tokenFor(player)) return;
      acceptBoard(received);
      const latest = read(BOARD_KEY, received);
      acknowledgeScores(player, sent, latest);
      const remaining = scoresToSend(player, catalog, latest);
      dirty = remaining.length > 0;
      const handledBatch = sent.every(row => !remaining.some(next => next.id === row.id && next.gameId === row.gameId));
      if (dirty && handledBatch) again = true;
      connected = true;
      syncMessage = dirty && !again ? 'A score is waiting to upload. Check this device’s date and time.' : '';
      clearTimeout(retryTimer);
      notifyChange();
    } catch (e) {
      if (!current() || (token && token !== tokenFor(player))) return;
      connected=false;
      if(e.status===401){
        const saved=read(TOKEN_KEY,{});
        if(token && saved.player===player && saved.remember){delete saved.token;write(TOKEN_KEY,saved);again=true;}
        else {pendingLogin=null;write(TOKEN_KEY,{});syncMessage='Your scores are saved here. Sign in to the arcade to share them.';}
      }
      else {syncMessage='Offline. This device will retry when it can reach the shared board.';
        clearTimeout(retryTimer);retryTimer=setTimeout(()=>requestSync(true),60000);}
      notifyChange();
    } finally {
      busy=false;
      if(again){again=false;requestSync(true);}
    }
  }
  window.addEventListener('online',()=>requestSync(true));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)requestSync();});
  setInterval(()=>{if(modalOpen&&!document.hidden)requestSync(true);},20000);


  function getAllScores() {
    const board = read(BOARD_KEY, {});
    const local = storedRuns().filter(r=>Number(String(r.id).split('-')[0])>archiveCutoff(board,r) || !archiveCutoff(board,r));
    const shared = getSignedInUser() && Array.isArray(board.scores) ? board.scores : [];
    return [...new Map([...local,...shared].map(row=>[row.gameId+'/'+row.player+'/'+row.id,row])).values()];
  }
  function getScoresForGame(gameId, limit = 10) {
    return personalBests(getAllScores().filter(row=>row.gameId===gameId)).sort(compareRuns).slice(0,limit);
  }
  function getChampionForGame(gameId) {
    const top = getScoresForGame(gameId, 1);
    return top[0] || null;
  }

  function formatScore(score, unit) {
    if (unit === 'time_ms') {
      const total = Math.max(0, Math.floor(score));
      const mins = Math.floor(total / 60000);
      const secs = Math.floor((total % 60000) / 1000);
      const tenths = Math.floor((total % 1000) / 100);
      return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
    }
    return Number(score || 0).toLocaleString();
  }

  function persistScore({ gameId, gameTitle, score, player, meta = '', lowerIsBetter = false, unit = 'points' }) {
    const prevTop = getChampionForGame(gameId);
    const all = storedRuns();
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      gameId: String(gameId),
      gameTitle: String(gameTitle || gameId),
      player: normalizeUser(player) || 'JOE',
      score: Math.round(score),
      meta: String(meta || ''),
      lowerIsBetter: Boolean(lowerIsBetter),
      unit: String(unit || 'points'),
      date: new Date().toISOString().slice(0, 10)
    };

    const mine = r => r.gameId === entry.gameId && r.player === entry.player;
    if (SHARED_URL) {
      // Keep every unsent finish, including a lower score earned after a reset on another device.
      entry.pendingSync = true;
      write(SCORES_KEY, [...all, entry]);
    } else {
      const recent = [...all.filter(mine), entry].sort(compareRuns).slice(0,25);
      write(SCORES_KEY,[...all.filter(r=>!mine(r)),...recent]);
    }
    dirty=true;notifyChange();requestSync(true);
    const bests=getScoresForGame(gameId), personal=bests.find(r=>r.player===entry.player);
    const rank=personal ? 1+bests.filter(r=>r.score!==personal.score&&compareRuns(r,personal)<0).length : -1;
    const isBest = !prevTop || (entry.lowerIsBetter ? entry.score < prevTop.score : entry.score > prevTop.score);
    return { saved: true, requiresSignIn: false, isBest, rank, entry };
  }

  let pendingScore = null;

  function submitScore({ gameId, gameTitle, score, meta = '', lowerIsBetter = false, unit = 'points' }) {
    if (!gameId || typeof score !== 'number' || !Number.isFinite(score) || score <= 0) {
      return { saved: false, requiresSignIn: false, isBest: false, rank: -1 };
    }
    const user = getSignedInUser();
    if (!user) {
      pendingScore = { gameId, gameTitle: gameTitle || gameId, score: Math.round(score), meta, lowerIsBetter, unit };
      openModal(gameId, true);
      return { saved: false, requiresSignIn: true, isBest: false, rank: -1 };
    }
    return persistScore({ gameId, gameTitle, score, player: user, meta, lowerIsBetter, unit });
  }

  async function clearGameScores(gameId) {
    const player=getSignedInUser(),token=tokenFor(player);
    if(!player)return;
    if(!SHARED_URL){
      const board=read(BOARD_KEY,{scores:[],cleared:{},revision:0});
      board.cleared[player]=board.cleared[player]||{};
      board.cleared[player][gameId]=Date.now();
      write(BOARD_KEY,board);
      write(SCORES_KEY,storedRuns().filter(row=>row.player!==player||(gameId!=='all'&&row.gameId!==gameId)));
      notifyChange();return;
    }
    if(!token||token.startsWith('sync.'))return;
    try{
      const board=await remote({action:'reset',game:gameId},token);
      if(token!==tokenFor(getSignedInUser()))return;
      acceptBoard(board);
      acknowledgeScores(player, [], read(BOARD_KEY,board));
      syncMessage='';notifyChange();requestSync(true);
    }catch{syncMessage='Could not reset scores. Please try again.';notifyChange();}
  }

  // Reactive listeners
  const listeners = new Set();
  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }
  function notifyChange() {
    for (const fn of listeners) {
      try { fn(); } catch {}
    }
    syncMountedUI();
    if (modalOpen) renderModal(true);
  }

  window.addEventListener('storage', (e) => {
    if (e.key === AUTH_KEY || e.key === SCORES_KEY || e.key === BOARD_KEY || e.key === TOKEN_KEY) {
      if (e.key === AUTH_KEY) {loginAttempt++;pendingLogin=null;connected=false;syncMessage='';requestSync(true);}
      if (e.key === TOKEN_KEY && e.newValue) requestSync(true);
      notifyChange();
    }
  });

  // ================================================================
  // Shared Best Score Board Modal, Login Box & Reminder Bar
  // ================================================================
  let shareMessage='', incoming=null;
  function shareUrl(){
    const player=getSignedInUser();
    const known=new Set(getKnownGames().map(g=>g.id));
    const best=personalBests(getAllScores().filter(r=>r.player===player&&known.has(r.gameId)));
    const data=best.map(r=>[r.gameId,r.score,r.id,r.unit==='time_ms'?'t':'p']);
    const url=new URL(defaultContextGame?'../../index.html':'index.html',location.href);
    url.hash='bests='+encodeURIComponent(JSON.stringify([player,data]));return url.href;
  }
  function incomingScores(){
    if(!location.hash.startsWith('#bests=')||location.hash.length>12000)return null;
    try{
      const [player,rows]=JSON.parse(decodeURIComponent(location.hash.slice(7)));
      const known=new Set(getKnownGames().map(g=>g.id));
      if(!ALLOWED_USERS.includes(player)||!Array.isArray(rows)||rows.length>64)return null;
      const scores=[];
      for(const item of rows){
        if(!Array.isArray(item)||item.length!==4)continue;
        const [gameId,score,id,format]=item;
        if(!known.has(gameId)||!Number.isSafeInteger(score)||score<=0||typeof id!=='string'||!/^\d{13}-[a-z0-9-]{1,64}$/.test(id))continue;
        const date=Number(id.split('-')[0]);if(date>Date.now()+300000)continue;
        const unit=gameId==='kresson-golf'?'strokes':format==='t'?'time_ms':'points';
        scores.push({gameId,score,id,player,unit,lowerIsBetter:unit!=='points',date:new Date(date).toISOString().slice(0,10)});
      }
      return scores.length?{player,scores}:null;
    }catch{return null;}
  }
  async function shareScores(){
    const url=shareUrl();
    try{await navigator.clipboard.writeText(url);shareMessage='Score link copied. Send it to the other player.';}
    catch{const input=modalEl.querySelector('#sb-share-url');input.hidden=false;input.value=url;input.focus();input.select();shareMessage='Copy this score link and send it to the other player.';}
    renderModal(true);
  }
  function importScores(){
    if(!incoming)return;
    const board=read(BOARD_KEY,{}),local=storedRuns();
    const rows=incoming.scores.filter(r=>Number(r.id.split('-')[0])>archiveCutoff(board,r));
    const totals=new Map(local.map(r=>[r.gameId+'/'+r.player+'/'+r.id,r]));
    for(const r of rows)totals.set(r.gameId+'/'+r.player+'/'+r.id,r);
    write(SCORES_KEY,[...totals.values()]);shareMessage=incoming.player+'’s scores have been added.';incoming=null;
    history.replaceState(null,'',location.pathname+location.search);notifyChange();
  }
  let modalEl = null;
  let modalOpen = false;
  let modalTab = 'all';
  let showSwitchForm = false;
  let loginErrorMsg = '';
  let defaultContextGame = null;
  let reminderDismissed = false;
  let reminderEl = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ensureReminderBar() {
    if (reminderEl) return reminderEl;
    const topbar = document.querySelector('.topbar');
    if (!topbar) return null;

    reminderEl = document.createElement('div');
    reminderEl.className = 'sb-reminder';
    reminderEl.hidden = true;
    reminderEl.innerHTML = `
      <div class="sb-reminder-inner">
        <span>🔒 <strong>Not signed in</strong> · sign in as <strong>JOE</strong> or <strong>KIM</strong> to save your high scores.</span>
        <div class="sb-reminder-actions">
          <button type="button" id="sb-reminder-signin" class="btn btn-primary" style="padding:5px 12px; font-size:12.5px;">Sign In</button>
          <button type="button" id="sb-reminder-dismiss" class="btn" style="padding:5px 9px; font-size:12px;" aria-label="Dismiss reminder">✕</button>
        </div>
      </div>
    `;

    topbar.insertAdjacentElement('afterend', reminderEl);

    reminderEl.querySelector('#sb-reminder-signin').addEventListener('click', () => {
      openModal(defaultContextGame ? defaultContextGame.id : 'all', true);
    });
    reminderEl.querySelector('#sb-reminder-dismiss').addEventListener('click', () => {
      reminderDismissed = true;
      reminderEl.hidden = true;
    });

    return reminderEl;
  }

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('div');
    modalEl.className = 'sb-backdrop';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.setAttribute('aria-label', 'Arcade Best Score Board');
    modalEl.hidden = true;
    modalEl.innerHTML = `
      <div class="sb-modal">
        <div class="sb-header">
          <div class="sb-title-wrap">
            <span class="sb-trophy" aria-hidden="true">🏆</span>
            <div>
              <h2 class="sb-title">Best Score Board</h2>
              <p class="sb-subtitle">Joe &amp; Kim's Arcade Hall of Fame</p>
            </div>
          </div>
          <button type="button" class="btn sb-close" aria-label="Close score board">✕</button>
        </div>

        <div id="sb-auth-area" class="sb-player-bar"></div>

        <div id="sb-tabs" class="sb-tabs" role="tablist"></div>

        <div id="sb-import" class="sb-crown-bar" hidden><span id="sb-import-label"></span><button id="sb-add" type="button" class="btn">Add to board</button></div>
        <div id="sb-body" class="sb-body"></div>

        <div class="sb-footer">
          <span id="sb-footer-note" class="sb-note"></span>
          <input type="text" id="sb-share-url" aria-label="Score link" readonly hidden /><button id="sb-share" type="button" class="btn" hidden>Copy my score link</button>
          <button type="button" id="sb-clear-btn" class="btn btn-danger" style="padding:5px 10px; font-size:12px;">Reset Tab</button>
        </div>
      </div>
    `;

    document.body.appendChild(modalEl);

    modalEl.querySelector('#sb-share').addEventListener('click',shareScores);
    modalEl.querySelector('#sb-add').addEventListener('click',importScores);
    modalEl.querySelector('.sb-close').addEventListener('click', closeModal);
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) closeModal();
    });

    modalEl.querySelector('#sb-clear-btn').addEventListener('click', () => {
      if (!isSignedIn()) return;
      const label = modalTab === 'all' ? 'ALL games' : 'this game';
      if (!confirm(`Clear your own scores for ${label} ${SHARED_URL ? 'on every device' : 'on this device'}?`)) return;
      clearGameScores(modalTab);
      renderModal();
    });

    document.addEventListener('keydown', (e) => {
      if (modalOpen && e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    });

    return modalEl;
  }

  function getKnownGames() {
    const map = new Map();
    if (Array.isArray(window.ARCADE_GAMES)) {
      for (const g of window.ARCADE_GAMES) {
        map.set(g.id, { id: g.id, title: g.title, icon: g.icon || '🎮' });
      }
    }
    if (defaultContextGame && !map.has(defaultContextGame.id)) {
      map.set(defaultContextGame.id, defaultContextGame);
    }
    return Array.from(map.values());
  }

  function renderAuthArea(el) {
    const authArea = el.querySelector('#sb-auth-area');
    const signedUser = getSignedInUser();

    if (signedUser && !showSwitchForm) {
      authArea.innerHTML = `
        <div class="sb-signed-row">
          <div class="sb-signed-badge">
            <span class="sb-status-dot" aria-hidden="true"></span>
            <span>Signed in as <strong>${escapeHtml(signedUser)}</strong></span>
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            <button type="button" id="sb-switch-btn" class="btn" style="padding:5px 10px; font-size:12px;">Switch Player</button>
            <button type="button" id="sb-signout-btn" class="btn" style="padding:5px 10px; font-size:12px;">Sign Out</button>
          </div>
        </div>
      `;
      authArea.querySelector('#sb-switch-btn').addEventListener('click', () => {
        showSwitchForm = true;
        loginErrorMsg = '';
        renderModal();
        authArea.querySelector('#sb-name-input')?.focus();
      });
      authArea.querySelector('#sb-signout-btn').addEventListener('click', () => {
        signOut();
        reminderDismissed = false;
        showSwitchForm = false;
        loginErrorMsg = '';
        renderModal();
      });
      return;
    }

    const pendingBanner = pendingScore
      ? `<div class="sb-pending-banner">Sign in to save your <strong>${escapeHtml(formatScore(pendingScore.score, pendingScore.unit))}</strong> score on ${escapeHtml(pendingScore.gameTitle)}!</div>`
      : '';

    authArea.innerHTML = `
      ${pendingBanner}
      <div class="sb-player-label">${signedUser ? 'Switch Player' : 'Arcade Sign-In'}</div>
      <form id="sb-login-form" class="sb-login-form" autocomplete="off">
        <div class="sb-quick-names">
          <button type="button" class="pill sb-pick-name" data-name="JOE">JOE</button>
          <button type="button" class="pill sb-pick-name" data-name="KIM">KIM</button>
        </div>
        <input id="sb-name-input" class="sb-input sb-input-initials" type="text" maxlength="3" placeholder="JOE / KIM" aria-label="3-letter player name" required />
        <input id="sb-code-input" class="sb-input" type="password" placeholder="Secret code" aria-label="Secret code" required />
        <button type="submit" class="btn btn-primary" style="padding:6px 13px; font-size:12.5px;">Sign In</button>
        ${signedUser ? `<button type="button" id="sb-cancel-switch" class="btn" style="padding:6px 10px; font-size:12px;">Cancel</button>` : ''}
      </form>
      <div id="sb-login-error" class="sb-login-error"${loginErrorMsg ? '' : ' hidden'}>${escapeHtml(loginErrorMsg)}</div>
    `;

    const nameInput = authArea.querySelector('#sb-name-input');
    const codeInput = authArea.querySelector('#sb-code-input');
    if(signedUser) {
      nameInput.value=signedUser;
      authArea.querySelector('.sb-pick-name[data-name="'+signedUser+'"]')?.classList.add('active');
    }

    authArea.querySelectorAll('.sb-pick-name').forEach(btn => {
      btn.addEventListener('click', () => {
        nameInput.value = btn.dataset.name;
        authArea.querySelectorAll('.sb-pick-name').forEach(b => b.classList.toggle('active', b === btn));
        codeInput.focus();
      });
    });

    nameInput.addEventListener('input', () => {
      nameInput.value = nameInput.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
      authArea.querySelectorAll('.sb-pick-name').forEach(b => b.classList.toggle('active', b.dataset.name === nameInput.value));
    });

    const cancelBtn = authArea.querySelector('#sb-cancel-switch');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        showSwitchForm = false;
        loginErrorMsg = '';
        renderModal();
      });
    }

    authArea.querySelector('#sb-login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const res = signIn(nameInput.value, codeInput.value);
      if (!res.ok) {
        loginErrorMsg = res.error;
        renderModal();
        return;
      }
      loginErrorMsg = '';
      showSwitchForm = false;
      renderModal();
    });
  }

  function renderModal(preserveForm = false) {
    const el = ensureModal();
    const signedUser = getSignedInUser();

    if (!(preserveForm && el.querySelector('#sb-login-form')?.contains(document.activeElement))) renderAuthArea(el);

    const known = getKnownGames();
    if (modalTab !== 'all' && !known.some(g => g.id === modalTab)) {
      modalTab = 'all';
    }
    const tabsEl = el.querySelector('#sb-tabs');
    tabsEl.innerHTML = '';

    const allTab = document.createElement('button');
    allTab.type = 'button';
    allTab.className = `seg-btn${modalTab === 'all' ? ' active' : ''}`;
    allTab.textContent = 'All Games';
    allTab.addEventListener('click', () => { modalTab = 'all'; renderModal(); });
    tabsEl.appendChild(allTab);

    for (const g of known) {
      const t = document.createElement('button');
      t.type = 'button';
      t.className = `seg-btn${modalTab === g.id ? ' active' : ''}`;
      t.textContent = `${g.icon} ${g.title}`;
      t.addEventListener('click', () => { modalTab = g.id; renderModal(); });
      tabsEl.appendChild(t);
    }

    el.querySelector('#sb-import').hidden=!incoming;
    if(incoming)el.querySelector('#sb-import-label').textContent=incoming.player+' shared '+incoming.scores.length+' game '+(incoming.scores.length===1?'best.':'bests.');
    const bodyEl = el.querySelector('#sb-body');
    const clearBtn = el.querySelector('#sb-clear-btn');
    const footerNote = el.querySelector('#sb-footer-note');
    const allScores = getAllScores();

    footerNote.textContent = profileNotice || shareMessage || (!SHARED_URL ? 'Best score per player. Exchange a score link to include another device.' : '') || syncMessage || (!signedUser ? 'Sign in to see both players’ scores from every device.' :
      !tokenFor(signedUser) && !pendingLogin ? 'Scores are saved here. Open your private arcade link in this browser to share them.' :
      dirty ? 'Saving your best to the shared board…' : connected ? 'Shared across Joe’s and Kim’s devices.' : 'Checking the shared board…');
    const games = modalTab === 'all' ? known : known.filter(g=>g.id===modalTab);
    const mine = allScores.some(r=>r.player===signedUser && (modalTab==='all'||r.gameId===modalTab));
    clearBtn.textContent=modalTab==='all'?'Reset my scores':'Reset my game score';
    const activeToken=tokenFor(signedUser);
    clearBtn.hidden=!mine||(SHARED_URL&&(!activeToken||activeToken.startsWith('sync.')));
    const shareBtn=el.querySelector('#sb-share');shareBtn.hidden=Boolean(SHARED_URL)||!signedUser||!getAllScores().some(r=>r.player===signedUser);
    const crowns={JOE:0,KIM:0};
    function table(game) {
      const best=getScoresForGame(game.id);
      const rows=best.map(row=>{
        const rank=1+best.filter(other=>other.score!==row.score && compareRuns(other,row)<0).length;
        if(rank===1)crowns[row.player]++;
        return '<div class="sb-row'+(rank===1?' sb-row-top':'')+'"><span class="sb-rank">#'+rank+'</span><strong>'+escapeHtml(row.player)+'</strong><span class="sb-row-score">'+escapeHtml(formatScore(row.score,row.unit))+(row.unit==='strokes'?' strokes':'')+'</span></div>';
      });
      for(const name of ALLOWED_USERS.filter(name=>!best.some(r=>r.player===name))){
        rows.push('<div class="sb-row"><span aria-hidden="true">·</span><strong>'+name+'</strong><span class="sb-row-meta">No score yet</span></div>');
      }
      return '<section class="sb-game-board"><h3>'+escapeHtml(game.icon)+' '+escapeHtml(game.title)+'</h3>'+rows.join('')+'</section>';
    }
    const tables=games.map(table).join('');
    const leaders=[...ALLOWED_USERS].sort((a,b)=>crowns[b]-crowns[a]);
    const overall=modalTab==='all'?'<div class="sb-crown-bar"><strong>Game leads</strong> '+leaders.map(p=>'<span class="badge">'+p+' '+crowns[p]+'</span>').join('')+'</div>':'';
    bodyEl.innerHTML=overall+'<div class="sb-champs-grid">'+tables+'</div>';
  }

  function openModal(initialGameId, focusSignIn = false) {
    ensureModal();
    if (initialGameId) {
      modalTab = initialGameId;
    } else if (defaultContextGame) {
      modalTab = defaultContextGame.id;
    } else {
      modalTab = 'all';
    }
    if (focusSignIn && isSignedIn()) {
      showSwitchForm = true;
    }
    loginErrorMsg = '';
    shareMessage='';
    modalOpen = true;
    modalEl.hidden = false;
    requestSync(true);
    renderModal();
    if (focusSignIn) {
      const input = modalEl.querySelector('#sb-name-input:not([type="hidden"])') || modalEl.querySelector('#sb-code-input');
      if (input) input.focus();
    }
  }

  function closeModal() {
    if (!modalEl) return;
    modalOpen = false;
    showSwitchForm = false;
    profileNotice = '';
    modalEl.hidden = true;
  }

  // Mountable topbar buttons & login reminder sync
  const mountedPlayerBtns = [];

  function syncMountedUI() {
    const user = getSignedInUser();
    for (const btn of mountedPlayerBtns) {
      if (user) {
        btn.textContent = `👤 ${user}`;
        btn.className = 'btn sb-player-btn';
        btn.title = `Signed in as ${user} · click to switch or sign out`;
      } else {
        btn.textContent = '🔒 Sign In';
        btn.className = 'btn btn-primary sb-player-btn';
        btn.title = 'Sign in as JOE or KIM to save high scores';
      }
    }

    const bar = ensureReminderBar();
    if (bar) {
      bar.hidden = Boolean(user) || reminderDismissed;
    }
  }

  function mountSizeButton(gameId) {
    const panel = document.querySelector('.arcade-layout .instructions-panel');
    if (!panel || panel.querySelector('.arcade-size-button')) return;

    const root = document.documentElement;
    root.dataset.arcadeGame = gameId;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn arcade-size-button';
    const controls = document.createElement('button');
    controls.type = 'button';
    controls.className = 'btn arcade-controls-button';
    function showControls(open) {
      root.classList.toggle('arcade-controls-open', open);
      controls.textContent = open ? 'Hide controls' : 'Show controls';
      controls.setAttribute('aria-expanded', String(open));
    }
    controls.addEventListener('click', () => showControls(!root.classList.contains('arcade-controls-open')));
    let expanded = false;
    let ownedFullscreen = false;
    let scrollBefore = 0;
    const compact = window.matchMedia('(max-width: 860px)');
    const toolbars = Array.from(document.querySelectorAll('.board-column > .controls-row'), bar => ({
      bar, place: document.createComment('game toolbar')
    }));
    function arrangeToolbars() {
      for (const {bar, place} of toolbars) {
        if (expanded && compact.matches && bar.parentElement !== panel) {
          bar.before(place);
          panel.append(bar);
        } else if ((!expanded || !compact.matches) && place.parentNode) {
          place.replaceWith(bar);
        }
      }
    }
    compact.addEventListener('change', arrangeToolbars);

    function setExpanded(next) {
      expanded = next;
      arrangeToolbars();
      showControls(false);
      root.classList.toggle('arcade-maximized', next);
      button.textContent = next ? 'Restore size' : 'Maximize game';
      button.setAttribute('aria-label', button.textContent);
      button.setAttribute('aria-pressed', String(next));
    }

    function restore() {
      setExpanded(false);
      if (document.fullscreenElement === root) document.exitFullscreen().catch(() => {});
      window.scrollTo(0, scrollBefore);
    }

    button.addEventListener('click', event => {
      if (expanded) {
        restore();
        return;
      }
      scrollBefore = window.scrollY;
      setExpanded(true);
      if (document.fullscreenEnabled && !document.fullscreenElement) {
        root.requestFullscreen().catch(() => {}); // The expanded page also works inside an embedded browser.
      }
      if (event.detail) {
        const board = document.querySelector('.board-column canvas');
        if (board) {
          if (!board.hasAttribute('tabindex')) board.tabIndex = -1;
          board.focus({preventScroll: true});
        }
      }
    });
    document.addEventListener('fullscreenchange', () => {
      if (ownedFullscreen && !document.fullscreenElement && expanded) restore();
      ownedFullscreen = expanded && document.fullscreenElement === root;
    });
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !expanded || document.querySelector('.sb-backdrop:not([hidden])')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      restore();
    }, true);
    setExpanded(false);
    panel.prepend(button, controls);
  }

  function mountTopbarControls({ container, gameId = null, gameTitle = null, icon = '🎮' } = {}) {
    if (gameId) {
      mountSizeButton(gameId);
      defaultContextGame = { id: gameId, title: gameTitle || gameId, icon };
    }
    const target = container || document.querySelector('.topbar');
    if (!target) return;

    const wrap = document.createElement('div');
    wrap.className = 'sb-topbar-group';

    const playerBtn = document.createElement('button');
    playerBtn.type = 'button';
    playerBtn.addEventListener('click', () => openModal(gameId || 'all', !isSignedIn()));
    mountedPlayerBtns.push(playerBtn);

    const scoresBtn = document.createElement('button');
    scoresBtn.type = 'button';
    scoresBtn.className = 'btn sb-scores-btn';
    scoresBtn.title = 'Open Arcade Best Score Board';
    scoresBtn.textContent = '🏆 Best Scores';
    scoresBtn.addEventListener('click', () => openModal(gameId || 'all', false));

    wrap.appendChild(playerBtn);
    wrap.appendChild(scoresBtn);

    if (container) {
      container.prepend(wrap);
    } else {
      const themeBtn = target.querySelector('#theme-toggle');
      if (themeBtn && themeBtn.parentElement === target) {
        target.insertBefore(wrap, themeBtn);
      } else {
        target.appendChild(wrap);
      }
    }

    syncMountedUI();
  }

  queueMicrotask(()=>{const profileLink=takeProfileLink();requestSync(true);incoming=incomingScores();if(incoming||profileLink)openModal('all');});
  window.addEventListener('hashchange',()=>{if(takeProfileLink())openModal('all');});
  window.ArcadeScoreboard = {
    ALLOWED_USERS,
    getPlayers,
    getActivePlayer,
    getSignedInUser,
    isSignedIn,
    signIn,
    signOut,
    getAllScores,
    getScoresForGame,
    getChampionForGame,
    formatScore,
    submitScore,
    clearGameScores,
    openModal,
    closeModal,
    mountTopbarControls,
    onChange
  };
})();
