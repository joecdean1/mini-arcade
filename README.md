# Joe & Kim's Arcade

A zero-dependency web shelf for our custom mini-games and interactive toys (live at https://joecdean1.github.io/mini-arcade/ and works offline, too).

## Run Locally

From this folder:

```bash
./start.sh
```

Then open **http://localhost:8080** in your browser (or pass a custom port, e.g. `./start.sh 3000`).
You can also open `index.html` directly in a browser without a server.

## Adding & Publishing Games (Humans or AI Agents)

See [AGENTS.md](./AGENTS.md) for the full spec used by Codex, Claude Code, Antigravity, and other AI tools.

Quick steps:
1. Copy `games/_template/` to `games/<game-slug>/`
2. Build your game in `games/<game-slug>/index.html` and fill in `games/<game-slug>/game.json`
3. Publish straight to GitHub Pages:

```bash
./scripts/publish.sh "Add My New Game"
```
