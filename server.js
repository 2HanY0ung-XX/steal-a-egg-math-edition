const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const R = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = a => a[R(0, a.length - 1)];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const rooms = new Map();
const BASES = [[120,150],[330,150],[120,450],[330,450],[120,750],[330,750]];
const COLORS = ['#ef5350','#42a5f5','#ffca28','#ab47bc','#ff7043','#26c6da'];
const INCOME = [0, 1, 3, 8];
const GAME_SEC = 420;
const HATCH = [0, 10, 20, 35];
// 지역별 둥지 x좌표, 수호동물 속도
const ZONES = [{ x: 850, speed: 185 }, { x: 1550, speed: 250 }, { x: 2350, speed: 320 }];

// ---------- 평균과 가능성 문제 ----------
function nums(ans, unit) {
  const start = ans - R(0, Math.min(3, ans));
  const choices = [0,1,2,3].map(i => (start + i) + unit);
  return { choices, correct: ans - start };
}
function data(n) {
  const mean = R(14, 30), list = [];
  let sum = 0;
  for (let i = 0; i < n - 1; i++) { const d = R(-3, 3); list.push(mean + d); sum += d; }
  list.push(mean - sum);
  return { list, mean };
}
const WORDS = ['불가능하다','~아닐 것 같다','반반이다','~일 것 같다','확실하다'];
function question(level) {
  const k = R(0, 1);
  if (level === 1) {
    if (k) {
      const c = pick([['주사위에서 7의 눈이 나올',0],['주사위에서 1의 눈이 나올',1],['동전에서 그림 면이 나올',2],['주사위에서 2 이상의 눈이 나올',3],['주사위에서 6 이하의 눈이 나올',4]]);
      return { q: c[0] + ' 가능성을 말로 표현하면?', choices: WORDS, correct: c[1], why: '정답: ' + WORDS[c[1]] };
    }
    const d = data(3);
    return { q: `제기차기 ${d.list.join('개, ')}개의 평균은?`, ...nums(d.mean, '개'), why: `${d.mean * 3} ÷ 3 = ${d.mean}` };
  }
  if (level === 2) {
    if (k) {
      const c = pick([['주사위에서 짝수가 나올',1],['주사위에서 8이 나올',0],['빨간 구슬만 든 주머니에서 빨간 구슬을 꺼낼',2],['동전에서 숫자 면이 나올',1]]);
      return { q: c[0] + ' 가능성을 수로 표현하면?', choices: ['0','1/2','1'], correct: c[1], why: '불가능 0, 반반 1/2, 확실 1' };
    }
    const d = data(5);
    return { q: `줄넘기 기록 ${d.list.join(', ')}(번)의 평균은?`, ...nums(d.mean, '번'), why: `${d.mean * 5} ÷ 5 = ${d.mean}` };
  }
  if (k) {
    const m = R(70, 90);
    return { q: `4번의 평균이 ${m}점이에요. 5번의 평균이 ${m+2}점이 되려면 다섯 번째는 몇 점?`, ...nums(m + 10, '점'), why: `${m+2}×5 - ${m}×4 = ${m+10}` };
  }
  const d = data(4);
  return { q: `네 수의 평균은 ${d.mean}이에요. ${d.list.slice(0,3).join(', ')}, □에서 □는?`, ...nums(d.list[3], ''), why: `${d.mean}×4에서 세 수를 빼면 ${d.list[3]}` };
}

// ---------- 게임 ----------
let eggId = 0;
function nestEgg(spot) {
  const z = Math.floor(spot / 4), a = (spot % 4) / 4 * Math.PI * 2;
  return { id: ++eggId, lv: z + 1, x: ZONES[z].x + Math.cos(a) * 75, y: 450 + Math.sin(a) * 75, spot, owner: null, carrier: null, pet: false, ready: 0 };
}
const say = (p, text) => io.to(p.id).emit('msg', text);
const eggPos = (slot, i) => ({ x: BASES[slot][0] - 54 + (i % 4) * 36, y: BASES[slot][1] - 14 + Math.floor(i / 4) * 40 });

function start(room) {
  room.playing = true;
  room.left = GAME_SEC;
  room.eggs = [...Array(12).keys()].map(nestEgg);
  room.respawn = [];
  room.guards = ZONES.map(z => ({ x: z.x, y: 450, hx: z.x, speed: z.speed, target: null }));
  for (const p of room.players.values()) {
    Object.assign(p, { x: BASES[p.slot][0], y: BASES[p.slot][1], coins: 0, shield: 0, ready: 0, speed: 200, swing: 0, carry: null, pending: null, streak: 0, dir: { x: 0, y: 0 } });
  }
  io.to(room.code).emit('start');
}
function drop(room, p) {
  const e = room.eggs.find(e => e.id === p.carry);
  if (e) { e.carrier = null; e.x = e.home.x; e.y = e.home.y; }
  p.carry = null;
}
function canTake(room, p, e) {
  if (p.carry || e.carrier || e.owner === p.id || dist(p, e) > 70) return false;
  if (room.eggs.filter(x => x.owner === p.id).length >= 8) { say(p, '내 둥지가 가득 찼어요'); return false; }
  const o = room.players.get(e.owner);
  if (o && o.shield > Date.now()) { say(p, '🛡️ 보호막이 켜져 있어요'); return false; }
  return true;
}
function ask(p, level, run) {
  const Q = question(level);
  p.pending = { ...Q, run, until: Date.now() + 40000 };
  io.to(p.id).emit('ask', { q: Q.q, choices: Q.choices });
}
function action(room, p) {
  if (p.pending && p.pending.until > Date.now()) return;
  const [bx, by] = BASES[p.slot];
  if (dist(p, { x: bx - 70, y: by + 60 }) < 40) {
    if (Date.now() < p.ready) return say(p, '보호막 충전 중이에요');
    return ask(p, 2, () => { p.shield = Date.now() + 30000; p.ready = Date.now() + 75000; });
  }
  const egg = room.eggs.find(e => e.owner === p.id && !e.pet && !e.carrier && dist(p, e) < 45);
  if (egg) {
    if (Date.now() < egg.ready) return say(p, '아직 부화 중이에요');
    egg.pet = true;
    return say(p, '🐣 부화 성공! 펫이 코인을 벌어요');
  }
  const victim = [...room.players.values()].find(o => o !== p && o.carry && dist(p, o) < 70);
  if (victim && Date.now() > p.swing) {
    p.swing = Date.now() + 4000;
    drop(room, victim);
    say(victim, `🏏 ${p.name}님의 뿅망치에 맞았어요!`);
    return say(p, '🏏 뿅! 알을 떨어뜨렸어요');
  }
  const e = room.eggs.filter(e => e.owner !== p.id && !e.carrier).sort((a, b) => dist(p, a) - dist(p, b))[0];
  if (!e || !canTake(room, p, e)) return;
  ask(p, e.lv, () => {
    if (!room.eggs.includes(e) || !canTake(room, p, e)) return say(p, '알을 놓쳤어요');
    e.home = { x: e.x, y: e.y };
    e.carrier = p.id; p.carry = e.id;
    const o = room.players.get(e.owner);
    if (o) say(o, `🚨 ${p.name}님이 알을 훔쳐 가요!`);
  });
}

function tick(room, dt) {
  const list = [...room.players.values()];
  room.guards.forEach((g, z) => {
    const t = list.find(p => { const e = room.eggs.find(e => e.id === p.carry); return e && e.spot !== null && Math.floor(e.spot / 4) === z; });
    const goal = t || { x: g.hx, y: 450 };
    const d = dist(g, goal), step = Math.min(d, g.speed * dt);
    if (d) { g.x += (goal.x - g.x) / d * step; g.y += (goal.y - g.y) / d * step; }
    g.target = t ? t.id : null;
    if (t && dist(g, t) < 34) { drop(room, t); say(t, '💥 수호동물에게 잡혔어요! 러닝머신으로 속도를 올려요'); }
  });
  for (const p of list) {
    if (!p.pending) {
      const s = p.speed - (p.carry ? 35 : 0);
      p.x = Math.max(20, Math.min(2780, p.x + p.dir.x * s * dt));
      p.y = Math.max(20, Math.min(880, p.y + p.dir.y * s * dt));
    } else if (p.pending.until < Date.now()) { p.pending = null; io.to(p.id).emit('close'); }
    if (dist(p, { x: BASES[p.slot][0] + 70, y: BASES[p.slot][1] + 60 }) < 35) p.speed = Math.min(380, p.speed + 4 * dt);
    if (!p.carry) continue;
    const e = room.eggs.find(e => e.id === p.carry);
    e.x = p.x; e.y = p.y - 30;
    const o = room.players.get(e.owner);
    const [bx, by] = BASES[p.slot];
    if (o && dist(o, p) < 36) { drop(room, p); say(p, '😵 주인에게 잡혔어요'); say(o, '💪 알을 되찾았어요!'); }
    else if (Math.abs(p.x - bx) < 90 && Math.abs(p.y - by) < 70) {
      if (e.spot !== null) { room.respawn.push({ spot: e.spot, at: Date.now() + 12000 }); e.ready = Date.now() + HATCH[e.lv] * 1000; }
      const used = room.eggs.filter(x => x.owner === p.id).map(x => x.slot);
      const i = [...Array(8).keys()].find(i => !used.includes(i));
      Object.assign(e, eggPos(p.slot, i), { owner: p.id, slot: i, spot: null, carrier: null });
      p.carry = null;
      say(p, e.pet ? '🎉 펫을 데려왔어요!' : '🎉 둥지 도착! 시간이 되면 행동 버튼으로 부화');
    }
  }
  room.respawn = room.respawn.filter(r => r.at > Date.now() || !room.eggs.push(nestEgg(r.spot)));
}

const score = (room, p) => p.coins + room.eggs.filter(e => e.owner === p.id && e.pet && !e.carrier).reduce((s, e) => s + INCOME[e.lv] * 20, 0);
const view = (room, p) => ({ id: p.id, name: p.name, slot: p.slot, x: p.x, y: p.y, coins: p.coins, score: score(room, p), shield: p.shield > Date.now(), speed: Math.floor(p.speed), carrying: !!p.carry });
function lobby(room) {
  io.to(room.code).emit('lobby', { code: room.code, host: room.host, playing: room.playing, players: [...room.players.values()].map(p => ({ id: p.id, name: p.name })) });
}

let n = 0;
setInterval(() => {
  n++;
  for (const room of rooms.values()) {
    if (!room.playing) continue;
    tick(room, .05);
    if (n % 20 === 0) {
      room.left--;
      for (const p of room.players.values())
        p.coins += room.eggs.filter(e => e.owner === p.id && e.pet && !e.carrier).reduce((s, e) => s + INCOME[e.lv], 0);
    }
    const players = [...room.players.values()].map(p => view(room, p));
    io.to(room.code).emit('state', { left: room.left, players, eggs: room.eggs.map(e => ({ id: e.id, lv: e.lv, x: e.x, y: e.y, pet: e.pet, held: !!e.carrier, t: e.owner && !e.pet ? Math.max(0, Math.ceil((e.ready - Date.now()) / 1000)) : -1 })), guards: room.guards.map(({ x, y }) => ({ x, y })) });
    if (room.left <= 0) {
      room.playing = false;
      io.to(room.code).emit('over', players.sort((a, b) => b.score - a.score));
      lobby(room);
    }
  }
}, 50);

io.on('connection', socket => {
  let room = null;
  const me = () => room && room.players.get(socket.id);
  socket.on('join', d => {
    if (room || !d) return;
    const name = String(d.name || '').trim().slice(0, 8) || '친구';
    let code = String(d.code || '').trim().toUpperCase();
    if (d.create) {
      const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      do code = [0,1,2,3].map(() => pick(abc)).join(''); while (rooms.has(code));
      rooms.set(code, { code, host: socket.id, players: new Map(), playing: false });
    }
    const r = rooms.get(code);
    if (!r) return socket.emit('msg', '없는 방 코드예요');
    if (r.playing) return socket.emit('msg', '게임이 진행 중이에요');
    if (r.players.size >= 6) return socket.emit('msg', '방이 가득 찼어요');
    const used = [...r.players.values()].map(p => p.slot);
    const slot = [0,1,2,3,4,5].find(i => !used.includes(i));
    r.players.set(socket.id, { id: socket.id, name, slot });
    room = r; socket.join(code); lobby(r);
  });
  socket.on('start', () => { if (room && room.host === socket.id && !room.playing) { start(room); lobby(room); } });
  socket.on('move', d => {
    const p = me();
    if (!p || !d) return;
    const x = Number(d.x) || 0, y = Number(d.y) || 0, l = Math.max(1, Math.hypot(x, y));
    p.dir = { x: x / l, y: y / l };
  });
  socket.on('action', () => { if (me() && room.playing) action(room, me()); });
  socket.on('answer', i => {
    const p = me();
    if (!p || !p.pending || !room.playing) return;
    const Q = p.pending; p.pending = null;
    if (i !== Q.correct) { p.streak = 0; return say(p, '❌ 아쉬워요! ' + Q.why); }
    if (++p.streak % 3 === 0) { p.coins += 50; say(p, '🔥 3연속 정답! +50코인'); }
    else say(p, '⭕ 정답! ' + Q.why);
    Q.run();
  });
  socket.on('disconnect', () => {
    const p = me();
    if (!p) return;
    if (room.playing) {
      drop(room, p);
      for (const e of room.eggs.filter(e => e.owner === p.id)) {
        const c = room.players.get(e.carrier);
        if (c) c.carry = null;
        room.eggs.splice(room.eggs.indexOf(e), 1);
      }
    }
    room.players.delete(socket.id);
    if (!room.players.size) return rooms.delete(room.code);
    if (room.host === socket.id) room.host = room.players.keys().next().value;
    lobby(room);
  });
});

server.listen(process.env.PORT || 3000, () => console.log('게임 서버 실행 중'));
