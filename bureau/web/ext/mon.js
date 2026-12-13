// 🔔 알림 — 5분마다 에덴·우마이·루나톡·챗플·젠잇에서 대표님 작품의 채팅수와 댓글을 읽어 메신저로 보낸다.
// 이 Chrome의 로그인 그대로 페이지를 열어 화면에 나온 글만 읽는다(로그인 정보는 읽지 않는다). Claude는 거치지 않는다.
const OWNER = ['BREll', 'BRELL', 'Brell', '브렐', 'BRELL_146046', '@BREll', '@BRELL'];
const EDEN_WORKS = ['01a24e93-8cde-731a-b962-8ca1683f12f2', '01a23bf2-ef69-728f-b7dd-4fcdfe24ba8a', '9f901759-2dd7-4e38-8a3e-30dfe467f0d9', 'b57f0258-58c3-4db6-830a-9c3ec7e012f6', '2ae94d6e-f0b7-420c-b4c2-882b0ccd577c', '62c944c0-1d7a-427e-82f9-38fd5894c713', 'aeb01ffd-937f-4985-9385-c55be47eb962', '6cfb63f5-f7df-4312-b640-78acedd968d9', 'c46e7e5b-7d5f-4e1d-8876-c118fd8b8ccc', '5ff0b140-cc92-44a1-abd6-47c36b30c6b9', '4a302392-35b6-4689-bbe9-3f9a0c9671d6', '461cf840-3250-4241-85c8-106a81e86f58', '0c8839f6-c620-4358-9e0b-abf22a0a68b4'];
const EDEN_CREATOR = 'eb6921d0-233a-4ab1-a76a-32eaa07bca91';
const LUNA_CREATOR = 'https://lunatalk.chat/creator/14317';
let monBusy = false;

chrome.alarms.create('mon', { periodInMinutes: 5 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'mon') runMon().catch(() => {}); });

const num = s => { s = String(s || '').replace(/,/g, '').trim(); const m = s.match(/^([\d.]+)\s*([KkMm만천]?)$/); if (!m) return 0; const v = parseFloat(m[1]); return Math.round(v * ({ k: 1e3, K: 1e3, m: 1e6, M: 1e6, '만': 1e4, '천': 1e3 }[m[2]] || 1)); };
const approxOf = s => /[KkMm만천]$/.test(String(s || '').trim());
function mhash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const ckey = (plat, work, author, text) => plat + ':' + mhash(work + '|' + author + '|' + String(text).slice(0, 300));

// 보이지 않는(최소화) 창의 탭 하나를 돌려 쓴다
async function monTab() {
  const s = await chrome.storage.session.get('monTab');
  if (s.monTab) { try { await chrome.tabs.get(s.monTab); return s.monTab; } catch (e) {} }
  const w = await chrome.windows.create({ url: 'about:blank', state: 'minimized', focused: false });
  const id = w.tabs[0].id;
  await chrome.storage.session.set({ monTab: id });
  return id;
}
async function openIn(url) {
  const id = await monTab();
  await chrome.tabs.update(id, { url });
  for (let i = 0; i < 60; i++) { await sleep(400); const t = await chrome.tabs.get(id); if (t.status === 'complete' && t.url && !t.url.startsWith('about:')) break; }
  return id;
}
// 페이지 안에서 도는 함수: 글이 뜰 때까지 기다렸다가 화면 글과 링크를 돌려준다
function pageGrab(mustRe, act) {
  return (async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const re = mustRe ? new RegExp(mustRe) : null;
    for (let i = 0; i < 50; i++) { if (!re || re.test(document.body.innerText)) break; await sleep(300); }
    await sleep(600);
    if (act === 'uumaiCmt') { // 「댓글 N」 탭을 눌러 댓글을 띄운다
      const tab = [...document.querySelectorAll('button,[role=tab],a,div,span')].filter(e => /^댓글\s*\d+$/.test((e.innerText || '').trim())).pop();
      if (tab) { tab.click(); await sleep(2500); }
    }
    if (act === 'uumaiIds') { // 스튜디오 작품 탭에서 공개 작품 카드를 하나씩 눌러 주소를 모은다
      const L = () => document.body.innerText.split('\n').map(s => s.trim()).filter(Boolean);
      const ls = L(), pubs = [];
      for (let i = 0; i < ls.length; i++) if (ls[i] === '공개' && ls[i + 1] && !pubs.includes(ls[i + 1])) pubs.push(ls[i + 1]);
      const out = {};
      for (const t of pubs) {
        let img; for (let k = 0; k < 30 && !img; k++) { img = [...document.querySelectorAll('img')].find(x => x.alt === t); if (!img) await sleep(300); }
        if (!img) continue;
        img.click();
        for (let k = 0; k < 30 && !/\/works\//.test(location.pathname); k++) await sleep(300);
        const m = location.pathname.match(/\/works\/([\w-]+)/); if (m) out[t] = m[1];
        history.back();
        for (let k = 0; k < 30 && !/\/create/.test(location.pathname); k++) await sleep(300);
        await sleep(900);
      }
      return { ids: out };
    }
    return { url: location.href, text: document.body.innerText, links: [...new Set([...document.querySelectorAll('a[href]')].map(a => a.href))] };
  })();
}
async function grab(url, mustRe, act) {
  const id = await openIn(url);
  const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: pageGrab, args: [mustRe || '', act || ''] });
  return (r && r.result) || {};
}
const lines = t => String(t || '').split('\n').map(s => s.trim()).filter(Boolean);

// 날짜 줄 앞이 작성자, 뒤가 본문인 댓글 목록(루나톡·챗플·우마이)
const DRE = /^(\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}(\s+\d{1,2}:\d{2}(:\d{2})?)?|\d{2}\.\d{2}\.\d{2}\s+\d{1,2}:\d{2}(:\d{2})?|방금\s*전|\d+\s*(초|분|시간|일|주|개월|달|년)\s*전)(\s*\(수정됨\))?$/;
const STOP = /^(답글|답글 달기|답글 접기|답글 \d+개|삭제|차단|고정|수정|신고|더보기|좋아요|\d+)$/;
function parseCmts(ls, plat, work, workId, url) {
  const out = [];
  for (let i = 1; i < ls.length; i++) {
    if (!DRE.test(ls[i])) continue;
    let a = ls[i - 1]; if (/후원$/.test(a) && i > 1) a = ls[i - 2];
    const body = [];
    for (let j = i + 1; j < ls.length && body.length < 40; j++) { if (STOP.test(ls[j]) || DRE.test(ls[j + 1] || '')) break; body.push(ls[j]); }
    if (OWNER.includes(a)) continue;
    const text = body.join('\n') || '(글 없음 · 이모티콘/그림)';
    out.push({ key: ckey(plat, workId, a, text + '|' + ls[i].replace(/\s*\(수정됨\)/, '')), work, workId, author: a, text, time: ls[i], url });
  }
  return out;
}

async function push(plat, works, cmts, err) {
  await fetch(M + '/api/mon/push', { method: 'POST', body: JSON.stringify({ plat, works, cmts, err: err || '' }) });
}

// ── 에덴: 작품 API (공개 정보)
async function monEden() {
  const works = [], cmts = [];
  for (const id of EDEN_WORKS) {
    try {
      const w = await (await fetch('https://www.eden-chat.com/api/works/' + id, { credentials: 'include' })).json();
      const o = w.work || w.data || w;
      const title = o.title || o.name || id, url = 'https://www.eden-chat.com/works/' + id;
      if (o.chat_count) works.push({ id, title, url, chats: Number(o.chat_count) });
      const c = await (await fetch('https://www.eden-chat.com/api/works/' + id + '/comments', { credentials: 'include' })).json();
      const all = [];
      for (const x of (c.comments || [])) { all.push(x); for (const y of (x.replies || [])) all.push(y); }
      for (const x of all) {
        if (x.is_owner || x.user_id === EDEN_CREATOR) continue;
        cmts.push({ key: 'eden:' + x.id, work: title, workId: id, author: x.user_name || x.user_handle || '?', text: x.content || '', time: x.created_at || '', url });
      }
    } catch (e) {}
  }
  await push('eden', works, cmts, works.length ? '' : '에덴 작품 정보를 못 읽었어요');
}

// ── 루나톡: 제작자 페이지 → 작품 상세 (대화수·댓글)
async function monLuna() {
  const p = await grab(LUNA_CREATOR, '작품 \\d');
  const ids = [...new Set((p.links || []).map(h => (h.match(/lunatalk\.chat\/character\/detail\/(\d+)/) || [])[1]).filter(Boolean))];
  if (!ids.length) return push('luna', [], [], /로그인/.test(p.text || '') ? '루나톡 로그인이 풀려 있어요' : '루나톡 작품 목록을 못 읽었어요');
  const works = [], cmts = [];
  for (const id of ids) {
    const url = 'https://lunatalk.chat/character/detail/' + id;
    const d = await grab(url, '캐릭터 상세');
    const ls = lines(d.text), i = ls.indexOf('캐릭터 상세');
    if (i < 0) continue;
    const title = ls[i + 1];
    if (!OWNER.includes(ls[i + 2])) continue; // 대표님 작품만
    works.push({ id, title, url, chats: num(ls[i + 3]), approx: approxOf(ls[i + 3]) });
    const k = ls.findIndex(s => /^댓글 \d+$/.test(s));
    if (k >= 0) cmts.push(...parseCmts(ls.slice(k), 'luna', title, id, url));
  }
  await push('luna', works, cmts);
}

// ── 젠잇: 컨텐츠 관리(총 메시지) + 대시보드 최근 댓글 + 댓글 관리
async function monGenit() {
  const p = await grab('https://genit.ai/ko/dashboard/works', '총 메시지');
  const ls = lines(p.text), works = [];
  ls.forEach((s, k) => {
    if (s !== '총 메시지') return;
    const title = ls[k - 3], vis = ls[k - 1];
    if (vis !== '공개') return;
    works.push({ id: title, title, url: 'https://genit.ai/ko/dashboard/works', chats: num(ls[k + 1]) });
  });
  const cmts = [];
  const GRE = /^\d{2}\.\d{2}\.\d{2}\s+\d{1,2}:\d{2}:\d{2}$/;
  for (const u of ['https://genit.ai/ko/dashboard', 'https://genit.ai/ko/dashboard/comments']) {
    const d = await grab(u, '댓글');
    const L = lines(d.text);
    const s0 = Math.max(0, L.indexOf('최근 컨텐츠 댓글'));
    for (let i = s0 + 3; i < L.length; i++) {
      if (!GRE.test(L[i])) continue;
      const author = L[i - 1], text = L[i - 2], work = L[i - 3];
      if (OWNER.includes(author) || !work) continue;
      cmts.push({ key: ckey('genit', work, author, text + '|' + L[i]), work, workId: work, author, text, time: L[i], url: u });
    }
  }
  await push('genit', works, cmts, works.length ? '' : (/로그인/.test(p.text || '') ? '젠잇 로그인이 풀려 있어요' : '젠잇 컨텐츠 관리를 못 읽었어요'));
}

// ── 우마이: 스튜디오 공개 작품 → 작품 상세 (대화수·댓글)
async function monUumai() {
  let st = await chrome.storage.local.get('uumaiIds');
  let ids = st.uumaiIds && st.uumaiIds.at > Date.now() - 864e5 ? st.uumaiIds.map : null;
  if (!ids || !Object.keys(ids).length) {
    const r = await grab('https://uumm.ai/create', '발행완료', 'uumaiIds');
    ids = r.ids || {};
    if (Object.keys(ids).length) await chrome.storage.local.set({ uumaiIds: { at: Date.now(), map: ids } });
  }
  if (!Object.keys(ids).length) return push('uumai', [], [], '우마이 스튜디오 작품을 못 읽었어요');
  const works = [], cmts = [];
  for (const [t, id] of Object.entries(ids)) {
    const url = 'https://uumm.ai/works/' + id;
    const d = await grab(url, '작품 상세', 'uumaiCmt');
    const ls = lines(d.text), i = ls.lastIndexOf('작품 상세');
    if (i < 0) continue;
    const title = ls[i + 1] || t;
    const k = ls.indexOf('대화', i);
    if (k > 0) works.push({ id, title, url, chats: num(ls[k + 1]), approx: approxOf(ls[k + 1]) });
    const c = ls.findIndex((s, n) => n > i && /^댓글\s*\d+$/.test(s));
    if (c > 0) cmts.push(...parseCmts(ls.slice(c), 'uumai', title, id, url));
  }
  await push('uumai', works, cmts);
}

// ── 챗플: 마이페이지 제작 캐릭터 → 작품 상세 (대화 턴수·댓글)
async function monChatple() {
  const p = await grab('https://chatple.live/profile', '제작 캐릭터');
  const ids = [...new Set((p.links || []).map(h => (h.match(/chatple\.live\/content\/(\d+)/) || [])[1]).filter(Boolean))];
  const works = [], cmts = [];
  for (const id of ids) {
    const url = 'https://chatple.live/content/' + id;
    const d = await grab(url, '댓글 \\d+건');
    const ls = lines(d.text), a = ls.findIndex(s => OWNER.includes(s));
    if (a < 0) continue; // 다른 사람 작품
    const title = ls[a - 1];
    const m = ls.indexOf('더보기', a);
    if (m > 0) works.push({ id, title, url, chats: num(ls[m + 1]), approx: approxOf(ls[m + 1]) });
    const c = ls.findIndex(s => /^댓글 \d+건$/.test(s));
    if (c > 0) cmts.push(...parseCmts(ls.slice(c), 'chatple', title, id, url));
  }
  await push('chatple', works, cmts, works.length ? '' : '챗플 작품을 못 읽었어요');
}

async function runMon() {
  if (monBusy) return '이미 확인 중이에요';
  monBusy = true;
  const done = [];
  try {
    for (const [n, f] of [['에덴', monEden], ['루나톡', monLuna], ['젠잇', monGenit], ['우마이', monUumai], ['챗플', monChatple]]) {
      try { await f(); done.push(n); } catch (e) { done.push(n + ' 실패'); }
    }
  } finally {
    monBusy = false;
    const s = await chrome.storage.session.get('monTab');
    if (s.monTab) { chrome.tabs.get(s.monTab).then(t => chrome.windows.remove(t.windowId)).catch(() => {}); await chrome.storage.session.remove('monTab'); }
  }
  return '알림 확인 — ' + done.join(' · ');
}
