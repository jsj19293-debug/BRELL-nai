// 메신저가 메신저 창(로그인해 둔 전용 프로필) 안에서 돌리는 읽기 함수. 화면에 나온 글만 읽는다.
async (mode, arg) => {
  const OWNER = ['BREll', 'BRELL', 'Brell', '브렐', 'BRELL_146046', '@BREll', '@BRELL'];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const T = () => document.body ? document.body.innerText : '';
  const waitFor = async (re, ms) => { for (let i = 0; i < (ms || 15000) / 300; i++) { if (re.test(T())) return true; await sleep(300); } return false; };
  const lines = t => String(t || '').split('\n').map(s => s.trim()).filter(Boolean);
  const num = s => { s = String(s || '').replace(/,/g, '').trim(); const m = s.match(/^([\d.]+)\s*([KkMm만천]?)$/); if (!m) return 0; return Math.round(parseFloat(m[1]) * ({ k: 1e3, K: 1e3, m: 1e6, M: 1e6, '만': 1e4, '천': 1e3 }[m[2]] || 1)); };
  const approx = s => /[KkMm만천]$/.test(String(s || '').trim());
  const h = s => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return (x >>> 0).toString(36); };
  const key = (p, w, a, t) => p + ':' + h(w + '|' + a + '|' + String(t).slice(0, 300));
  const DRE = /^(\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2}(\s+\d{1,2}:\d{2}(:\d{2})?)?|\d{2}\.\d{2}\.\d{2}\s+\d{1,2}:\d{2}(:\d{2})?|방금\s*전|\d+\s*(초|분|시간|일|주|개월|달|년)\s*전)(\s*\(수정됨\))?$/;
  const STOP = /^(답글|답글 달기|답글 접기|답글 \d+개|삭제|차단|고정|수정|신고|더보기|좋아요|\d+)$/;
  const cmts = (ls, p, work, wid, url) => {
    const out = [];
    for (let i = 1; i < ls.length; i++) {
      if (!DRE.test(ls[i])) continue;
      let a = ls[i - 1]; if (/후원$/.test(a) && i > 1) a = ls[i - 2];
      const b = [];
      for (let j = i + 1; j < ls.length && b.length < 40; j++) { if (STOP.test(ls[j]) || DRE.test(ls[j + 1] || '')) break; b.push(ls[j]); }
      if (OWNER.includes(a)) continue;
      const text = b.join('\n') || '(글 없음 · 이모티콘/그림)';
      out.push({ key: key(p, wid, a, text + '|' + ls[i].replace(/\s*\(수정됨\)/, '')), work, workId: wid, author: a, text, time: ls[i], url });
    }
    return out;
  };
  const links = re => [...new Set([...document.querySelectorAll('a[href]')].map(a => a.href))].map(u => (u.match(re) || [])[1]).filter(Boolean);
  const needLogin = () => /로그인|Sign in|Log in|회원가입/.test(T().slice(0, 3000)) && !OWNER.some(o => T().includes(o));
  const L = () => lines(T());
  // 우마이 탭·메뉴는 click()만으로는 안 눌린다 → 마우스 누름부터 차례로 보낸다
  const fire = e => { const r = e.getBoundingClientRect(), o = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0 }; e.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, pointerType: 'mouse' })); e.dispatchEvent(new MouseEvent('mousedown', o)); e.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerId: 1, pointerType: 'mouse' })); e.dispatchEvent(new MouseEvent('mouseup', o)); e.dispatchEvent(new MouseEvent('click', o)); };

  if (mode === 'luna-list') { await waitFor(/작품 \d/); return { ids: [...new Set(links(/lunatalk\.chat\/character\/detail\/(\d+)/))], login: needLogin() }; }
  if (mode === 'luna-detail') {
    await waitFor(/캐릭터 상세/);
    const ls = L(), i = ls.indexOf('캐릭터 상세');
    if (i < 0 || !OWNER.includes(ls[i + 2])) return { skip: true, login: needLogin() };
    const k = ls.findIndex(s => /^댓글 \d+$/.test(s));
    return { work: { id: arg.id, title: ls[i + 1], url: location.href, chats: num(ls[i + 3]), approx: approx(ls[i + 3]) }, cmts: k >= 0 ? cmts(ls.slice(k), 'luna', ls[i + 1], arg.id, location.href) : [] };
  }
  if (mode === 'genit-works') {
    await waitFor(/총 메시지/);
    const ls = L(), works = [];
    ls.forEach((s, k) => { if (s === '총 메시지' && ls[k - 1] === '공개') works.push({ id: ls[k - 3], title: ls[k - 3], url: location.href, chats: num(ls[k + 1]) }); });
    return { works, login: !works.length && needLogin() };
  }
  if (mode === 'genit-cmts') {
    await waitFor(/최근 컨텐츠 댓글|댓글/);
    const ls = L(), out = [], GRE = /^\d{2}\.\d{2}\.\d{2}\s+\d{1,2}:\d{2}:\d{2}$/;
    const s0 = Math.max(0, ls.indexOf('최근 컨텐츠 댓글'));
    for (let i = s0 + 3; i < ls.length; i++) {
      if (!GRE.test(ls[i])) continue;
      const a = ls[i - 1], t = ls[i - 2], w = ls[i - 3];
      if (OWNER.includes(a) || !w) continue;
      out.push({ key: key('genit', w, a, t + '|' + ls[i]), work: w, workId: w, author: a, text: t, time: ls[i], url: location.href });
    }
    return { cmts: out };
  }
  if (mode === 'uumai-ids') {
    if (!(await waitFor(/발행완료/))) return { ids: {}, login: needLogin() };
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
  if (mode === 'uumai-detail') {
    // 화면: [제목 · 기본 정보 · 업데이트 N · 댓글 N] 탭 → 기본 정보에 「대화 / 191,202」, 댓글 탭에 댓글
    if (!(await waitFor(/(^|\n)\s*기본 정보\s*\n/))) return { skip: true, login: needLogin() };
    await sleep(1200);
    let ls = L();
    // 화면 폭에 따라 옆 메뉴(홈 · 대화 …)가 같이 나오므로, 「대화 / 숫자 / 좋아요」 묶음과 「기본 정보」 탭 바로 앞 줄(제목)로 찾는다
    const k = ls.findIndex((x, n) => x === '대화' && /^[\d,.]+\s*[천만KkMm]?$/.test(ls[n + 1] || '') && ls[n + 2] === '좋아요');
    const ti = ls.indexOf('기본 정보');
    const title = arg.title || (ti > 0 ? ls[ti - 1] : '');
    const work = k > 0 && title ? { id: arg.id, title, url: location.href, chats: num(ls[k + 1]), approx: approx(ls[k + 1]) } : null;
    const tab = [...document.querySelectorAll('button[role=tab]')].find(e => /^댓글\s*\d+$/.test((e.innerText || '').trim()));
    if (!tab || arg.noCmts !== false) return { work, cmts: [] };
    fire(tab);
    await waitFor(/(^|\n)\s*등록\s*\n/, 8000);
    // 최신순으로 바꿔서 새 댓글이 위에 오게
    const sortBtn = [...document.querySelectorAll('button')].find(e => (e.innerText || '').trim() === '좋아요순');
    if (sortBtn) {
      fire(sortBtn); await sleep(800);
      const mi = [...document.querySelectorAll('[role=menuitem]')].find(e => (e.innerText || '').trim() === '최신순');
      if (mi) { fire(mi); await sleep(2500); }
    }
    ls = L();
    const UD = /^(\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.|방금(\s*전)?|\d+\s*(초|분|시간|일|주|개월|달|년)\s*전)(\s*·\s*수정됨)?$/;
    const s0 = ls.indexOf('등록'), out = [];
    for (let i = Math.max(s0, 0) + 2; i < ls.length; i++) {
      if (!UD.test(ls[i])) continue;
      let a = ls[i - 1]; if (a === '비밀댓글') a = ls[i - 2];
      const b = [];
      for (let j = i + 1; j < ls.length && b.length < 40; j++) {
        if (ls[j] === '더 보기' || ls[j] === '답글' || (/^\d+$/.test(ls[j]) && ls[j + 1] === '답글') || UD.test(ls[j + 1] || '')) break;
        b.push(ls[j]);
      }
      if (!a || OWNER.includes(a)) continue;
      const text = b.join('\n') || '(글 없음 · 이모티콘/그림)';
      // 시각이 「1일 전」처럼 날마다 바뀌므로 키에는 넣지 않는다 (같은 댓글이 새 댓글로 또 뜨지 않게)
      out.push({ key: key('uumai', arg.id, a, text), work: title, workId: arg.id, author: a, text, time: ls[i].replace(/\s*·\s*수정됨/, ''), url: location.href });
    }
    return { work, cmts: out };
  }
  if (mode === 'babe-list') {
    // 바베챗 「캐릭터 관리」: [대화량순] 아래로 「제목 / 공개·비공개 / 대화수 / 좋아요 / 대화」가 작품마다 반복된다. 대화수는 사이트가 반올림해서 보여 준다(73만).
    if (!(await waitFor(/대화량순|최신순|로그인 \/ 회원가입/))) return { works: [], login: true };
    await sleep(1500);
    const ls = L(), s = Math.max(ls.lastIndexOf('대화량순'), ls.lastIndexOf('최신순'));
    if (s < 0) return { works: [], login: true };
    const ST = ['공개', '비공개', '링크 공개', '임시 저장'], works = [];
    for (let i = s + 1; i + 2 < ls.length; i++) {
      if (!ST.includes(ls[i + 1]) || ST.includes(ls[i]) || ls[i] === '대화') continue;
      const c = ls[i + 2];
      if (!/^[\d,.]+\s*[천만KkMm]?$/.test(c)) continue;
      if (num(c) > 0) works.push({ id: ls[i], title: ls[i], url: location.origin + '/character/my', chats: num(c), approx: approx(c) });
      i += 2;
    }
    return { works, cmts: [] };
  }
  if (mode === 'chatple-list') { await waitFor(/제작 캐릭터|로그인/); return { ids: [...new Set(links(/chatple\.live\/content\/(\d+)/))], login: !/제작 캐릭터/.test(T()) }; }
  if (mode === 'chatple-detail') {
    await waitFor(/댓글 \d+건/);
    const ls = L(), a = ls.findIndex(s => OWNER.includes(s));
    if (a < 0) return { skip: true };
    const title = ls[a - 1], m = ls.indexOf('더보기', a), c = ls.findIndex(s => /^댓글 \d+건$/.test(s));
    return { work: m > 0 ? { id: arg.id, title, url: location.href, chats: num(ls[m + 1]), approx: approx(ls[m + 1]) } : null, cmts: c > 0 ? cmts(ls.slice(c), 'chatple', title, arg.id, location.href) : [] };
  }
  if (mode === 'eden') {
    const works = [], out = [];
    for (const id of arg.ids) {
      try {
        const w = await (await fetch('/api/works/' + id, { credentials: 'include' })).json();
        const o = w.work || w.data || w, title = o.title || o.name || id, url = location.origin + '/works/' + id;
        if (o.chat_count) works.push({ id, title, url, chats: Number(o.chat_count) });
        const c = await (await fetch('/api/works/' + id + '/comments', { credentials: 'include' })).json();
        const all = []; for (const x of (c.comments || [])) { all.push(x); for (const y of (x.replies || [])) all.push(y); }
        for (const x of all) { if (x.is_owner || x.user_id === arg.creator) continue; out.push({ key: 'eden:' + x.id, work: title, workId: id, author: x.user_name || x.user_handle || '?', text: x.content || '', time: x.created_at || '', url }); }
      } catch (e) {}
    }
    return { works, cmts: out };
  }
  if (mode === 'genit-find') {
    // 대시보드 작품 목록에서 제목으로 작품 주소를 찾는다
    await waitFor(/총 메시지/);
    for (const a of document.querySelectorAll('a[href*="/contents/"]')) {
      let p = a;
      for (let n = 0; n < 8 && p; n++, p = p.parentElement) if ((p.innerText || '').includes(arg.title)) return { url: a.href.split('?')[0] + '?tab=comments' };
    }
    return { err: 'notfound', login: needLogin() };
  }
  if (mode === 'reply') {
    // 댓글 밑 「답글」을 눌러 입력 칸을 열고, 글을 넣고, 등록을 누른다
    const norm = t => String(t || '').replace(/\s+/g, ' ').trim();
    const snip = norm(String(arg.text || '').split('\n')[0]).slice(0, 18);
    const vis = e => !!(e && e.offsetParent);
    await sleep(2500);
    if (arg.plat === 'uumai') {
      await waitFor(/(^|\n)\s*대화\s*\n/);
      const tab = [...document.querySelectorAll('button[role=tab]')].find(e => /^댓글\s*\d+$/.test((e.innerText || '').trim()));
      if (tab) { fire(tab); await waitFor(/(^|\n)\s*등록\s*\n/, 8000); }
      const sb = [...document.querySelectorAll('button')].find(e => (e.innerText || '').trim() === '좋아요순');
      if (sb) { fire(sb); await sleep(800); const mi = [...document.querySelectorAll('[role=menuitem]')].find(e => (e.innerText || '').trim() === '최신순'); if (mi) { fire(mi); await sleep(2500); } }
    }
    if (arg.plat === 'eden') { const t = [...document.querySelectorAll('button')].find(e => (e.innerText || '').trim() === '댓글'); if (t) { fire(t); await sleep(1500); } }
    const findBtn = () => {
      const bs = [...document.querySelectorAll('button,a,span,div')].filter(e => /^답글( 달기)?$/.test((e.innerText || '').trim()) && vis(e) && !e.querySelector('button,a'));
      for (const b of bs) {
        let p = b;
        for (let n = 0; n < 8 && p.parentElement; n++) {
          p = p.parentElement;
          const t = norm(p.innerText);
          if (t.length > 4000) break;
          if (t.includes(arg.author) && (!snip || t.includes(snip))) return b;
        }
      }
      return null;
    };
    let btn = findBtn();
    for (let k = 0; k < 6 && !btn; k++) {
      window.scrollTo(0, document.body.scrollHeight);
      const more = [...document.querySelectorAll('button,a')].find(e => /^(더보기|더 보기|댓글 더보기|더 불러오기)$/.test((e.innerText || '').trim()) && vis(e));
      if (more) fire(more);
      await sleep(1500);
      btn = findBtn();
    }
    if (!btn) return { err: needLogin() ? 'login' : 'notfound' };
    const before = new Set(document.querySelectorAll('textarea,[contenteditable=true]'));
    btn.scrollIntoView({ block: 'center' }); await sleep(300);
    fire(btn); await sleep(1500);
    let ta = [...document.querySelectorAll('textarea,[contenteditable=true]')].find(e => !before.has(e) && vis(e));
    if (!ta) {
      // 입력 칸이 미리 있던 사이트: 버튼 다음에 오는 보이는 칸
      ta = [...document.querySelectorAll('textarea,[contenteditable=true]')].filter(vis).find(e => btn.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
    }
    if (!ta) return { err: needLogin() ? 'login' : 'nobox' };
    ta.focus();
    if (ta.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, arg.reply);
      ta.dispatchEvent(new Event('input', { bubbles: true })); ta.dispatchEvent(new Event('change', { bubbles: true }));
    } else { document.execCommand('insertText', false, arg.reply); }
    await sleep(600);
    let sub = null, p = ta;
    for (let n = 0; n < 7 && p.parentElement && !sub; n++) {
      p = p.parentElement;
      sub = [...p.querySelectorAll('button,input[type=submit]')].find(e => /^(등록|답글 달기|답글 등록|답글달기|작성|댓글 등록|전송|확인)$/.test((e.innerText || e.value || '').trim()) && vis(e) && e !== btn);
    }
    if (!sub) return { err: 'nosubmit' };
    if (sub.disabled) return { err: 'disabled' };
    fire(sub); await sleep(3500);
    return { ok: true };
  }
  return { err: 'mode' };
}
