// ==UserScript==
// @name         ИИ-архитектор: конечные блокноты
// @namespace    m-reqemsal-ai/ii-arhitektor
// @version      3.24
// @description  Без Claude: каждые 30 минут смотрит, появились ли в хранилище новые выжимки; если да — кладёт их в конечные блокноты по папкам, сравнивает видео внутри разделов, затем снимает выжимку каждого видео одним вопросом сразу на русском (файл в хранилище и одна заметка на видео; английский файл делает облако) и пишет итог в хранилище (DEC-316, DEC-329, DEC-331, DEC-333).
// @match        https://notebook.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @grant        unsafeWindow
// @connect      github.com
// @connect      raw.githubusercontent.com
// @connect      api.github.com
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/m-reqemsal-ai/zapuski-ii-arhitektora/main/userscript/ii-arhitektor-bloknoty.user.js
// @downloadURL  https://raw.githubusercontent.com/m-reqemsal-ai/zapuski-ii-arhitektora/main/userscript/ii-arhitektor-bloknoty.user.js
// ==/UserScript==
// Owner's permission 2026-11-25 (DEC-333): the program calls the page's own internal commands.
// Data comes from the private repository: with a GitHub key (menu "Указать ключ GitHub") through api.github.com,
// otherwise through github.com with the signed-in browser session. Results go to
// registry/notebooklm/userscript-results/<date>-<time>.json (only with a key that may write).
// 30.11: this ONE file lives in the PUBLIC repository (no key or password inside: the GitHub key is kept in the
// browser). A loader that ran the program from the private repository was refused by the page (Google forbids running
// fetched text: trusted types and no 'unsafe-eval'), so the program is installed directly. A new version is noticed
// within two minutes: the program opens the install tab by itself, the Owner presses "Обновить" once.
(function () {
  'use strict';
  const VER = (typeof MAIN_VERSION !== 'undefined' && MAIN_VERSION) || GM_info.script.version;
  // the AI account is authuser=3 (profile Seyyid); the page may open as /u/3/... or as /?authuser=3 (Owner, 29.11)
  if (!/^\/u\/3(\/|$)/.test(location.pathname) && new URLSearchParams(location.search).get('authuser') !== '3') return;
  const REPO = 'm-reqemsal-ai/ii-arhitektor', MANIFEST = 'registry/notebooklm/userscript-manifest.json';
  const CTX = [2, null, [1], [1, null, null, null, null, null, null, null, null, null, [1, 3]]];
  const W = () => unsafeWindow.WIZ_global_data;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const human = () => sleep(1500 + Math.random() * 2500);
  const today = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);   // Baku date
  let LOG = [], RUNNING = false, STOP = false, STARTING = false;
  // 3.13: the lane of this tab ('' = lane 1, '1' = lane 2, ...) and the number of lanes of the running run
  let SUF = '', LANES = 1, RUN_WHY = '';
  // 3.14: Claude can pause the program from the repository (manifest "pause": true) without reaching the tab;
  // a run started by the button ignores that pause
  let PZ = { at: 0, on: false };
  async function remotePause() {
    if (Date.now() - PZ.at > 60000) { try { PZ = { at: Date.now(), on: !!JSON.parse(await gh(MANIFEST)).pause }; } catch (_) { PZ.at = Date.now(); } }
    return PZ.on;
  }
  // 3.16 Owner 1.12: work as fast as possible even when the NotebookLM limit runs out; then wait for its reset. A limit
  // answer is never the video's fault: no failed try, no halt - the run stops and the next check (30 min) tries again.
  const LIMIT_RE = /(достигл\w*|исчерпа\w*|превыш\w*|reached|exceeded|hit)[^\n]{0,60}(лимит\w*|limit\w*)|(лимит\w*|limit\w*)[^\n]{0,40}(исчерпа\w*|достигнут\w*|reached|exceeded)/i;
  // 3.17: the video id of a note entry (the note text carries the video link or the id field)
  const noteYt = x => { const t = JSON.stringify(x); return (/watch\?v=([\w-]{11})/.exec(t) || /id: \\"([\w-]{11})\\"/.exec(t) || [])[1] || ''; };
  const noteId = (x, nb) => { const id = (JSON.stringify(x).match(UUID) || [])[0]; return id && id !== nb ? id : ''; };
  function limitText() {
    const ms = document.querySelectorAll('chat-message'), m = ms[ms.length - 1], mt = m ? m.innerText : '';
    const pop = [...document.querySelectorAll('.mat-mdc-snack-bar-label,simple-snack-bar,[role=alert],mat-dialog-container')].map(e => e.innerText).join('\n');
    const x = (mt.length < 1500 && LIMIT_RE.exec(mt)) || LIMIT_RE.exec(pop);   // a real extract is long and may name limits
    return x ? x[0].slice(0, 160) : '';
  }
  // 3.19: a tab opened before an update keeps running the old code; the newest version that started anywhere writes
  // its number, and an older running copy sees it between steps and reloads (the work continues where it stopped)
  const verGt = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  if (verGt(VER, GM_getValue('liveVer', '0'))) GM_setValue('liveVer', VER);
  async function checkHold() {   // between steps: a pause set in any tab or in the repository stops this run
    if (STOP) return true;
    if (verGt(GM_getValue('liveVer', '0'), VER)) { L('установлена новая версия ' + GM_getValue('liveVer', '') + ' — перезагрузка вкладки'); GM_setValue('lock' + SUF, '{}'); location.reload(); STOP = true; return true; }
    if (GM_getValue('hold', 0) || (RUN_WHY !== 'кнопка' && await remotePause())) { STOP = true; L('пауза: остановлено после текущего шага; запуск — кнопкой «Обновить блокноты»'); }
    return STOP;
  }

  // ---------- panel ----------
  // Owner 2026-11-30: the panel was hard to read (pale text on white) and in the way. Dark panel, large bright text,
  // can be dragged by its title at any time and folded; the last place is remembered. Owner: blue is forbidden, green is wanted.
  const box = document.createElement('div');
  const pos = JSON.parse(GM_getValue('panelPos', '{"left":12,"top":80}'));
  box.style.cssText = 'position:fixed;z-index:99999;background:#16241b;color:#f5f5f4;border:2px solid #22c55e;border-radius:10px;padding:8px 10px;width:360px;font:14px/1.45 Arial,sans-serif;box-shadow:0 4px 14px #0006';
  box.style.left = pos.left + 'px'; box.style.top = pos.top + 'px';
  // the page requires TrustedHTML: build the panel from elements, never innerHTML (1.1 stopped here)
  const el = (tag, props) => Object.assign(document.createElement(tag), props || {});
  const bs = 'background:#22c55e;color:#052e16;border:0;border-radius:6px;padding:4px 10px;font:bold 13px Arial,sans-serif;cursor:pointer;margin-left:6px';
  const head = el('div'); head.style.cssText = 'display:flex;align-items:center;cursor:move;user-select:none';
  const ttl = el('b', { textContent: 'ИИ-архитектор' }); ttl.style.cssText = 'flex:1;color:#86efac;font-size:15px';
  const bRun = el('button', { id: 'iiaRun', textContent: 'Обновить блокноты' }), bStop = el('button', { id: 'iiaStop', textContent: 'Стоп' }), bFold = el('button', { textContent: '–' });
  [bRun, bStop, bFold].forEach(b => { b.style.cssText = bs; }); bStop.style.background = '#fca5a5';
  head.append(ttl, bRun, bStop, bFold); box.append(head);
  const logEl = el('div', { id: 'iiaLog' }); logEl.style.cssText = 'max-height:220px;overflow:auto;margin-top:8px;white-space:pre-wrap;color:#f5f5f4;background:#0c1810;border-radius:6px;padding:6px'; box.append(logEl);
  const fold = f => { logEl.style.display = f ? 'none' : 'block'; bFold.textContent = f ? '+' : '–'; GM_setValue('panelFold', f ? 1 : 0); };
  fold(!!GM_getValue('panelFold', 0)); bFold.onclick = () => fold(logEl.style.display !== 'none');
  head.onmousedown = e => {
    if (e.target.tagName === 'BUTTON') return;
    const dx = e.clientX - box.offsetLeft, dy = e.clientY - box.offsetTop;
    const mv = m => { box.style.left = Math.max(0, m.clientX - dx) + 'px'; box.style.top = Math.max(0, m.clientY - dy) + 'px'; };
    const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); GM_setValue('panelPos', JSON.stringify({ left: box.offsetLeft, top: box.offsetTop })); };
    document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
  };
  document.body.appendChild(box);
  const show = () => { box.querySelector('#iiaLog').textContent = LOG.slice(-25).join('\n'); };
  let LAST = Date.now();   // last sign of life of a run in THIS tab
  const L = m => { LOG.push(new Date().toTimeString().slice(0, 5) + ' ' + m); if (RUNNING) { LAST = Date.now(); GM_setValue('prog' + SUF, LAST); GM_setValue('sharedLog' + SUF, JSON.stringify([VER + (document.hidden ? ', скрытая вкладка' : ', видимая вкладка') + ', открыта ' + new Date(performance.timeOrigin).toTimeString().slice(0, 5)].concat(LOG.slice(-30)))); } show(); console.log('[iia]', m); };
  // 2.81: the log of the running tab is shared, so any other notebook tab shows where the run is (checked as text, without screenshots)
  const otherLog = () => { try { const out = [];
    for (const x of ['', '1', '2', '3', '4', '5']) {   // 3.13: every lane that works now (lane 1 always, as before)
      if (RUNNING && x === SUF) continue;
      if (x && Date.now() - +GM_getValue('prog' + x, 0) > 20 * 60000) continue;
      const a = JSON.parse(GM_getValue('sharedLog' + x, '[]')); if (a.length) out.push((x ? 'дорожка ' + (+x + 1) + ', ' : '') + 'версия ' + a[0] + ': ' + a.slice(-8).join(' | '));
    } return out.join(' ‖ '); } catch (_) { return ''; } };
  // 3.14 Owner 1.12: «Стоп» in ANY tab is a pause for every tab (also after a reload) until «Обновить блокноты»
  box.querySelector('#iiaRun').onclick = () => { GM_setValue('hold', 0); L('пауза снята'); run('кнопка'); };
  box.querySelector('#iiaStop').onclick = () => { STOP = true; GM_setValue('hold', 1); L('остановка… пауза до нажатия «Обновить блокноты»'); };
  GM_registerMenuCommand('Указать ключ GitHub', () => {
    const k = prompt('Ключ GitHub (fine-grained, хранилище ii-arhitektor, Contents: read and write). Пусто — убрать ключ.', '');
    if (k !== null) { GM_setValue('ghKey', k.trim()); alert(k.trim() ? 'Ключ сохранён.' : 'Ключ убран.'); }
  });
  GM_registerMenuCommand('Обновить блокноты сейчас', () => run('меню'));

  // ---------- GitHub ----------
  function req(o) {
    return new Promise((res, rej) => GM_xmlhttpRequest(Object.assign({ timeout: 60000, onload: r => res(r), onerror: e => rej(new Error('сеть')), ontimeout: () => rej(new Error('время')) }, o)));
  }
  async function gh(path) {
    const key = GM_getValue('ghKey', '');
    const r = key
      ? await req({ method: 'GET', url: `https://api.github.com/repos/${REPO}/contents/${encodeURI(path)}?ref=main`, headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github.raw' } })
      : await req({ method: 'GET', url: `https://github.com/${REPO}/raw/main/${encodeURI(path)}` });
    if (r.status !== 200) throw new Error('GitHub ' + r.status + ' ' + path);
    return r.responseText;
  }
  async function ghPut(path, text, msg) {
    const key = GM_getValue('ghKey', ''); if (!key) return false;
    const b64 = btoa(unescape(encodeURIComponent(text)));
    let sha;   // an existing file (a redo) is replaced: GitHub needs its current version id
    const g = await req({ method: 'GET', url: `https://api.github.com/repos/${REPO}/contents/${encodeURI(path)}?ref=main`, headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github+json' } });
    if (g.status === 200) sha = JSON.parse(g.responseText).sha;
    const r = await req({ method: 'PUT', url: `https://api.github.com/repos/${REPO}/contents/${encodeURI(path)}`, headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }, data: JSON.stringify(Object.assign({ message: msg, content: b64, branch: 'main' }, sha ? { sha } : {})) });
    return r.status === 201 || r.status === 200;
  }

  // ---------- notebook page commands ----------
  async function rpc(id, args) {
    const w = W(); if (!w) throw new Error('страница не готова');
    // 28.11: Google answers 400 when the command comes from the notebook list page; send it as from the notebook page
    const nbId = (JSON.stringify(args).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/) || [])[0];
    const sp = location.pathname.includes('/notebook/') || !nbId ? location.pathname : '/u/3/notebook/' + nbId;
    const u = '/u/3/_/LabsTailwindUi/data/batchexecute?rpcids=' + id + '&source-path=' + encodeURIComponent(sp) + '&bl=' + encodeURIComponent(w.cfb2h) + '&f.sid=' + w.FdrFJe + '&hl=ru&authuser=3&_reqid=' + (Math.floor(Math.random() * 900000) + 100000) + '&rt=c';
    const body = 'f.req=' + encodeURIComponent(JSON.stringify([[[id, JSON.stringify(args), null, 'generic']]])) + '&at=' + encodeURIComponent(w.SNlM0e) + '&';
    for (let t = 1; t <= 3; t++) {
      try {
        const x = await (await fetch(u, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body })).text();
        const line = x.split('\n').find(l => l.startsWith('[["wrb.fr"')); if (!line) throw new Error('нет ответа');
        const a = JSON.parse(line)[0]; if (a[2] == null) throw new Error('ошибка ' + JSON.stringify(a[5]));
        return JSON.parse(a[2]);
      } catch (e) { if (t === 3) throw e; await sleep(5000 * t); }
    }
  }
  const ytOf = s => (JSON.stringify(s[2]).match(/watch\?v=([\w-]{11})/) || [])[1] || ((s[1] || '').match(/watch\?v=([\w-]{11})/) || [])[1];
  async function sources(nb) { const p = await rpc('rLM1Ne', [nb, null, [2], null, 0]); return ((p && p[0] && p[0][1]) || []).map(s => ({ sid: s[0][0], yt: ytOf(s), st: (s[3] || [])[1], title: typeof s[1] === 'string' ? s[1] : '' })); }
  async function labels(nb) { const p = await rpc('I3xc3c', [CTX, nb]); return ((p && p[0]) || []).map(l => ({ name: l[0], sids: (l[1] || []).map(x => x[0]), id: l[2] })); }
  const unselect = nb => rpc('LQhfEb', [CTX, nb, [null, [null, null, null, [[[1, 2], [2, 2]]]]], [['notebook_lm_state.selection_state']]]);

  // put missing videos and ready texts into the notebook, then into their folders
  async function fill(B, nb, rep) {
    let have = await sources(nb); const haveYt = new Set(have.map(s => s.yt).filter(Boolean));
    const all = B.sections.flatMap(s => s.videos);
    // the bundle is the truth: a video dropped from the registry (a repeat, a refused video) leaves the notebook too
    const inBundle = new Set(all.map(v => v.yt)), extra = have.filter(s => s.yt && !inBundle.has(s.yt));
    if (extra.length) { await rpc('tGMBJ', [extra.map(s => [s.sid]), CTX]); rep.removed = (rep.removed || 0) + extra.length; await human(); }
    const yt = all.filter(v => v.kind === 'yt' && !haveYt.has(v.yt));
    for (let i = 0; i < yt.length && !STOP; i += 20) {
      await rpc('izAoDd', [yt.slice(i, i + 20).map(v => [null, null, null, null, null, null, null, ['https://www.youtube.com/watch?v=' + v.yt], null, null, 1]), nb, CTX]); await human();
    }
    // Owner 2026-11-29: a text rewritten by a stronger model replaces the old one (first sight = what is in the notebook now)
    const rec = JSON.parse(GM_getValue('txtVer', '{}')), rep2 = JSON.parse(GM_getValue('txtReplaced', '{}'));
    const stale = all.filter(v => v.kind === 'text' && v.ready && haveYt.has(v.yt) && (rec[v.yt] === undefined ? ((rec[v.yt] = v.ver || ''), false) : rec[v.yt] !== (v.ver || '')));
    GM_setValue('txtVer', JSON.stringify(rec));
    if (stale.length) {
      const st = new Set(stale.map(v => v.yt));
      await rpc('tGMBJ', [have.filter(s => st.has(s.yt)).map(s => [s.sid]), CTX]); await human();
      stale.forEach(v => { haveYt.delete(v.yt); rep2[v.yt] = (rep2[v.yt] || 0) + 1; }); GM_setValue('txtReplaced', JSON.stringify(rep2));
      rep.replaced = (rep.replaced || 0) + stale.length;
    }
    const tx = all.filter(v => v.kind === 'text' && v.ready && !haveYt.has(v.yt));
    for (const v of tx) {
      if (STOP) break;
      v.text = (await gh(v.file)).trim();
      await rpc('izAoDd', [[[null, [v.title, v.text], null, null, null, null, null, null, null, null, 1]], nb, CTX]); rep.added++; rec[v.yt] = v.ver || ''; GM_setValue('txtVer', JSON.stringify(rec)); await human();
    }
    rep.added += yt.length;
    for (let i = 0; i < 60 && !STOP; i++) { have = await sources(nb); if (!have.some(s => s.st === 1 || s.st == null)) break; await sleep(10000); }
    rep.refused.push(...have.filter(s => s.st === 3).map(s => s.yt));
    const sidOf = {}; have.filter(s => s.st !== 3 && s.yt).forEach(s => { sidOf[s.yt] = s.sid; });
    const lab = await labels(nb), byName = {}; lab.forEach(l => { byName[l.name] = l; });
    for (const s of B.sections) {
      if (STOP) break;
      const want = s.videos.map(v => sidOf[v.yt]).filter(Boolean); if (!want.length) continue;
      const ex = byName[s.label];
      if (!ex) { await rpc('agX4Bc', [CTX, nb, null, want, null, [[s.label], want]]); await human(); }
      else { const add = want.filter(x => !ex.sids.includes(x)); if (add.length) { await rpc('le8sX', [CTX, nb, ex.id, [[null, add.map(x => [x])]]]); await human(); } }
    }
    await unselect(nb);
    B._titles = {}; have.forEach(s => { if (s.yt) B._titles[s.yt] = s.title; });
    return sidOf;
  }

  // ---------- comparison in the notebook chat (only the section's videos selected) ----------
  const Q = 'Сравни по содержанию только выбранные источники: это видео YouTube и тексты-выжимки видео без речи (у текста в названии есть ссылка на видео). Какие источники только мелко повторяют другой выбранный источник и не дают нового? Для каждого такого источника выведи одну строку таблицы: название источника целиком | не полезно | название источника, который оставить, целиком | причина в пять слов. Названия пиши целиком, без сокращений. Если повторов нет, напиши только: повторов нет.';
  const btn = f => [...document.querySelectorAll('button')].find(f);
  const chat = () => [...document.querySelectorAll('textarea')].find(x => /Поле для запросов|Задайте вопрос/.test((x.getAttribute('aria-label') || '') + (x.placeholder || '')));
  const labelBox = name => { const p = [...document.querySelectorAll('mat-expansion-panel')].find(p => (p.querySelector('.label-name') || {}).textContent === name); return p && p.querySelector('input[type=checkbox]'); };
  async function clearChat() {
    const mb = btn(b => b.getAttribute('aria-label') === 'Настройки блокнота'); if (!mb) return; mb.click(); await sleep(900);
    const it = [...document.querySelectorAll('.mat-mdc-menu-item,[role=menuitem]')].find(e => /Удалить историю чата/.test(e.innerText));
    if (!it) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return; }
    it.click();
    for (let i = 0; i < 14; i++) { const d = [...document.querySelectorAll('mat-dialog-container')].find(x => /историю чата/.test(x.innerText)); const b = d && [...d.querySelectorAll('button')].find(b => /^\s*Удалить\s*$/.test(b.innerText)); if (b) { b.click(); await sleep(2500); return; } await sleep(500); }
  }
  async function openNotebook(nb) {
    if (location.pathname.endsWith(nb)) return;
    history.pushState({}, '', '/u/3/notebook/' + nb + '?authuser=3'); unsafeWindow.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    for (let i = 0; i < 30; i++) { await sleep(1000); if (document.querySelectorAll('mat-expansion-panel').length && chat()) break; }
    await sleep(3000);
  }
  // Owner 30.11: 2 sources ticked on the left, but the answer used 3. A kept note is listed with the sources and is
  // ticked by itself, so it slipped into the next question. Before every question: untick everything with the page's
  // own "select all" box (tick all, then untick all), then tick only the section folder.
  // Owner's screenshot 30.11 16:29: three NOTES stayed ticked ("5 источников") - the "select all" box does not cover the
  // notes listed below the sources, so every kept note slipped into the next questions. Now every ticked box of the
  // list (folders, sources, notes) is unticked one by one and the result is checked: nothing may stay ticked.
  const isAll = c => /Выбрать все|Select all/i.test((c.getAttribute('aria-label') || '') + ((c.closest('label,div') || {}).innerText || '').slice(0, 60));
  const listBoxes = () => [...document.querySelectorAll('input[type=checkbox]')].filter(c => !isAll(c));
  const folderBoxes = () => new Set([...document.querySelectorAll('mat-expansion-panel')].map(p => p.querySelector('input[type=checkbox]')).filter(Boolean));
  async function untickAll() {
    const all = [...document.querySelectorAll('input[type=checkbox]')].find(isAll);
    if (all) { if (all.checked || all.indeterminate) { all.click(); await sleep(1500); } if (all.checked) { all.click(); await sleep(1500); } }
    for (let k = 0; k < 5; k++) {
      const on = listBoxes().filter(b => b.checked || b.indeterminate); if (!on.length) return true;
      for (const b of on.reverse()) { if (b.checked || b.indeterminate) { b.click(); await sleep(700); } }
      await sleep(1000);
    }
    if (listBoxes().some(b => b.checked)) throw new Error('галочки не снялись');
    return true;
  }
  // ticked sources and notes that are not folder boxes
  const tickedItems = () => { const f = folderBoxes(); return listBoxes().filter(b => b.checked && !f.has(b)); };
  async function ask(label) {
    await untickAll();
    const c = labelBox(label); if (!c) throw new Error('нет папки');
    if (!c.checked) { c.click(); await sleep(2500); }
    await clearChat();
    const t = chat(); t.focus();
    Object.getOwnPropertyDescriptor(unsafeWindow.HTMLTextAreaElement.prototype, 'value').set.call(t, Q);
    t.dispatchEvent(new Event('input', { bubbles: true })); await sleep(1000);
    const sb = btn(b => /arrow_upward|arrow_forward/.test(b.innerText) && !b.disabled && b.closest('form,.query-box,chat-panel,section'));
    if (!sb) throw new Error('нет кнопки отправки');
    const old = new Set(document.querySelectorAll('chat-message'));
    sb.click(); await sleep(4000);
    // A "stop" button can stay on the page after the answer (found 28.11), so it is not used.
    let lm = null; try { lm = await waitDone(() => { const ms = [...document.querySelectorAll('chat-message')].filter(m => !old.has(m)); return ms.length ? ms[ms.length - 1] : null; }); } catch (_) {}
    const rows = lm ? [...lm.querySelectorAll('tr')].map(tr => [...tr.querySelectorAll('td,th')].map(td => td.innerText.replace(/\s+/g, ' ').trim())) : [];
    const c2 = labelBox(label); if (c2 && c2.checked) { c2.click(); await sleep(1500); }
    if (!lm) throw new Error('ответ не дождалась');
    return rows.filter(r => r.length >= 2 && /не полезно/i.test(r[1] || ''));
  }


  // ---------- extract of every video (Owner 2026-11-29: after ALL videos of the topic are in and compared) ----------
  // One question per video, so that one answer = one note (DEC-316: one note per video, notes only for the Owner).
  // Only the video's section folder is selected (notes are never selected), the chat is cleared before each question.
  // 3.19 DEC-338 (Owner 1.12): ONE question per video, the answer is the Russian extract itself (file + note); the English
  // file for the library is translated from it by free Gemini in the cloud (programs/knowledge/translate_ru.py)
  const XTPL = (v, title, topicRu) => 'Задание: напиши максимально подробную выжимку на РУССКОМ языке по ОДНОМУ источнику этого блокнота: источник с названием точно «' + title + '» (видео YouTube, id ' + v.yt + '). Используй только этот источник, другие не примешивай. Без воды; сохрани каждый нюанс, число, инструмент, цену, промпт, настройку и шаг. Названия платформ, инструментов и моделей, а также промпты и код оставь как в источнике. Факт, взятый только из видео, — сигнал: помечай его [СИГНАЛ]; факты, которые могут устареть, помечай [МОЖЕТ УСТАРЕТЬ]. Если этого источника нет среди выбранных, ответь только словом NOT-IN-NOTEBOOK.\n' +
    'Формат: в начале служебный блок между двумя строками "---" с полями (названия полей латиницей, ровно как здесь): id: "' + v.yt + '", title (точное название видео, без перевода), channel, published (ГГГГ-ММ-ДД), confirmed_on: "' + today() + '", topic: "' + topicRu + '", usefulness_roles (список, на английском), ai_in_video (yes|no), taken_from: "' + (v.kind === 'text' ? 'screen' : 'speech') + '", shelf_life (evergreen|months|weeks), status: "current", note_name_ru (русское название заметки этого видео, не длиннее 70 знаков, не повторяющееся у других видео: назови конкретную платформу или инструмент, способ и, если есть, результат или число, например "Etsy: ИИ-раскраски через Printify, 1000 $ в месяц"; никогда общие фразы вроде "Заработок на ИИ" или "ИИ-бизнес"); затем строка "> ПРАВИЛО СИГНАЛА: факт, взятый только из видео, — сигнал, а не подтверждённый факт."; затем разделы строго в таком порядке, каждый заголовком: ## Суть; ## Факты и числа; ## Инструменты и модели; ## Пошагово; ## Промпты, настройки, код с экрана; ## Ограничения и ошибки; ## Идеи услуг — МИРОВОЙ РЫНОК (отдельная строка, начинающаяся словами "Заметка АЗ:", только если это прямо касается Азербайджана); ## Что проверить на практике.';
  // the answer as markdown: headings, lists and tables survive (innerText would lose the "##" marks)
  function toMd(node) {
    const c = node.cloneNode(true); c.querySelectorAll('button,mat-icon,.citation-marker,sup').forEach(x => x.remove());
    const out = [];
    // a detached copy has no layout, so innerText would equal textContent and lose line breaks: walk the text ourselves
    const txt = e => [...e.childNodes].map(n => n.nodeType === 3 ? n.textContent : n.nodeType !== 1 ? '' : n.tagName === 'BR' ? '\n' : txt(n) + (/^(P|DIV|LI|TR|H[1-6])$/.test(n.tagName) ? '\n' : '')).join('');
    const walk = e => {
      for (const n of e.childNodes) {
        if (n.nodeType === 3) { const t = n.textContent.replace(/\s+/g, ' '); if (t.trim()) out.push({ inl: t }); continue; }
        if (n.nodeType !== 1) continue;
        const tg = n.tagName;
        if (/^H[1-6]$/.test(tg)) out.push({ blk: '#'.repeat(Math.max(2, +tg[1])) + ' ' + txt(n).replace(/\s+/g, ' ').trim() });
        else if ((tg === 'P' || tg === 'DIV') && n.children.length === 1 && /^(STRONG|B)$/.test(n.children[0].tagName) && txt(n).trim() === txt(n.children[0]).trim() && txt(n).trim().length < 80) out.push({ blk: '## ' + txt(n).replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '') });
        else if (tg === 'P') out.push({ blk: txt(n).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim() });
        else if (tg === 'LI') out.push({ blk: '- ' + txt(n).replace(/\s+/g, ' ').trim() });
        else if (tg === 'TR') out.push({ blk: '| ' + [...n.children].map(td => txt(td).replace(/\s+/g, ' ').trim()).join(' | ') + ' |' });
        else if (tg === 'PRE') out.push({ blk: '```\n' + n.textContent.trim() + '\n```' });
        else if (tg === 'HR') out.push({ blk: '---' });
        else if (tg === 'BR') out.push({ inl: '\n' });
        else walk(n);
      }
    };
    walk(c);
    let md = '', line = '';
    for (const o of out) { if (o.blk !== undefined) { if (line.trim()) md += line.trim() + '\n\n'; line = ''; md += o.blk + '\n\n'; } else line += o.inl; }
    if (line.trim()) md += line.trim() + '\n';
    // a front matter rendered as text: put the "---" fences back around the field lines
    return md.replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }
  // 30.11: the copied markup glued headings to text. The text as it is SEEN (innerText of the live message keeps every
  // line break) is cleaner; the known section names are then put on their own lines as "##" headings.
  const SECTIONS = ['Суть', 'Факты и числа', 'Инструменты и модели', 'Пошагово', 'Промпты, настройки, код с экрана', 'Ограничения и ошибки', 'Идеи услуг — МИРОВОЙ РЫНОК', 'Что проверить на практике'];   // 3.19: Russian extract
  function liveMd(lm) {
    // 3.22: the notebook's follow-up offer (💡) and suggested questions after the answer are not part of the extract
    let t = lm.innerText.split(/\n[ \t]*(?:💡[^\n]*\n[ \t]*)?keep_pin[ \t]*\n/)[0].replace(/\n[ \t]*more_horiz[ \t]*\n(?=[.,;:!?)])/g, '').split('\n').filter(x => !/^\s*(Сохранить в заметке|content_copy|thumb_up|thumb_down|more_vert|more_horiz|keep|bookmark|\d{1,3})\s*$/.test(x)).join('\n');
    for (const n of SECTIONS) {
      const e = n.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
      t = t.replace(new RegExp('\\n?[ \\t]*(?:#+[ \\t]*)?' + e + '[ \\t]*(?:\\n|(?=[A-ZА-ЯЁ0-9\\-*•]))', 'i'), '\n\n## ' + n + '\n');
    }
    t = t.replace(/(\S)[ \t]*\n[ \t]*([.,;:])[ \t]*(?=\n|$)/g, '$1$2').replace(/(\S)[ \t]*\n[ \t]*([.,;:]) (?=\S)/g, '$1$2 ');   // 3.19: a citation number was cut, its full stop stood alone
    t = t.replace(/^\s*---\s*\n+/, '---\n').replace(/\n{3,}/g, '\n\n');
    return fixHead(t).trim() + '\n';
  }
  // 1.12: stored extracts began with the page's "Thoughts / expand_more" header and the front matter came as one line
  // without "---" (the page renders it as a paragraph). Drop the header and rebuild the front matter field by field.
  const HEAD_KEYS = ['id', 'title', 'channel', 'published', 'confirmed_on', 'topic', 'usefulness_roles', 'ai_in_video', 'taken_from', 'shelf_life', 'status', 'note_name_ru'];
  function fixHead(t) {
    t = t.replace(/^\s*(?:Thoughts|Мысли|Размышления)\s*\n(?:[^\n]*\n){0,80}?\s*expand_(?:more|less)\s*\n/, '').replace(/^(?:\s*(?:Thoughts|Мысли|Размышления|expand_more|expand_less)\s*\n)+/, '');
    const cut = t.search(/\n\s*(?:>\s*(?:SIGNAL RULE|ПРАВИЛО СИГНАЛА)|##\s)/); if (cut < 0) return t;
    let h = t.slice(0, cut).replace(/^\s*---\s*$/gm, ' ').replace(/\s+/g, ' ').trim();
    h = h.replace(/^-{3,}\s*/, '').replace(/\s*-{3,}$/, '');   // 3.19: fences glued to the field line
    if (!/^id:\s/.test(h)) return t;
    let sig = ''; h = h.replace(/\s*>?\s*((?:SIGNAL RULE|ПРАВИЛО СИГНАЛА):.*)$/, (m, x) => { sig = '> ' + x.trim() + '\n'; return ''; });
    h = h.replace(new RegExp('\\s+(?=(?:' + HEAD_KEYS.join('|') + '):\\s)', 'g'), '\n');
    h = h.replace(/^usefulness_roles:\s*(.+)$/m, (m, v) => { const a = v.match(/"[^"]*"/g); return a && !/^\[/.test(v) ? 'usefulness_roles: [' + a.join(', ') + ']' : m; });
    return '---\n' + h + '\n---\n' + sig + t.slice(cut).replace(/^\n+/, '\n');
  }
  function checkExtract(md, v) {
    if (/NOT-IN-NOTEBOOK/.test(md) && md.length < 400) return 'нет в блокноте';
    if (/не могу вам ответить|can't answer|cannot answer/i.test(md) && md.length < 600) return 'отказ';
    if (!md.includes(v.yt)) return 'нет id видео';
    if (!/Суть/i.test(md) || !/Факты и числа/i.test(md)) return 'нет разделов';
    if (md.length < 1500) return 'слишком коротко';
    if ((md.match(/[А-Яа-яЁё]/g) || []).length < 800) return 'не на русском';   // 3.19: the answer is the Russian extract
    return '';
  }
  // 21.11: after saving, the note window opens and the chat field disappears - go back to the chat
  async function backToChat() {
    for (let i = 0; i < 6 && !chat(); i++) {
      const back = btn(b => /arrow_back|Назад/.test(b.innerText + (b.getAttribute('aria-label') || '')));
      const tab = [...document.querySelectorAll('[role=tab],button')].find(b => /^\s*Чат\s*$/.test(b.innerText));
      (back || tab) ? (back || tab).click() : document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(2000);
    }
  }
  // only the button of THIS answer is pressed: nothing but an extract ever goes into the notes (DEC-316).
  // Owner 30.11: the note opened but vanished when folded - it was never kept. Now the note is CHECKED: since 21.11 notes
  // are listed with the sources, so their number must grow by one. Several ways to finish the save are tried in turn,
  // the page around the note is stored in the repository for analysis, and the way that worked goes to the report.
  const nbNow = () => (location.pathname.match(/notebook\/([0-9a-f-]{36})/) || [])[1];
  const countAll = async nb => { const p = await rpc('rLM1Ne', [nb, null, [2], null, 0]); return ((p && p[0] && p[0][1]) || []).length; };
  // 30.11 evening, version 2.50 stopped: "note not saved" twice, yet the Owner's screenshot shows the notes ARE kept.
  // Cause: rLM1Ne lists only sources, a note never changes its number. Now three independent counts are taken and any
  // growth means the note is kept: page sources (rLM1Ne), page notes (cFji9) and the tick boxes of the left column
  // (a new note appears there with its own box, Owner 30.11). The first saves store all counts for analysis.
  const countNotes = async nb => { try { const p = await rpc('cFji9', [nb]); return Array.isArray(p && p[0]) ? p[0].length : -1; } catch (_) { return -1; } };
  const countBoxes = () => document.querySelectorAll('input[type=checkbox]').length;
  async function counts(nb) { return { src: nb ? await countAll(nb).catch(() => -1) : -1, notes: nb ? await countNotes(nb) : -1, boxes: countBoxes() }; }
  const grewFrom = (a, b) => (b.src > a.src && a.src >= 0) || (b.notes > a.notes && a.notes >= 0) || b.boxes > a.boxes;
  async function saveNote(lm, yt) {
    const nb = nbNow(); const c0 = await counts(nb); const n0 = c0.src; const seen = [];
    const sv = [...lm.querySelectorAll('button')].find(b => /Сохранить в заметке|Save to note/i.test(b.innerText + (b.getAttribute('aria-label') || '')));
    if (!sv) return { ok: false, how: 'нет кнопки' };
    sv.click();
    const grew = async () => { for (let i = 0; i < 6; i++) { await sleep(2500); const c = await counts(nb); seen.push(c); if (grewFrom(c0, c)) return true; } return false; };
    let how = '';
    if (await grew()) how = 'сразу';
    else {
      // store the page around the note once, for analysis
      try { const area = [...document.querySelectorAll('note-editor,.note-editor,[class*=note],studio-panel,[class*=studio]')].map(e => e.outerHTML).join('\n').slice(0, 30000);
        await ghPut('registry/notebooklm/extract-debug/note-' + yt + '.html', area || document.body.innerHTML.slice(0, 30000), 'Заметка: разбор ' + yt); } catch (_) {}
      const fin = btn(b => /^\s*(Сохранить|Готово|Save|Done)\s*$/i.test(b.innerText) || /^(Сохранить|Готово|Save|Done)$/i.test(b.getAttribute('aria-label') || ''));
      if (fin) { fin.click(); if (await grew()) how = 'кнопка ' + fin.innerText.trim(); }
    }
    await backToChat();
    if (!how) { const c = await counts(nb); seen.push(c); if (grewFrom(c0, c)) how = 'после возврата'; }
    const dn = +GM_getValue('noteDiag', 0);
    if (dn < 3 || !how) { GM_setValue('noteDiag', dn + 1);
      try { await ghPut('registry/notebooklm/extract-debug/note-check-' + yt + '.json', JSON.stringify({ version: VER, yt, how, before: c0, after: seen }, null, 1), 'Заметка: проверка ' + yt); } catch (_) {} }
    return { ok: !!how, how: how || 'не сохранилась', n0 };
  }
  // send one question in the open chat and wait for the whole answer (its action row stays unchanged for 12 s)
  // Owner 2026-11-30: answers are written in seconds, but the program waited ~10 minutes. The old test needed the
  // visible text "Сохранить в заметке" AND an unchanged visible length; one of them did not settle. Now: the message has
  // its save button (searched in the markup, visible or not) and its text without digits stayed the same for 3 checks
  // 2 s apart. The time of every wait goes to the report (waits) to see it in the repository.
  const WAITS = [];
  async function waitDone(pick) {
    const t0 = Date.now(); let lm = null, last = null, same = 0;
    // 1.12 (record of a hang): the tab was hidden, Chrome slowed its timers to about one a minute, and the limit counted
    // turns, not time - so "10 minutes" grew to hours while the finished answer stood on the page. Now: a time limit,
    // a finished answer is recognised at once by the follow-up question chips under it, and a log line every 2 minutes.
    let said = t0, has = false, sug = false;
    while (Date.now() - t0 < 10 * 60000) {
      await sleep(2000);
      if (Date.now() - said > 120000) { said = Date.now(); L('жду ответ ' + Math.round((said - t0) / 1000) + ' с' + (document.hidden ? ', вкладка скрыта' : '') + (lm ? (has ? ', кнопка заметки есть' : '') + (sug ? ', подсказки есть' : '') : ', нового ответа нет')); }
      lm = pick(); if (!lm) { same = 0; continue; }
      const t = lm.textContent;
      has = /Сохранить в заметке/.test(t) || [...lm.querySelectorAll('button,[aria-label]')].some(b => /Сохранить в заметке|Save to note/i.test((b.getAttribute('aria-label') || '') + b.textContent));
      sug = /prompt_suggestion/.test(t);
      const tx = t.replace(/\d+/g, '').replace(/\s+/g, ' ');
      if (has && tx.length > 40 && tx === last) { if (++same >= (sug ? 1 : 3)) break; } else same = 0;
      last = tx;
    }
    WAITS.push(Math.round((Date.now() - t0) / 1000));
    if (!lm || same < (sug ? 1 : 3)) throw new Error('ответ не дождалась');
    return lm;
  }
  async function sendAndWait(text) {
    const old = new Set(document.querySelectorAll('chat-message'));
    const t = chat(); if (!t) throw new Error('нет поля чата'); t.focus();
    Object.getOwnPropertyDescriptor(unsafeWindow.HTMLTextAreaElement.prototype, 'value').set.call(t, text);
    t.dispatchEvent(new Event('input', { bubbles: true })); await sleep(1000);
    const sb = btn(b => /arrow_upward|arrow_forward/.test(b.innerText) && !b.disabled && b.closest('form,.query-box,chat-panel,section'));
    if (!sb) throw new Error('нет кнопки отправки');
    sb.click(); await sleep(4000);
    return await waitDone(() => { const ms = [...document.querySelectorAll('chat-message')].filter(m => !old.has(m)); return ms.length ? ms[ms.length - 1] : null; });
  }
  // Owner 30.11: an extract question must see ONE source (the video itself), not the whole section folder (5 were
  // selected). The video's own box is found inside its folder by the title; checked: exactly one source box ticked.
  // Not found: no question at all (Owner 30.11: one video per extract, without exceptions).
  const norm = t => (t || '').toLowerCase().replace(/\s+/g, ' ').trim();
  async function pickSource(label, title, n, yt) {
    const find = () => [...document.querySelectorAll('mat-expansion-panel')].find(q => (q.querySelector('.label-name') || {}).textContent === label);
    let p = find();
    for (let i = 0; i < 3 && !p; i++) { await backToChat(); await sleep(3000); p = find(); }
    if (!p) throw new Error('страница: нет папки');
    if (!p.classList.contains('mat-expanded')) { const h = p.querySelector('mat-expansion-panel-header'); if (h) { h.click(); await sleep(1500); } }
    const want = norm(title.split(' · ')[0]).slice(0, 40);
    const boxes = [...p.querySelectorAll('input[type=checkbox]')].slice(1);   // the first box is the folder's own
    const rowOf = b => { let e = b; while (e.parentElement && e.parentElement !== p && e.parentElement.querySelectorAll('input[type=checkbox]').length === 1) e = e.parentElement; return e; };
    let hit = boxes.filter(b => norm(rowOf(b).textContent + ' ' + (b.getAttribute('aria-label') || '')).includes(want));
    // 3.22 (1.12: two videos without a source title, "found 0" halted the extracts): look for the video id in the row
    if (hit.length !== 1) { const byId = boxes.filter(b => rowOf(b).outerHTML.includes(yt)); if (byId.length === 1) hit = byId; }
    if (hit.length === 1) {
      if (!hit[0].checked) { hit[0].click(); await sleep(2000); }
      const on = tickedItems();
      if (on.length === 1 && on[0] === hit[0]) return { box: hit[0], how: 'один источник' };
    }
    if (+GM_getValue('srcDiag', 0) < 2) { GM_setValue('srcDiag', +GM_getValue('srcDiag', 0) + 1);
      try { await ghPut('registry/notebooklm/extract-debug/source-pick-' + yt + '.html', 'found ' + hit.length + ' of ' + boxes.length + '\n' + p.outerHTML.slice(0, 30000), 'Выбор источника: разбор ' + yt); } catch (_) {} }
    await untickAll();
    // Owner 30.11: an extract is made from ONE video only, never from a folder - otherwise no question is asked
    throw new Error('видео не удалось отметить одно (найдено ' + hit.length + ')');
  }
  // 3.19 DEC-338: one question; the Russian answer is checked and stored (onAnswer throws when it is bad or not stored,
  // then no note is made) and the same answer becomes the video's note
  async function askExtract(label, v, title, topicRu, onAnswer, n) {
    await untickAll();
    const pk = await pickSource(label, title, n || 99, v.yt); v._sel = pk.how;
    try {
      await clearChat();
      L(v.yt + ': выбран один источник, вопрос: русская выжимка');
      const lm = await sendAndWait(XTPL(v, title, topicRu));
      const md = liveMd(lm); L(v.yt + ': русская выжимка ' + md.length + ' знаков за ' + (WAITS[WAITS.length - 1] || '?') + ' с');
      await onAnswer(md);
      lm._ru = md.length; lm._sel = pk.how;
      return lm;
    } finally { try { await untickAll(); } catch (_) {} }
  }
  async function ghList(dir) {
    const key = GM_getValue('ghKey', ''); if (!key) return null;
    const r = await req({ method: 'GET', url: `https://api.github.com/repos/${REPO}/contents/${encodeURI(dir)}?ref=main`, headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github+json' } });
    if (r.status === 404) return new Set();
    if (r.status !== 200) throw new Error('GitHub ' + r.status + ' ' + dir);
    return new Set(JSON.parse(r.responseText).map(f => f.name.replace(/\.md$/, '')));
  }
  // Owner 30.11: everything made before 2.73 may be mixed (notes stayed ticked and went into the questions) and some
  // notes are doubled. Once per notebook: every note made by this program (an extract: "Выжимка", SIGNAL, confirmed_on)
  // is deleted; other notes are not touched (DEC-317). The English files were removed from the repository the same day,
  // so every video is extracted again, one video per question. Deletion is checked by the number of notes.
  const notesOf = async nb => { const p = await rpc('cFji9', [nb]); return Array.isArray(p && p[0]) ? p[0] : []; };
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
  // 2.73 found: the command AH0mwd with [nb, null, [id]] deletes nothing. Now several command forms are tried, then the
  // page itself: open the note from the list (its title), press the bin in the note view, confirm. Each try is checked
  // by the number of notes; the way that worked goes to the report (notes_wipe_how).
  async function delNote(nb, id, x) {
    const n0 = (await notesOf(nb)).length;
    const less = async () => { for (let i = 0; i < 4; i++) { await sleep(1500); if ((await notesOf(nb)).length < n0) return true; } return false; };
    for (const [cmd, args] of [['AH0mwd', [nb, null, [id]]], ['AH0mwd', [nb, null, [id], [2]]], ['AH0mwd', [CTX, nb, [id]]], ['AH0mwd', [nb, [id]]]]) {
      try { await rpc(cmd, args); } catch (_) { continue; }
      if (await less()) return cmd + ' ' + JSON.stringify(args).replace(UUID, 'nb').replace(id, 'id').slice(0, 40);
    }
    // the page way, checked by hand 30.11 19:00: a note is a row div.single-source-container outside the folders; its
    // title is the aria-label of its first button; "Ещё" -> "Удалить заметку" -> dialog "Удалить"
    const inner = Array.isArray(x[1]) ? x[1] : [];
    const names = inner.filter(v => typeof v === 'string' && v !== id && v.length < 160 && !/\n/.test(v));
    await backToChat();
    const row = [...document.querySelectorAll('div.single-source-container')].find(d => !d.closest('mat-expansion-panel') && [...d.querySelectorAll('button')].some(b => names.includes(b.getAttribute('aria-label') || '')));
    if (!row) return '';
    const more = [...row.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Ещё'); if (!more) return '';
    more.click(); await sleep(1200);
    const mi = [...document.querySelectorAll('[role=menuitem],.mat-mdc-menu-item')].find(e => /Удалить заметку/.test(e.innerText));
    if (!mi) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return ''; }
    mi.click();
    for (let i = 0; i < 10; i++) { await sleep(700); const d = document.querySelector('mat-dialog-container'); const ok = d && [...d.querySelectorAll('button')].find(b => /^\s*Удалить\s*$/.test(b.innerText)); if (ok) { ok.click(); break; } }
    return (await less()) ? 'страница: Ещё → Удалить заметку' : '';
  }
  // 1.12 Owner: every note needs a clear UNIQUE name (Google invents repeats like "Заработок на ИИ").
  // Names come from the names file in the private repo and from note_name_ru of this run's extracts; a failure here never stops extracts.
  const parseNoteName = md => { const m = /^note_name_ru:\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\n]+))\s*$/m.exec(md || ''); const t = m && (m[1] || m[2] || m[3] || '').trim(); return t ? t.slice(0, 70) : ''; };
  let NAMES_FILE = {};   // topic file cache: read once per run
  const namesFileLoaded = {};
  async function loadNamesFile(topic) {
    if (namesFileLoaded[topic]) return NAMES_FILE[topic] || {};
    namesFileLoaded[topic] = 1; NAMES_FILE[topic] = {};
    try { NAMES_FILE[topic] = JSON.parse(await gh('registry/notebooklm/note-names/' + topic + '.json')) || {}; }
    catch (_) { /* gh throws 'GitHub 404 ...' when the file does not exist: treat as empty */ }
    return NAMES_FILE[topic];
  }
  async function nameNotes(nb, r, wanted) {
    const notes = await notesOf(nb), items = [];
    for (const e of notes) {
      const txt = String((e[1] && e[1][1]) || ''), cur = String((e[1] && e[1][4]) || '');
      const m = /watch\?v=([\w-]{11})/.exec(txt) || /id: "([\w-]{11})"/.exec(txt); if (!m) continue;
      const ch = (/^channel:\s*"?([^"\n]+?)"?\s*$/m.exec(txt) || /Выжимка:[^\n]*? · ([^·\n]+?) · https?:/.exec(txt) || [])[1] || '';
      items.push({ id: e[0], yt: m[1], cur: cur.trim(), ch: ch.trim() });
    }
    const key = s => s.trim().toLowerCase(), taken = new Map();   // name -> yt that holds it
    const final = {};
    for (const it of items) {   // notes without a wish keep their name and reserve it
      if (!wanted[it.yt]) { final[it.yt] = it.cur; if (it.cur) taken.set(key(it.cur), it.yt); }
    }
    for (const it of items) {
      const w = wanted[it.yt]; if (!w) continue;
      let name = String(w).trim();
      if (taken.has(key(name)) && taken.get(key(name)) !== it.yt && it.ch) name += ' · ' + it.ch;
      if (taken.has(key(name)) && taken.get(key(name)) !== it.yt) name += ' · ' + it.yt;
      final[it.yt] = name; taken.set(key(name), it.yt);
    }
    let count = 0;
    for (const it of items) {
      const name = final[it.yt]; if (!name || name === it.cur) continue;
      try { await rpc('cYAfTb', [nb, it.id, [[[null, name, [], 0, null, 1]]], CTX]); count++; r.notes_renamed = (r.notes_renamed || 0) + 1; }
      catch (e) { r.errors.push('название заметки: ' + it.yt + ': ' + e.message); }
      await sleep(1500 + Math.random() * 2000);
    }
    L('блокнот ' + r.n + ': названий заметок исправлено ' + count);
  }
  // 3.13 Owner 1.12 (DEC-205): a video that lost a later comparison leaves with its extract. The cloud deletes its files
  // and lists it in notes-to-delete.json; here its note leaves the notebook (each notebook is looked at once per new id)
  let LOST = { at: 0, ids: [] };
  async function dropLostNotes(nb, r) {
    if (Date.now() - LOST.at > 10 * 60000) {
      try { LOST = { at: Date.now(), ids: (JSON.parse(await gh('registry/notebooklm/notes-to-delete.json')) || []).map(x => x && x.id).filter(Boolean) }; }
      catch (_) { LOST = { at: Date.now(), ids: [] }; }   // no file yet: nothing lost
    }
    const seen = new Set(JSON.parse(GM_getValue('lostChecked', '{}'))[nb] || []);
    const fresh = LOST.ids.filter(y => !seen.has(y)); if (!fresh.length) return;
    const want = new Set(fresh);
    let notes; try { await openNotebook(nb); notes = await notesOf(nb); } catch (e) { r.errors.push('заметки проигравших видео: не прочитаны: ' + e.message); return; }
    const hit = notes.filter(x => want.has((/watch\?v=([\w-]{11})/.exec(JSON.stringify(x)) || [])[1]));
    let gone = 0;
    for (const x of hit) {
      const id = (JSON.stringify(x).match(UUID) || [])[0]; if (!id || id === nb) { r.errors.push('заметка проигравшего видео: нет номера'); return; }
      if (!(await delNote(nb, id, x))) { r.errors.push('заметка проигравшего видео не удалена'); return; }   // tried again next run
      gone++; L('удалена заметка видео, проигравшего сравнение: ' + gone + ' из ' + hit.length);
      await sleep(1000 + Math.random() * 2000);
    }
    if (gone) r.notes_lost_removed = gone;
    const c2 = JSON.parse(GM_getValue('lostChecked', '{}')); c2[nb] = [...new Set([...(c2[nb] || []), ...fresh])]; GM_setValue('lostChecked', JSON.stringify(c2));
  }
  async function wipeOldNotes(nb, r, have) {
    const done = JSON.parse(GM_getValue('wiped', '{}')); if (done[nb]) return true;
    const first = !Object.keys(done).length;
    let list; try { list = await notesOf(nb); } catch (e) { r.errors.push('старые заметки: не прочитаны: ' + e.message); return false; }
    // 3.13: a note of a video whose extract is already stored by the new program is never wiped (with several tabs a
    // lost 'wiped' mark must not cost good notes)
    const ytOf = x => (/watch\?v=([\w-]{11})/.exec(JSON.stringify(x)) || [])[1] || '';
    const ours = list.filter(x => /Выжимка|SIGNAL|СИГНАЛ|confirmed_on/i.test(JSON.stringify(x)) && !(have && have.has(ytOf(x))));
    let gone = 0, fail = '';
    for (const x of ours) {
      const id = (JSON.stringify(x).match(UUID) || [])[0]; if (!id || id === nb) { fail = 'нет номера заметки'; break; }
      const how = await delNote(nb, id, x);
      if (how) { gone++; r.notes_wipe_how = how; L('удалена старая заметка ' + gone + ' из ' + ours.length); } else { fail = 'число заметок не уменьшилось'; break; }
      await sleep(1000 + Math.random() * 2000);
    }
    r.notes_removed = gone;
    if (fail) {
      r.errors.push('старые заметки: удалено ' + gone + ' из ' + ours.length + ', остановка: ' + fail);
      try { await ghPut('registry/notebooklm/extract-debug/notes-wipe-' + nb.slice(0, 8) + '.json', JSON.stringify({ version: VER, gone, total: ours.length, fail, sample: JSON.stringify(ours[gone] || ours[0]).slice(0, 3000) }, null, 1), 'Заметки: разбор удаления'); } catch (_) {}
      return false;
    }
    const d2 = JSON.parse(GM_getValue('wiped', '{}')); d2[nb] = VER; GM_setValue('wiped', JSON.stringify(d2));   // fresh read: other tabs write too
    // the progress marks of the old extracts are no longer valid
    if (first) { GM_setValue('notesDone', '{}'); GM_setValue('noteMissing', '{}'); GM_setValue('xFails2', '{}'); }
    L('блокнот ' + r.n + ': старых заметок удалено ' + gone);
    return true;
  }
  // budget: a bounded number of extracts per run and per Baku day; the rest waits for the next check (30 minutes)
  const X_PER_RUN = 50, X_PER_DAY = 300;   // 3.19: one question per video (DEC-338); Owner 1.12 (DEC-337): as fast as possible
  async function extractNotebook(tp, B, nb, sig, r, rep) {
    // a result with repeats must first be applied by the cloud (the repeats leave the bundle), else a repeat gets an extract
    const applied = new Set(JSON.parse(await gh('registry/notebooklm/applied-userscript-results.json')));
    const wait = [...(tp.wait_applied || []), ...JSON.parse(GM_getValue('posted', '[]'))].filter(f => !applied.has(f));
    if (wait.length) { r.extract_wait = wait; rep.x_more = true; L('выжимки ждут облако: ' + wait.length + ' итог(а) с повторами'); return; }
    // 3.19: a video is done when its English file (older versions, or translated by the cloud) or its Russian file exists
    const ruDir = tp.knowledge_ru || ('knowledge-ru/' + String(tp.knowledge || '').split('/').pop());
    const have = await ghList(tp.knowledge); if (!have) { r.errors.push('выжимки: нет ключа GitHub'); return; }
    for (const y of (await ghList(ruDir)) || []) have.add(y);
    const dw = JSON.parse(GM_getValue('dropWait', '{}')), fails = JSON.parse(GM_getValue('xFails2', '{}'));
    const day = JSON.parse(GM_getValue('xDay', '{}')); if (day.d !== today()) { day.d = today(); day.n = 0; }
    const todo = [];
    for (const s of B.sections) {
      const ids = (s._m || '').replace(/^r\d+#/, '');
      if (dw[nb + '|' + s.label] !== undefined) { if (dw[nb + '|' + s.label] === ids) continue; delete dw[nb + '|' + s.label]; }
      const n = ids ? ids.split(',').length : 0;
      const compared = n < 2 || !s._f || sig[nb + '|' + s.label] === s._m;   // its comparison is current
      if (!compared) continue;
      const nd0 = JSON.parse(GM_getValue('notesDone', '{}'));
      const nm = Object.assign({}, ...(tp.redo_notes || []).filter(y => !nd0[y]).map(y => ({ [y]: 1 })), JSON.parse(GM_getValue('noteMissing', '{}')));
      for (const v of s.videos) if (B._sidOf[v.yt] && (!have.has(v.yt) || nm[v.yt]) && (fails[v.yt] || 0) < 3) todo.push({ s, v });
    }
    GM_setValue('dropWait', JSON.stringify(dw));
    await dropLostNotes(nb, r);   // 3.13 DEC-205: before new work, the notes of videos that lost a comparison leave
    // 3.17: a video whose English file is stored but whose note is missing (page reloaded between the two steps) is done again
    try {
      await openNotebook(nb);
      const withNote = new Set((await notesOf(nb)).map(noteYt).filter(Boolean)), inTodo = new Set(todo.map(t => t.v.yt));
      for (const s of B.sections) for (const v of s.videos)
        if (B._sidOf[v.yt] && have.has(v.yt) && !withNote.has(v.yt) && !inTodo.has(v.yt) && (fails[v.yt] || 0) < 3) { todo.push({ s, v }); inTodo.add(v.yt); r.note_redo = (r.note_redo || 0) + 1; }
    } catch (e) { r.errors.push('заметки: список не прочитан: ' + e.message); }
    r.extract_left = todo.length;
    if (!todo.length) return;
    if (GM_getValue('xHalt', '') === VER) { r.errors.push('выжимка: остановлена после сбоев подряд, ждёт новую версию'); return; }
    await openNotebook(nb); L('блокнот ' + r.n + ': выжимки, осталось ' + todo.length);
    if (!(await wipeOldNotes(nb, r, have))) return;   // new notes never go on top of mixed ones
    const wantedRun = {}; let madeHere = 0;
    const topicKey = String(tp.knowledge || '').split('/').pop();
    try {   // 1.12: old notes are named once per notebook per program version
      const named = JSON.parse(GM_getValue('named', '{}'));
      if (named[nb] !== VER) { await nameNotes(nb, r, await loadNamesFile(topicKey)); named[nb] = VER; GM_setValue('named', JSON.stringify(named)); }
    } catch (e) { r.errors.push('название заметки: ' + e.message); }
    let inRow = 0;
    let lastName = '';
    for (const { s, v } of todo) {
      if ((await checkHold()) || rep.x_done >= X_PER_RUN || day.n >= X_PER_DAY * LANES) { rep.x_more = true; break; }
      const title = (B._titles || {})[v.yt] || v.title || v.yt;   // a missing title falls back to the id; pickSource then finds the row by id (3.22)
      lastName = '';
      try {
        const lm = await askExtract(s.label, v, title, tp.topic_ru || tp.topic, async md => {
          const bad = checkExtract(md, v); if (bad) throw new Error(bad);
          lastName = parseNoteName(md);   // 1.12: missing field is not a failure
          const ok = await ghPut(ruDir + '/' + v.yt + '.md', md, 'Русская выжимка видео ' + v.yt + ' (программа в браузере, ' + VER + ', выбрано: ' + (v._sel || '?') + ')');
          if (!ok) throw new Error('не записалась в хранилище');
        }, s.videos.length);
        // 3.17 Owner 1.12 (no repeats): notes of this video that existed before are removed once the new one is saved
        let oldNotes = []; try { oldNotes = (await notesOf(nb)).filter(x => noteYt(x) === v.yt).map(x => noteId(x, nb)).filter(Boolean); } catch (_) {}
        const sn = await saveNote(lm, v.yt);
        if (sn.ok && oldNotes.length) {
          try { for (const x of await notesOf(nb)) { const id = noteId(x, nb); if (!oldNotes.includes(id)) continue;
            const how = await delNote(nb, id, x); L(v.yt + ': ' + (how ? 'прежняя заметка этого видео удалена' : 'прежняя заметка не удалилась'));
            if (!how) r.errors.push(v.yt + ': заметка: прежняя не удалилась'); else r.notes_replaced = (r.notes_replaced || 0) + 1; } }
          catch (e) { r.errors.push(v.yt + ': заметка: прежняя не проверена: ' + e.message); }
        }
        r.extracted.push(v.yt); madeHere++; if (lastName) wantedRun[v.yt] = lastName;
        if (!sn.ok) throw new Error('заметка не сохранилась (' + sn.how + ')');   // counted as a failure: 2 in a row stop the extracts
        (r.notes = r.notes || []).push({ yt: v.yt, ru: lm._ru, note: sn.how, sel: lm._sel });
        const nm = JSON.parse(GM_getValue('noteMissing', '{}')); delete nm[v.yt]; GM_setValue('noteMissing', JSON.stringify(nm));
        const nd = JSON.parse(GM_getValue('notesDone', '{}')); nd[v.yt] = 1; GM_setValue('notesDone', JSON.stringify(nd));
        rep.x_done++; day.n++; GM_setValue('xDay', JSON.stringify(day)); inRow = 0;
        L('выжимка ' + v.yt + ' записана (' + rep.x_done + ' за прогон)');   // 30.11: every stored extract is a sign of life for the 20-minute check
      } catch (e) {
        // Owner 2026-11-30: the internet went off and on. A lost connection is not the video's fault: no failed try is
        // counted, the run stops and the next check (30 minutes) continues from the same video.
        const lim = limitText();
        if (lim) { r.errors.push(v.yt + ': связь: лимит NotebookLM: ' + lim); rep.x_more = true; rep.limit = lim; L('лимит NotebookLM — жду обнуления, видео не считается неудачным'); await backToChat(); break; }
        // 3.24 (1.12): when the NotebookLM limit is spent the send button is disabled - "нет кнопки отправки" twice halted every tab
        if (!navigator.onLine || /сеть|время|GitHub|нет ответа|не записалась|ответ не дождалась|страница:|нет кнопки отправки|нет поля чата/.test(e.message)) {
          r.errors.push(v.yt + ': связь: ' + e.message); rep.x_more = true; await backToChat(); break;
        }
        // 3.22: a video whose box cannot be found is skipped (no question was asked, the limit is not spent) and does
        // not count toward "two failures in a row": 1.12 two such videos halted the extracts in every tab
        if (/не удалось отметить/.test(e.message)) { fails[v.yt] = 3; GM_setValue('xFails2', JSON.stringify(fails)); r.errors.push(v.yt + ': выжимка: ' + e.message + ' — видео пропущено'); L(v.yt + ': пропущено — ' + e.message); await backToChat(); continue; }
        fails[v.yt] = (fails[v.yt] || 0) + 1; GM_setValue('xFails2', JSON.stringify(fails));
        L(v.yt + ': ' + e.message);
        try { const ms = document.querySelectorAll('chat-message'), m = ms[ms.length - 1];
          await ghPut('registry/notebooklm/extract-debug/' + v.yt + '.md', '# ' + e.message + '\n\n## md\n\n' + (m ? toMd(m).slice(0, 6000) : '(нет ответа)') + '\n\n## html\n\n```\n' + (m ? m.innerHTML.slice(0, 6000) : '') + '\n```\n', 'Выжимка: разбор сбоя ' + v.yt); } catch (_) {}
        if (++inRow >= 2) { GM_setValue('xHalt', VER); r.errors.push('выжимка: два сбоя подряд — выжимки остановлены до новой версии'); break; }
        // the Russian file may already be stored: remember that this video still needs its note
        const nm = JSON.parse(GM_getValue('noteMissing', '{}')); nm[v.yt] = 1; GM_setValue('noteMissing', JSON.stringify(nm));
        r.errors.push(v.yt + ': выжимка: ' + e.message);
        await backToChat();
      }
      await sleep(20000 + Math.random() * 30000);   // 1.12 Owner: 20-50 s between videos
    }
    if (madeHere) { try { await nameNotes(nb, r, Object.assign({}, await loadNamesFile(topicKey), wantedRun)); } catch (e) { r.errors.push('название заметки: ' + e.message); } }
    r.extract_left = todo.length - r.extracted.length;
    if (r.extract_left > 0) rep.x_more = true;
  }

  // ---------- one full run ----------
  async function run(why) {
    if (RUNNING) return;
    // one run for the whole browser: several open notebook tabs must not work at the same time
    if (STARTING) return; STARTING = true;   // 3.13: one start at a time in this tab (two timers may fire together)
    // 3.13 Owner 1.12: several notebooks at once. The manifest field "lanes" (1-6) says how many tabs may work at the
    // same time; lane k takes the notebooks number k+1, k+1+lanes, ... Lane 1 keeps the old names: one lane works as before.
    let lanes = 1, mpause = false; try { const mf = JSON.parse(await gh(MANIFEST)); lanes = Math.max(1, Math.min(6, Math.floor(+mf.lanes || 1))); mpause = !!mf.pause; } catch (_) {}
    if (why !== 'кнопка' && (GM_getValue('hold', 0) || mpause)) { STARTING = false; L('пауза (' + (mpause ? 'из хранилища' : 'нажат «Стоп»') + ') — запуск кнопкой «Обновить блокноты»'); return; }
    const ME = Math.random().toString(36).slice(2), sfx = i => (i ? String(i) : '');
    // Owner 30.11: waiting 11 minutes after a page reload is too long. The running tab renews its mark every 20 s and
    // removes it when the page closes, so a mark older than 60 s belongs to a closed page.
    // 30.11: a run in another tab hung for an hour while its mark was still renewed: a mark counts only while that run
    // shows signs of life (any log line of a run) in the last 20 minutes
    const busy = i => { const lk = JSON.parse(GM_getValue('lock' + sfx(i), '{}')); return !!(lk.id && Date.now() - lk.t < 60000 && Date.now() - +GM_getValue('prog' + sfx(i), 0) < 20 * 60000); };
    const pref = +(sessionStorage.getItem('iiaLane') || 0);
    const k = [pref, ...Array.from({ length: lanes }, (_, i) => i)].find(i => i < lanes && !busy(i));
    if (k === undefined) { STARTING = false; L('уже работает в другой вкладке — повтор через 70 секунд; там: ' + otherLog()); setTimeout(tick, 70000); return; }
    const ls = sfx(k);
    GM_setValue('lock' + ls, JSON.stringify({ id: ME, t: Date.now() })); await sleep(3000 + Math.random() * 2000);
    if (JSON.parse(GM_getValue('lock' + ls, '{}')).id !== ME) { STARTING = false; L('уже работает в другой вкладке — повтор через 70 секунд'); setTimeout(tick, 70000); return; }
    SUF = ls; LANES = lanes; RUN_WHY = why; sessionStorage.setItem('iiaLane', String(k)); STARTING = false;
    const beat = setInterval(() => GM_setValue('lock' + ls, JSON.stringify({ id: ME, t: Date.now() })), 20000);
    unsafeWindow.addEventListener('pagehide', () => { if (JSON.parse(GM_getValue('lock' + ls, '{}')).id === ME) GM_setValue('lock' + ls, '{}'); });
    RUNNING = true; STOP = false; LOG = []; LAST = Date.now(); GM_setValue('prog', LAST);
    const rep = { date: today(), started: new Date().toISOString(), why, version: VER, topics: [], x_done: 0 };
    try {
      L('Начало (' + why + '), версия ' + VER + (LANES > 1 ? ', дорожка ' + (+(SUF || 0) + 1) + ' из ' + LANES : ''));
      const man = JSON.parse(await gh(MANIFEST));
      // 3.22: Claude can lift a halt from the repository (manifest "halt_reset": any new word) without a new version
      if (man.halt_reset && GM_getValue('haltReset', '') !== man.halt_reset) { GM_setValue('haltReset', man.halt_reset); GM_setValue('xHalt', ''); L('остановка выжимок снята из хранилища'); }
      const sig = JSON.parse(GM_getValue('sig', '{}'));
      for (const tp of man.topics) {
        const ids = JSON.parse(await gh(tp.notebooks)).notebooks;
        for (const n of Object.keys(ids)) {
          if (await checkHold()) break;
          if (LANES > 1 && Object.keys(ids).indexOf(n) % LANES !== +(SUF || 0)) continue;   // 3.13: another lane's notebook
          const nb = ids[n], B = JSON.parse(await gh(tp.bundles + '/nb' + n + '.json'));
          const r = { topic: tp.topic, n: +n, nb, added: 0, refused: [], compared: [], duplicates: [], extracted: [], errors: [] };
          rep.topics.push(r);
          L(tp.topic + ' · блокнот ' + n + ': загрузка');
          const sidOf = await fill(B, nb, r); B._sidOf = sidOf;
          // compare a section when it has 2+ videos and its member list changed since the last comparison
          const todo = B.sections.filter(s => { const rp = JSON.parse(GM_getValue('txtReplaced', '{}')); const ids = s.videos.map(v => v.yt).filter(y => sidOf[y]).sort().map(y => rp[y] ? y + '@' + rp[y] : y).join(',');
            // a replaced text makes its section compare again; compare_round: compare every section of this notebook again
            const m = (B.compare_round ? 'r' + B.compare_round + '#' : '') + ids; s._m = m;
            const fresh = s.needs_compare || !!B.compare_round || s.videos.some(v => v.kind === 'text'); s._f = fresh;  // families and sections with new arrivals
            return fresh && ids.split(',').length >= 2 && sig[nb + '|' + s.label] !== m; });
          if (todo.length) { await openNotebook(nb); L('блокнот ' + n + ': сравнение разделов ' + todo.length); }
          for (const s of todo) {
            if (await checkHold()) break;
            try { const d = await ask(s.label); r.compared.push(s.label); L('сравнён раздел ' + r.compared.length + ' из ' + todo.length); d.forEach(x => r.duplicates.push({ label: s.label, drop: x[0], keep: x[2] || '', why: x[3] || '' })); sig[nb + '|' + s.label] = s._m; GM_setValue('sig', JSON.stringify(sig));
              // a found repeat waits for the cloud to drop it: the section is not extracted until its members change
              if (d.length) { const dw = JSON.parse(GM_getValue('dropWait', '{}')); dw[nb + '|' + s.label] = s._m.replace(/^r\d+#/, ''); GM_setValue('dropWait', JSON.stringify(dw)); } }
            catch (e) { r.errors.push(s.label + ': ' + e.message); }
            await sleep(15000 + Math.random() * 30000);   // pause like a person between questions
          }
          if (tp.extract && !STOP) await extractNotebook(tp, B, nb, sig, r, rep);
          L('блокнот ' + n + ': добавлено ' + r.added + ', сравнено ' + r.compared.length + ', повторов ' + r.duplicates.length + ', выжимок ' + r.extracted.length + (r.errors.length ? ', ошибок ' + r.errors.length : ''));
        }
      }
    } catch (e) { rep.error = String(e); L('ОШИБКА ' + e.message); }
    rep.waits_s = WAITS.slice(-60); rep.finished = new Date().toISOString(); if (STOP) rep.stopped = true;   // a stopped run is not complete
    GM_setValue('lastRun', rep.date); GM_setValue('lastReport' + SUF, JSON.stringify(rep));
    try {
      const fn = rep.date + '-' + Date.now() + '.json';
      const ok = await ghPut('registry/notebooklm/userscript-results/' + fn, JSON.stringify(rep, null, 1), 'Блокноты: итог программы в браузере ' + rep.date);
      if (ok && rep.topics.some(t => t.duplicates.length)) { const ps = JSON.parse(GM_getValue('posted', '[]')); ps.push(fn); GM_setValue('posted', JSON.stringify(ps.slice(-50))); }
      L(ok ? 'Итог записан в хранилище' : 'Итог сохранён только в браузере (нет ключа GitHub)');
    } catch (e) { L('Итог не записан: ' + e.message); }
    clearInterval(beat); GM_setValue('lock' + ls, '{}'); RUNNING = false; L('Готово');
  }

  // ---------- automatic start: no clock, no fixed hour ----------
  // Every 30 minutes the program reads the bundles (a few small files). It runs when they changed since the last
  // run that finished without errors - so a late, slow or failed cloud run only delays the work, and a run that
  // stopped on an error (network, page, Google refusal) is simply repeated at the next check.
  async function bundleSig() {
    const man = JSON.parse(await gh(MANIFEST)); let s = '';
    for (const tp of man.topics) {
      const ids = JSON.parse(await gh(tp.notebooks)).notebooks;
      for (const n of Object.keys(ids)) { const B = JSON.parse(await gh(tp.bundles + '/nb' + n + '.json')); s += n + ':' + JSON.stringify(B.counts) + (B.compare_round ? '#r' + B.compare_round : '') + ';'; }
    }
    return s;
  }
  async function tick() {
    if (RUNNING) return;
    if (GM_getValue('hold', 0)) return;   // 3.14: paused by «Стоп» until «Обновить блокноты»
    if (!navigator.onLine) { L('нет интернета — проверка через 30 минут'); return; }
    try {
      const sig = await bundleSig();
      const pl = sessionStorage.getItem('iiaLane'), pf = pl && pl !== '0' ? pl : '';   // 3.13: this tab's lane
      const lr = JSON.parse(GM_getValue('lastReport' + pf, '{}'));
      // a new version of this program runs once at once (30.11: the update came after the last change of the bundles)
      if (sig !== GM_getValue('doneSig' + pf, '') || lr.x_more || lr.version !== VER) {
        await run('авто');
        const r = JSON.parse(GM_getValue('lastReport' + SUF, '{}'));
        const clean = !r.error && !r.stopped && (r.topics || []).every(t => !t.errors.filter(e => !/выжимка|заметка|связь/.test(e)).length);
        if (clean) GM_setValue('doneSig' + SUF, sig);
        // Owner 30.11: no needless waiting. Extracts left and no error: go on after a short pause like a person
        // (2-4 minutes), not after half an hour; the limits per run and per day stay as they are (a run that did no
        // extract - day limit reached, nothing ready - never starts a quick repeat).
        if (r.x_more && r.x_done > 0 && !r.error && !r.stopped && !(r.topics || []).some(t => t.errors.some(e => /связь|остановлен/.test(e)))) setTimeout(tick, 120000 + Math.random() * 120000);
      }
    } catch (e) { L('проверка не удалась: ' + e.message + ' — повтор через 30 минут'); }
  }
  setTimeout(tick, 20000);
  // new version: look every 2 minutes (only between runs); when the plain link already gives it (the link can be
  // stale for a few minutes), open the install tab once for that version
  const PUB = 'https://raw.githubusercontent.com/m-reqemsal-ai/zapuski-ii-arhitektora/main/userscript/ii-arhitektor-bloknoty.user.js';
  const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  setInterval(async () => {
    if (RUNNING) return;
    try {
      const v = (/@version\s+(\S+)/.exec((await req({ method: 'GET', url: PUB })).responseText || '') || [])[1];
      if (!v || !newer(v, VER) || GM_getValue('offered', '') === v) return;
      GM_setValue('offered', v); L('Вышла версия ' + v + ': в новой вкладке нажми «Обновить»');
      GM_openInTab(PUB, { active: true });
    } catch (_) {}
  }, 120000);
  // when the connection comes back, look again in 2 minutes instead of waiting for the next half hour
  unsafeWindow.addEventListener('online', () => { L('интернет вернулся'); setTimeout(tick, 120000); });
  setInterval(tick, 30 * 60000);
  // Chrome slows timers in tabs left alone for long (28.11: no run for 40 min after the bundles changed);
  // an idle page reloads itself every 3 hours, which also loads a newer version of this program
  // a run silent for 20 minutes is hung: the page reloads itself (the next run starts from where the work stopped)
  let HUNG = false;
  setInterval(async () => {
    if (!RUNNING || HUNG || Date.now() - LAST <= 20 * 60000) return;
    HUNG = true; console.log('[iia] прогон завис — запись журнала и перезагрузка');
    // 1.12: two silent gaps of 20+ minutes between extracts; the log was lost with the reload, now it is kept first
    try {
      const ms = document.querySelectorAll('chat-message'), m = ms[ms.length - 1];
      const info = { version: VER, at: new Date().toISOString(), hidden: document.hidden, log: LOG.slice(-40), waits_s: WAITS.slice(-20),
        messages: ms.length, last_has_save: m ? /Сохранить в заметке|Save to note/i.test(m.textContent) : null,
        last_text_tail: m ? m.textContent.replace(/\s+/g, ' ').slice(-1500) : '(нет ответа)' };
      await Promise.race([ghPut('registry/notebooklm/extract-debug/hung-' + Date.now() + '.json', JSON.stringify(info, null, 1), 'Выжимка: разбор зависания (журнал перед перезагрузкой)'), sleep(30000)]);
    } catch (_) {}
    GM_setValue('lock' + SUF, '{}'); location.reload();
  }, 60000);
  const born = Date.now();
  setInterval(() => { if (!RUNNING && Date.now() - born > 3 * 3600e3) location.reload(); }, 10 * 60000);
})();
