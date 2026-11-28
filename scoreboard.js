(() => {
  const PLAYER_KEY = 'jk-arcade-auth-user';
  const SCORES_KEY = 'jk-arcade-scores';
  const BOARD_KEY = 'jk-arcade-shared-bests-v1';
  const UNCLAIMED_KEY = 'jk-arcade-unclaimed-score';
  const SHARED_URL = 'https://joe-kim-arcade-scores.vercel.app/api/leaderboard';
  const ALLOWED_USERS = ['JOE', 'KIM'];
  const memory = new Map();
  const listeners = new Set();
  let busy = false, again = false, dirty = false, connected = false;
  let lastSync = 0, retryTimer = 0, syncMessage = '';
  let modalEl, defaultContextGame, returnFocus;
  let modalOpen = false, modalTab = 'all';
  let pendingScore = null;
  try { pendingScore = JSON.parse(sessionStorage.getItem(UNCLAIMED_KEY)); } catch {}

  function readRaw(key) {
    if (memory.has(key)) return memory.get(key);
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function storeRaw(key, value) {
    memory.set(key, value);
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      memory.delete(key);
    } catch {}
  }
  function read(key, fallback) {
    const raw = readRaw(key);
    try { return JSON.parse(raw) ?? fallback; } catch { return fallback; }
  }
  function write(key, value) { storeRaw(key, JSON.stringify(value)); }
  function normalizeUser(name) {
    const player = String(name || '').trim().toUpperCase();
    return ALLOWED_USERS.includes(player) ? player : null;
  }
  function getActivePlayer() {
    return normalizeUser(readRaw(PLAYER_KEY));
  }
  function rememberPending(score) {
    pendingScore = score;
    try {
      if (score) sessionStorage.setItem(UNCLAIMED_KEY, JSON.stringify(score));
      else sessionStorage.removeItem(UNCLAIMED_KEY);
    } catch {}
  }
  function choosePlayer(name) {
    const player = normalizeUser(name);
    if (!player) return {ok:false};
    storeRaw(PLAYER_KEY, player);
    let savedPending = null;
    if (pendingScore) {
      const score = pendingScore;
      rememberPending(null);
      savedPending = persistScore({...score, player});
    } else {
      notifyChange();
      requestSync();
    }
    return {ok:true, user:player, savedPending};
  }
  function signOut() {
    storeRaw(PLAYER_KEY, null);
    notifyChange();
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
      a.player.localeCompare(b.player) || String(a.id).localeCompare(String(b.id));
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

  function scoresToSend(catalog, board) {
    const local = storedRuns().filter(row => catalog.has(row.gameId) &&
      /^\d{13}-[a-z0-9-]{1,64}$/.test(row.id) && Number(row.id.split('-')[0]) > archiveCutoff(board, row));
    const waiting = local.filter(row => row.pendingSync);
    const historical = personalBests(local.filter(row => !row.pendingSync && !coveredByBoard(row, board)));
    return waiting.concat(historical);
  }

  function acknowledgeScores(sent, board) {
    const delivered = new Set(sent.map(row => row.player + '/' + row.gameId + '/' + row.id));
    const waiting = [], history = new Map();
    for (const row of storedRuns()) {
      const key = row.player + '/' + row.gameId;
      if (Number(String(row.id).split('-')[0]) <= archiveCutoff(board, row)) continue;
      if (row.pendingSync && delivered.has(key + '/' + row.id) && coveredByBoard(row, board)) delete row.pendingSync;
      if (row.pendingSync) { waiting.push(row); continue; }
      if (!history.has(key)) history.set(key, []);
      history.get(key).push(row);
    }
    for (const rows of history.values()) waiting.push(...rows.sort(compareRuns).slice(0, 25));
    write(SCORES_KEY, waiting);
  }

  async function requestSync(force = false) {
    if (busy) { if (force) again = true; return; }
    if (!force && Date.now() - lastSync < 20000) return;
    busy = true;
    lastSync = Date.now();
    clearTimeout(retryTimer);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const catalog = new Set(getKnownGames().map(game => game.id));
      const sent = scoresToSend(catalog, read(BOARD_KEY, {})).slice(0, 64);
      const options = {credentials:'omit', cache:'no-store', signal:controller.signal};
      if (sent.length) {
        const scores = sent.map(({id, gameId, player, score, unit, lowerIsBetter}) =>
          ({id, gameId, player, score, unit, lowerIsBetter}));
        Object.assign(options, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'scores', scores})});
      }
      const response = await fetch(SHARED_URL, options);
      if (!response.ok) throw Error('Board unavailable');
      const board = await response.json();
      if (!Array.isArray(board?.scores) || !board.cleared) throw Error('Missing scores');
      const cached = read(BOARD_KEY, {});
      const latest = (board.revision || 0) >= (cached.revision || 0) ? board : cached;
      if (latest === board) write(BOARD_KEY, board);
      acknowledgeScores(sent, latest);
      const remaining = scoresToSend(catalog, latest);
      dirty = remaining.length > 0;
      connected = true;
      syncMessage = '';
      if (dirty) {
        const stillWaiting = new Set(remaining.map(row => row.player + '/' + row.gameId + '/' + row.id));
        const batchFinished = sent.every(row => !stillWaiting.has(row.player + '/' + row.gameId + '/' + row.id));
        if (batchFinished) again = true;
        else {
          syncMessage = 'Score saved on this device. We’ll try again shortly.';
          retryTimer = setTimeout(() => requestSync(true), 60000);
        }
      }
    } catch {
      connected = false;
      syncMessage = 'Offline. Scores saved here will sync when you’re back online.';
      retryTimer = setTimeout(() => requestSync(true), 60000);
    } finally {
      clearTimeout(timeout);
      busy = false;
      notifyChange();
      if (again) { again = false; requestSync(true); }
    }
  }

  window.addEventListener('online', () => requestSync(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) requestSync(); });
  setInterval(() => {
    if (!document.hidden && (modalOpen || !defaultContextGame)) requestSync(true);
  }, 30000);

  function getAllScores() {
    const board = read(BOARD_KEY, {});
    const local = storedRuns().filter(r=>Number(String(r.id).split('-')[0])>archiveCutoff(board,r) || !archiveCutoff(board,r));
    const shared = Array.isArray(board.scores) ? board.scores : [];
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
      player,
      score: Math.round(score),
      meta: String(meta || ''),
      lowerIsBetter: Boolean(lowerIsBetter),
      unit: String(unit || 'points'),
      date: new Date().toISOString().slice(0, 10)
    };

    entry.pendingSync = true;
    write(SCORES_KEY, [...all, entry]);
    dirty = true;
    notifyChange();
    requestSync(true);
    const bests=getScoresForGame(gameId), personal=bests.find(r=>r.player===entry.player);
    const rank=personal ? 1+bests.filter(r=>r.score!==personal.score&&compareRuns(r,personal)<0).length : -1;
    const isBest = !prevTop || (entry.lowerIsBetter ? entry.score < prevTop.score : entry.score > prevTop.score);
    return { saved: true, requiresSignIn: false, isBest, rank, entry };
  }

  function submitScore({ gameId, gameTitle, score, meta = '', lowerIsBetter = false, unit = 'points' }) {
    if (!gameId || typeof score !== 'number' || !Number.isSafeInteger(Math.round(score)) || Math.round(score) <= 0) {
      return { saved: false, requiresSignIn: false, isBest: false, rank: -1 };
    }
    const user = getActivePlayer();
    if (!user) {
      rememberPending({gameId, gameTitle: gameTitle || gameId, score: Math.round(score), meta, lowerIsBetter, unit});
      openModal(gameId, true);
      return { saved: false, requiresSignIn: true, isBest: false, rank: -1 };
    }
    return persistScore({ gameId, gameTitle, score, player: user, meta, lowerIsBetter, unit });
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }
  function notifyChange() {
    for (const fn of listeners) {
      try { fn(); } catch {}
    }
    if (modalOpen) renderModal();
    else syncMountedUI();
  }

  window.addEventListener('storage', event => {
    if ([PLAYER_KEY, SCORES_KEY, BOARD_KEY, null].includes(event.key)) notifyChange();
  });

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function createPicker() {
    const group = document.createElement('div');
    group.className = 'segmented sb-picker';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Choose a player');
    const label = document.createElement('span');
    label.className = 'sb-picker-label';
    label.textContent = 'Player';
    group.append(label);
    for (const name of ALLOWED_USERS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'seg-btn';
      button.dataset.player = name;
      button.textContent = name === 'JOE' ? 'Joe' : 'Kim';
      button.addEventListener('click', () => {
        const claiming = pendingScore && modalEl?.contains(button);
        choosePlayer(name);
        if (claiming) modalEl.querySelector('.sb-close').focus();
      });
      group.append(button);
    }
    return group;
  }

  function syncMountedUI() {
    const player = getActivePlayer();
    document.querySelectorAll('.sb-picker button').forEach(button => {
      const selected = button.dataset.player === player;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('div');
    modalEl.className = 'sb-backdrop';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.setAttribute('aria-label', 'Best Scores');
    modalEl.hidden = true;
    modalEl.innerHTML = `
      <div class="sb-modal">
        <div class="sb-header">
          <div class="sb-title-wrap">
            <span class="sb-trophy" aria-hidden="true">🏆</span>
            <h2 class="sb-title">Best Scores</h2>
          </div>
          <button type="button" class="btn sb-close" aria-label="Close score board">✕</button>
        </div>

        <div id="sb-claim" class="sb-player-bar" hidden><strong id="sb-claim-label"></strong></div>
        <div id="sb-tabs" class="sb-tabs" role="group" aria-label="Filter games"></div>
        <div id="sb-body" class="sb-body"></div>
        <div class="sb-footer"><span id="sb-footer-note" class="sb-note" role="status"></span></div>
      </div>
    `;

    document.body.appendChild(modalEl);

    modalEl.querySelector('#sb-claim').append(createPicker());
    modalEl.querySelector('.sb-close').addEventListener('click', closeModal);
    modalEl.addEventListener('click', event => { if (event.target === modalEl) closeModal(); });
    document.addEventListener('keydown', event => {
      if (!modalOpen) return;
      if (event.key === 'Escape') { event.preventDefault(); closeModal(); }
      if (event.key !== 'Tab') return;
      const buttons = [...modalEl.querySelectorAll('button')].filter(button => !button.closest('[hidden]'));
      const first = buttons[0], last = buttons.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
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

  function renderModal() {
    const el = ensureModal();
    const claim = el.querySelector('#sb-claim');
    claim.hidden = !pendingScore;
    if (pendingScore) el.querySelector('#sb-claim-label').textContent =
      'Who scored ' + formatScore(pendingScore.score, pendingScore.unit) +
      (pendingScore.unit === 'strokes' ? ' strokes' : '') + ' in ' + pendingScore.gameTitle + '?';
    syncMountedUI();
    const known = getKnownGames();
    if (modalTab !== 'all' && !known.some(game => game.id === modalTab)) modalTab = 'all';
    const tabs = el.querySelector('#sb-tabs');
    const filters = [{id:'all', title:'All Games'}, ...known];
    if (tabs.childElementCount !== filters.length) {
      tabs.replaceChildren();
      for (const game of filters) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'seg-btn';
        button.dataset.game = game.id;
        button.textContent = game.icon ? game.icon + ' ' + game.title : game.title;
        button.addEventListener('click', () => { modalTab = game.id; renderModal(); });
        tabs.append(button);
      }
    }
    for (const button of tabs.children) {
      const active = button.dataset.game === modalTab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    const bodyEl = el.querySelector('#sb-body');
    el.querySelector('#sb-footer-note').textContent = syncMessage || (dirty ? 'Saving score…' :
      connected ? 'Best score per player, across all devices.' : 'Loading shared scores…');
    const games = modalTab === 'all' ? known : known.filter(game => game.id === modalTab);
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

  function openModal(gameId, pickPlayer = false) {
    ensureModal();
    if (!modalOpen) returnFocus = document.activeElement;
    modalTab = gameId || defaultContextGame?.id || 'all';
    modalOpen = true;
    modalEl.hidden = false;
    renderModal();
    const focus = pickPlayer && pendingScore ? '#sb-claim button' : '.sb-close';
    modalEl.querySelector(focus).focus();
    requestSync(true);
  }

  function closeModal() {
    if (!modalEl) return;
    modalOpen = false;
    modalEl.hidden = true;
    if (returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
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

    const scoresBtn = document.createElement('button');
    scoresBtn.type = 'button';
    scoresBtn.className = 'btn sb-scores-btn';
    scoresBtn.title = 'Open Best Scores';
    scoresBtn.textContent = '🏆 Best Scores';
    scoresBtn.addEventListener('click', () => openModal(gameId || 'all', false));

    wrap.appendChild(createPicker());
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

  function retirePrivateLink() {
    if (location.hash.startsWith('#arcade-profile=')) history.replaceState(null, '', location.pathname + location.search);
  }
  queueMicrotask(() => {
    try {
      localStorage.removeItem('jk-arcade-score-session-v1');
      localStorage.removeItem('jk-arcade-profile-upgrade');
    } catch {}
    retirePrivateLink();
    if (pendingScore) openModal(pendingScore.gameId, true);
    else requestSync(true);
  });
  window.addEventListener('hashchange', retirePrivateLink);

  window.ArcadeScoreboard = {
    ALLOWED_USERS, getPlayers:() => [...ALLOWED_USERS], getActivePlayer,
    getSignedInUser:getActivePlayer, isSignedIn:() => Boolean(getActivePlayer()), signIn:choosePlayer, signOut,
    getAllScores, getScoresForGame, getChampionForGame, formatScore, submitScore,
    openModal, closeModal, mountTopbarControls, onChange
  };
})();
