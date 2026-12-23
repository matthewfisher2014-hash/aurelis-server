#!/usr/bin/env node
// Aurelis: Wild Bonds - co-op server (Node.js 18 or newer)
//
// ON WINDOWS, DON'T DOUBLE-CLICK THIS FILE: Windows opens .js files with its own script engine (Windows Script Host),
// which fails with "Invalid character ... Microsoft JScript compilation error". Double-click
// "Aurelis Co-op Server.exe" in the game folder instead.
// ------------------------------------------------------------
// The shared online server (Render) and any Linux box run this file:  npm install, then npm start.
// It keeps no accounts, no saves and no files: sessions live in memory and are gone when the last player leaves.
//
// - A session (room) has a code, a name, a host, and is open, locked with a passcode, or hidden (`priv`: only someone who asks for
//   that very code is told about it).
// - {type:'info', code?} -> what a session list shows. {type:'check', code, pass} -> is this passcode right?
// - {type:'join', room, name, gv, key, title, pass, priv, make, must} -> 'welcome', or 'badpass' | 'full' | 'gone' | 'taken' |
//   'banned' | 'slow'. make = start a new session (refused when the code is someone else's); must = only join one that is open.
//   A player who reconnects sends neither, and brings the session back with its own settings if the server was restarted.
// - 'pres' and 'msg' are passed on to the others. {type:'kick', id} from the host removes a player for good.
//
// Settings (environment): PORT, NAME, MAX_ROOM (players a session), MAX_ROOMS, REGION, LIST_ROOMS=0 (lists nothing).
// ------------------------------------------------------------
const http = require('http'), crypto = require('crypto');
const MAX_MSG = 512 * 1024;                            // bytes a message
const RATE = 60, BYTES = 256 * 1024;                   // messages and bytes a second for each player (short bursts may be four times that)
const REGIONS = ['na-east', 'na-west', 'sa', 'eu', 'af', 'me', 'asia', 'oc'];
function guessRegion() { let tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {} const off = -new Date().getTimezoneOffset() / 60;
  if (/^Europe\//.test(tz)) return 'eu'; if (/^Africa\//.test(tz)) return 'af'; if (/^(Australia|Pacific\/(Auckland|Fiji|Guam|Port_Moresby|Noumea|Chatham))/.test(tz)) return 'oc';
  if (/^Asia\/(Dubai|Riyadh|Tehran|Jerusalem|Tel_Aviv|Baghdad|Qatar|Kuwait|Beirut|Amman|Damascus|Muscat|Bahrain|Aden|Baku|Tbilisi|Yerevan|Nicosia)/.test(tz)) return 'me'; if (/^Asia\//.test(tz)) return 'asia';
  if (/^America\/(Sao_Paulo|Argentina|Buenos_Aires|Santiago|Bogota|Lima|Caracas|Montevideo|La_Paz|Asuncion|Guayaquil|Recife|Fortaleza|Manaus|Belem|Bahia|Cuiaba|Porto_Velho|Cayenne|Paramaribo|Guyana)/.test(tz)) return 'sa';
  if (/^America\//.test(tz) || /^US\//.test(tz) || /^Canada\//.test(tz)) return off >= -6 ? 'na-east' : 'na-west'; return off <= -2.5 ? (off >= -6 ? 'na-east' : 'na-west') : off < 2.5 ? 'eu' : off < 5 ? 'me' : off < 9.5 ? 'asia' : 'oc'; }

const cleanCode = (c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
// names are shown to strangers: plain text, short, and not these words
const BAD = /(f+u+c+k|sh[i1]t|b[i1]tch|c[u]nt|n[i1]gg|f[a4]gg|wh[o0]re|sl[u]t|r[a4]p[i1]st|n[a4]z[i1]|p[o0]rn|p[u]ssy)/i;
const cleanText = (t, n, d) => { t = String(t || '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069<>&"]/g, '').replace(/\s+/g, ' ').trim().slice(0, n); return !t || BAD.test(t.replace(/[\s._-]/g, '')) ? d : t; };
const hash = (salt, t) => crypto.createHash('sha256').update(salt + '|' + t).digest();

// The rules, apart from any socket: open({send(obj), close(), ip}) -> {msg(text), closed()}. test/relay.js runs on the same code.
function makeHub(o) {
  o = Object.assign({name: 'Aurelis server', maxRoom: 16, maxRooms: 400, region: guessRegion(), list: true, log: () => {}}, o || {});
  const rooms = new Map(), tries = new Map(), uid = Math.random().toString(36).slice(2, 14); let nextId = 1;
  // too many wrong passcodes or guessed codes from one address: wait a while
  const slow = (ip, what, max) => { const k = what + '|' + ip, n = Date.now(), T = tries.get(k); return !!T && n - T.t < 600000 && T.n >= max; };
  const miss = (ip, what) => { const k = what + '|' + ip, n = Date.now(), T = tries.get(k); if (!T || n - T.t > 600000) tries.set(k, {n: 1, t: n}); else T.n++; };
  const sweep = () => { const n = Date.now(); for (const [k, T] of tries) if (n - T.t > 600000) tries.delete(k); };
  const right = (r, pass) => !r.pass || crypto.timingSafeEqual(r.pass, hash(r.salt, String(pass || '')));
  const bc = (r, obj, ex) => { for (const [id, p] of r) if (id !== ex) p.conn.send(obj); };
  const row = (code, r) => { const L = [...r.values()], h = r.get(r.host) || L[0] || {}; return {code, n: r.size, title: r.title, host: h.name || '', lock: r.pass ? 1 : 0, priv: r.priv ? 1 : 0, names: L.slice(0, 16).map(p => p.name), gv: h.gv || ''}; };
  function info(ask) { ask = cleanCode(ask); let n = 0; const list = []; for (const [code, r] of rooms) { n += r.size; if ((o.list && !r.priv && list.length < 200) || (ask && ask === code)) list.push(row(code, r)); }
    return {type: 'info', name: o.name, players: n, max: o.maxRoom, rooms: list, listed: o.list, id: o.id || uid, v: 4, region: o.region, lan: o.lan}; }
  function open(conn) {
    const id = 'p' + (nextId++).toString(36) + Math.random().toString(36).slice(2, 6), ip = conn.ip || ''; let room = null, code = null, tok = RATE * 2, byt = BYTES * 4, last = Date.now();
    const bye = (type) => { conn.send({type}); conn.close(); };
    function join(m) { const c = cleanCode(m.room), key = String(m.key || '').slice(0, 40); if (!c) return conn.close(); let r = rooms.get(c);
      if (!r && m.must) return bye('gone'); if (r && m.make && !(key && key === r.key)) return bye('taken');
      if (r) { if (r.bans.has('k' + key) || r.bans.has('i' + ip)) return bye('banned');
        if (r.pass && !(key && key === r.key)) { if (slow(ip, 'pass', 10)) return bye('slow'); if (!right(r, m.pass)) { miss(ip, 'pass'); return bye('badpass'); } }
        if (r.size >= o.maxRoom) return bye('full'); }
      const name = cleanText(m.name, 16, 'Trainer');
      if (!r) { if (rooms.size >= o.maxRooms) return bye('full'); r = new Map(); r.salt = crypto.randomBytes(8).toString('hex'); r.priv = !!m.priv; r.title = cleanText(m.title, 32, name + '\'s session'); r.pass = m.pass ? hash(r.salt, String(m.pass).slice(0, 40)) : null; r.key = key; r.bans = new Set(); r.host = id; rooms.set(c, r); }
      room = r; code = c; const peers = {}; for (const [pid, p] of r) peers[pid] = p.pres || {n: p.name}; r.set(id, {id, conn, leave, key, ip, name, gv: String(m.gv || '').slice(0, 16), pres: null});
      bc(r, {type: 'pres', id, data: {n: name}}, id);      // everyone sees who is here, even someone who never says a word
      if (key && key === r.key && r.host !== id) { r.host = id; bc(r, {type: 'host', id}, id); }
      conn.send({type: 'welcome', id, peers, host: r.host, title: r.title, lock: r.pass ? 1 : 0, priv: r.priv ? 1 : 0}); o.log(`[${c}] + ${name} (${r.size} online)`); }
    function leave() { if (!room) return; const r = room, me = r.get(id); room = null; if (!me) return; r.delete(id); if (!r.size) rooms.delete(code); else { bc(r, {type: 'leave', id}); if (r.host === id) { r.host = r.keys().next().value; bc(r, {type: 'host', id: r.host}); } } o.log(`[${code}] - ${me.name} (${r.size} online)`); }
    return {id,
      msg(text) { const now = Date.now(), dt = (now - last) / 1000; last = now; tok = Math.min(RATE * 4, tok + dt * RATE); byt = Math.min(BYTES * 4, byt + dt * BYTES); if (tok < 1 || byt < text.length) return; tok--; byt -= text.length;
        let m; try { m = JSON.parse(text); } catch (e) { return; } if (!m || typeof m !== 'object') return;
        if (!room) {
          if (m.type === 'info') { const c = cleanCode(m.code); if (c && slow(ip, 'ask', 120)) return conn.send(info()); if (c && !rooms.has(c)) miss(ip, 'ask'); return conn.send(info(c)); }
          if (m.type === 'check') { const r = rooms.get(cleanCode(m.code)); if (slow(ip, 'pass', 10)) return conn.send({type: 'check', ok: 0, why: 'slow'}); if (!r) return conn.send({type: 'check', ok: 0, why: 'gone'}); const k = right(r, m.pass); if (!k) miss(ip, 'pass'); return conn.send({type: 'check', ok: k ? 1 : 0, why: k ? '' : 'badpass'}); }
          if (m.type === 'join') join(m); return; }
        const me = room.get(id); if (!me) return;
        if (m.type === 'pres') { me.pres = m.data; bc(room, {type: 'pres', id, data: m.data}, id); }
        else if (m.type === 'msg') bc(room, {type: 'msg', from: id, data: m.data}, id);
        else if (m.type === 'kick' && room.host === id && m.id !== id && room.get(m.id)) { const q = room.get(m.id); if (q.key && q.key !== room.key) room.bans.add('k' + q.key); if (q.ip && ![...room.values()].some(p => p !== q && p.ip === q.ip)) room.bans.add('i' + q.ip); q.conn.send({type: 'kicked'}); q.leave(); q.conn.close(); } },      // out at once, however slowly their connection closes
      closed: leave}; }
  return {rooms, info, open, sweep}; }
module.exports = {makeHub, REGIONS};

if (require.main === module) {
  let WebSocketServer; try { WebSocketServer = require('ws').WebSocketServer; } catch (e) { console.error('Missing dependency. Run:  npm install'); process.exit(1); }
  const E = process.env, PORT = +E.PORT || 8787, want = String(E.REGION || '').toLowerCase(), region = REGIONS.indexOf(want) >= 0 ? want : guessRegion();
  const hub = makeHub({name: E.NAME || 'Aurelis server', maxRoom: +E.MAX_ROOM || 16, maxRooms: +E.MAX_ROOMS || 400, list: E.LIST_ROOMS !== '0', region, log: (t) => console.log(t)});
  const server = http.createServer((req, res) => {
    if (req.url.split('?')[0] === '/info') { res.writeHead(200, {'content-type': 'application/json', 'access-control-allow-origin': '*'}); return res.end(JSON.stringify(hub.info())); }
    if (req.url !== '/' && req.url !== '/healthz') { res.writeHead(404, {'content-type': 'text/plain', 'access-control-allow-origin': '*'}); return res.end('Not here\n'); }
    res.writeHead(200, {'content-type': 'text/plain'}); res.end('Aurelis: Wild Bonds co-op server is running. Sessions: ' + hub.rooms.size + '\n'); });
  const wss = new WebSocketServer({server, maxPayload: MAX_MSG}), per = new Map();
  wss.on('connection', (ws, req) => {
    const ip = (E.RENDER && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '', n = (per.get(ip) || 0) + 1;      // behind Render's front door the socket's own address is the same for everyone
    if (n > 40 || wss.clients.size > 2000) return ws.close(1013, 'busy'); per.set(ip, n); ws.live = true;
    const P = hub.open({ip, send: (x) => { if (ws.readyState === 1) ws.send(JSON.stringify(x)); }, close: () => ws.close()});
    ws.on('pong', () => { ws.live = true; }); ws.on('message', (b) => { ws.live = true; P.msg(b.toString()); }); ws.on('error', () => {});
    ws.on('close', () => { const k = per.get(ip) - 1; if (k > 0) per.set(ip, k); else per.delete(ip); P.closed(); }); });
  // keeps connections open through proxies, and lets go of players whose connection died without a word
  setInterval(() => { hub.sweep(); for (const ws of wss.clients) { if (!ws.live) { ws.terminate(); continue; } ws.live = false; try { ws.ping(); } catch (e) {} } }, 25000);
  process.on('SIGTERM', () => { for (const ws of wss.clients) ws.close(1012, 'restarting'); setTimeout(() => process.exit(0), 1500); });
  server.listen(PORT, () => console.log(`Aurelis co-op server listening on port ${PORT} (region ${region})`));
}
