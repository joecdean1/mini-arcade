// Game registry for Mini Arcade.
// To add a new game:
// 1. Create a folder at games/<your-game-id>/index.html
// 2. Append an entry to window.ARCADE_GAMES below.

window.ARCADE_GAMES = [
  {
    id: 'bounce-synth',
    title: 'Bounce Synth',
    tagline: 'Draw vibrating musical bars and drop bouncing orbs to compose gravity-powered melodies.',
    category: 'Music Sandbox',
    icon: '🎵',
    gradient: 'linear-gradient(135deg, #312e81 0%, #6366f1 48%, #ec4899 100%)',
    controls: 'Mouse + Web Audio',
    path: 'games/bounce-synth/index.html',
    addedAt: '2026-11-26'
  }
];
