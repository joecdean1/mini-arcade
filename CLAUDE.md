# CLAUDE.md

See [AGENTS.md](./AGENTS.md) for the complete guide to building, registering, and publishing games to **Joe & Kim's Arcade** (`https://joecdean1.github.io/mini-arcade/`).

Quick flow:
1. Create `games/<slug>/index.html` and `games/<slug>/game.json` (set `"createdBy": "Claude"`, copy `games/_template/` if helpful).
2. Run `./scripts/publish.sh "Add <Game Title>"` to rebuild `games.js`, commit, and deploy to GitHub Pages.
