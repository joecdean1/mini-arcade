# Joe & Kim's Arcade

A zero-dependency web shelf for our custom mini-games and interactive toys (live at https://joecdean1.github.io/mini-arcade/ and works offline, too).

## Run Locally

From this folder:

```bash
./start.sh
```

Then open **http://localhost:8080** in your browser (or pass a custom port, e.g. `./start.sh 3000`).
You can also open `index.html` directly in a browser without a server.

## Adding Future Games

1. Create a folder at `games/<game-slug>/index.html` (link `../../styles.css` to inherit the shared header and Light/Dark theme).
2. Add an entry to `games.js`:

```js
{
  id: 'my-game',
  title: 'My New Game',
  tagline: 'One-line pitch for the arcade shelf.',
  category: 'Action',
  icon: '🚀',
  gradient: 'linear-gradient(135deg, #0ea5e9, #6366f1)',
  controls: 'Keyboard',
  path: 'games/my-game/index.html',
  addedAt: '2026-11-26'
}
```
