// ============================================================
//  THE MIND — Client
// ============================================================

const $ = (s: string) => document.getElementById(s)!;

// Elements
const lobbyEl = $('lobby');
const gameEl = $('game');
const nameInput = $('name-input') as HTMLInputElement;
const joinBtn = $('join-btn') as HTMLButtonElement;
const startBtn = $('start-btn') as HTMLButtonElement;
const playerList = $('player-list');
const waitingMsg = $('waiting-msg');
const hudLevel = $('hud-level');
const hudLives = $('hud-lives');
const hudStars = $('hud-stars');
const pileCard = $('pile-card');
const pileCount = $('pile-count');
const playArea = document.querySelector('.play-area') as HTMLElement;
const othersRow = $('others-row');
const starBtn = $('star-btn') as HTMLButtonElement;
const handEl = $('hand');
const levelOverlay = $('level-overlay');
const levelTitle = $('level-title');
const bonusInfo = $('bonus-info');
const levelMsg = $('level-msg');
const nextLevelBtn = $('next-level-btn') as HTMLButtonElement;
const gameoverOverlay = $('gameover-overlay');
const gameoverMsg = $('gameover-msg');
const wonOverlay = $('won-overlay');
const toastEl = $('toast');
const toastTitle = $('toast-title');
const toastDetail = $('toast-detail');
const errorToast = $('error-toast');

// State
let ws: WebSocket | null = null;
let myId = '';
let isHost = false;
let myHand: number[] = [];
let playerNames: Record<string, string> = {};
let toastTimeout: ReturnType<typeof setTimeout> | null = null;
let roundPaused = false;

// Drag state
let dragCardValue: number | null = null;
let dragEl: HTMLElement | null = null;
let dragSourceEl: HTMLElement | null = null;

// Star long-press
let starPressTimer: ReturnType<typeof setTimeout> | null = null;
let starLongPressed = false;

// ============================================================
//  AUDIO (Web Audio API — no external files needed)
// ============================================================
let audioCtx: AudioContext | null = null;

function getAudio(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function playCardSound() {
  const ctx = getAudio();
  const now = ctx.currentTime;

  // Short percussive "plink" — like a card hitting a table
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();

  // Noise-like click via high-freq sine dropping fast
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(1200, now);
  osc.frequency.exponentialRampToValueAtTime(300, now + 0.06);

  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(800, now);
  filter.Q.setValueAtTime(1, now);

  gain.gain.setValueAtTime(0.25, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + 0.1);

  // Add a subtle "thud" body
  const osc2 = ctx.createOscillator();
  const gain2 = ctx.createGain();
  osc2.type = 'sine';
  osc2.frequency.setValueAtTime(180, now);
  osc2.frequency.exponentialRampToValueAtTime(80, now + 0.05);
  gain2.gain.setValueAtTime(0.15, now);
  gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
  osc2.connect(gain2);
  gain2.connect(ctx.destination);
  osc2.start(now);
  osc2.stop(now + 0.08);
}

function playLevelCompleteSound() {
  const ctx = getAudio();
  const now = ctx.currentTime;

  // Ascending jingle: C5 → E5 → G5 → C6
  const notes = [523.25, 659.25, 783.99, 1046.50];

  notes.forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = now + i * 0.14;

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);

    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.22, t + 0.02);
    gain.gain.setValueAtTime(0.22, t + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(t);
    osc.stop(t + 0.35);
  });
}

function playErrorSound() {
  const ctx = getAudio();
  const now = ctx.currentTime;

  // Descending buzz
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(400, now);
  osc.frequency.exponentialRampToValueAtTime(120, now + 0.35);

  gain.gain.setValueAtTime(0.12, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + 0.35);
}

function playStarSound() {
  const ctx = getAudio();
  const now = ctx.currentTime;

  // Sparkle / shimmer — two quick rising tones
  [0, 0.08].forEach((offset, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = now + offset;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(600 + i * 400, t);
    osc.frequency.exponentialRampToValueAtTime(1200 + i * 400, t + 0.12);
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.2);
  });
}

// ============================================================
//  CONNECT
// ============================================================
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.onopen = () => {
    const name = nameInput.value.trim() || 'Anonym';
    ws!.send(JSON.stringify({ type: 'join', name }));
    joinBtn.textContent = 'Verbunden';
    joinBtn.disabled = true;
    nameInput.disabled = true;
  };

  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    handleMsg(msg);
  };

  ws.onclose = () => {
    showError('Verbindung verloren');
    setTimeout(() => location.reload(), 3000);
  };
}

// ============================================================
//  MESSAGE HANDLING
// ============================================================
function handleMsg(msg: any) {
  switch (msg.type) {
    case 'welcome':
      myId = msg.id;
      isHost = msg.isHost;
      break;

    case 'you_are_host':
      isHost = true;
      startBtn.style.display = 'block';
      break;

    case 'lobby':
      renderLobby(msg.players);
      gameEl.style.display = 'none';
      lobbyEl.style.display = '';
      hideAllOverlays();
      roundPaused = false;
      break;

    case 'level_start':
      myHand = msg.hand;
      playerNames = {};
      for (const p of msg.players) playerNames[p.id] = p.name;
      roundPaused = false;
      showGame();
      updateHUD(msg.level, msg.maxLevel, msg.lives, msg.stars);
      renderHand();
      renderOthers(Object.fromEntries(msg.players.map((p: any) => [p.id, p.cardCount])));
      updatePile(null, 0);
      hideAllOverlays();
      showToast(`Level ${msg.level}`, `${msg.level} Karte${msg.level > 1 ? 'n' : ''} pro Spieler`, false);
      break;

    case 'card_played':
      playCardSound();
      if (msg.playerId === myId) {
        updatePileAnimated(msg.card);
      } else {
        animateIncomingCard(msg.card, msg.playerName);
      }
      showToast(`${msg.playerName}`, `hat ${msg.card} gespielt`, false);
      break;

    case 'wrong_card': {
      roundPaused = true;
      playErrorSound();
      updatePileAnimated(msg.card);
      const lowerInfo = Object.entries(msg.lowerCards)
        .map(([pid, cards]) => `${playerNames[pid] || '?'}: ${(cards as number[]).join(', ')}`)
        .join(' | ');
      showToast(
        `Fehler! ${msg.playerName} spielte ${msg.card}`,
        `Niedrigere Karten: ${lowerInfo} | -1 Leben`,
        true,
      );
      break;
    }

    case 'star_used': {
      playStarSound();
      if (msg.discarded[myId] !== undefined) {
        const idx = myHand.indexOf(msg.discarded[myId]);
        if (idx !== -1) myHand.splice(idx, 1);
        renderHand();
      }
      const discInfo = Object.entries(msg.discarded)
        .map(([pid, card]) => `${playerNames[pid] || '?'}: ${card}`)
        .join(', ');
      showToast('Wurfstern!', discInfo, false);
      break;
    }

    case 'game_state':
      updateHUD(msg.level, msg.maxLevel, msg.lives, msg.stars);
      updatePile(msg.pile, msg.pileCount);
      renderOthers(msg.remaining);
      starBtn.disabled = msg.stars <= 0 || roundPaused;
      break;

    case 'level_complete':
      playLevelCompleteSound();
      levelTitle.textContent = `Level ${msg.level} geschafft!`;
      let bonus = '';
      if (msg.bonusLife) bonus += '+1 Leben  ';
      if (msg.bonusStar) bonus += '+1 Wurfstern';
      bonusInfo.textContent = bonus;
      levelMsg.textContent = `Weiter zu Level ${msg.nextLevel}`;
      nextLevelBtn.style.display = isHost ? 'block' : 'none';
      levelOverlay.classList.add('active');
      break;

    case 'game_over':
      gameoverMsg.textContent = `Ihr habt Level ${msg.level} erreicht. ${msg.reason || ''}`;
      gameoverOverlay.classList.add('active');
      break;

    case 'game_won':
      wonOverlay.classList.add('active');
      break;

    case 'error':
      showError(msg.message);
      break;
  }
}

// ============================================================
//  RENDER
// ============================================================
function renderLobby(players: any[]) {
  playerList.innerHTML = '';
  for (const p of players) {
    const li = document.createElement('li');
    li.textContent = p.name;
    if (p.isHost) {
      const badge = document.createElement('span');
      badge.className = 'host-badge';
      badge.textContent = 'HOST';
      li.appendChild(badge);
    }
    playerList.appendChild(li);
  }

  if (isHost) {
    startBtn.style.display = 'block';
    startBtn.disabled = players.length < 2;
    waitingMsg.textContent = players.length < 2 ? 'Mindestens 2 Spieler benötigt' : '';
  } else {
    startBtn.style.display = 'none';
    waitingMsg.textContent = 'Warte auf Host...';
  }
}

function showGame() {
  lobbyEl.style.display = 'none';
  gameEl.style.display = 'flex';
}

function updateHUD(level: number, maxLevel: number, lives: number, stars: number) {
  hudLevel.textContent = `Level ${level}/${maxLevel}`;
  hudLives.textContent = '\u2665'.repeat(Math.max(0, lives));
  hudStars.textContent = '\u2605'.repeat(Math.max(0, stars));
}

function updatePile(topCard: number | null, count: number) {
  if (topCard !== null) {
    pileCard.textContent = String(topCard);
    pileCard.className = 'pile-card';
    pileCard.style.color = cardColor(topCard);
    pileCard.style.borderColor = cardBorderColor(topCard);
  } else {
    pileCard.textContent = '?';
    pileCard.className = 'pile-card empty';
    pileCard.style.color = '';
    pileCard.style.borderColor = '';
  }
  pileCount.textContent = count > 0 ? `${count} Karte${count !== 1 ? 'n' : ''} gespielt` : '';
}

function updatePileAnimated(card: number) {
  pileCard.textContent = String(card);
  pileCard.className = 'pile-card';
  pileCard.style.color = cardColor(card);
  pileCard.style.borderColor = cardBorderColor(card);
  pileCard.style.transform = 'scale(1.15)';
  setTimeout(() => { pileCard.style.transform = ''; }, 200);
}

function renderHand() {
  handEl.innerHTML = '';
  for (const card of myHand) {
    const el = document.createElement('div');
    el.className = `card ${cardRange(card)}`;
    el.textContent = String(card);
    el.dataset.card = String(card);
    initCardDrag(el, card);
    handEl.appendChild(el);
  }
}

function renderOthers(remaining: Record<string, number>) {
  othersRow.innerHTML = '';
  for (const [pid, count] of Object.entries(remaining)) {
    if (pid === myId) continue;
    const div = document.createElement('div');
    div.className = 'other-player';
    div.innerHTML = `<div class="other-name">${playerNames[pid] || pid}</div><div class="other-cards">${count}</div>`;
    othersRow.appendChild(div);
  }
}

function hideAllOverlays() {
  levelOverlay.classList.remove('active');
  gameoverOverlay.classList.remove('active');
  wonOverlay.classList.remove('active');
}

// ============================================================
//  CARD STYLING
// ============================================================
function cardRange(n: number): string {
  if (n <= 25) return 'range-1';
  if (n <= 50) return 'range-2';
  if (n <= 75) return 'range-3';
  return 'range-4';
}

function cardColor(n: number): string {
  if (n <= 25) return '#60a5fa';
  if (n <= 50) return '#4ade80';
  if (n <= 75) return '#fbbf24';
  return '#f87171';
}

function cardBorderColor(n: number): string {
  if (n <= 25) return '#3b82f6';
  if (n <= 50) return '#22c55e';
  if (n <= 75) return '#f59e0b';
  return '#ef4444';
}

function cardBg(n: number): string {
  if (n <= 25) return '#1e293b';
  if (n <= 50) return '#1a2e1a';
  if (n <= 75) return '#2e2a1a';
  return '#2e1a1a';
}

// ============================================================
//  DRAG & DROP
// ============================================================
function initCardDrag(el: HTMLElement, card: number) {
  // Mouse
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    if (roundPaused) return;
    startDrag(el, card, e.clientX, e.clientY);
  });

  // Touch
  el.addEventListener('touchstart', (e) => {
    e.preventDefault();
    if (roundPaused) return;
    const t = e.touches[0];
    startDrag(el, card, t.clientX, t.clientY);
  }, { passive: false });
}

function startDrag(sourceEl: HTMLElement, card: number, cx: number, cy: number) {
  dragCardValue = card;
  dragSourceEl = sourceEl;

  const rect = sourceEl.getBoundingClientRect();

  // Create floating card clone
  dragEl = document.createElement('div');
  dragEl.className = `card floating-card ${cardRange(card)}`;
  dragEl.textContent = String(card);
  dragEl.style.position = 'fixed';
  dragEl.style.zIndex = '1000';
  dragEl.style.pointerEvents = 'none';
  dragEl.style.width = `${rect.width}px`;
  dragEl.style.height = `${rect.height}px`;
  dragEl.style.left = `${cx - rect.width / 2}px`;
  dragEl.style.top = `${cy - rect.height / 2}px`;
  dragEl.style.transition = 'none';
  dragEl.style.boxShadow = '0 12px 40px rgba(0,0,0,0.6)';
  dragEl.style.transform = 'scale(1.08)';
  document.body.appendChild(dragEl);

  sourceEl.style.opacity = '0.25';

  // Highlight drop zone
  pileCard.classList.add('drop-target');

  // Global listeners
  document.addEventListener('mousemove', onDragMove);
  document.addEventListener('mouseup', onDragEnd);
  document.addEventListener('touchmove', onDragMoveTouch, { passive: false });
  document.addEventListener('touchend', onDragEndTouch);
  document.addEventListener('touchcancel', onDragCancel);
}

function onDragMove(e: MouseEvent) {
  moveDrag(e.clientX, e.clientY);
}

function onDragMoveTouch(e: TouchEvent) {
  e.preventDefault();
  const t = e.touches[0];
  moveDrag(t.clientX, t.clientY);
}

function moveDrag(cx: number, cy: number) {
  if (!dragEl) return;
  dragEl.style.left = `${cx - dragEl.offsetWidth / 2}px`;
  dragEl.style.top = `${cy - dragEl.offsetHeight / 2}px`;

  // Visual feedback when over pile
  const pileRect = pileCard.getBoundingClientRect();
  const margin = 50;
  const overPile = cx >= pileRect.left - margin && cx <= pileRect.right + margin &&
                   cy >= pileRect.top - margin && cy <= pileRect.bottom + margin;
  pileCard.classList.toggle('drop-hover', overPile);
}

function onDragEnd(e: MouseEvent) {
  endDrag(e.clientX, e.clientY);
}

function onDragEndTouch(e: TouchEvent) {
  const t = e.changedTouches[0];
  endDrag(t.clientX, t.clientY);
}

function onDragCancel() {
  cancelDrag();
}

function endDrag(cx: number, cy: number) {
  cleanup();
  if (!dragEl || dragCardValue === null) { cancelDrag(); return; }

  const pileRect = pileCard.getBoundingClientRect();
  const margin = 50;
  const overPile = cx >= pileRect.left - margin && cx <= pileRect.right + margin &&
                   cy >= pileRect.top - margin && cy <= pileRect.bottom + margin;

  if (overPile) {
    // Animate card flying to pile center
    const targetX = pileRect.left + pileRect.width / 2 - dragEl.offsetWidth / 2;
    const targetY = pileRect.top + pileRect.height / 2 - dragEl.offsetHeight / 2;
    const flyEl = dragEl;
    flyEl.style.transition = 'all 0.2s ease-out';
    flyEl.style.left = `${targetX}px`;
    flyEl.style.top = `${targetY}px`;
    flyEl.style.transform = 'scale(0.6)';
    flyEl.style.opacity = '0';

    const card = dragCardValue;
    // Remove from hand immediately
    const idx = myHand.indexOf(card);
    if (idx !== -1) myHand.splice(idx, 1);
    renderHand();

    // Send to server
    ws?.send(JSON.stringify({ type: 'play_card', card }));

    setTimeout(() => { flyEl.remove(); }, 250);
  } else {
    // Snap back
    if (dragSourceEl) dragSourceEl.style.opacity = '1';
    dragEl.remove();
  }

  pileCard.classList.remove('drop-target', 'drop-hover');
  dragEl = null;
  dragCardValue = null;
  dragSourceEl = null;
}

function cancelDrag() {
  cleanup();
  if (dragSourceEl) dragSourceEl.style.opacity = '1';
  if (dragEl) dragEl.remove();
  pileCard.classList.remove('drop-target', 'drop-hover');
  dragEl = null;
  dragCardValue = null;
  dragSourceEl = null;
}

function cleanup() {
  document.removeEventListener('mousemove', onDragMove);
  document.removeEventListener('mouseup', onDragEnd);
  document.removeEventListener('touchmove', onDragMoveTouch);
  document.removeEventListener('touchend', onDragEndTouch);
  document.removeEventListener('touchcancel', onDragCancel);
}

// ============================================================
//  CARD ANIMATIONS
// ============================================================
function animateIncomingCard(card: number, playerName: string) {
  // Find the player indicator position, or default to top center
  const pileRect = pileCard.getBoundingClientRect();
  const startX = pileRect.left + pileRect.width / 2 - 30;
  const startY = 60; // from top

  const flyCard = document.createElement('div');
  flyCard.className = `card floating-card ${cardRange(card)}`;
  flyCard.textContent = String(card);
  flyCard.style.position = 'fixed';
  flyCard.style.zIndex = '999';
  flyCard.style.pointerEvents = 'none';
  flyCard.style.width = '60px';
  flyCard.style.height = '84px';
  flyCard.style.left = `${startX}px`;
  flyCard.style.top = `${startY}px`;
  flyCard.style.transition = 'none';
  flyCard.style.opacity = '1';
  document.body.appendChild(flyCard);

  // Force reflow
  flyCard.offsetHeight;

  const targetX = pileRect.left + pileRect.width / 2 - 30;
  const targetY = pileRect.top + pileRect.height / 2 - 42;

  flyCard.style.transition = 'all 0.35s ease-out';
  flyCard.style.left = `${targetX}px`;
  flyCard.style.top = `${targetY}px`;
  flyCard.style.transform = 'scale(0.8)';
  flyCard.style.opacity = '0';

  setTimeout(() => {
    flyCard.remove();
    updatePileAnimated(card);
  }, 350);
}

// ============================================================
//  ACTIONS
// ============================================================
function useStar() {
  if (!ws) return;
  ws.send(JSON.stringify({ type: 'use_star' }));
}

// ============================================================
//  TOAST
// ============================================================
function showToast(title: string, detail: string, isError: boolean) {
  toastTitle.textContent = title;
  toastDetail.textContent = detail;
  toastEl.className = isError ? 'show error' : 'show';
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toastEl.className = '';
  }, isError ? 3500 : 2000);
}

function showError(msg: string) {
  errorToast.textContent = msg;
  errorToast.style.display = 'block';
  setTimeout(() => { errorToast.style.display = 'none'; }, 4000);
}

// ============================================================
//  EVENT LISTENERS
// ============================================================
joinBtn.addEventListener('click', connect);
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') connect();
});
startBtn.addEventListener('click', () => {
  ws?.send(JSON.stringify({ type: 'start' }));
});
// Star button: short press = use star, long press = show info
function starDown() {
  starLongPressed = false;
  starPressTimer = setTimeout(() => {
    starLongPressed = true;
    showStarInfo();
  }, 500);
}

function starUp() {
  if (starPressTimer) { clearTimeout(starPressTimer); starPressTimer = null; }
  hideStarInfo();
  if (!starLongPressed && !starBtn.disabled) {
    useStar();
  }
}

starBtn.addEventListener('mousedown', starDown);
starBtn.addEventListener('mouseup', starUp);
starBtn.addEventListener('mouseleave', () => {
  if (starPressTimer) { clearTimeout(starPressTimer); starPressTimer = null; }
  hideStarInfo();
});
starBtn.addEventListener('touchstart', (e) => { e.preventDefault(); starDown(); }, { passive: false });
starBtn.addEventListener('touchend', (e) => { e.preventDefault(); starUp(); });
starBtn.addEventListener('touchcancel', () => {
  if (starPressTimer) { clearTimeout(starPressTimer); starPressTimer = null; }
  hideStarInfo();
});

// Star info tooltip
const starInfoEl = document.createElement('div');
starInfoEl.id = 'star-info';
starInfoEl.innerHTML = `
  <strong>Wurfstern</strong><br>
  Wenn aktiviert, werfen <em>alle</em> Spieler gleichzeitig
  ihre <strong>niedrigste Karte</strong> ab.<br><br>
  Nutzt ihn, wenn ihr unsicher seid und
  euch synchronisieren wollt.
`;
document.body.appendChild(starInfoEl);

function showStarInfo() { starInfoEl.classList.add('visible'); }
function hideStarInfo() { starInfoEl.classList.remove('visible'); }

nextLevelBtn.addEventListener('click', () => {
  ws?.send(JSON.stringify({ type: 'next_level' }));
});

// Auto-focus name input
nameInput.focus();
