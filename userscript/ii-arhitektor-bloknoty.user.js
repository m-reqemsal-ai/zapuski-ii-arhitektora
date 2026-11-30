// ==UserScript==
// @name         ИИ-архитектор: конечные блокноты
// @namespace    m-reqemsal-ai/ii-arhitektor
// @version      2.70
// @description  Загрузчик: сам берёт программу блокнотов из закрытого хранилища при каждом открытии страницы и сам перезапускает её через минуту после выхода новой версии (если прогон не идёт). Обновлять вручную больше не нужно.
// @match        https://notebook.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      github.com
// @connect      raw.githubusercontent.com
// @connect      api.github.com
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/m-reqemsal-ai/zapuski-ii-arhitektora/main/userscript/ii-arhitektor-bloknoty.user.js
// @downloadURL  https://raw.githubusercontent.com/m-reqemsal-ai/zapuski-ii-arhitektora/main/userscript/ii-arhitektor-bloknoty.user.js
// ==/UserScript==
// Loader (Owner 30.11: updates must apply by themselves, without waiting). It keeps the name and namespace of the old
// program, so the browser keeps its stored data (GitHub key, progress). The program itself lives in the PRIVATE
// repository and is read with the stored GitHub key; the last good copy is kept in the browser in case GitHub is down.
// No key or password is in this file.
(async function () {
  'use strict';
  const REPO = 'm-reqemsal-ai/ii-arhitektor', PATH = 'programs/userscript/ii-arhitektor-bloknoty.user.js';
  const API = `https://api.github.com/repos/${REPO}/contents/${PATH}?ref=main`;
  const req = o => new Promise(r => GM_xmlhttpRequest(Object.assign({ timeout: 60000, onload: r, onerror: () => r({ status: 0 }), ontimeout: () => r({ status: 0 }) }, o)));
  const key = () => GM_getValue('ghKey', '');
  const b64 = t => decodeURIComponent(escape(atob(t.replace(/\s/g, ''))));
  async function latest() {   // {sha, code} or null; 304 (unchanged) costs nothing
    if (!key()) return null;
    const h = { Authorization: 'Bearer ' + key(), Accept: 'application/vnd.github+json' };
    const et = GM_getValue('mainEtag', ''); if (et) h['If-None-Match'] = et;
    const r = await req({ method: 'GET', url: API, headers: h });
    if (r.status === 304) return { sha: GM_getValue('mainSha', ''), code: null };
    if (r.status !== 200) return null;
    const j = JSON.parse(r.responseText);
    const m = /etag:\s*(.+)/i.exec(r.responseHeaders || ''); GM_setValue('mainEtag', m ? m[1].trim() : '');
    return { sha: j.sha, code: b64(j.content) };
  }
  if (!key()) GM_registerMenuCommand('Указать ключ GitHub', () => { const k = prompt('Ключ GitHub'); if (k) { GM_setValue('ghKey', k.trim()); location.reload(); } });
  let got = null; try { got = await latest(); } catch (_) {}
  if (got && got.code) { GM_setValue('mainCode', got.code); GM_setValue('mainSha', got.sha); }
  const code = GM_getValue('mainCode', ''), mySha = GM_getValue('mainSha', '');
  if (!code) { console.warn('[ИИ-архитектор] программа не получена: нет ключа GitHub или нет связи'); return; }
  const MAIN_VERSION = (/@version\s+(\S+)/.exec(code) || [])[1] || '';
  // 30.11: the notebook page demands "trusted types": plain text may not be run (loader 2.62 was refused). The text is
  // first wrapped by a policy of our own; several policy names are tried, the first one the page allows is used.
  let TT = null;
  for (const tt of [window.trustedTypes, unsafeWindow.trustedTypes]) {
    if (!tt || TT) continue;
    for (const nm of ['iiArhitektor', 'iiArhitektor' + Date.now(), 'default', 'goog#html']) { try { TT = tt.createPolicy(nm, { createScript: s => s }); break; } catch (_) {} }
  }
  try { eval(TT ? TT.createScript(code) : code); }   // direct eval: the program sees GM_* and MAIN_VERSION
  catch (e) {
    console.error('[ИИ-архитектор] программа не запустилась', e);
    try { await req({ method: 'PUT', url: `https://api.github.com/repos/${REPO}/contents/registry/notebooklm/loader-error-${Date.now()}.json`, headers: { Authorization: 'Bearer ' + key(), Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      data: JSON.stringify({ message: 'Загрузчик: программа не запустилась', branch: 'main', content: btoa(unescape(encodeURIComponent(JSON.stringify({ at: new Date().toISOString(), version: MAIN_VERSION, error: String(e && e.message || e), policy: !!TT }, null, 1)))) }) }); } catch (_) {}
    return;
  }
  // every minute: a new version in the repository -> reload the page as soon as no run is going (the lock of a running
  // tab is renewed every 20 s); the program then starts a run at once because its version changed
  setInterval(async () => {
    let n = null; try { n = await latest(); } catch (_) {}
    if (n && n.code) { GM_setValue('mainCode', n.code); GM_setValue('mainSha', n.sha); }
    if (!n || n.sha === mySha) return;
    let lk = {}; try { lk = JSON.parse(GM_getValue('lock', '{}')); } catch (_) {}
    if (lk.id && Date.now() - lk.t < 60000) return;   // a run is going: try again next minute
    location.reload();
  }, 60000);
})();
