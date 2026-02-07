import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'http';
import { networkInterfaces } from 'os';

// ============================================================
//  TYPES
// ============================================================
interface Player {
  id: string;
  name: string;
  hand: number[];
  ws: WebSocket;
}

type Phase = 'lobby' | 'playing' | 'level_complete' | 'game_won' | 'game_over';

type ClientMsg =
  | { type: 'join'; name: string }
  | { type: 'start' }
  | { type: 'play_card'; card: number }
  | { type: 'use_star' }
  | { type: 'next_level' };

// ============================================================
//  CONSTANTS
// ============================================================
const PORT = 3001;
const MAX_PLAYERS = 4;
const STAR_REWARD_LEVELS = [2, 5, 8];
const LIFE_REWARD_LEVELS = [3, 6, 9];

function maxLevelForPlayers(n: number): number {
  if (n <= 2) return 12;
  if (n === 3) return 10;
  return 8;
}

// ============================================================
//  GAME STATE
// ============================================================
let players: Map<string, Player> = new Map();
let phase: Phase = 'lobby';
let hostId: string | null = null;
let idCounter = 0;

let level = 0;
let lives = 0;
let stars = 0;
let maxLevel = 12;
let pile: number[] = [];
let roundPaused = false;

function getLocalIP(): string {
  const interfaces = networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]!) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return 'localhost';
}

// ============================================================
//  DECK & DEALING
// ============================================================
function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function dealLevel(lvl: number) {
  const deck = shuffle(Array.from({ length: 100 }, (_, i) => i + 1));
  const playerArr = Array.from(players.values());
  let idx = 0;
  for (const p of playerArr) {
    p.hand = deck.slice(idx, idx + lvl).sort((a, b) => a - b);
    idx += lvl;
  }
  pile = [];
}

// ============================================================
//  SERVER SETUP
// ============================================================
const httpServer = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('The Mind WebSocket Server');
});

const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

wss.on('connection', (ws: WebSocket) => {
  if (players.size >= MAX_PLAYERS) {
    ws.send(JSON.stringify({ type: 'error', message: 'Server voll (max 4 Spieler)' }));
    ws.close();
    return;
  }
  if (phase !== 'lobby') {
    ws.send(JSON.stringify({ type: 'error', message: 'Spiel läuft bereits' }));
    ws.close();
    return;
  }

  const id = `p_${++idCounter}`;
  const player: Player = { id, name: `Spieler ${players.size + 1}`, hand: [], ws };
  players.set(id, player);
  if (!hostId) hostId = id;

  ws.send(JSON.stringify({ type: 'welcome', id, isHost: id === hostId }));
  broadcastLobby();

  ws.on('message', (raw: Buffer) => {
    try {
      const msg: ClientMsg = JSON.parse(raw.toString());
      handleMessage(id, msg);
    } catch (_e) { /* ignore */ }
  });

  ws.on('close', () => {
    players.delete(id);
    if (id === hostId) {
      const first = players.keys().next().value;
      hostId = first || null;
      if (hostId) {
        const h = players.get(hostId)!;
        h.ws.send(JSON.stringify({ type: 'you_are_host' }));
      }
    }
    if (players.size === 0) {
      phase = 'lobby';
      level = 0;
      lives = 0;
      stars = 0;
      pile = [];
    } else if (phase === 'lobby') {
      broadcastLobby();
    } else if (phase === 'playing') {
      // Check if the game can continue
      if (players.size < 1) {
        phase = 'lobby';
      } else {
        broadcastGameState();
      }
    }
  });
});

// ============================================================
//  MESSAGE HANDLING
// ============================================================
function handleMessage(id: string, msg: ClientMsg) {
  const player = players.get(id);
  if (!player) return;

  switch (msg.type) {
    case 'join':
      player.name = msg.name.slice(0, 16) || player.name;
      broadcastLobby();
      break;

    case 'start':
      if (id === hostId && phase === 'lobby' && players.size >= 2) {
        startGame();
      }
      break;

    case 'play_card':
      if (phase === 'playing' && !roundPaused) {
        playCard(id, msg.card);
      }
      break;

    case 'use_star':
      if (phase === 'playing' && !roundPaused && stars > 0) {
        useStar();
      }
      break;

    case 'next_level':
      if (id === hostId && phase === 'level_complete') {
        startLevel(level + 1);
      }
      break;
  }
}

// ============================================================
//  GAME LOGIC
// ============================================================
function startGame() {
  const n = players.size;
  lives = n;
  stars = 1;
  maxLevel = maxLevelForPlayers(n);
  startLevel(1);
}

function startLevel(lvl: number) {
  level = lvl;
  phase = 'playing';
  roundPaused = false;
  dealLevel(lvl);

  const playerArr = Array.from(players.values());
  for (const p of playerArr) {
    p.ws.send(JSON.stringify({
      type: 'level_start',
      level,
      maxLevel,
      hand: p.hand,
      lives,
      stars,
      players: playerArr.map(pp => ({ id: pp.id, name: pp.name, cardCount: pp.hand.length })),
    }));
  }
}

function playCard(playerId: string, card: number) {
  const player = players.get(playerId);
  if (!player) return;

  const cardIdx = player.hand.indexOf(card);
  if (cardIdx === -1) return;

  // Remove card from hand
  player.hand.splice(cardIdx, 1);

  // Find all cards lower than the played card in OTHER players' hands
  const lowerCards: Record<string, number[]> = {};
  let hasError = false;

  for (const [pid, p] of players) {
    if (pid === playerId) continue;
    const lower = p.hand.filter(c => c < card);
    if (lower.length > 0) {
      hasError = true;
      lowerCards[pid] = lower;
    }
  }

  if (hasError) {
    // Level failed — lose a life, pause, restart same level
    lives--;
    roundPaused = true;

    broadcast({
      type: 'wrong_card',
      card,
      playerId,
      playerName: player.name,
      lowerCards,
      livesLeft: lives,
    });

    if (lives <= 0) {
      phase = 'game_over';
      broadcast({ type: 'game_over', level, reason: 'Keine Leben mehr!' });
      setTimeout(() => {
        phase = 'lobby';
        broadcastLobby();
      }, 8000);
    } else {
      // Restart same level after a brief pause
      setTimeout(() => {
        startLevel(level);
      }, 3500);
    }
    return;
  }

  // Valid card
  pile.push(card);

  broadcast({
    type: 'card_played',
    card,
    playerId,
    playerName: player.name,
  });

  broadcastGameState();

  // Check if level complete
  const allEmpty = Array.from(players.values()).every(p => p.hand.length === 0);
  if (allEmpty) {
    if (level >= maxLevel) {
      phase = 'game_won';
      broadcast({ type: 'game_won', level });
      setTimeout(() => {
        phase = 'lobby';
        broadcastLobby();
      }, 10000);
    } else {
      // Apply rewards
      if (STAR_REWARD_LEVELS.includes(level)) stars++;
      if (LIFE_REWARD_LEVELS.includes(level)) lives++;

      phase = 'level_complete';
      broadcast({
        type: 'level_complete',
        level,
        nextLevel: level + 1,
        lives,
        stars,
        bonusLife: LIFE_REWARD_LEVELS.includes(level),
        bonusStar: STAR_REWARD_LEVELS.includes(level),
      });
    }
  }
}

function useStar() {
  if (stars <= 0) return;
  stars--;

  const discarded: Record<string, number> = {};
  for (const [pid, p] of players) {
    if (p.hand.length > 0) {
      const lowest = p.hand.shift()!;
      discarded[pid] = lowest;
      pile.push(lowest);
    }
  }

  broadcast({
    type: 'star_used',
    discarded,
    starsLeft: stars,
  });

  broadcastGameState();

  // Check if level complete after star
  const allEmpty = Array.from(players.values()).every(p => p.hand.length === 0);
  if (allEmpty) {
    if (level >= maxLevel) {
      phase = 'game_won';
      broadcast({ type: 'game_won', level });
    } else {
      if (STAR_REWARD_LEVELS.includes(level)) stars++;
      if (LIFE_REWARD_LEVELS.includes(level)) lives++;
      phase = 'level_complete';
      broadcast({
        type: 'level_complete',
        level,
        nextLevel: level + 1,
        lives,
        stars,
        bonusLife: LIFE_REWARD_LEVELS.includes(level),
        bonusStar: STAR_REWARD_LEVELS.includes(level),
      });
    }
  }
}

// ============================================================
//  BROADCAST
// ============================================================
function broadcastLobby() {
  const lobbyData = Array.from(players.values()).map(p => ({
    id: p.id, name: p.name, isHost: p.id === hostId,
  }));
  broadcast({ type: 'lobby', players: lobbyData });
}

function broadcastGameState() {
  const remaining = Object.fromEntries(
    Array.from(players.values()).map(p => [p.id, p.hand.length])
  );
  broadcast({
    type: 'game_state',
    pile: pile.slice(-1)[0] || null,
    pileCount: pile.length,
    remaining,
    lives,
    stars,
    level,
    maxLevel,
  });
}

function broadcast(data: unknown) {
  const msg = JSON.stringify(data);
  for (const player of players.values()) {
    if (player.ws.readyState === WebSocket.OPEN) player.ws.send(msg);
  }
}

// ============================================================
//  START
// ============================================================
httpServer.listen(PORT, () => {
  const ip = getLocalIP();
  console.log('');
  console.log('The Mind - Server läuft!');
  console.log(`   Lokal:    http://localhost:${PORT}`);
  console.log(`   Netzwerk: http://${ip}:${PORT}`);
  console.log('');
});
