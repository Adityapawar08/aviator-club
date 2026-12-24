const express = require('express');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const STARTING_COINS = 10000;
const BET_SLOTS = ['A', 'B'];

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, phase, roundId }));

let db = { users: {} };
try {
  if (fs.existsSync(DATA_FILE)) db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch (err) {
  console.error('Could not read data.json; starting with an empty account store:', err.message);
}
if (!db.users) db.users = {};
function saveDb() {
  const temp = DATA_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DATA_FILE);
}
function cleanName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 18);
}
function userKey(name) { return name.toLowerCase(); }
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function safeUser(user) {
  return { username: user.username, balance: user.balance, bets: user.bets || {} };
}
function authError(socket, message) { socket.emit('auth:error', { message }); }

let phase = 'waiting';
let roundId = 1;
let multiplier = 1;
let crashAt = 1.5;
let phaseStarted = Date.now();
let history = [];
let roundBets = {};
let lastSettlements = [];

function publicBets() {
  const rows = [];
  for (const [name, slots] of Object.entries(roundBets)) {
    for (const [slot, bet] of Object.entries(slots)) {
      rows.push({ username: name, slot, amount: bet.amount, status: bet.status, cashoutAt: bet.cashoutAt || null, payout: bet.payout || 0 });
    }
  }
  return rows;
}
function stateFor(socket) {
  const user = socket.userKey ? db.users[socket.userKey] : null;
  return {
    phase, roundId, multiplier: +multiplier.toFixed(2),
    history: history.slice(0, 12), serverTime: Date.now(),
    bets: publicBets(), settlements: lastSettlements.slice(0, 12),
    me: user ? safeUser(user) : null
  };
}
function broadcast() {
  for (const socket of io.sockets.sockets.values()) socket.emit('state', stateFor(socket));
}
function emitUser(socket) {
  const user = socket.userKey ? db.users[socket.userKey] : null;
  if (user) socket.emit('account', safeUser(user));
}
function newCrashPoint() {
  // Demo-only random multiplier. This is not a provably-fair gambling engine.
  return +(1.15 + Math.random() * 5.5).toFixed(2);
}
function settleCrash() {
  lastSettlements = [];
  for (const [name, slots] of Object.entries(roundBets)) {
    for (const [slot, bet] of Object.entries(slots)) {
      if (bet.status === 'active') {
        bet.status = 'lost';
        lastSettlements.push({ username: name, slot, amount: bet.amount, result: 'lost' });
      }
    }
  }
  saveDb();
}
function startRound() {
  // Keep bets placed during the waiting phase when the round takes off.
  phase = 'flying'; multiplier = 1; crashAt = newCrashPoint();
  phaseStarted = Date.now(); lastSettlements = [];
  broadcast();
}
function finishRound() {
  phase = 'crashed'; multiplier = crashAt;
  history.unshift(crashAt); history = history.slice(0, 12);
  settleCrash(); broadcast();
  setTimeout(() => {
    // Clear the previous round's bets only after its results have been settled.
    roundBets = {};
    roundId++; phase = 'waiting'; multiplier = 1; phaseStarted = Date.now();
    broadcast();
  }, 2500);
}
function getSlotBets(name) {
  if (!roundBets[name]) roundBets[name] = {};
  return roundBets[name];
}

io.on('connection', socket => {
  socket.emit('state', stateFor(socket));

  socket.on('register', ({ username, password } = {}) => {
    const name = cleanName(username);
    if (name.length < 3) return authError(socket, 'Username must be at least 3 characters.');
    if (!/^[a-zA-Z0-9 _-]+$/.test(name)) return authError(socket, 'Use only letters, numbers, spaces, _ or -.');
    if (typeof password !== 'string' || password.length < 6 || password.length > 72) return authError(socket, 'Password must be 6–72 characters.');
    const key = userKey(name);
    if (db.users[key]) return authError(socket, 'That username already exists. Please log in.');
    const salt = crypto.randomBytes(16).toString('hex');
    db.users[key] = { username: name, salt, passwordHash: hashPassword(password, salt), balance: STARTING_COINS, createdAt: Date.now(), bets: {} };
    saveDb(); socket.userKey = key;
    socket.emit('auth:success', { message: 'Account created.' });
    emitUser(socket); broadcast();
  });

  socket.on('login', ({ username, password } = {}) => {
    const key = userKey(cleanName(username));
    const user = db.users[key];
    if (!user || typeof password !== 'string') return authError(socket, 'Username or password is incorrect.');
    const supplied = hashPassword(password, user.salt);
    const a = Buffer.from(supplied, 'hex');
    const b = Buffer.from(user.passwordHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return authError(socket, 'Username or password is incorrect.');
    socket.userKey = key;
    socket.emit('auth:success', { message: 'Logged in.' });
    emitUser(socket); socket.emit('state', stateFor(socket));
  });

  socket.on('logout', () => { socket.userKey = null; socket.emit('account', null); socket.emit('state', stateFor(socket)); });

  socket.on('placeBet', ({ slot, amount } = {}) => {
    if (!socket.userKey || !db.users[socket.userKey]) return socket.emit('action:error', { message: 'Please log in first.' });
    const user = db.users[socket.userKey];
    if (!BET_SLOTS.includes(slot)) return socket.emit('action:error', { message: 'Invalid bet slot.' });
    const stake = Math.floor(Number(amount));
    if (!Number.isSafeInteger(stake) || stake < 10 || stake > 1000000) return socket.emit('action:error', { message: 'Bet must be between 10 and 1,000,000 coins.' });
    if (phase !== 'waiting') return socket.emit('action:error', { message: 'Bets are closed. Wait for the next round.' });
    const slots = getSlotBets(socket.userKey);
    if (slots[slot]) return socket.emit('action:error', { message: `Bet slot ${slot} is already used this round.` });
    if (user.balance < stake) return socket.emit('action:error', { message: 'Not enough virtual coins.' });
    user.balance -= stake;
    slots[slot] = { amount: stake, status: 'active', placedAt: Date.now() };
    saveDb(); emitUser(socket); broadcast();
    socket.emit('action:success', { message: `Slot ${slot}: ${stake} coins placed.` });
  });

  socket.on('cashOut', ({ slot } = {}) => {
    if (!socket.userKey || !db.users[socket.userKey]) return socket.emit('action:error', { message: 'Please log in first.' });
    if (!BET_SLOTS.includes(slot)) return socket.emit('action:error', { message: 'Invalid bet slot.' });
    if (phase !== 'flying') return socket.emit('action:error', { message: 'Cash Out is available only while the plane is flying.' });
    const slots = roundBets[socket.userKey] || {};
    const bet = slots[slot];
    if (!bet || bet.status !== 'active') return socket.emit('action:error', { message: `No active bet in slot ${slot}.` });
    const at = +multiplier.toFixed(2);
    const payout = Math.floor(bet.amount * at);
    bet.status = 'cashed'; bet.cashoutAt = at; bet.payout = payout;
    const user = db.users[socket.userKey];
    user.balance += payout;
    lastSettlements.unshift({ username: user.username, slot, amount: bet.amount, result: 'cashed', multiplier: at, payout });
    lastSettlements = lastSettlements.slice(0, 12);
    saveDb(); emitUser(socket); broadcast();
    socket.emit('action:success', { message: `Cashed out at ${at.toFixed(2)}x — ${payout} coins returned.` });
  });
});

setInterval(() => {
  if (phase === 'waiting') {
    if (Date.now() - phaseStarted >= 8000) startRound();
  } else if (phase === 'flying') {
    const elapsed = (Date.now() - phaseStarted) / 1000;
    multiplier = Math.pow(1.12, elapsed);
    if (multiplier >= crashAt) finishRound();
    else broadcast();
  }
}, 250);

server.listen(PORT, '0.0.0.0', () => console.log(`Aviator Club running on port ${PORT}`));
