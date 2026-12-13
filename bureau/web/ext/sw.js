// 브렐 연동 — 이 Chrome에 로그인된 claude.ai로 Claude 프로젝트 파일과 메신저 「컨텍스트」 폴더를 맞춘다.
// claude.ai 요청은 claude.ai 탭 안에서 보낸다(그 탭의 로그인을 그대로 씀). 로그인 정보는 읽지 않는다.
const M = 'http://127.0.0.1:47321';
const V = chrome.runtime.getManifest().version;
let running = false;

async function loop() {
  if (running) return;
  running = true;
  try {
    for (let i = 0; i < 12; i++) { // 약 5분 돌고 알람이 다시 깨운다
      let r;
      try { r = await fetch(M + '/api/sync/next?v=' + V, { cache: 'no-store' }); } catch (e) { await sleep(5000); continue; }
      const want = r.headers.get('X-Ext-Version');
      if (want && want !== V && r.status !== 200) { chrome.runtime.reload(); return; } // 메신저가 새 판을 풀어 두면 스스로 다시 읽는다
      if (r.status !== 200) continue;
      const job = await r.json();
      let ok = true, msg = '';
      try { msg = job.pid === '__mon' ? await runMon() : await doSync(job); } catch (e) { ok = false; msg = String(e && e.message || e); }
      await fetch(M + '/api/sync/done', { method: 'POST', body: JSON.stringify({ id: job.id, ok, msg }) }).catch(() => {});
    }
  } finally { running = false; }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
importScripts('mon.js'); // 🔔 알림 (사이트 5곳 채팅수·새 댓글)
chrome.alarms.create('brell', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => loop());
chrome.runtime.onStartup.addListener(() => loop());
chrome.runtime.onInstalled.addListener(() => { loop(); runMon().catch(() => {}); });
loop();

// claude.ai 탭 하나를 쓴다. 없으면 뒤에서 열고 끝나면 닫는다.
async function withClaudeTab(fn) {
  let tabs = await chrome.tabs.query({ url: 'https://claude.ai/*' });
  let tab = tabs.find(t => t.status === 'complete') || tabs[0], made = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url: 'https://claude.ai/projects', active: false });
    made = true;
    for (let i = 0; i < 40; i++) { await sleep(500); const t = await chrome.tabs.get(tab.id); if (t.status === 'complete') break; }
  }
  try { return await fn(tab.id); } finally { if (made) chrome.tabs.remove(tab.id).catch(() => {}); }
}

// claude.ai 탭 안에서 도는 함수 (그 탭의 로그인으로 프로젝트 파일 읽기·올리기)
async function inClaude(pid, org0, ops) {
  const j = async (u, o) => {
    const r = await fetch(u, Object.assign({ credentials: 'include', headers: { 'content-type': 'application/json' } }, o || {}));
    if (r.status === 401) return { __err: 'LOGIN' };
    if (!r.ok) return { __err: r.status + ' ' + u.split('/').slice(-2).join('/') };
    const t = await r.text(); return t ? JSON.parse(t) : null;
  };
  let org = org0;
  if (org) { const p = await j('/api/organizations/' + org + '/projects/' + pid); if (p && p.__err) { if (p.__err === 'LOGIN') return { err: 'LOGIN' }; org = null; } }
  if (!org) {
    const os = await j('/api/organizations');
    if (os && os.__err) return { err: os.__err };
    for (const o of os) { const p = await j('/api/organizations/' + o.uuid + '/projects/' + pid); if (p && !p.__err) { org = o.uuid; break; } }
    if (!org) return { err: 'NOPROJ' };
  }
  const base = '/api/organizations/' + org + '/projects/' + pid + '/docs';
  const done = [];
  for (const op of ops) {
    if (op.del) await fetch(base + '/' + op.del, { method: 'DELETE', credentials: 'include' });
    if (op.put) { const d = await j(base, { method: 'POST', body: JSON.stringify({ file_name: op.put, content: op.content }) }); if (d && d.__err) return { err: '올리기 실패 ' + d.__err }; done.push({ name: op.put, uuid: d && d.uuid }); }
  }
  const docs = await j(base);
  if (docs && docs.__err) return { err: docs.__err };
  return { org, done, docs: docs.map(d => ({ uuid: d.uuid, name: d.file_name, content: d.content, at: d.created_at })) };
}

const ctxQ = (folder, q) => M + '/api/ctx?folder=' + encodeURIComponent(folder) + (q || '');
const base = n => String(n || '').split('/').pop().replace(/[\\/:*?"<>|]/g, '_');
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16) + ':' + s.length; }

async function runClaude(pid, org, ops) {
  const res = await withClaudeTab(async tabId => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: inClaude, args: [pid, org || null, ops] });
    return r && r.result;
  });
  if (!res) throw new Error('claude.ai 탭에서 답이 없어요');
  if (res.err === 'LOGIN') throw new Error('이 Chrome에서 claude.ai 로그인이 풀려 있어요. Chrome에서 claude.ai에 로그인해 주세요.');
  if (res.err === 'NOPROJ') throw new Error('이 Chrome 계정에서 그 Claude 프로젝트를 못 찾았어요');
  if (res.err) throw new Error('claude.ai ' + res.err);
  await chrome.storage.local.set({ org: res.org });
  return res;
}

async function doSync(job) {
  const pid = job.pid, folder = job.folder || '~/brell-work';
  const st = await chrome.storage.local.get(['org', 'map_' + pid]);
  const map = st['map_' + pid] || {};
  // 1) Claude 쪽 현재 목록
  let res = await runClaude(pid, st.org, []);
  const remoteBy = Object.fromEntries(res.docs.map(d => [base(d.name), d]));
  // 2) 메신저 쪽에서 고친 파일 → 올릴 목록 (처음 맞출 때는 더 최근에 고친 쪽이 이김)
  const local = ((await (await fetch(ctxQ(folder))).json()).files) || [];
  const ops = [];
  for (const f of local) {
    const m = map[f.name], rd = remoteBy[f.name];
    if (m && f.mtime <= m.mtime) continue;
    const r = await fetch(ctxQ(folder, '&name=' + encodeURIComponent(f.name)));
    if (!r.ok) continue;
    const text = await r.text(), h = hash(text);
    if (rd && hash(rd.content || '') === h) { map[f.name] = { uuid: rd.uuid, hash: h, mtime: f.mtime, remote: rd.name }; continue; }
    if (!m && rd && !(f.mtime * 1000 > Date.parse(rd.at || 0))) continue; // Claude 쪽이 더 새것 → 아래에서 받아 옴
    const old = (m && m.uuid) || (rd && rd.uuid);
    if (old) ops.push({ del: old });
    ops.push({ put: (rd && rd.name) || (m && m.remote) || ('claude/' + f.name), content: text });
  }
  if (ops.length) res = await runClaude(pid, res.org, ops);
  const uploaded = new Set(ops.filter(o => o.put).map(o => o.put));
  // 3) Claude 프로젝트 → 메신저
  const now = Math.floor(Date.now() / 1000) + 2;
  const localBy = Object.fromEntries(local.map(f => [f.name, f]));
  let down = 0;
  for (const d of res.docs) {
    const n = base(d.name), h = hash(d.content || ''), m = map[n], lf = localBy[n];
    if (uploaded.has(d.name)) { map[n] = { uuid: d.uuid, hash: h, remote: d.name, mtime: now }; continue; }
    if (m && m.uuid === d.uuid && m.hash === h && lf) continue;
    const w = await fetch(M + '/api/ctx', { method: 'POST', body: JSON.stringify({ folder, name: n, text: d.content || '' }) });
    if (!w.ok) throw new Error(n + ': ' + await w.text());
    map[n] = { uuid: d.uuid, hash: h, mtime: now, remote: d.name }; down++;
  }
  for (const n of Object.keys(map)) if (!res.docs.some(d => base(d.name) === n)) delete map[n];
  await chrome.storage.local.set({ ['map_' + pid]: map });
  return `Claude 「${job.name || '프로젝트'}」와 맞췄어요 — 받아 옴 ${down}개 · 올림 ${uploaded.size}개 · Claude 쪽 ${res.docs.length}개`;
}
