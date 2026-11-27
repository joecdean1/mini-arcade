(() => {
  const PLAYERS_KEY = 'jk-arcade-players';
  const ACTIVE_KEY = 'jk-arcade-active-player';
  const SCORES_KEY = 'jk-arcade-scores';
  const DEFAULT_PLAYERS = ['Joe', 'Kim'];

  function safeParse(raw, fallback) {
    try {
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function sanitizeName(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
  }

  function getPlayers() {
    const stored = safeParse(localStorage.getItem(PLAYERS_KEY), null);
    if (Array.isArray(stored) && stored.length > 0) {
      return stored.map(sanitizeName).filter(Boolean);
    }
    return [...DEFAULT_PLAYERS];
  }

  function savePlayers(list) {
    const clean = [];
    const seen = new Set();
    for (const raw of list) {
      const n = sanitizeName(raw);
      if (n && !seen.has(n.toLowerCase())) {
        seen.add(n.toLowerCase());
        clean.push(n);
      }
    }
    if (clean.length === 0) clean.push(...DEFAULT_PLAYERS);
    localStorage.setItem(PLAYERS_KEY, JSON.stringify(clean));
    return clean;
  }

  function getActivePlayer() {
    const players = getPlayers();
    const saved = sanitizeName(localStorage.getItem(ACTIVE_KEY));
    if (saved && players.some(p => p.toLowerCase() === saved.toLowerCase())) {
      return players.find(p => p.toLowerCase() === saved.toLowerCase());
    }
    localStorage.setItem(ACTIVE_KEY, players[0]);
    return players[0];
  }

  function setActivePlayer(name) {
    const clean = sanitizeName(name);
    if (!clean) return getActivePlayer();
    const players = getPlayers();
    let existing = players.find(p => p.toLowerCase() === clean.toLowerCase());
    if (!existing) {
      savePlayers([...players, clean]);
      existing = clean;
    }
    localStorage.setItem(ACTIVE_KEY, existing);
    notifyChange();
    return existing;
  }

  function addPlayer(name) {
    const clean = sanitizeName(name);
    if (!clean) return null;
    const players = getPlayers();
    const match = players.find(p => p.toLowerCase() === clean.toLowerCase());
    if (match) {
      return setActivePlayer(match);
    }
    savePlayers([...players, clean]);
    return setActivePlayer(clean);
  }

  function getAllScores() {
    const list = safeParse(localStorage.getItem(SCORES_KEY), []);
    return Array.isArray(list) ? list : [];
  }

  function saveAllScores(list) {
    localStorage.setItem(SCORES_KEY, JSON.stringify(list));
    notifyChange();
  }

  function getScoresForGame(gameId, limit = 10) {
    const rows = getAllScores().filter(r => r.gameId === gameId);
    rows.sort((a, b) => {
      if (a.lowerIsBetter && b.lowerIsBetter) {
        return a.score - b.score;
      }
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

  function submitScore({ gameId, gameTitle, score, player, meta = '', lowerIsBetter = false, unit = 'points' }) {
    if (!gameId || typeof score !== 'number' || !Number.isFinite(score) || score <= 0) {
      return { saved: false, isBest: false, rank: -1 };
    }
    const chosenPlayer = sanitizeName(player) || getActivePlayer();
    addPlayer(chosenPlayer);

    const prevTop = getChampionForGame(gameId);
    const all = getAllScores();
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      gameId: String(gameId),
      gameTitle: String(gameTitle || gameId),
      player: chosenPlayer,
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
    return { saved: true, isBest, rank, entry };
  }

  function clearGameScores(gameId) {
    if (gameId === 'all') {
      saveAllScores([]);
    } else {
      saveAllScores(getAllScores().filter(r => r.gameId !== gameId));
    }
  }

  // Listeners for reactive updates
  const listeners = new Set();
  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }
  function notifyChange() {
    for (const fn of listeners) {
      try { fn(); } catch {}
    }
    syncMountedButtons();
    if (modalOpen) renderModal();
  }

  window.addEventListener('storage', (e) => {
    if (e.key === PLAYERS_KEY || e.key === ACTIVE_KEY || e.key === SCORES_KEY) {
      notifyChange();
    }
  });

  // ================================================================
  // Shared Best Score Board Modal & Topbar Controls
  // ================================================================
  let modalEl = null;
  let modalOpen = false;
  let modalTab = 'all'; // 'all' or a gameId
  let defaultContextGameId = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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

        <div class="sb-player-bar">
          <div class="sb-player-label">Active Player</div>
          <div class="sb-player-row">
            <div id="sb-player-chips" class="sb-player-chips"></div>
            <form id="sb-add-player-form" class="sb-add-form">
              <input id="sb-new-player" class="sb-input" type="text" maxlength="20" placeholder="Add player name..." aria-label="Add player name" />
              <button type="submit" class="btn btn-primary" style="padding:6px 11px; font-size:12.5px;">+ Add</button>
            </form>
          </div>
        </div>

        <div id="sb-tabs" class="sb-tabs" role="tablist"></div>

        <div id="sb-body" class="sb-body"></div>

        <div class="sb-footer">
          <span class="sb-note">Scores save automatically in this browser under the active player.</span>
          <button type="button" id="sb-clear-btn" class="btn btn-danger" style="padding:5px 10px; font-size:12px;">Reset Tab</button>
        </div>
      </div>
    `;

    document.body.appendChild(modalEl);

    modalEl.querySelector('.sb-close').addEventListener('click', closeModal);
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) closeModal();
    });

    modalEl.querySelector('#sb-add-player-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = modalEl.querySelector('#sb-new-player');
      const val = sanitizeName(input.value);
      if (!val) return;
      addPlayer(val);
      input.value = '';
      renderModal();
    });

    modalEl.querySelector('#sb-clear-btn').addEventListener('click', () => {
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
    // Include any game with recorded scores or current game context
    for (const r of getAllScores()) {
      if (!map.has(r.gameId)) {
        map.set(r.gameId, { id: r.gameId, title: r.gameTitle || r.gameId, icon: '🎮' });
      }
    }
    if (defaultContextGameId && !map.has(defaultContextGameId.id)) {
      map.set(defaultContextGameId.id, defaultContextGameId);
    }
    return Array.from(map.values());
  }

  function renderModal() {
    const el = ensureModal();
    const players = getPlayers();
    const active = getActivePlayer();

    // Player chips
    const chipsEl = el.querySelector('#sb-player-chips');
    chipsEl.innerHTML = '';
    for (const p of players) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pill${p === active ? ' active' : ''}`;
      btn.textContent = p;
      btn.addEventListener('click', () => {
        setActivePlayer(p);
        renderModal();
      });
      chipsEl.appendChild(btn);
    }

    // Tabs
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

    // Body
    const bodyEl = el.querySelector('#sb-body');
    const clearBtn = el.querySelector('#sb-clear-btn');
    const allScores = getAllScores();

    if (modalTab === 'all') {
      clearBtn.textContent = 'Reset All';
      clearBtn.hidden = allScores.length === 0;

      if (known.length === 0 && allScores.length === 0) {
        bodyEl.innerHTML = `<div class="sb-empty">Play any arcade game to post the first high score!</div>`;
        return;
      }

      // Champions Grid + Recent Top Runs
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

      // Player trophy tally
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
      clearBtn.hidden = scores.length === 0;

      if (scores.length === 0) {
        bodyEl.innerHTML = `<div class="sb-empty">No high scores recorded here yet. Play a round as <strong>${escapeHtml(active)}</strong> to claim #1!</div>`;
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

  function openModal(initialGameId) {
    ensureModal();
    if (initialGameId) {
      modalTab = initialGameId;
    } else if (defaultContextGameId) {
      modalTab = defaultContextGameId.id;
    } else {
      modalTab = 'all';
    }
    modalOpen = true;
    modalEl.hidden = false;
    renderModal();
  }

  function closeModal() {
    if (!modalEl) return;
    modalOpen = false;
    modalEl.hidden = true;
  }

  // Mountable topbar buttons (Player chip + Best Scores button)
  const mountedPlayerBtns = [];

  function syncMountedButtons() {
    const active = getActivePlayer();
    for (const btn of mountedPlayerBtns) {
      btn.textContent = `👤 ${active}`;
    }
  }

  function mountTopbarControls({ container, gameId = null, gameTitle = null, icon = '🎮' } = {}) {
    if (gameId) {
      defaultContextGameId = { id: gameId, title: gameTitle || gameId, icon };
    }
    const target = container || document.querySelector('.topbar');
    if (!target) return;

    const wrap = document.createElement('div');
    wrap.className = 'sb-topbar-group';

    const playerBtn = document.createElement('button');
    playerBtn.type = 'button';
    playerBtn.className = 'btn sb-player-btn';
    playerBtn.title = 'Switch or add player name';
    playerBtn.textContent = `👤 ${getActivePlayer()}`;
    playerBtn.addEventListener('click', () => openModal(gameId || 'all'));
    mountedPlayerBtns.push(playerBtn);

    const scoresBtn = document.createElement('button');
    scoresBtn.type = 'button';
    scoresBtn.className = 'btn sb-scores-btn';
    scoresBtn.title = 'Open Arcade Best Score Board';
    scoresBtn.textContent = '🏆 Best Scores';
    scoresBtn.addEventListener('click', () => openModal(gameId || 'all'));

    wrap.appendChild(playerBtn);
    wrap.appendChild(scoresBtn);

    if (container) {
      container.prepend(wrap);
    } else {
      // Insert cleanly before the last child (usually theme toggle) or append
      const themeBtn = target.querySelector('#theme-toggle');
      if (themeBtn && themeBtn.parentElement === target) {
        target.insertBefore(wrap, themeBtn);
      } else {
        target.appendChild(wrap);
      }
    }
  }

  window.ArcadeScoreboard = {
    getPlayers,
    getActivePlayer,
    setActivePlayer,
    addPlayer,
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
