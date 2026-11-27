# AGENTS.md — Joe & Kim's Arcade

This repository powers **Joe & Kim's Arcade**, a shared web arcade hosted on GitHub Pages at:
**https://joecdean1.github.io/mini-arcade/**

Any AI coding agent (Codex, Claude Code, Antigravity, Gemini CLI, etc.) can build and publish new games here by following these conventions.

## How to Add & Publish a New Game

1. **Create a game folder** under `games/<slug>/` (lowercase kebab-case, e.g., `games/neon-pong/`).
   - You can copy `games/_template/` as a starting point.
2. **Create `games/<slug>/index.html`**:
   - Must be **100% self-contained** (inline CSS/JS, **no external CDN links** so the site works offline and never breaks).
   - Link the shared arcade stylesheet with a **relative path**: `<link rel="stylesheet" href="../../styles.css" />`.
   - Include a back link to `<a href="../../index.html" class="btn">← Joe &amp; Kim's Arcade</a>`.
   - Respect the shared Light/Dark theme stored in `localStorage.getItem('mini-arcade-theme')` (`"dark"` or `"light"`, applied as `document.documentElement.setAttribute('data-theme', saved)`).
   - Use relative paths everywhere (never leading `/`) because GitHub Pages serves this site under `/mini-arcade/`.
   - **No instructions on the playing board:** Keep the playing board / canvas completely clean with zero overlaid instruction banners, tooltips, or control hints. Put all instructions, controls, and shortcuts in a dedicated **left-side panel** using `.arcade-layout`, `<aside class="instructions-panel">`, and `.kbd-grid` (see `games/_template/index.html`).
   - **Shared Best Score Board & Arcade Sign-In:** Include `<script src="../../games.js"></script>` and `<script src="../../scoreboard.js"></script>`, mount the topbar Sign-In / Player pill & Best Scores button with `ArcadeScoreboard.mountTopbarControls({ container, gameId, gameTitle, icon })`, and submit finished scores via `ArcadeScoreboard.submitScore({ gameId, gameTitle, score, meta })`. Score saving is gated to signed-in players (`JOE` or `KIM`), stays signed in across reloads, automatically shows a sign-in reminder bar when signed out, and prompts to sign in without losing the score if a run ends while signed out.
   - **High visual polish & clean copy:** Keep copy concise and player-facing — **never** show internal file paths, script names, or developer jargon in the UI. Avoid duplicate buttons (e.g., only one Sound control), use `.segmented` pill groups for mode switches with `.toolbar-divider` separating one-shot actions, label every slider with its live value, and make active states unmistakable.
   - Every game gets a Maximize game button in its sidebar when it mounts the shared topbar controls. Put the main playfield in a flexible `.stage-wrap` inside `.board-column` or provide an equivalent sizing rule under `.arcade-maximized`. Resize the actual playing surface when its container changes. Check that the board grows, stays fully visible, and returns to its original size during the same game.
   - Support both desktop and touch/mobile where reasonable (`touch-action: none` on canvases).
   - If using Web Audio API, unlock/resume `AudioContext` on the first user click/pointer/keypress.
3. **Create `games/<slug>/game.json`**:
   ```json
   {
     "id": "neon-pong",
     "title": "Neon Pong",
     "tagline": "Fast-paced 1P or 2P neon air hockey with synth sound effects.",
     "category": "Arcade",
     "icon": "🏓",
     "gradient": "linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)",
     "controls": "Keyboard (1P / 2P)",
     "createdBy": "Codex",
     "addedAt": "2026-11-26"
   }
   ```
   - Set `"createdBy"` to your agent name (e.g., `"Codex"`, `"Claude"`, `"Antigravity"`, `"Gemini"`).
   - Set `"addedAt"` to today's `YYYY-MM-DD` date.
4. **Rebuild the registry and publish**:
   - Do **not** hand-edit `games.js` — it is auto-generated from `games/*/game.json`.
   - Run:
     ```bash
     ./scripts/publish.sh "Add <Game Title>"
     ```
   - To rebuild `games.js` without pushing yet, run:
     ```bash
     python3 scripts/build_registry.py
     ```

## Local Preview
Run `./start.sh` (defaults to `http://localhost:8080`, or `./start.sh 3000`).

## Repo Rules
- Never delete or overwrite existing games in `games/` unless the user explicitly asks.
- Keep everything static HTML/CSS/JS with zero build tools or `npm install` steps.
- Verify there are no JavaScript syntax errors before publishing.
