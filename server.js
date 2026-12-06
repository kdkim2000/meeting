// 회의 도우미 서버: 정적 파일 + 저장용 API + SQLite(Node 내장). 외부 패키지 없음.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8000;
const HOST = '127.0.0.1'; // 내 컴퓨터에서만 접속
const MAX_BODY = 256 * 1024;

/* ---------- DB ---------- */
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
const db = new DatabaseSync(path.join(ROOT, 'data', 'meeting.db'));
db.exec(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meetings (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL DEFAULT '',
  date          TEXT NOT NULL DEFAULT '',
  place         TEXT NOT NULL DEFAULT '',
  purpose       TEXT NOT NULL DEFAULT '',
  goal          TEXT NOT NULL DEFAULT '',
  method        TEXT NOT NULL DEFAULT '합의',
  decider       TEXT NOT NULL DEFAULT '',
  phases        TEXT NOT NULL DEFAULT '[]',
  next_check    TEXT NOT NULL DEFAULT '',
  next_meeting  TEXT NOT NULL DEFAULT '',
  roti          INTEGER NOT NULL DEFAULT 0,
  roti_note     TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id  TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('decision', 'deferred')),
  text        TEXT NOT NULL,
  pos         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS actions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id  TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  what        TEXT NOT NULL,
  who         TEXT NOT NULL DEFAULT '',
  due         TEXT NOT NULL DEFAULT '',
  accepted    INTEGER NOT NULL DEFAULT 0,
  pos         INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_items_meeting   ON items(meeting_id);
CREATE INDEX IF NOT EXISTS idx_actions_meeting ON actions(meeting_id);
`);

const str = (v, max = 2000) => (typeof v === 'string' ? v : '').slice(0, max);
const strList = (v) => (Array.isArray(v) ? v : []).map((x) => str(x).trim()).filter(Boolean).slice(0, 50);

function cleanPhases(v) {
  if (!Array.isArray(v) || v.length !== 4) return null;
  return v.map((p) => ({ name: str(p && p.name, 30), min: Math.min(480, Math.max(1, Math.round(Number(p && p.min) || 5))) }));
}

const q = {
  upsert: db.prepare(`
    INSERT INTO meetings (id, title, date, place, purpose, goal, method, decider, phases, next_check, next_meeting, roti, roti_note, created_at, updated_at)
    VALUES (:id, :title, :date, :place, :purpose, :goal, :method, :decider, :phases, :next_check, :next_meeting, :roti, :roti_note, :now, :now)
    ON CONFLICT(id) DO UPDATE SET
      title=:title, date=:date, place=:place, purpose=:purpose, goal=:goal, method=:method, decider=:decider,
      phases=:phases, next_check=:next_check, next_meeting=:next_meeting, roti=:roti, roti_note=:roti_note, updated_at=:now`),
  delItems: db.prepare('DELETE FROM items WHERE meeting_id = ?'),
  delActions: db.prepare('DELETE FROM actions WHERE meeting_id = ?'),
  addItem: db.prepare('INSERT INTO items (meeting_id, kind, text, pos) VALUES (?, ?, ?, ?)'),
  addAction: db.prepare('INSERT INTO actions (meeting_id, what, who, due, accepted, pos) VALUES (?, ?, ?, ?, ?, ?)'),
  list: db.prepare(`
    SELECT m.id, m.title, m.date, m.goal, m.roti, m.updated_at,
           (SELECT COUNT(*) FROM actions a WHERE a.meeting_id = m.id) AS action_count
    FROM meetings m ORDER BY m.updated_at DESC LIMIT 100`),
  get: db.prepare('SELECT * FROM meetings WHERE id = ?'),
  items: db.prepare('SELECT kind, text FROM items WHERE meeting_id = ? ORDER BY pos'),
  actions: db.prepare('SELECT what, who, due, accepted FROM actions WHERE meeting_id = ? ORDER BY pos'),
  del: db.prepare('DELETE FROM meetings WHERE id = ?')
};

function saveMeeting(id, b) {
  const phases = cleanPhases(b.phases);
  if (!phases) throw new HttpError(400, 'phases가 올바르지 않습니다');
  const method = b.method === '의사결정자 결정' ? '의사결정자 결정' : '합의';
  const roti = Math.min(5, Math.max(0, Math.round(Number(b.roti) || 0)));

  db.exec('BEGIN');
  try {
    q.upsert.run({
      id, title: str(b.title, 200), date: str(b.date, 10), place: str(b.place, 200),
      purpose: str(b.purpose), goal: str(b.goal), method, decider: str(b.decider, 100),
      phases: JSON.stringify(phases), next_check: str(b.nextCheck, 16), next_meeting: str(b.nextMeeting, 200),
      roti, roti_note: str(b.rotiNote, 500), now: new Date().toISOString()
    });
    q.delItems.run(id);
    q.delActions.run(id);
    strList(b.decisions).forEach((t, i) => q.addItem.run(id, 'decision', t, i));
    strList(b.deferred).forEach((t, i) => q.addItem.run(id, 'deferred', t, i));
    (Array.isArray(b.actions) ? b.actions : []).slice(0, 50)
      .filter((a) => a && str(a.what).trim())
      .forEach((a, i) => q.addAction.run(id, str(a.what, 500).trim(), str(a.who, 100).trim(), str(a.when, 16), a.ok ? 1 : 0, i));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function loadMeeting(id) {
  const m = q.get.get(id);
  if (!m) return null;
  const items = q.items.all(id);
  return {
    id: m.id, title: m.title, date: m.date, place: m.place, purpose: m.purpose, goal: m.goal,
    method: m.method, decider: m.decider, phases: JSON.parse(m.phases),
    decisions: items.filter((i) => i.kind === 'decision').map((i) => i.text),
    deferred: items.filter((i) => i.kind === 'deferred').map((i) => i.text),
    actions: q.actions.all(id).map((a) => ({ what: a.what, who: a.who, when: a.due, ok: !!a.accepted })),
    nextCheck: m.next_check, nextMeeting: m.next_meeting, roti: m.roti, rotiNote: m.roti_note
  };
}

/* ---------- HTTP ---------- */
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/data.js': ['data.js', 'text/javascript; charset=utf-8']
};

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
};
const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj));

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, '내용이 너무 큽니다')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new HttpError(400, 'JSON 형식이 아닙니다')); }
    });
    req.on('error', reject);
  });
}

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

async function handleApi(req, res, url) {
  // 다른 사이트에서 오는 요청 차단
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) throw new HttpError(403, '허용되지 않은 요청입니다');
  if (req.method !== 'GET' && !String(req.headers['content-type'] || '').startsWith('application/json') && req.method !== 'DELETE') {
    throw new HttpError(415, 'application/json만 받습니다');
  }

  const m = url.pathname.match(/^\/api\/meetings(?:\/([^/]+))?$/);
  if (!m) throw new HttpError(404, '없는 주소입니다');
  const id = m[1];
  if (id && !ID_RE.test(id)) throw new HttpError(400, 'id가 올바르지 않습니다');

  if (!id && req.method === 'GET') return sendJson(res, 200, q.list.all());
  if (id && req.method === 'GET') {
    const doc = loadMeeting(id);
    if (!doc) throw new HttpError(404, '회의를 찾을 수 없습니다');
    return sendJson(res, 200, doc);
  }
  if (id && req.method === 'PUT') { saveMeeting(id, await readBody(req)); return sendJson(res, 200, { ok: true }); }
  if (id && req.method === 'DELETE') { q.del.run(id); return sendJson(res, 200, { ok: true }); }
  throw new HttpError(405, '지원하지 않는 요청입니다');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);

    const file = STATIC[url.pathname];
    if (!file || req.method !== 'GET') throw new HttpError(404, '없는 주소입니다');
    send(res, 200, fs.readFileSync(path.join(ROOT, file[0])), file[1]);
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    sendJson(res, 500, { error: '서버 오류' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`회의 도우미: http://localhost:${PORT}`);
  console.log(`DB 파일: ${path.join(ROOT, 'data', 'meeting.db')}`);
});
