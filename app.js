// Study Podcasts: the phone page. Lists the podcasts the Study Podcast Studio app uploaded to Google Drive, saves
// them on the phone (so they play offline), and plays them with the script alongside: the line being read is
// highlighted, any line can be tapped to jump there, and you can skip by line or by part (also from the lock
// screen). Line times come from the "<name>.script.json" file the PC app uploads next to each MP3.
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const mb = n => (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + ' MB';
const CFG = window.SPS_CONFIG || {};
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const ROOT_NAME = 'Study Podcasts';
function toast(msg, ms) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms || 2500); }

/* ---------------- storage on the phone (IndexedDB) ---------------- */
// "audio": MP3 blobs by Drive file ID. "meta": { id, name, title, folder, size, modified, savedAt, script }.
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('study-podcasts', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('audio'); r.result.createObjectStore('meta', { keyPath: 'id' }); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function idb(store, mode, fn) {
  const d = await dbp;
  return new Promise((res, rej) => {
    const tx = d.transaction(store, mode), req = fn(tx.objectStore(store));
    tx.oncomplete = () => res(req && req.result);
    tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('The phone is out of storage space.'));
  });
}
const allSaved = () => idb('meta', 'readonly', s => s.getAll());
// (the list of what's on Drive is refreshed whenever the page opens with a valid sign-in, see start)
const getBlob = id => idb('audio', 'readonly', s => s.get(id));
async function removeSaved(id) { await idb('audio', 'readwrite', s => s.delete(id)); await idb('meta', 'readwrite', s => s.delete(id)); }

/* ---------------- Google sign-in and Drive ---------------- */
// Token-based sign-in (Google Identity Services). The token lasts an hour and is kept for this browser session.
// Asking for one needs a tap (Google opens a small window, which closes by itself once you have agreed).
let token = JSON.parse(sessionStorage.token || 'null'), tokenClient = null;
function gis() {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    (function wait() {
      if (window.google && google.accounts && google.accounts.oauth2) return res(google.accounts.oauth2);
      if (Date.now() - t0 > 10000) return rej(new Error('Could not reach Google. Are you online?'));
      setTimeout(wait, 150);
    })();
  });
}
async function getToken() {
  if (token && token.exp > Date.now() + 60000) return token.v;
  if (!CFG.clientId) throw new Error('This page has no Google sign-in client yet (config.js).');
  const oauth = await gis();
  return new Promise((res, rej) => {
    if (!tokenClient) tokenClient = oauth.initTokenClient({ client_id: CFG.clientId, scope: SCOPE, callback: () => {} });
    tokenClient.callback = r => {
      if (r.error) return rej(new Error(r.error === 'access_denied' ? 'Google Drive access wasn\'t allowed.' : 'Google sign-in: ' + r.error));
      if (!oauth.hasGrantedAllScopes(r, SCOPE)) return rej(new Error('Google Drive access wasn\'t allowed. Try again and tick the Google Drive box.'));
      token = { v: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 };
      sessionStorage.token = JSON.stringify(token); localStorage.signedIn = '1';
      res(token.v);
    };
    tokenClient.error_callback = e => rej(new Error(e && e.type === 'popup_closed' ? 'Sign-in was closed before it finished.' : e && e.type === 'popup_failed_to_open' ? 'The sign-in window was blocked. Tap again.' : 'Google sign-in failed.'));
    tokenClient.requestAccessToken({ prompt: localStorage.signedIn ? '' : 'consent' });
  });
}
async function driveGet(url) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + await getToken() } });
    if (r.status === 401 && i === 0) { token = null; delete sessionStorage.token; continue; }
    if (!r.ok) { let m = ''; try { m = (await r.json()).error.message; } catch (e) {} throw new Error('Google Drive: ' + (m || 'HTTP ' + r.status)); }
    return r;
  }
}
// Everything this page can see is what the PC app uploaded (drive.file access): the Study Podcasts folder, its
// folders, the MP3s and their script files.
async function listDrive() {
  const files = []; let page = '';
  do {
    const q = new URLSearchParams({ q: 'trashed=false', pageSize: '1000', fields: 'nextPageToken,files(id,name,mimeType,parents,size,modifiedTime,properties)' });
    if (page) q.set('pageToken', page);
    const j = await (await driveGet(`${API}/files?${q}`)).json();
    files.push(...(j.files || [])); page = j.nextPageToken;
  } while (page);
  const folders = new Map(files.filter(f => f.mimeType === 'application/vnd.google-apps.folder').map(f => [f.id, f]));
  const isScript = f => (f.properties && f.properties.sps === 'script') || /\.script\.json$/i.test(f.name);
  const scripts = files.filter(isScript);
  return files.filter(f => f.mimeType === 'audio/mpeg' || /\.mp3$/i.test(f.name)).map(f => {
    const parent = (f.parents || [])[0], folder = folders.get(parent);
    const sc = scripts.find(s => s.properties && s.properties.mp3 === f.id) || scripts.find(s => (s.parents || [])[0] === parent && s.name === f.name.replace(/\.mp3$/i, '') + '.script.json');
    return { id: f.id, name: f.name, title: f.name.replace(/\.mp3$/i, ''), folder: folder && folder.name !== ROOT_NAME ? folder.name : '', size: +f.size || 0, modified: f.modifiedTime, scriptId: sc ? sc.id : null, scriptModified: sc ? sc.modifiedTime : null };
  }).sort((a, b) => a.folder.localeCompare(b.folder) || a.title.localeCompare(b.title, undefined, { numeric: true }));
}

/* ---------------- library ---------------- */
let remote = JSON.parse(localStorage.remote || 'null'), saved = [], driveErr = '', busy = {};   // busy: id -> progress text
const artOf = t => { const m = /\bch(?:apter)?\.?\s*(\d+)/i.exec(t); return m ? m[1] : (t.match(/[A-Za-z0-9]/g) || ['?']).slice(0, 2).join('').toUpperCase(); };
const posOf = id => +localStorage['pos:' + id] || 0;
async function refreshDrive() {
  driveErr = ''; $('refresh').classList.add('spin'); renderLib();
  try { remote = await listDrive(); localStorage.remote = JSON.stringify(remote); }
  catch (e) { driveErr = e.message; }
  $('refresh').classList.remove('spin'); renderLib();
}
async function renderLib() {
  saved = (await allSaved()).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  const signed = token && token.exp > Date.now();
  $('acct').innerHTML = !CFG.clientId ? '<span class="dot off"></span>Google sign-in isn\'t set up yet'
    : signed ? `<span class="dot"></span>Google Drive · ${ROOT_NAME} folder`
    : `<span class="dot off"></span>${localStorage.signedIn ? 'Google Drive' : 'Not signed in'} · <button id="signin2">${localStorage.signedIn ? 'refresh' : 'sign in'}</button>`;
  const s2 = $('signin2'); if (s2) s2.onclick = refreshDrive;

  $('saved').innerHTML = saved.length ? saved.map(m => {
    const r = remote && remote.find(x => x.id === m.id), sec = m.script ? m.script.seconds : m.seconds || 0;
    const newer = r && (r.modified > m.modified || (r.scriptModified && r.scriptModified > (m.scriptModified || '')) || (r.scriptId && !m.script));
    return `<div class="ep tap" data-open="${m.id}"><div class="art">${esc(artOf(m.title))}</div>
      <div class="meta"><b>${esc(m.title)}</b><small>${m.script ? `${m.script.parts.length} part${m.script.parts.length > 1 ? 's' : ''} · ` : ''}${fmt(sec)} · <span class="ok">✓ saved</span>${m.script ? '' : ' · no script'}</small>
      ${sec ? `<div class="prog"><i style="width:${Math.min(100, posOf(m.id) / sec * 100)}%"></i></div>` : ''}</div>
      ${busy[m.id] ? `<button class="pill" disabled>${esc(busy[m.id])}</button>` : newer ? `<button class="pill" data-save="${m.id}">↻ Update</button>` : !m.script && CFG.clientId ? `<button class="pill" data-save="${m.id}">↻ Get script</button>` : ''}
      <button class="more" data-more="${m.id}" aria-label="More">⋮</button></div>`;
  }).join('') : '<p class="hint">Nothing saved yet. Save a podcast from Google Drive below.</p>';

  let html = '';
  if (!CFG.clientId) html = '<div class="note">Setup isn\'t finished: this page needs its Google sign-in client ID (in config.js).</div>';
  else if (!remote && !signed) html = `<button class="signin" id="signin">Sign in with Google</button><p class="hint">Sign in once to see the podcasts you uploaded from the PC. You only need to be online to save a podcast; saved ones play offline.</p>`;
  if (driveErr) html += `<div class="err">${esc(driveErr)}</div>`;
  if (remote) {
    const todo = remote.filter(r => !saved.some(m => m.id === r.id));
    let lastFolder = null;
    html += todo.length ? todo.map(r => {
      const head = r.folder !== lastFolder ? `<div class="folder">${r.folder ? '📁 ' + esc(r.folder) : ROOT_NAME}</div>` : ''; lastFolder = r.folder;
      return head + `<div class="ep"><div class="art">${esc(artOf(r.title))}</div><div class="meta"><b>${esc(r.title)}</b><small>${mb(r.size)}${r.scriptId ? '' : ' · no script yet (add it from the PC app)'}</small></div>
        <button class="pill" data-save="${r.id}" ${busy[r.id] ? 'disabled' : ''}>${esc(busy[r.id] || '↓ Save')}</button></div>`;
    }).join('') : `<p class="hint">${remote.length ? 'Everything on Drive is saved on this phone.' : 'No podcasts on Drive yet. Upload one from the PC app\'s Upload tab.'}</p>`;
  }
  $('remote').innerHTML = html;
  const si = $('signin'); if (si) si.onclick = refreshDrive;
  renderMini();
}
$('refresh').onclick = refreshDrive;
$('list').addEventListener('click', async e => {
  const sv = e.target.closest('[data-save]'), mo = e.target.closest('[data-more]'), op = e.target.closest('[data-open]');
  if (sv) { e.stopPropagation(); return saveOne(sv.dataset.save); }
  if (mo) {
    e.stopPropagation();
    const m = saved.find(x => x.id === mo.dataset.more);
    if (m && confirm(`Remove "${m.title}" from this phone?\n\nIt stays on Google Drive, so you can save it again.`)) {
      if (cur && cur.id === m.id) closePodcast();
      await removeSaved(m.id); delete localStorage['pos:' + m.id]; renderLib(); toast('Removed from this phone');
    }
    return;
  }
  if (op) openPodcast(op.dataset.open);
});
async function saveOne(id) {
  if (busy[id]) return;
  let r = remote && remote.find(x => x.id === id);
  busy[id] = 'Starting…'; renderLib();
  try {
    await getToken();
    if (!r || !r.scriptId) { remote = await listDrive(); localStorage.remote = JSON.stringify(remote); r = remote.find(x => x.id === id); }
    if (!r) throw new Error('That podcast is no longer on Google Drive.');
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // ask the phone not to clear it
    let script = null;
    if (r.scriptId) script = await (await driveGet(`${API}/files/${r.scriptId}?alt=media`)).json();
    // already saved and the MP3 hasn't changed: only the script is new, so keep the audio
    const old = saved.find(m => m.id === id);
    if (old && old.modified === r.modified && await getBlob(id)) {
      await idb('meta', 'readwrite', s => s.put(Object.assign({}, old, { title: (script && script.title) || old.title, script, scriptModified: r.scriptModified })));
      if (cur && cur.id === id) { const inPlayer = !$('ply').classList.contains('off'); closePodcast(); await openPodcast(id, inPlayer); }
      delete busy[id]; renderLib(); toast(script ? 'Script added' : 'Up to date');
      return;
    }
    const res = await driveGet(`${API}/files/${id}?alt=media`);
    const total = +res.headers.get('content-length') || r.size, reader = res.body.getReader(), chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      chunks.push(value); got += value.length;
      const pct = total ? Math.min(99, Math.floor(got / total * 100)) + '%' : mb(got);
      if (busy[id] !== pct) { busy[id] = pct; const b = document.querySelector(`[data-save="${id}"]`); if (b) b.textContent = pct; }
    }
    const blob = new Blob(chunks, { type: 'audio/mpeg' });
    if (cur && cur.id === id) closePodcast();
    await idb('audio', 'readwrite', s => s.put(blob, id));
    await idb('meta', 'readwrite', s => s.put({ id, name: r.name, title: (script && script.title) || r.title, folder: r.folder, size: blob.size, modified: r.modified, scriptModified: r.scriptModified, savedAt: new Date().toISOString(), script }));
    toast('Saved on this phone');
  } catch (e) { driveErr = e.message; }
  delete busy[id]; renderLib();
}

/* ---------------- player ---------------- */
const aud = $('aud');
let cur = null, P = null, curLine = -1, follow = true, raf = 0, url = null, lastSave = 0;
let speed = +localStorage.speed || 1, sleep = null;   // sleep: { until: ms } or { part: index }
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

async function openPodcast(id, show = true) {
  if (cur && cur.id === id) return show && showPlayer();
  const m = (await allSaved()).find(x => x.id === id), blob = await getBlob(id);
  if (!m || !blob) { toast('That podcast is not on this phone any more.'); return renderLib(); }
  closePodcast();
  cur = m;
  // parts and lines with times in the MP3; without a script file, the whole podcast is one part
  const sc = m.script;
  P = sc ? { parts: sc.parts.map(p => ({ title: p.title, n: p.n, start: p.start, dur: p.seconds })), lines: sc.lines.map(([pi, sp, text, at]) => ({ pi, sp, text, at })), total: sc.seconds }
    : { parts: [{ title: 'Whole podcast', n: 1, start: 0, dur: 0 }], lines: [{ pi: 0, sp: '', text: 'There is no script for this podcast. On the PC, open the Upload tab and click "📱 Add for the phone page", then tap ↻ Update here.', at: 0 }], total: 0 };
  P.parts.forEach((p, i) => { p.first = P.lines.findIndex(l => l.pi === i); p.last = P.lines.length - 1 - [...P.lines].reverse().findIndex(l => l.pi === i); });
  P.speakers = [...new Set(P.lines.map(l => l.sp))];
  url = URL.createObjectURL(blob);
  aud.src = url; aud.defaultPlaybackRate = aud.playbackRate = speed;
  aud.addEventListener('loadedmetadata', () => {
    if (!P.total || Math.abs(aud.duration - P.total) > 5) P.total = aud.duration || P.total;
    if (!sc) P.parts[0].dur = P.total;
    const pos = posOf(id); if (pos && pos < P.total - 2) aud.currentTime = pos;
    P.ready = true;
    buildTicks(); render(true);
  }, { once: true });
  buildPlayer(); if (show) showPlayer(); render(true);
  localStorage.last = id;
}
function closePodcast() {
  if (!cur) return;
  savePos(); aud.pause(); aud.removeAttribute('src'); aud.load();
  if (url) URL.revokeObjectURL(url); url = null; cur = null; P = null; curLine = -1;
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  renderMini();
}
function showPlayer() {
  $('lib').classList.add('off'); $('ply').classList.remove('off');
  if (history.state !== 'player') history.pushState('player', '');
  requestAnimationFrame(() => scrollToLine(curLine, false));
}
function showLib() { sheet(false); $('ply').classList.add('off'); $('lib').classList.remove('off'); renderLib(); }
$('back').onclick = () => history.state === 'player' ? history.back() : showLib();
addEventListener('popstate', () => { if (!$('ply').classList.contains('off')) showLib(); });   // the phone's back button

function buildPlayer() {
  $('plTitle').textContent = cur.title;
  const multi = P.speakers.filter(Boolean).length > 1;
  const html = t => esc(t).replace(/&lt;([^&]{1,30})&gt;/g, '<span class="snd">$1</span>');
  $('script').innerHTML = P.parts.map((p, i) => (P.parts.length > 1 ? `<div class="pt">Part ${p.n} · ${esc(p.title)}<span>${fmt(p.start)}</span></div>` : '') +
    P.lines.slice(p.first, p.last + 1).map((l, j) => `<div class="ln" data-i="${p.first + j}">${multi ? `<span class="chip ${P.speakers.indexOf(l.sp) % 2 ? 'd' : 'm'}">${esc(l.sp)}</span>` : ''}${html(l.text)}</div>`).join('')).join('');
  $('partList').innerHTML = P.parts.map((p, i) => `<li data-p="${i}"><span class="k">${p.n}</span><span class="t">${esc(p.title)}</span><span class="d">${p.dur ? fmt(p.dur) : ''}</span></li>`).join('');
  $('speed').textContent = speed + '×';
  buildTicks();
}
function buildTicks() { $('ticks').innerHTML = P && P.total ? P.parts.slice(1).map(p => `<div class="tick" style="left:${p.start / P.total * 100}%"></div>`).join('') : ''; }

const pos = () => aud.currentTime || 0;
const lineAt = s => { let lo = 0, hi = P.lines.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (P.lines[m].at <= s + 1e-3) lo = m; else hi = m - 1; } return lo; };
function seek(s, play) {
  if (!P) return;
  aud.currentTime = Math.min(Math.max(0, s), Math.max(0, (P.total || aud.duration || 0) - 0.05));
  if (play && aud.paused) aud.play().catch(() => {});
  render(true); updateSession();
}
function render(jump) {
  if (!P) return;
  const t = pos(), i = lineAt(t), l = P.lines[i], p = P.parts[l.pi], total = P.total || aud.duration || 0;
  if (i !== curLine) {
    const els = $('script').querySelectorAll('.ln');
    els.forEach((e, k) => { e.classList.toggle('cur', k === i); e.classList.toggle('past', k < i); });
    $('partList').querySelectorAll('li').forEach((e, k) => { e.classList.toggle('cur', k === l.pi); e.classList.toggle('played', k < l.pi); });
    const partChanged = curLine < 0 || P.lines[curLine].pi !== l.pi;
    curLine = i;
    if (follow || jump) { follow = true; $('follow').classList.remove('show'); scrollToLine(i, !jump); }
    if (partChanged) updateSession(true);
  }
  const pct = total ? t / total * 100 : 0;
  $('fill').style.width = pct + '%'; $('knob').style.left = pct + '%';
  $('tNow').textContent = fmt(t); $('tLeft').textContent = total ? '−' + fmt((total - t) / speed) : '';
  $('pbK').textContent = P.parts.length > 1 ? `Part ${p.n} of ${P.parts.length}` : 'Podcast'; $('pbT').textContent = p.title;
  $('lineOf').textContent = p.last > p.first ? `line ${i - p.first + 1} of ${p.last - p.first + 1}` : '';
  renderMini();
  if (Date.now() - lastSave > 3000) savePos();
}
function renderMini() {
  const show = !!P && $('ply').classList.contains('off');
  $('mini').classList.toggle('hidden', !show);
  if (!P) return;
  const l = P.lines[Math.max(0, curLine)], p = P.parts[l.pi], total = P.total || aud.duration || 1;
  $('miniTitle').textContent = cur.title; $('miniLine').textContent = P.parts.length > 1 ? `Part ${p.n} · ${p.title}` : fmt(pos());
  $('miniBar').style.width = (pos() / total * 100) + '%';
}
function savePos() { if (cur && P && P.ready) { localStorage['pos:' + cur.id] = pos().toFixed(1); lastSave = Date.now(); } }

// keep the current line about a third of the way down: glide as it plays on, jump when you skip or tap
let anim = 0;
function scrollToLine(i, glide) {
  const box = $('script'), el = box.querySelector(`.ln[data-i="${i}"]`); if (!el || !box.clientHeight) return;
  const to = Math.max(0, el.offsetTop - box.clientHeight * 0.3), from = box.scrollTop, t0 = performance.now(), id = ++anim;
  if (!glide || Math.abs(to - from) > box.clientHeight) { box.scrollTop = to; return; }
  (function step(now) {
    if (id !== anim) return;
    const k = Math.min(1, (now - t0) / 400); box.scrollTop = from + (to - from) * (1 - Math.pow(1 - k, 3));
    if (k < 1) requestAnimationFrame(step);
  })(t0);
}
const stopFollow = () => { if (!P) return; follow = false; anim++; $('follow').classList.add('show'); };
$('script').addEventListener('touchmove', stopFollow, { passive: true });
$('script').addEventListener('wheel', stopFollow, { passive: true });
$('follow').onclick = () => { follow = true; $('follow').classList.remove('show'); scrollToLine(curLine, false); };

function setIcons() { document.querySelectorAll('.pIc').forEach(s => s.innerHTML = aud.paused ? '<path d="M7 4v16l13-8z"/>' : '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>'); }
function tick() { render(); raf = aud.paused ? 0 : requestAnimationFrame(tick); }
aud.addEventListener('play', () => { setIcons(); if (!raf) raf = requestAnimationFrame(tick); updateSession(); });
aud.addEventListener('pause', () => { setIcons(); savePos(); updateSession(); });
aud.addEventListener('ended', () => { setIcons(); savePos(); });
aud.addEventListener('timeupdate', () => {
  // rendering stops while the screen is off; keep the place, the sleep timer and the lock screen up to date
  if (document.hidden && P) { const i = lineAt(pos()); if (P.lines[i].pi !== (P.lines[curLine] || {}).pi) { curLine = i; updateSession(true); } if (Date.now() - lastSave > 5000) savePos(); }
  if (sleep && !aud.paused) {
    const pi = P && P.lines[lineAt(pos())].pi;
    if ((sleep.until && Date.now() >= sleep.until) || (sleep.part != null && pi !== sleep.part)) {
      if (sleep.part != null) aud.currentTime = P.parts[sleep.part].start + P.parts[sleep.part].dur - 0.1;
      aud.pause(); setSleep(null); toast('Sleep timer: paused');
    }
  }
});

// skipping: going back restarts the current line (or part) unless you are right at its start
function lineBack() { if (!P) return; const t = pos(), i = lineAt(t); seek(t - P.lines[i].at > 1.5 ? P.lines[i].at : P.lines[Math.max(0, i - 1)].at); }
function lineFwd() { if (!P) return; const i = lineAt(pos()); if (i < P.lines.length - 1) seek(P.lines[i + 1].at); }
function partBack() { if (!P) return; const t = pos(), pi = P.lines[lineAt(t)].pi; seek(t - P.parts[pi].start > 3 ? P.parts[pi].start : P.parts[Math.max(0, pi - 1)].start); }
function partFwd() { if (!P) return; const pi = P.lines[lineAt(pos())].pi; if (pi < P.parts.length - 1) seek(P.parts[pi + 1].start); }
const toggle = () => { if (!P) return; aud.paused ? aud.play().catch(() => {}) : aud.pause(); };
$('bPlay').onclick = toggle; $('miniPlay').onclick = e => { e.stopPropagation(); toggle(); };
$('mini').onclick = () => cur && showPlayer();
$('bLP').onclick = lineBack; $('bLN').onclick = lineFwd; $('bPP').onclick = partBack; $('bPN').onclick = partFwd;
$('script').onclick = e => { const l = e.target.closest('.ln'); if (l && P) seek(P.lines[+l.dataset.i].at, true); };
$('speed').onclick = () => {
  speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] || 1; localStorage.speed = speed;
  aud.defaultPlaybackRate = aud.playbackRate = speed; $('speed').textContent = speed + '×'; render(); updateSession();
};
function setSleep(s) {
  sleep = s; const b = $('sleep');
  b.textContent = !s ? '☾ Sleep' : s.part != null ? '☾ End of part' : '☾ ' + Math.round((s.until - Date.now()) / 60000) + ' min';
  b.classList.toggle('on', !!s);
}
$('sleep').onclick = () => {
  if (!P) return;
  const steps = [null, 15, 30, 'part'], now = !sleep ? 0 : sleep.part != null ? 3 : sleep.mins === 15 ? 1 : 2, next = steps[(now + 1) % steps.length];
  setSleep(next == null ? null : next === 'part' ? { part: P.lines[lineAt(pos())].pi } : { until: Date.now() + next * 60000, mins: next });
  toast(!sleep ? 'Sleep timer off' : sleep.part != null ? 'Pauses at the end of this part' : `Pauses in ${next} minutes`);
};

/* parts sheet */
function sheet(on) {
  $('sheet').classList.toggle('on', on); $('scrim').classList.toggle('on', on);
  if (on) { const c = $('partList').querySelector('.cur'); if (c) c.scrollIntoView({ block: 'center' }); }
}
$('partBtn').onclick = $('partsOpen').onclick = () => P && P.parts.length > 1 && sheet(true);
$('scrim').onclick = () => sheet(false);
$('partList').onclick = e => { const li = e.target.closest('li'); if (li) { seek(P.parts[+li.dataset.p].start, true); sheet(false); } };

/* scrubbing */
const scrub = $('scrub');
const posAt = x => { const r = scrub.getBoundingClientRect(); return Math.min(1, Math.max(0, (x - r.left) / r.width)) * (P ? P.total || aud.duration || 0 : 0); };
scrub.addEventListener('pointerdown', e => {
  if (!P) return;
  scrub.setPointerCapture(e.pointerId); seek(posAt(e.clientX));
  const mv = ev => seek(posAt(ev.clientX)), up = () => { scrub.removeEventListener('pointermove', mv); scrub.removeEventListener('pointerup', up); };
  scrub.addEventListener('pointermove', mv); scrub.addEventListener('pointerup', up);
});

/* lock screen and notification controls: back and next skip a line */
function updateSession(meta) {
  if (!('mediaSession' in navigator) || !P) return;
  const ms = navigator.mediaSession, p = P.parts[P.lines[Math.max(0, lineAt(pos()))].pi];
  if (meta || !ms.metadata) {
    ms.metadata = new MediaMetadata({ title: P.parts.length > 1 ? `Part ${p.n} · ${p.title}` : cur.title, artist: cur.title, album: ROOT_NAME,
      artwork: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] });
  }
  ms.playbackState = aud.paused ? 'paused' : 'playing';
  const d = aud.duration;
  if (d && isFinite(d)) try { ms.setPositionState({ duration: d, playbackRate: aud.playbackRate || 1, position: Math.min(pos(), d) }); } catch (e) {}
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession, h = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) {} };
  h('play', () => aud.play()); h('pause', () => aud.pause());
  h('previoustrack', lineBack); h('nexttrack', lineFwd);
  h('seekto', d => seek(d.seekTime));
}

/* ---------------- start ---------------- */
document.addEventListener('visibilitychange', () => { if (document.hidden) savePos(); else if (P) render(true); });
addEventListener('pagehide', savePos);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
renderLib().then(async () => {
  // reopen the last podcast where you left off (paused)
  const last = localStorage.last;
  if (last && saved.some(m => m.id === last)) await openPodcast(last, false);
  if (token && token.exp > Date.now() + 60000) refreshDrive();   // still signed in: check Drive for new podcasts and scripts
});
