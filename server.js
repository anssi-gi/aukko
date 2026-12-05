'use strict';
// Aukko – moninpelipalvelin. Pelien tila pidetään muistissa; tietokantaa ei tarvita.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const CARDS = require('./cards');
const TRMAP = CARDS.TR || {};

const PORT = +process.env.PORT || 3100;
// VM: kuuntele vain paikallisesti (nginx välittää). Azure App Service: kuuntele kaikkia.
const HOST = process.env.HOST || (process.env.WEBSITE_SITE_NAME ? '0.0.0.0' : '127.0.0.1');
const MAX_GAMES = +process.env.MAX_GAMES || 300;
const MAX_PLAYERS = 12;
const HAND = 7;
const IDLE_MS = 6 * 3600 * 1000;                  // tyhjä/hiljainen peli poistetaan 6 h jälkeen

const INDEX = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
let QRJS = '';
try { QRJS = fs.readFileSync(require.resolve('qrcode-generator/qrcode.js')); } catch { console.warn('qrcode-generator puuttuu'); }
const games = new Map();

const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const picks = p => Math.max(1, (String(p).match(/___/g) || []).length);
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n);
const range = n => Array.from({ length: n }, (_, i) => i);

function newCode() {
  const a = 'ABCDEFGHJKLMNPRSTUVXYZ';
  for (;;) { let s = ''; for (let i = 0; i < 4; i++) s += a[crypto.randomInt(a.length)]; if (!games.has(s)) return s; }
}

/* ---------- pelilogiikka ---------- */
function draw(g, d, x) { if (!g[d].length) { g[d] = shuffle(g[x]); g[x] = []; } return g[d].length ? g[d].pop() : null; }
function fillHand(g, p) { while (p.hand.length < HAND) { const c = draw(g, 'aDeck', 'aDisc'); if (c == null) break; p.hand.push(c); } }
function newRound(g) {
  g.round++;
  const ids = g.players.map(p => p.id), j = ids.indexOf(g.judge);
  g.judge = j < 0 ? ids[crypto.randomInt(ids.length)] : ids[(j + 1) % ids.length];
  if (g.prompt != null) g.pDisc.push(g.prompt);
  g.prompt = draw(g, 'pDeck', 'pDisc');
  g.players.forEach(p => fillHand(g, p));
  g.pend = {}; g.subs = []; g.win = null; g.phase = 'play';
}
function restart(g) {
  g.players.forEach(p => { p.score = 0; p.hand = []; });
  g.aDeck = shuffle(range(g.A.length)); g.aDisc = [];
  g.pDeck = shuffle(range(g.P.length)); g.pDisc = []; g.prompt = null;
  newRound(g);
}
function toJudge(g) { g.subs = shuffle(Object.keys(g.pend).map(p => ({ p, c: g.pend[p] }))); g.revealed = 0; g.phase = 'judge'; }
function checkAll(g) {
  if (g.phase !== 'play') return;
  const act = g.players.filter(p => p.id !== g.judge);
  if (act.length && act.every(p => g.pend[p.id])) toJudge(g);
}
function ensureHost(g) {
  const h = g.players.find(p => p.id === g.hostId);
  if (h && h.ws.size) return;
  const next = g.players.find(p => !p.bot && p.ws.size);
  if (next) g.hostId = next.id;
}

function view(g, me) {
  const showWho = g.phase === 'result' || g.phase === 'over';
  const tm = TRMAP[g.lang], tr = t => (tm && tm.get(t)) || null;
  return {
    t: 'state', code: g.code, lang: g.lang, goal: g.goal, phase: g.phase, round: g.round,
    you: me ? me.id : null, tv: !me, host: g.hostId, judge: g.judge,
    prompt: g.prompt == null ? null : g.P[g.prompt],
    promptFi: g.prompt == null ? null : tr(g.P[g.prompt]),
    players: g.players.map(p => ({ id: p.id, name: p.name, score: p.score, on: p.bot || p.ws.size > 0, bot: !!p.bot, played: !!g.pend[p.id] })),
    hand: me ? me.hand.map(i => ({ i, text: g.A[i], fi: tr(g.A[i]) })) : [],
    subs: g.phase === 'play' || g.phase === 'lobby' ? [] : g.subs.map((s, i) => (g.phase !== 'judge' || i < (g.revealed || 0) ? { c: s.c.map(i => g.A[i]), cfi: s.c.map(i => tr(g.A[i])), p: showWho ? s.p : null } : { c: null, p: null })),
    revealed: g.revealed || 0,
    win: g.win,
    ver: g.ver || 0,
  };
}
/* ---------- virtuaalipelaajat ---------- */
const BOT_NAMES = {
  fi: ['Botti-Pertti', 'Robo-Raili', 'Kone-Kalle', 'Piiri-Pirjo', 'Bitti-Bertta', 'Servo-Seppo', 'Data-Doris', 'Algo-Aarne'],
  sv: ['Robot-Rolf', 'Bot-Britta', 'Data-Dagny', 'Krets-Kurt', 'Bitte-Bengt', 'Servo-Signe', 'Algo-Arvid', 'Chip-Cissi'],
};
const rnd = (a, b) => a + crypto.randomInt(b - a);
function addBot(g) {
  if (g.players.length >= MAX_PLAYERS) return;
  const used = new Set(g.players.map(p => p.name));
  const name = BOT_NAMES[g.lang].find(n => !used.has(n)) || ('Botti ' + g.nextId);
  const p = { id: 'p' + g.nextId++, token: null, bot: true, name, score: 0, hand: [], ws: new Set() };
  g.players.push(p);
  if (g.phase !== 'lobby') fillHand(g, p);
}
function scheduleBots(g) {
  g.timers = g.timers || new Map();
  const later = (key, ms, fn) => {
    if (g.timers.has(key)) return;
    g.timers.set(key, setTimeout(() => { g.timers.delete(key); if (games.get(g.code) === g) { fn(); broadcast(g); } }, ms));
  };
  if (g.phase === 'play') {
    const need = picks(g.P[g.prompt]);
    for (const p of g.players) {
      if (!p.bot || p.id === g.judge || g.pend[p.id]) continue;
      const r = g.round;
      later(`play:${r}:${p.id}`, rnd(1500, 5000), () => {
        if (g.phase !== 'play' || g.round !== r || g.pend[p.id] || !g.players.includes(p)) return;
        const cs = shuffle(p.hand).slice(0, need);
        if (cs.length !== need) return;
        p.hand = p.hand.filter(c => !cs.includes(c)); g.pend[p.id] = cs; checkAll(g);
      });
    }
  }
  const j = g.players.find(p => p.id === g.judge);
  if (g.phase === 'judge' && j && j.bot && g.subs.length) {
    const r = g.round, n = g.revealed || 0;
    if (n < g.subs.length) later(`reveal:${r}:${n}`, rnd(1200, 2200), () => {
      if (g.phase === 'judge' && g.round === r && g.revealed === n) g.revealed++;
    });
    else later(`judge:${r}`, rnd(2500, 4500), () => {
      if (g.phase !== 'judge' || g.round !== r) return;
      pickWinner(g, crypto.randomInt(g.subs.length));
    });
  }
}
function pickWinner(g, idx) {
  const s = g.subs[idx]; if (!s) return;
  const w = g.players.find(x => x.id === s.p); if (w) w.score++;
  g.subs.forEach(x => g.aDisc.push(...x.c)); g.win = idx;
  g.phase = w && w.score >= g.goal ? 'over' : 'result';
}

function broadcast(g) {
  g.last = Date.now();
  g.ver = (g.ver || 0) + 1;
  scheduleBots(g);
  for (const p of g.players) { const msg = JSON.stringify(view(g, p)); for (const ws of p.ws) if (ws.readyState === 1) ws.send(msg); }
  if (g.watchers && g.watchers.size) { const msg = JSON.stringify(view(g, null)); for (const ws of g.watchers) if (ws.readyState === 1) ws.send(msg); }
}

/* ---------- viestit ---------- */
function detach(ws) {
  const c = ws.ctx; if (!c) return;
  if (c.p) c.p.ws.delete(ws);
  if (c.watch && c.g.watchers) c.g.watchers.delete(ws);
  ws.ctx = null;
}
function attach(ws, g, p) {
  detach(ws);
  ws.ctx = { g, p }; p.ws.add(ws); ensureHost(g);
}
function handle(ws, m) {
  const err = k => ws.send(JSON.stringify({ t: 'error', k }));
  const token = clean(m.token, 64);
  if (m.t === 'create') {
    if (games.size >= MAX_GAMES) return err('full');
    const name = clean(m.name, 20); if (!name || token.length < 16) return err('needName');
    const lang = m.lang === 'sv' ? 'sv' : 'fi';
    const goal = [3, 5, 7, 10].includes(m.goal) ? m.goal : 5;
    const extra = String(m.custom || '').split('\n').map(s => clean(s, 80)).filter(Boolean).slice(0, 200);
    const A = CARDS[lang].A.concat(extra), P = CARDS[lang].P.slice();
    const code = newCode();
    const p = { id: 'p1', token, name, score: 0, hand: [], ws: new Set() };
    const g = { code, lang, goal, hostId: 'p1', nextId: 2, players: [p], A, P, aDeck: shuffle(range(A.length)), aDisc: [], pDeck: shuffle(range(P.length)), pDisc: [], prompt: null, phase: 'lobby', round: 0, judge: null, pend: {}, subs: [], win: null, last: Date.now() };
    games.set(code, g); attach(ws, g, p); return broadcast(g);
  }
  if (m.t === 'watch') {
    const g = games.get(clean(m.code, 4).toUpperCase());
    if (!g) return err('badCode');
    detach(ws);
    g.watchers = g.watchers || new Set();
    if (g.watchers.size >= 10) return err('full');
    g.watchers.add(ws); ws.ctx = { g, p: null, watch: true };
    return ws.send(JSON.stringify(view(g, null)));
  }
  if (m.t === 'join' || m.t === 'resume') {
    const g = games.get(clean(m.code, 4).toUpperCase());
    if (!g) return err('badCode');
    let p = token.length >= 16 && g.players.find(x => x.token === token);
    if (!p) {
      if (m.t === 'resume') return err('gone');
      const name = clean(m.name, 20); if (!name || token.length < 16) return err('needName');
      if (g.players.length >= MAX_PLAYERS) return err('tooMany');
      p = { id: 'p' + g.nextId++, token, name, score: 0, hand: [], ws: new Set() };
      g.players.push(p);
      if (g.phase !== 'lobby') fillHand(g, p);
    } else if (m.name) p.name = clean(m.name, 20) || p.name;
    attach(ws, g, p); return broadcast(g);
  }
  const ctx = ws.ctx; if (!ctx) return err('badCode');
  if (ctx.watch) { if (m.t === 'leave') detach(ws); return; }
  const { g, p } = ctx, isHost = p.id === g.hostId;
  switch (m.t) {
    case 'start': if (isHost && g.phase === 'lobby' && g.players.length >= 3) newRound(g); break;
    case 'play': {
      if (g.phase !== 'play' || p.id === g.judge || g.pend[p.id] || !Array.isArray(m.cards)) return;
      const need = picks(g.P[g.prompt]);
      const cs = m.cards.filter((c, i, a) => Number.isInteger(c) && p.hand.includes(c) && a.indexOf(c) === i);
      if (cs.length !== need) return;
      p.hand = p.hand.filter(c => !cs.includes(c)); g.pend[p.id] = cs; checkAll(g); break;
    }
    case 'reveal': {
      if (g.phase !== 'judge' || !(p.id === g.judge || isHost)) return;
      if ((g.revealed || 0) >= g.subs.length) return;
      g.revealed = (g.revealed || 0) + 1; break;
    }
    case 'addBot': if (isHost) addBot(g); else return; break;
    case 'rmBot': {
      const b = g.players.find(x => x.bot && x.id === m.id);
      if (!isHost || !b) return;
      b.hand.forEach(c => g.aDisc.push(c));
      g.players = g.players.filter(x => x !== b);
      if (g.phase === 'play') { delete g.pend[b.id]; checkAll(g); }
      break;
    }
    case 'skip': if (isHost && g.phase === 'play' && Object.keys(g.pend).length) toJudge(g); break;
    case 'pick': {
      if (g.phase !== 'judge' || !(p.id === g.judge || isHost)) return;
      if (!Number.isInteger(m.idx) || !g.subs[m.idx] || (g.revealed || 0) < g.subs.length) return;
      pickWinner(g, m.idx); break;
    }
    case 'next': if (g.phase === 'result') newRound(g); else if (g.phase === 'over') restart(g); else return; break;
    case 'leave': {
      p.ws.delete(ws); ws.ctx = null;
      if (g.phase === 'lobby') g.players = g.players.filter(x => x !== p);
      else {
        // kortit poistuvat pakasta; jos tuomari lähtee, pelinjohtaja voi valita voittajan
        p.hand.forEach(c => g.aDisc.push(c));
        g.players = g.players.filter(x => x !== p);
        if (g.phase === 'play') { delete g.pend[p.id]; checkAll(g); }
      }
      if (!g.players.some(x => !x.bot)) { games.delete(g.code); return; }
      ensureHost(g); break;
    }
    default: return;
  }
  broadcast(g);
}

/* ---------- http + websocket ---------- */
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok ' + games.size); }
  if (u === '/state') {
    // Varayhteys pöytänäytöille, joiden selain ei tue WebSocketia
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const g = games.get(clean(q.get('code'), 4).toUpperCase());
    res.writeHead(g ? 200 : 404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    if (g) g.last = Date.now();
    return res.end(JSON.stringify(g ? view(g, null) : { t: 'error', k: 'badCode' }));
  }
  if (u === '/qr.js' && QRJS) { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' }); return res.end(QRJS); }
  if (u === '/' || u === '/index.html' || u === '/tv' || u === '/tv/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'" });
    return res.end(INDEX);
  }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('404');
});
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', ws => {
  let n = 0, t0 = Date.now(); ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    const now = Date.now(); if (now - t0 > 10000) { t0 = now; n = 0; }
    if (++n > 120) return ws.close(1008, "rate");      // max 120 viestiä / 10 s
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m && typeof m === 'object') { try { handle(ws, m); } catch (e) { console.error(e); } }
  });
  ws.on('close', () => { const c = ws.ctx; if (!c) return; detach(ws); if (c.watch) return; ensureHost(c.g); if (games.has(c.g.code)) broadcast(c.g); });
});
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
  const now = Date.now();
  for (const [c, g] of games) if (now - g.last > IDLE_MS && g.players.every(p => !p.ws.size)) games.delete(c);
}, 30000);
server.listen(PORT, HOST, () => console.log(`Aukko kuuntelee http://${HOST}:${PORT}`));
