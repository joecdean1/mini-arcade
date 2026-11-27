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

    // If a run finished right before signing in, save it automatically now!
    let savedPending = null;
    if (pendingScore) {
      const toSave = pendingScore;
      pendingScore = null;
      savedPending = persistScore({ ...toSave, player: user });
    }

    notifyChange();
    return { ok: true, user, savedPending };
  }

  function signOut() {
    try {
      localStorage.removeItem(AUTH_KEY);
    } catch {}
    notifyChange();
  }

  function getAllScores() {
    const list = safeParse(localStorage.getItem(SCORES_KEY), []);
    return Array.isArray(list) ? list : [];
  }

  function saveAllScores(list) {
    try {
      localStorage.setItem(SCORES_KEY, JSON.stringify(list));
    } catch {}
    notifyChange();
  }

  function getScoresForGame(gameId, limit = 10) {
    const rows = getAllScores().filter(r => r.gameId === gameId);
    rows.sort((a, b) => {
      if (a.lowerIsBetter && b.lowerIsBetter) return a.score - b.score;
      return b.score - a.score;
    });
    return rows.slice(0, limit);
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
    const all = getAllScores();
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

    const sameGame = all.filter(r => r.gameId === entry.gameId);
    const otherGames = all.filter(r => r.gameId !== entry.gameId);
    sameGame.push(entry);
    sameGame.sort((a, b) => (a.lowerIsBetter && b.lowerIsBetter ? a.score - b.score : b.score - a.score));
    const trimmed = sameGame.slice(0, 25);

    saveAllScores([...otherGames, ...trimmed]);

    const rank = trimmed.findIndex(r => r.id === entry.id) + 1;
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

  function clearGameScores(gameId) {
    if (!isSignedIn()) return;
    if (gameId === 'all') {
      saveAllScores([]);
    } else {
      saveAllScores(getAllScores().filter(r => r.gameId !== gameId));
    }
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
    if (modalOpen) renderModal();
  }

  window.addEventListener('storage', (e) => {
    if (e.key === AUTH_KEY || e.key === SCORES_KEY) {
      notifyChange();
    }
  });

  // ================================================================
  // Shared Best Score Board Modal, Login Box & Reminder Bar
  // ================================================================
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
        <span>🔒 <strong>Not signed in</strong> — sign in as <strong>JOE</strong> or <strong>KIM</strong> to save your high scores.</span>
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

        <div id="sb-body" class="sb-body"></div>

        <div class="sb-footer">
          <span id="sb-footer-note" class="sb-note"></span>
          <button type="button" id="sb-clear-btn" class="btn btn-danger" style="padding:5px 10px; font-size:12px;">Reset Tab</button>
        </div>
      </div>
    `;

    document.body.appendChild(modalEl);

    modalEl.querySelector('.sb-close').addEventListener('click', closeModal);
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) closeModal();
    });

    modalEl.querySelector('#sb-clear-btn').addEventListener('click', () => {
      if (!isSignedIn()) return;
      const label = modalTab === 'all' ? 'ALL games' : 'this game';
      if (!confirm(`Clear saved best scores for ${label}?`)) return;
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
    for (const r of getAllScores()) {
      if (!map.has(r.gameId)) {
        map.set(r.gameId, { id: r.gameId, title: r.gameTitle || r.gameId, icon: '🎮' });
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
      <div class="sb-player-label">${signedUser ? 'Switch Player (JOE or KIM)' : 'Arcade Sign-In (JOE or KIM only)'}</div>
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

  function renderModal() {
    const el = ensureModal();
    const signedUser = getSignedInUser();

    renderAuthArea(el);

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

    const bodyEl = el.querySelector('#sb-body');
    const clearBtn = el.querySelector('#sb-clear-btn');
    const footerNote = el.querySelector('#sb-footer-note');
    const allScores = getAllScores();

    footerNote.textContent = signedUser
      ? `Stays signed in as ${signedUser} on this browser.`
      : 'Sign in as JOE or KIM to record new high scores.';

    if (modalTab === 'all') {
      clearBtn.textContent = 'Reset All';
      clearBtn.hidden = !signedUser || allScores.length === 0;

      if (known.length === 0 && allScores.length === 0) {
        bodyEl.innerHTML = `<div class="sb-empty">Play any arcade game to post the first high score!</div>`;
        return;
      }

      let html = `<div class="sb-champs-grid">`;
      for (const g of known) {
        const champ = getChampionForGame(g.id);
        html += `
          <button type="button" class="sb-champ-card" data-jump="${escapeHtml(g.id)}">
            <div class="sb-champ-head">
              <span>${escapeHtml(g.icon)} ${escapeHtml(g.title)}</span>
              <span class="sb-champ-tag">${champ ? '👑 #1' : 'Open'}</span>
            </div>
            ${champ ? `
              <div class="sb-champ-score">${escapeHtml(formatScore(champ.score, champ.unit))}</div>
              <div class="sb-champ-meta"><strong>${escapeHtml(champ.player)}</strong>${champ.meta ? ` · ${escapeHtml(champ.meta)}` : ''}</div>
            ` : `
              <div class="sb-champ-empty">No score yet</div>
            `}
          </button>
        `;
      }
      html += `</div>`;

      const counts = new Map();
      for (const g of known) {
        const champ = getChampionForGame(g.id);
        if (champ) counts.set(champ.player, (counts.get(champ.player) || 0) + 1);
      }
      if (counts.size > 0) {
        const rankedPlayers = [...counts.entries()].sort((a, b) => b[1] - a[1]);
        html += `<div class="sb-crown-bar"><strong>Arcade Crowns:</strong> ${rankedPlayers.map(([p, c]) => `<span class="badge">👑 ${escapeHtml(p)} (${c})</span>`).join(' ')}</div>`;
      }

      bodyEl.innerHTML = html;
      bodyEl.querySelectorAll('[data-jump]').forEach(btn => {
        btn.addEventListener('click', () => {
          modalTab = btn.dataset.jump;
          renderModal();
        });
      });
    } else {
      const scores = getScoresForGame(modalTab, 10);
      clearBtn.textContent = 'Reset Game';
      clearBtn.hidden = !signedUser || scores.length === 0;

      if (scores.length === 0) {
        bodyEl.innerHTML = `<div class="sb-empty">${signedUser
          ? `No high scores recorded here yet. Play a round as <strong>${escapeHtml(signedUser)}</strong> to claim #1!`
          : 'No high scores yet. Sign in as <strong>JOE</strong> or <strong>KIM</strong> to claim #1!'}</div>`;
        return;
      }

      const medals = ['🥇', '🥈', '🥉'];
      bodyEl.innerHTML = `
        <div class="sb-table">
          ${scores.map((row, i) => `
            <div class="sb-row${i === 0 ? ' sb-row-top' : ''}">
              <span class="sb-rank">${medals[i] || `#${i + 1}`}</span>
              <div class="sb-row-main">
                <div class="sb-row-player">${escapeHtml(row.player)}</div>
                <div class="sb-row-meta">${escapeHtml(row.meta || row.date)}</div>
              </div>
              <div class="sb-row-score">${escapeHtml(formatScore(row.score, row.unit))}</div>
            </div>
          `).join('')}
        </div>
      `;
    }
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
    modalOpen = true;
    modalEl.hidden = false;
    renderModal();
    if (focusSignIn) {
      const input = modalEl.querySelector('#sb-name-input');
      if (input) input.focus();
    }
  }

  function closeModal() {
    if (!modalEl) return;
    modalOpen = false;
    showSwitchForm = false;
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
        btn.title = `Signed in as ${user} — click to switch or sign out`;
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
