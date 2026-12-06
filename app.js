(() => {
'use strict';

const D = window.MEETING_DATA;
const KEY = 'meeting-helper-v1';
const MIN = 60000;

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 상태 ---------- */
const blankAction = () => ({ what: '', who: '', when: '', ok: false });

function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

const fresh = () => ({
  id: uid(),
  view: 'plan',
  title: '', date: new Date().toLocaleDateString('sv'), place: '',
  purpose: '', goal: '',
  method: '합의', decider: '',
  phases: [
    { name: 'Opening', min: 5 },
    { name: '발산', min: 25 },
    { name: '수렴', min: 20 },
    { name: 'Closing', min: 10 }
  ],
  run: { idx: 0, status: 'idle', remain: 5 * MIN, tickAt: 0 },
  routine: [false, false, false, false, false, false],
  decisions: [''], deferred: [], actions: [blankAction()],
  nextCheck: '', nextMeeting: '',
  roti: 0, rotiNote: ''
});

let S = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = Object.assign(fresh(), JSON.parse(raw));
      if (s.run.status === 'running' && Date.now() - s.run.tickAt > 2 * MIN) {
        s.run.status = 'paused'; // 오래 닫혀 있던 타이머는 멈춘 채로 연다
      }
      return s;
    }
  } catch (e) { /* 저장값이 깨졌으면 새로 시작 */ }
  return fresh();
}

let lastSave = 0;
let trailingSave = null;
function save(force = true) {
  const now = Date.now();
  if (!force && now - lastSave < 1000) {
    // 너무 자주 호출되면 건너뛰되, 마지막 변경은 놓치지 않도록 1초 안에 한 번 더 저장
    if (!trailingSave) trailingSave = setTimeout(() => { trailingSave = null; save(true); }, 1000 - (now - lastSave));
    return;
  }
  lastSave = now;
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* 저장 공간 없음 */ }
  scheduleDb();
}

/* ---------- 저장소: 서버(SQLite)가 있으면 서버, 없으면 이 브라우저 ---------- */
const AKEY = 'meeting-helper-archive-v1'; // 서버 없이 쓸 때 "지난 회의"를 담는 곳
let mode = 'local';     // 'server' | 'local'
let dbSent = '';        // 마지막으로 보낸(또는 보내는 중인) 내용
let dbTimer = null;

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const readArchive = () => { try { return JSON.parse(localStorage.getItem(AKEY)) || {}; } catch (e) { return {}; } };

const store = {
  async list() {
    if (mode === 'server') {
      const r = await fetch('api/meetings', { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      return r.json();
    }
    return Object.values(readArchive())
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((m) => ({
        id: m.id, title: m.title, date: m.date, goal: m.goal, roti: m.roti, updated_at: m.updated_at,
        action_count: m.actions.length
      }));
  },
  async get(id) {
    if (mode === 'server') {
      const r = await fetch('api/meetings/' + encodeURIComponent(id), { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      return r.json();
    }
    const m = readArchive()[id];
    if (!m) throw new Error('404');
    return m;
  },
  async put(id, body) {
    if (mode === 'server') {
      const r = await fetch('api/meetings/' + encodeURIComponent(id), { method: 'PUT', headers: JSON_HEADERS, body });
      if (!r.ok) throw new Error(r.status);
      return;
    }
    const doc = JSON.parse(body);
    const all = readArchive();
    all[id] = Object.assign({}, doc, {
      id,
      decisions: doc.decisions.map((t) => t.trim()).filter(Boolean),
      deferred: doc.deferred.map((t) => t.trim()).filter(Boolean),
      actions: doc.actions.filter((a) => a.what.trim()),
      updated_at: new Date().toISOString()
    });
    Object.keys(all) // 최근 100건만 보관
      .sort((x, y) => all[y].updated_at.localeCompare(all[x].updated_at))
      .slice(100).forEach((k) => { delete all[k]; });
    localStorage.setItem(AKEY, JSON.stringify(all));
  },
  async del(id) {
    if (mode === 'server') {
      const r = await fetch('api/meetings/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!r.ok) throw new Error(r.status);
      return;
    }
    const all = readArchive();
    delete all[id];
    localStorage.setItem(AKEY, JSON.stringify(all));
  }
};

const savedText = () => (mode === 'server' ? 'DB에 저장됨' : '이 브라우저에 저장됨');

function dbPayload() {
  return JSON.stringify({
    title: S.title, date: S.date, place: S.place, purpose: S.purpose, goal: S.goal,
    method: S.method, decider: S.decider, phases: S.phases,
    decisions: S.decisions, deferred: S.deferred, actions: S.actions,
    nextCheck: S.nextCheck, nextMeeting: S.nextMeeting, roti: S.roti, rotiNote: S.rotiNote
  });
}

function setSaveState(text, bad) {
  const el = document.getElementById('saveState');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('bad', !!bad);
  const h = document.getElementById('historyState');
  if (h) { h.textContent = text; h.classList.toggle('bad', !!bad); }
}

const hasContent = () => !!(S.title.trim() || S.purpose.trim() || S.goal.trim()); // 빈 회의는 저장하지 않음

function scheduleDb() {
  if (!hasContent()) return;
  const body = dbPayload();
  if (body === dbSent) return;
  clearTimeout(dbTimer);
  setSaveState('저장 중…');
  dbTimer = setTimeout(() => pushDb(body), 800);
}

async function pushDb(body) {
  try {
    await store.put(S.id, body);
    dbSent = body;
    setSaveState(savedText());
  } catch (e) {
    setSaveState(mode === 'server'
      ? '저장 안 됨 — 서버가 켜져 있는지 확인하세요'
      : '저장 안 됨 — 브라우저 저장 공간을 확인하세요', true);
    dbSent = ''; // 다음 변경 때 다시 시도
  }
}

async function probeServer() {
  try {
    const r = await fetch('api/meetings', { cache: 'no-store' });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !type.includes('application/json')) throw new Error('no api');
    mode = 'server';
  } catch (e) {
    mode = 'local';
  }
  dbSent = '';
  setSaveState(savedText());
  scheduleDb();
}

/* ---------- 지난 회의 ---------- */
async function openHistory() {
  const dlg = document.getElementById('history');
  const list = document.getElementById('historyList');
  if (!dlg.open) dlg.showModal();
  list.innerHTML = '<p class="hint">불러오는 중…</p>';
  try {
    if (hasContent() && dbSent !== dbPayload()) { clearTimeout(dbTimer); await pushDb(dbPayload()); } // 지금 회의도 목록에 보이게
    const rows = await store.list();
    if (!rows.length) { list.innerHTML = '<p class="hint">저장된 회의가 아직 없어요. 회의명이나 목표를 적으면 자동으로 저장됩니다.</p>'; return; }
    const note = mode === 'server' ? '' : '<p class="hint">이 브라우저에 저장된 회의예요. 다른 브라우저나 기기에서는 보이지 않습니다.</p>';
    list.innerHTML = note + rows.map((m) => `
      <div class="hrow">
        <div class="hinfo">
          <p class="htitle">${esc(m.title || '제목 없음')}${m.id === S.id ? ' <span class="cur">작성 중</span>' : ''}</p>
          <p class="hmeta">${esc(fmtDate(m.date) || '날짜 없음')} · Action Item ${m.action_count}건${m.roti ? ` · ROTI ${m.roti}점` : ''}</p>
          ${m.goal ? `<p class="hgoal">${esc(m.goal)}</p>` : ''}
        </div>
        <div class="hbtns">
          <button type="button" class="ghost small" data-open="${esc(m.id)}">열기</button>
          <button type="button" class="ghost small" data-del="${esc(m.id)}" aria-label="${esc(m.title || '제목 없음')} 삭제">삭제</button>
        </div>
      </div>`).join('');
  } catch (e) {
    list.innerHTML = '<p class="hint warn">목록을 불러오지 못했어요. 서버가 켜져 있는지 확인하세요.</p>';
  }
}

async function openMeeting(id) {
  try {
    const doc = await store.get(id);
    clearTimeout(dbTimer);
    const next = Object.assign(fresh(), doc);
    if (!next.decisions.length) next.decisions = [''];
    if (!next.actions.length) next.actions = [blankAction()];
    next.view = 'plan';
    S = next;
    dbSent = dbPayload();
    $('#notes').innerHTML = '';
    fillPlan();
    setView('plan');
    document.getElementById('history').close();
    toast('회의를 열었어요');
  } catch (e) {
    toast('회의를 열지 못했어요');
  }
}

async function deleteMeeting(id) {
  if (!confirm('이 회의를 삭제할까요? 되돌릴 수 없어요.')) return;
  try {
    await store.del(id);
    if (id === S.id) { S = fresh(); dbSent = ''; save(); $('#notes').innerHTML = ''; fillPlan(); setView('plan'); }
    openHistory();
  } catch (e) {
    toast('삭제하지 못했어요');
  }
}

/* ---------- 도우미 ---------- */
const pad = (n) => String(n).padStart(2, '0');
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

function fmtDate(s) {
  if (!s) return '';
  const [, m, d] = s.split('-');
  return `${+m}/${+d}`;
}
function fmtWhen(s) {
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d)) return '';
  return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtClock(ms) {
  const over = ms < 0;
  const sec = Math.ceil(Math.abs(ms) / 1000);
  return `${over ? '+' : ''}${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
}

function announce(msg) { $('#live').textContent = msg; }

/* ---------- 화면 전환 ---------- */
function setView(v) {
  S.view = v;
  document.body.dataset.view = v;
  ['plan', 'run', 'wrap'].forEach((k) => { $('#view-' + k).hidden = k !== v; });
  $$('.steps button').forEach((b) => {
    if (b.dataset.view === v) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (v === 'run') renderRun();
  if (v === 'wrap') renderWrap();
  if (v !== 'run') document.title = '회의 도우미';
  save();
  window.scrollTo(0, 0);
}

/* ---------- 시간 막대 ---------- */
function buildBar(el) {
  el.innerHTML = S.phases.map((p, i) =>
    `<div class="seg${i === 2 ? ' reserve' : ''}" style="--min:${p.min}" data-i="${i}">
       <span class="fill"></span><span class="seg-name">${esc(p.name)}</span><span class="seg-min">${p.min}분</span>
     </div>`).join('');
}

function updateRunBar() {
  const { idx, remain } = S.run;
  $$('#run-bar .seg').forEach((seg, i) => {
    seg.classList.toggle('done', i < idx);
    seg.classList.toggle('current', i === idx);
    let p = 0;
    if (i < idx) p = 1;
    else if (i === idx) p = Math.min(1, Math.max(0, 1 - remain / (S.phases[i].min * MIN)));
    seg.style.setProperty('--p', p);
  });
}

/* ---------- 1. 설계 ---------- */
const GOAL_STRONG = /(결정|합의|도출|선정|확정|정의|정한다|정하고|작성|선택|완성|수립|승인)/;
const GOAL_WEAK = /(논의|공유|검토|이야기|살펴|관련|리뷰)/;

function updatePlanHints() {
  const g = S.goal.trim();
  const gh = $('#goalHint');
  if (!g) { gh.textContent = ''; gh.className = 'hint'; }
  else if (!GOAL_STRONG.test(g)) {
    const w = (g.match(GOAL_WEAK) || [])[0];
    gh.className = 'hint warn';
    gh.textContent = `! ${w ? `"${w}"만으로는 ` : ''}언제 끝나는지 알 수 없어요. "~를 결정한다", "~에 합의한다"처럼 결과가 보이게 써 보세요.`;
  } else {
    gh.className = 'hint ok';
    gh.textContent = '✓ 끝났는지 판단할 수 있는 목표예요.';
  }

  const dh = $('#deciderHint');
  if (/[,，、/&]|\s및\s/.test(S.decider)) {
    dh.className = 'hint warn';
    dh.textContent = '! 의사결정자가 여러 명이면 책임이 흩어져요. 한 명만 적어 주세요.';
  } else { dh.textContent = ''; dh.className = 'hint'; }

  const ok = S.purpose.trim() && g;
  $('#toRun').disabled = !ok;
  $('#toRunHint').textContent = ok ? '' : '목적과 목표를 적으면 진행 화면으로 갈 수 있어요.';
}

function renderPhases() {
  const total = S.phases.reduce((a, p) => a + p.min, 0);
  $('#totalMin').textContent = `합계 ${total}분`;
  buildBar($('#plan-bar'));
  $('#phaseList').innerHTML = S.phases.map((p, i) => `
    <li>
      <span class="pname">${esc(p.name)}</span>
      <span class="pdesc">${esc(D.phaseInfo[i].plan)}</span>
      <span class="stepper">
        <button type="button" data-ph="${i}" data-d="-5" aria-label="${esc(p.name)} 5분 줄이기" ${p.min <= 5 ? 'disabled' : ''}>−</button>
        <output>${p.min}분</output>
        <button type="button" data-ph="${i}" data-d="5" aria-label="${esc(p.name)} 5분 늘리기">+</button>
      </span>
    </li>`).join('');

  const hint = $('#phaseHint');
  if (S.phases[2].min / total < 0.25) {
    hint.className = 'hint warn';
    hint.textContent = '! 수렴 시간이 전체의 1/4보다 짧아요. 발산이 길어지면 결론 없이 끝나기 쉽습니다.';
  } else { hint.textContent = ''; hint.className = 'hint'; }
}

function stepPhase(i, delta) {
  const p = S.phases[i];
  const next = Math.max(5, p.min + delta);
  const real = next - p.min;
  if (!real) return;
  p.min = next;
  // 지금 진행 중인(또는 시작 전인) 단계의 남은 시간에도 반영
  if (i === S.run.idx && S.run.status !== 'done') S.run.remain += real * MIN;
  save();
  renderPhases();
}

function fillPlan() {
  $('#f-title').value = S.title;
  $('#f-date').value = S.date;
  $('#f-place').value = S.place;
  $('#f-purpose').value = S.purpose;
  $('#f-goal').value = S.goal;
  $('#f-decider').value = S.decider;
  $$('input[name="method"]').forEach((r) => { r.checked = r.value === S.method; });
  $('#f-nextCheck').value = S.nextCheck;
  $('#f-nextMeeting').value = S.nextMeeting;
  $('#f-rotiNote').value = S.rotiNote;
  renderPhases();
  updatePlanHints();
}

/* ---------- 2. 진행 ---------- */
function renderRun() {
  const ready = S.purpose.trim() && S.goal.trim();
  $('#run-empty').hidden = !!ready;
  $('#run-main').hidden = !ready;
  if (!ready) return;

  $('#runGoal').textContent = S.goal;
  const who = S.decider.trim();
  $('#runMeta').textContent = S.method === '합의'
    ? '결정 방식: 합의'
    : `결정 방식: 의사결정자 결정${who ? ` (${who})` : ''}`;

  buildBar($('#run-bar'));
  renderControls();
  updateClock();
  updateRunBar();

  if (!$('#notes').children.length) {
    $('#notes').innerHTML = D.situations.map((s, i) =>
      `<button type="button" class="note" data-sit="${i}">${esc(s.label)}</button>`).join('');
  }
}

function renderControls() {
  const { idx, status } = S.run;
  const t = $('#toggleBtn');
  t.textContent = status === 'running' ? '일시정지' : status === 'paused' ? '계속' : '회의 시작';
  $('#nextBtn').textContent = idx < 3 ? `${S.phases[idx + 1].name}로 넘어가기` : '정리로 이동';
}

function updateClock() {
  const { idx, remain } = S.run;
  const p = S.phases[idx];
  $('#phaseName').textContent = p.name;
  $('#phaseGuide').textContent = idx === 1
    ? `${D.phaseInfo[1].guide} 수렴 ${S.phases[2].min}분은 지킵니다.`
    : D.phaseInfo[idx].guide;
  const c = $('#clock');
  c.textContent = fmtClock(remain);
  c.classList.toggle('over', remain < 0);
  if (S.view === 'run') document.title = `${fmtClock(remain)} ${p.name} · 회의 도우미`;

  const ot = $('#overtime');
  if (remain < 0) {
    const over = Math.max(1, Math.round(-remain / MIN));
    const msgs = [
      `Opening이 예정보다 ${over}분 길어졌어요. 발산으로 넘어가세요.`,
      `발산이 예정보다 ${over}분 길어졌어요. 수렴 ${S.phases[2].min}분은 지켜야 합니다. 지금까지 나온 의견을 요약하고 넘어가세요.`,
      `수렴이 예정보다 ${over}분 길어졌어요. 합의된 것과 아닌 것을 요약하세요.`,
      `마무리 시간을 ${over}분 넘겼어요. Action Item을 읽고 끝내세요.`
    ];
    ot.textContent = msgs[idx];
    ot.hidden = false;
  } else ot.hidden = true;
}

function toggleTimer() {
  const r = S.run;
  if (r.status === 'running') r.status = 'paused';
  else { r.status = 'running'; r.tickAt = Date.now(); }
  save();
  renderControls();
}

function nextPhase() {
  const r = S.run;
  if (r.idx < 3) {
    r.idx += 1;
    r.remain = S.phases[r.idx].min * MIN;
    r.tickAt = Date.now();
    announce(`${S.phases[r.idx].name} 단계, ${S.phases[r.idx].min}분`);
    save();
    renderControls();
    updateClock();
    updateRunBar();
  } else {
    r.status = 'done';
    save();
    setView('wrap');
  }
}

function resetTimer() {
  if (!confirm('타이머를 처음(Opening)부터 다시 시작할까요?')) return;
  S.run = { idx: 0, status: 'idle', remain: S.phases[0].min * MIN, tickAt: 0 };
  save();
  renderRun();
}

setInterval(() => {
  const r = S.run;
  if (r.status !== 'running') return;
  const now = Date.now();
  r.remain -= now - r.tickAt;
  r.tickAt = now;
  if (S.view === 'run') { updateClock(); updateRunBar(); }
  save(false);
}, 250);

function openSheet(i) {
  const s = D.situations[i];
  $('#sheetTitle').textContent = s.label;
  $('#sheetFirst').textContent = s.first;
  $('#sheetSkill').textContent = s.skill;
  $('#sheetSay').textContent = `"${s.say}"`;
  $('#sheet').showModal();
}

/* ---------- 3. 정리 ---------- */
function renderWrap() {
  $$('[data-say]').forEach((el) => {
    el.textContent = '"' + D.routine.find((r) => r.id === el.dataset.say).say + '"';
  });
  $$('[data-routine]').forEach((c) => { c.checked = !!S.routine[+c.dataset.routine]; });
  renderStringList('decisions', '결정 내용');
  renderStringList('deferred', '다음 회의에서 다룰 내용');
  renderActions();
  renderRoti();
  updateWrapStatus();
}

function renderStringList(key, ph) {
  $('#' + key).innerHTML = S[key].map((v, i) => `
    <div class="item">
      <input type="text" data-list="${key}" data-i="${i}" value="${esc(v)}" placeholder="${esc(ph)}" aria-label="${esc(ph)} ${i + 1}">
      <button type="button" class="x" data-rm="${key}" data-i="${i}" aria-label="삭제">✕</button>
    </div>`).join('');
}

function renderActions() {
  $('#actions').innerHTML = S.actions.map((a, i) => `
    <div class="act" data-i="${i}">
      <div class="field what"><label><span class="lab">할 일</span>
        <input type="text" data-f="what" value="${esc(a.what)}" placeholder="동사로 끝나는 완료 기준 — 예: 출시 일정표 초안을 작성해 공유한다"></label></div>
      <div class="field who"><label><span class="lab">담당자</span>
        <input type="text" data-f="who" value="${esc(a.who)}" placeholder="한 명"></label></div>
      <div class="field when"><label><span class="lab">기한</span>
        <input type="datetime-local" data-f="when" value="${esc(a.when)}"></label></div>
      <label class="chk acc"><input type="checkbox" data-f="ok" ${a.ok ? 'checked' : ''}> 담당자가 회의에서 "하겠습니다"라고 말했어요</label>
      <button type="button" class="x" data-rm="actions" data-i="${i}" aria-label="Action Item ${i + 1} 삭제">✕</button>
      <p class="issue" aria-live="polite"></p>
    </div>`).join('');
}

function renderRoti() {
  $('#rotiBtns').innerHTML = [1, 2, 3, 4, 5].map((n) =>
    `<button type="button" role="radio" aria-checked="${S.roti === n}" data-roti="${n}" aria-label="${n}점, ${D.roti[n]}">${n}</button>`).join('');
  $('#rotiLabel').textContent = S.roti ? D.roti[S.roti] : '';
  $('#rotiPrompt').hidden = !(S.roti > 0 && S.roti <= 3);
}

function checkActions() {
  const problems = [];
  const rows = S.actions.map((a, i) => {
    const filled = a.what.trim() || a.who.trim() || a.when;
    const issues = [];
    if (filled) {
      if (!a.what.trim()) issues.push('할 일을 적어 주세요');
      if (!a.who.trim()) issues.push('담당자를 적어 주세요');
      else if (/[,，、/&]|\s및\s/.test(a.who)) issues.push('담당자는 한 명만 적어 주세요');
      if (!a.when) issues.push('기한(날짜와 시각)을 정해 주세요');
    }
    issues.forEach((m) => problems.push(`Action Item ${i + 1}: ${m}`));
    return { filled: !!filled, issues };
  });
  const valid = rows.filter((r) => r.filled && !r.issues.length).length;
  if (!rows.some((r) => r.filled)) problems.push('Action Item을 한 건 이상 적어 주세요');
  return { rows, problems, ok: problems.length === 0 && valid > 0 };
}

function buildMail() {
  const title = S.title.trim() || '회의';
  const day = fmtDate(S.date);
  const circ = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
  const decisions = S.decisions.map((d) => d.trim()).filter(Boolean);
  const deferred = S.deferred.map((d) => d.trim()).filter(Boolean);
  const acts = S.actions.filter((a) => a.what.trim());

  return [
    `제목: [회의 결과] ${title} – 결정 사항 및 Action Item${day ? ` (${day})` : ''}`,
    '',
    '안녕하세요.',
    `${day ? day + ' ' : ''}진행한 ${title} 결과를 공유드립니다.`,
    '',
    '1. 회의 목표',
    `   - ${S.goal.trim()}`,
    '',
    '2. 결정 사항',
    ...(decisions.length ? decisions.map((d, i) => `   ${circ[i] || '•'} ${d}`) : ['   - 없음']),
    '',
    '3. 보류 사항 (다음 회의에서 다룰 내용)',
    ...(deferred.length ? deferred.map((d) => `   - ${d}`) : ['   - 없음']),
    '',
    '4. Action Item (What / Who / When)',
    ...acts.map((a) => `   - ${a.what.trim()} / ${a.who.trim()} / ${fmtWhen(a.when)}`),
    '',
    '5. 다음 일정',
    `   - 점검 일시: ${fmtWhen(S.nextCheck) || '미정'}`,
    `   - 다음 회의: ${S.nextMeeting.trim() || '미정'}`,
    '',
    '※ 첨부: 회의 보드(Scribing) 사진',
    '※ 수정·보완할 내용이 있으면 회신 부탁드립니다.'
  ].join('\n');
}

function updateWrapStatus() {
  const res = checkActions();
  $$('#actions .act').forEach((row, i) => {
    $('.issue', row).textContent = res.rows[i].issues.join(' · ');
  });

  const box = $('#resultBody');
  const btn = $('#copyBtn');
  if (res.ok) {
    box.innerHTML = `<pre class="preview">${esc(buildMail())}</pre>`;
    btn.disabled = false;
  } else {
    box.innerHTML = `<p class="hint">아래를 채우면 메일 내용이 만들어져요.</p>
      <ul class="problems">${res.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
    btn.disabled = true;
  }
}

async function copyMail() {
  const text = buildMail();
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (err) { toast('복사하지 못했어요. 직접 선택해 복사해 주세요'); ta.remove(); return; }
    ta.remove();
  }
  toast('복사했어요');
}

/* ---------- 이벤트 ---------- */
$$('.steps button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.goto)));
$('#toRun').addEventListener('click', () => setView('run'));

const planFields = { 'f-title': 'title', 'f-date': 'date', 'f-place': 'place', 'f-purpose': 'purpose', 'f-goal': 'goal', 'f-decider': 'decider',
  'f-nextCheck': 'nextCheck', 'f-nextMeeting': 'nextMeeting', 'f-rotiNote': 'rotiNote' };
Object.entries(planFields).forEach(([id, key]) => {
  $('#' + id).addEventListener('input', (e) => {
    S[key] = e.target.value;
    save(false);
    if (S.view === 'plan') updatePlanHints();
    if (S.view === 'wrap') updateWrapStatus();
  });
});
$$('input[name="method"]').forEach((r) => r.addEventListener('change', () => { S.method = r.value; save(); }));

$('#phaseList').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ph]');
  if (b) stepPhase(+b.dataset.ph, +b.dataset.d);
});

$('#toggleBtn').addEventListener('click', toggleTimer);
$('#nextBtn').addEventListener('click', nextPhase);
$('#resetTimer').addEventListener('click', resetTimer);

$('#notes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sit]');
  if (b) openSheet(+b.dataset.sit);
});
$('#sheetClose').addEventListener('click', () => $('#sheet').close());
$('#sheet').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

const wrap = $('#view-wrap');
wrap.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.list) { S[t.dataset.list][+t.dataset.i] = t.value; updateWrapStatus(); }
  else if (t.dataset.f) {
    const a = S.actions[+t.closest('.act').dataset.i];
    if (t.dataset.f === 'ok') a.ok = t.checked; else a[t.dataset.f] = t.value;
    updateWrapStatus();
  } else if (t.id === 'f-rotiNote') { /* 위 planFields 핸들러가 저장 */ }
  save(false);
});
wrap.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.routine !== undefined) { S.routine[+t.dataset.routine] = t.checked; save(); }
  if (t.dataset.f === 'when' || t.dataset.f === 'ok') save();
  if (t.id === 'f-nextCheck') { updateWrapStatus(); }
});
wrap.addEventListener('click', (e) => {
  const add = e.target.closest('[data-add]');
  if (add) {
    const k = add.dataset.add;
    S[k].push(k === 'actions' ? blankAction() : '');
    save(); renderWrap();
    const last = $$('#' + k + ' input[type="text"]').pop();
    if (last) last.focus();
    return;
  }
  const rm = e.target.closest('[data-rm]');
  if (rm) {
    const k = rm.dataset.rm;
    S[k].splice(+rm.dataset.i, 1);
    if (k === 'decisions' && !S.decisions.length) S.decisions.push('');
    if (k === 'actions' && !S.actions.length) S.actions.push(blankAction());
    save(); renderWrap();
    return;
  }
  const r = e.target.closest('[data-roti]');
  if (r) {
    S.roti = +r.dataset.roti;
    save(); renderRoti();
  }
});
$('#copyBtn').addEventListener('click', copyMail);

$('#newBtn').addEventListener('click', () => {
  if (!confirm('새 회의를 시작할까요? 지금 회의는 "지난 회의"에 저장되어 있어요.')) return;
  clearTimeout(dbTimer);
  S = fresh();
  dbSent = '';
  save();
  $('#notes').innerHTML = '';
  fillPlan();
  setView('plan');
});

$('#historyBtn').addEventListener('click', openHistory);
$('#historyClose').addEventListener('click', () => $('#history').close());
$('#history').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) { e.currentTarget.close(); return; }
  const o = e.target.closest('[data-open]');
  if (o) { openMeeting(o.dataset.open); return; }
  const d = e.target.closest('[data-del]');
  if (d) deleteMeeting(d.dataset.del);
});

window.addEventListener('beforeunload', () => save());

/* ---------- 시작 ---------- */
fillPlan();
setView(S.view);
probeServer();
})();
