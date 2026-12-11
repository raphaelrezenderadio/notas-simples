// Notas Simples 3.0 — versão web (iPhone, tablet, navegador).
// Formato e criptografia: core.js e FORMATO-3.0.md. Acesso ao OneDrive limitado à pasta do app.
import * as C from './core.js?v=30';

const VERSION = '3.0';
const client = 'a5dd7257-54df-4026-bebc-817f7be96c9b';
const redirect = 'https://raphaelrezenderadio.github.io/notas-simples/restrito/';
const authority = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/';
const fileScope = 'https://graph.microsoft.com/Files.ReadWrite.AppFolder';
const scope = 'openid profile offline_access ' + fileScope;
const graph = 'https://graph.microsoft.com/v1.0';
const approvedScopes = new Set(['openid', 'profile', 'offline_access', 'email', 'files.readwrite.appfolder']);
const authKey = 'ns3-auth-' + client;
const $ = id => document.getElementById(id);
const ua = navigator.userAgent;
const DEVICE = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android' : 'Tablet') : 'Navegador';

// ---------- IndexedDB (tudo o que fica no aparelho está cifrado, exceto preferências) ----------
let dbp;
function db() {
  return dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('notas-simples-3', 1);
    r.onupgradeneeded = () => { for (const s of ['meta', 'files', 'pending', 'deletes']) r.result.createObjectStore(s); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
}
const p = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const store = async (name, mode) => (await db()).transaction(name, mode).objectStore(name);
const iget = async (s, k) => p((await store(s, 'readonly')).get(k));
const iput = async (s, k, v) => p((await store(s, 'readwrite')).put(v, k));
const idel = async (s, k) => p((await store(s, 'readwrite')).delete(k));
const iclear = async s => p((await store(s, 'readwrite')).clear());
async function iall(s) { const o = await store(s, 'readonly'); const [k, v] = await Promise.all([p(o.getAllKeys()), p(o.getAll())]); return k.map((x, i) => [x, v[i]]); }

// ---------- estado em memória ----------
let session = null, keys = null, rootId = null;
const parsed = new Map();          // nome do arquivo -> {rev} | {state}
let revs = new Map(), states = [], notes = new Map(), bad = [];
let state = {order: [], pinned: [], open: [], active: null, cursor: {}};
let known = {id: null, time: -1n};
let activeId = null, base = null, dirty = false, firstAt = 0, changedAt = 0, lastInput = 0, marking = false;
let layoutDirtyAt = 0, cursorDirty = false, syncing = false, syncAgain = false, syncTimer = null, lastSyncOk = 0, syncError = '';
let pendingCount = 0;

// ---------- utilidades de interface ----------
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
}
const title = t => (t || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || 'Nova nota';
const preview = t => (t || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(1, 4).join(' · ');
function when(t) {
  const d = C.ticksToDate(t), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  const hm = d.toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'});
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.toDateString() === y.toDateString()) return 'ontem';
  return d.toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit'});
}
const whenLong = t => C.ticksToDate(t).toLocaleString('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'});
let toastTimer;
function toast(text, action, fn) {
  const t = $('toast'); t.replaceChildren(el('span', {text}));
  if (action) t.append(el('button', {type: 'button', text: action, onclick: () => { t.hidden = true; fn(); }}));
  t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, action ? 6000 : 3000);
}
function setChip(kind, text) {
  const c = $('syncChip'); c.className = 'chip' + (kind === 'ok' ? '' : kind === 'busy' ? ' busy' : ' bad'); $('syncText').textContent = text;
}
function updateChip() {
  if (syncing) return setChip('busy', 'Sincronizando…');
  if (syncError) return setChip('bad', navigator.onLine ? 'Não sincronizado' : 'Sem internet');
  if (bad.length) return setChip('bad', bad.length + ' arquivo(s) ignorado(s)');
  if (pendingCount) return setChip('busy', pendingCount + ' a enviar');
  setChip('ok', 'Sincronizado');
}

// ---------- tema e letra (preferências deste aparelho) ----------
let theme = 'auto', fontSize = 17;
const lightQuery = matchMedia('(prefers-color-scheme: light)');
function applyTheme() {
  const light = theme === 'light' || (theme === 'auto' && lightQuery.matches);
  document.body.classList.toggle('light', light);
  document.querySelector('meta[name=theme-color]').content = light ? '#efece4' : '#1b1b1b';
}
lightQuery.addEventListener('change', applyTheme);
function applyFont() { document.documentElement.style.setProperty('--font', fontSize + 'px'); }

// ---------- autenticação Microsoft (somente a pasta do app) ----------
function restrictedScope(v) {
  const s = typeof v === 'string' ? v.toLowerCase().trim().split(/\s+/).map(x => x.replace(/^https:\/\/graph\.microsoft\.com\//, '')) : [];
  return s.includes('files.readwrite.appfolder') && s.every(x => approvedScopes.has(x));
}
const url64 = a => btoa(String.fromCharCode(...a)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
async function login() {
  const verifier = url64(crypto.getRandomValues(new Uint8Array(32))), st = C.newId();
  const challenge = url64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(authKey, JSON.stringify({verifier, state: st}));
  location.href = authority + 'authorize?' + new URLSearchParams({client_id: client, response_type: 'code', redirect_uri: redirect, response_mode: 'query', scope, state: st, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account'});
}
async function timedFetch(url, opt = {}) {
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 25000);
  try { return await fetch(url, {...opt, signal: ctrl.signal}); }
  catch (e) { if (e.name === 'AbortError') throw Error('Tempo limite de conexão'); if (e instanceof TypeError) throw Error('Falha de conexão'); throw e; }
  finally { clearTimeout(t); }
}
async function exchange(fields) {
  const r = await timedFetch(authority + 'token', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: client, redirect_uri: redirect, scope, ...fields})});
  const j = await r.json();
  if (!r.ok) { const e = Error(j.error_description || j.error || 'Falha na autenticação'); e.oauth = j.error; throw e; }
  if (!restrictedScope(j.scope)) { await logout(); throw Error('Permissão rejeitada: o app só aceita acesso à própria pasta.'); }
  const life = Number(j.expires_in);
  if (!j.access_token || !Number.isFinite(life) || life <= 0) throw Error('Resposta de autenticação inválida');
  session = {token: j.access_token, expiry: Date.now() + life * 1000, refresh: j.refresh_token || (fields.grant_type === 'refresh_token' ? session?.refresh : null), scope: j.scope};
  await iput('meta', 'session', session);
}
async function auth() {
  if (session?.token && Date.now() < session.expiry - 60000) return session.token;
  if (session?.refresh) {
    try { await exchange({grant_type: 'refresh_token', refresh_token: session.refresh}); return session.token; }
    catch (e) { if (['invalid_grant', 'interaction_required', 'login_required', 'consent_required'].includes(e.oauth)) { await logout(); throw Error('Sessão Microsoft expirada. Entre de novo.'); } throw e; }
  }
  throw Error('Entre com a conta Microsoft');
}
async function logout() { session = null; await idel('meta', 'session'); }
async function req(path, opt = {}) {
  const u = new URL(path.startsWith('https://') ? path : graph + path);
  if (u.origin !== 'https://graph.microsoft.com') throw Error('Endereço inválido');
  const send = async () => timedFetch(u, {...opt, cache: 'no-store', redirect: 'error', headers: {...opt.headers, Authorization: 'Bearer ' + await auth()}});
  let r = await send();
  if (r.status === 401 && session?.refresh) { session.expiry = 0; r = await send(); }
  if (!r.ok) { const e = Error('OneDrive: HTTP ' + r.status); e.code = r.status; throw e; }
  return r;
}
const itemPath = (parts) => '/me/drive/items/' + encodeURIComponent(rootId) + ':/' + parts.map(encodeURIComponent).join('/');
async function appRoot() {
  if (rootId) return rootId;
  const item = await (await req('/me/drive/special/approot')).json();
  if (typeof item.id !== 'string' || !item.folder) throw Error('Pasta do aplicativo indisponível');
  const bound = await iget('meta', 'rootId');
  if (bound && bound !== item.id) throw Error('Entre com a mesma conta Microsoft usada antes neste aparelho.');
  if (!bound) await iput('meta', 'rootId', item.id);
  return rootId = item.id;
}
async function listChildren(parts) {
  let next = itemPath(parts) + ':/children?$select=id,name,file,folder,size,cTag,@microsoft.graph.downloadUrl&$top=200';
  const out = [];
  try {
    while (next) { const page = await (await req(next)).json(); out.push(...page.value); next = page['@odata.nextLink']; }
  } catch (e) { if (e.code === 404) return []; throw e; }
  return out;
}
async function download(item) {
  let u = item['@microsoft.graph.downloadUrl'];
  if (!u) u = (await (await req('/me/drive/items/' + encodeURIComponent(item.id))).json())['@microsoft.graph.downloadUrl'];
  if (!u || new URL(u).protocol !== 'https:') throw Error('Download indisponível');
  const r = await timedFetch(u, {cache: 'no-store', credentials: 'omit'});
  if (!r.ok) throw Error('Falha ao baixar arquivo: HTTP ' + r.status);
  return r.text();
}
async function upload(parts, body) {
  try { await req(itemPath(parts) + ':/content?@microsoft.graph.conflictBehavior=fail', {method: 'PUT', headers: {'Content-Type': 'text/plain; charset=utf-8'}, body}); }
  catch (e) {
    if (e.code !== 409 && e.code !== 412) throw e;
    const item = await (await req(itemPath(parts))).json();
    if (await download(item) !== body) throw Error('Arquivo já existe com conteúdo diferente; cópia local preservada.');
  }
}
async function removeRemote(parts) { try { await req(itemPath(parts), {method: 'DELETE'}); } catch (e) { if (e.code !== 404) throw e; } }

// ---------- arquivos e modelo ----------
async function ingest(name, raw) {
  try {
    const file = name.split('/')[1];
    if (name.startsWith('Notas/')) { const r = await C.openRevision(keys, raw, file); parsed.set(name, {rev: r}); }
    else { const s = await C.openState(keys, raw, file); parsed.set(name, {state: s}); }
    bad = bad.filter(b => b.name !== name);
  } catch (e) {
    parsed.delete(name);
    if (!bad.some(b => b.name === name)) bad.push({name, reason: e.message});
  }
}
function rebuild() {
  revs = new Map(); states = [];
  for (const v of parsed.values()) { if (v.rev) revs.set(v.rev.id, v.rev); else states.push(v.state); }
  notes = C.buildNotes(revs);
}
const ordered = () => C.orderNotes(notes, state);
async function loadCache() {
  parsed.clear(); bad = [];
  for (const [name, raw] of await iall('files')) await ingest(name, raw);
  rebuild();
  const latest = C.latestState(states);
  if (latest) { known = {id: latest.id, time: latest.time}; state = cloneState(latest); }
  pendingCount = (await iall('pending')).length;
}
const cloneState = s => ({order: [...s.order], pinned: [...s.pinned], open: [...s.open], active: s.active, cursor: {...s.cursor}});

async function writeRev(noteId, parent, text, st) {
  const r = {note: noteId || C.newId(), id: C.newId(), parent: parent ? parent.id : '', state: st, text, device: DEVICE,
    time: (() => { const t = C.nowTicks(); return parent && parent.time >= t ? parent.time + 1n : t; })()};
  const raw = await C.sealRevision(keys, r), name = 'Notas/' + r.id + '.ns3';
  await iput('files', name, raw); await iput('pending', name, raw); pendingCount++;
  parsed.set(name, {rev: r}); rebuild(); scheduleSync(1500);
  return r;
}
function markLayout() { layoutDirtyAt = Date.now(); }
async function writeState() {
  if (activeId) state.cursor[activeId] = $('editor').selectionStart || 0;
  const vis = ordered().map(n => n.id), set = new Set(vis);
  state.order = vis; state.pinned = [...new Set(state.pinned.filter(id => set.has(id)))]; state.open = [...new Set(state.open.filter(id => set.has(id)))];
  if (state.active && !set.has(state.active)) state.active = null;
  state.cursor = Object.fromEntries(Object.entries(state.cursor).filter(([k]) => set.has(k)));
  const s = {...cloneState(state), id: C.newId(), time: C.nowTicks()};
  const raw = await C.sealState(keys, s), name = 'Estado/' + s.id + '.ns3s';
  await iput('files', name, raw); await iput('pending', name, raw); pendingCount++;
  parsed.set(name, {state: s}); rebuild(); known = {id: s.id, time: s.time};
  layoutDirtyAt = 0; cursorDirty = false; scheduleSync(1500);
}

// ---------- sincronização ----------
function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(), ms); }
async function sync() {
  if (!keys || !session) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true; updateChip();
  try {
    await commit();
    if (!navigator.onLine) throw Error('Sem internet');
    await appRoot();
    const dados = await listChildren(['Dados']);
    const vaultItem = dados.find(i => i.name === 'cofre.nsk');
    if (!vaultItem) throw Error('Cofre não encontrado no OneDrive');
    if (vaultItem.cTag !== await iget('meta', 'vaultTag')) {
      const text = await download(vaultItem);
      if (C.parseVault(text).check !== keys.check) { syncing = false; return keyChanged(text); }
      await iput('meta', 'vaultTag', vaultItem.cTag); await iput('meta', 'vaultText', text);
    }
    const cached = new Set((await iall('files')).map(([k]) => k)), pending = new Set((await iall('pending')).map(([k]) => k));
    const want = [];
    for (const folder of ['Notas', 'Estado']) {
      const ext = folder === 'Notas' ? '.ns3' : '.ns3s', remote = new Set();
      for (const it of await listChildren(['Dados', folder])) {
        if (it.folder || !it.name.endsWith(ext)) continue;
        const name = folder + '/' + it.name; remote.add(name);
        if (!cached.has(name)) want.push([name, it]);
      }
      for (const name of cached) if (name.startsWith(folder + '/') && !remote.has(name) && !pending.has(name)) { await idel('files', name); parsed.delete(name); bad = bad.filter(b => b.name !== name); }
    }
    let i = 0;
    await Promise.all(Array.from({length: Math.min(6, want.length)}, async () => {
      while (i < want.length) { const [name, it] = want[i++]; const raw = await download(it); await iput('files', name, raw); await ingest(name, raw); }
    }));
    rebuild();
    await retention();
    applyRemote();
    // só depois de aplicar o estado mais recente grava o deste aparelho (evita apagar mudanças feitas no outro)
    if (layoutDirtyAt || cursorDirty) await writeState();
    for (const [name, raw] of await iall('pending')) { await upload(['Dados', ...name.split('/')], raw); await idel('pending', name); pendingCount = Math.max(0, pendingCount - 1); }
    for (const [name] of await iall('deletes')) { await removeRemote(['Dados', ...name.split('/')]); await idel('deletes', name); }
    syncError = ''; lastSyncOk = Date.now();
  } catch (e) {
    syncError = e.message;
    try { if (layoutDirtyAt || cursorDirty) await writeState(); } catch {}  // sem internet: guarda no aparelho e envia depois
  } finally {
    syncing = false; render(); updateChip();
    if (syncAgain) { syncAgain = false; scheduleSync(300); }
  }
}
function applyRemote() {
  const latest = C.latestState(states);
  if (!latest || latest.id === known.id || latest.time <= known.time) { refreshOpenNote(); return; }
  known = {id: latest.id, time: latest.time};
  // mudança de layout feita aqui depois da do outro aparelho: a daqui vence e será gravada em seguida
  if (layoutDirtyAt && BigInt(layoutDirtyAt) * 10000n + C.TICKS_EPOCH > latest.time) { refreshOpenNote(); return; }
  layoutDirtyAt = 0;
  const busy = dirty || (document.hasFocus() && Date.now() - lastInput < 30000);
  const keepActive = state.active, keepCursor = state.cursor;
  state = cloneState(latest);
  if (cursorDirty && activeId && Number.isInteger(keepCursor[activeId])) state.cursor[activeId] = keepCursor[activeId];
  if (busy) { state.active = keepActive; state.cursor = keepCursor; if (keepActive && !state.open.includes(keepActive)) state.open.push(keepActive); refreshOpenNote(); return; }
  if (state.active && state.active !== activeId && notes.get(state.active)?.head) openNote(state.active, {fromRemote: true});
  else refreshOpenNote();
}
/** Atualiza a nota aberta se outro aparelho gravou uma versão nova. */
function refreshOpenNote() {
  if (!activeId) return;
  const n = notes.get(activeId);
  if (!n || !n.head) { if (!dirty) closeEditor(); return; }
  if (!dirty && base && !n.live.some(r => r.id === base.id)) { base = n.head; showText(base.text, true); }
}
async function retention() {
  const last = Number(await iget('meta', 'lastRetention') || 0);
  if (Date.now() - last < 12 * 3600 * 1000) return;
  const plan = C.retentionPlan(revs, states);
  for (const id of plan.deleteRevs) { const n = 'Notas/' + id + '.ns3'; await iput('deletes', n, 1); await idel('files', n); parsed.delete(n); }
  for (const id of plan.deleteStates) { const n = 'Estado/' + id + '.ns3s'; await iput('deletes', n, 1); await idel('files', n); parsed.delete(n); }
  await iput('meta', 'lastRetention', Date.now()); rebuild();
}

// ---------- lista ----------
function render() {
  const q = $('search').value.trim().toLocaleLowerCase('pt-BR');
  let list = ordered();
  if (q) list = list.filter(n => n.head.text.toLocaleLowerCase('pt-BR').includes(q));
  const box = $('noteList'); box.replaceChildren();
  const pinned = list.filter(n => n.pinned), rest = list.filter(n => !n.pinned);
  const group = (label, items) => {
    if (!items.length) return;
    box.append(el('div', {class: 'section', text: label}));
    const g = el('div', {class: 'group'});
    for (const n of items) {
      const b = el('button', {type: 'button', class: 'item' + (n.id === activeId ? ' sel' : '')},
        el('b', {text: title(n.head.text)}),
        el('small', {}, n.conflict ? el('span', {class: 'warn', text: '⚠ duas versões · '}) : null, document.createTextNode(when(n.head.time) + (preview(n.head.text) ? ' · ' + preview(n.head.text) : ''))));
      b.addEventListener('click', () => { if (!b.dataset.long) openNote(n.id); delete b.dataset.long; });
      longPress(b, () => noteActions(n.id));
      g.append(b);
    }
    box.append(g);
  };
  if (pinned.length) { group('Fixadas', pinned); group('Outras', rest); } else group(q ? 'Resultados' : 'Notas', rest);
  if (!list.length) box.append(el('p', {class: 'muted', text: q ? 'Nada encontrado.' : 'Nenhuma nota ainda. Toque em + para criar.'}));
  const total = [...notes.values()].filter(n => n.head).length;
  $('countText').textContent = total === 1 ? '1 nota' : total + ' notas';
  updateNoteChrome();
}
function longPress(node, fn) {
  let t;
  node.addEventListener('pointerdown', () => { t = setTimeout(() => { node.dataset.long = '1'; fn(); }, 520); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'pointermove']) node.addEventListener(ev, e => { if (ev !== 'pointermove' || Math.abs(e.movementY) > 4) clearTimeout(t); });
  node.addEventListener('contextmenu', e => { e.preventDefault(); clearTimeout(t); fn(); });
}
function sheet(heading, actions) {
  const b = $('sheetBody'); b.replaceChildren(el('div', {class: 'title', text: heading}));
  for (const [label, fn, danger] of actions) b.append(el('button', {type: 'button', role: 'menuitem', class: danger ? 'danger' : '', text: label, onclick: () => { $('sheet').hidden = true; fn(); }}));
  b.append(el('button', {type: 'button', text: 'Cancelar', onclick: () => $('sheet').hidden = true}));
  $('sheet').hidden = false;
}
$('sheet').addEventListener('click', e => { if (e.target === $('sheet')) $('sheet').hidden = true; });
function noteActions(id) {
  const n = notes.get(id); if (!n?.head) return;
  const pinned = state.pinned.includes(id);
  sheet(title(n.head.text), [
    [pinned ? 'Desafixar' : 'Fixar no topo', () => togglePin(id)],
    ['Mover para cima', () => move(id, -1)], ['Mover para baixo', () => move(id, 1)],
    ['Duplicar', () => create(n.head.text)],
    ['Mover para a lixeira', () => trash(id), true],
  ]);
}
function togglePin(id) { state.pinned = state.pinned.includes(id) ? state.pinned.filter(x => x !== id) : [...state.pinned, id]; markLayout(); render(); }
function move(id, d) {
  const list = ordered(), pin = state.pinned.includes(id);
  const grp = list.filter(n => n.pinned === pin).map(n => n.id), i = grp.indexOf(id), j = i + d;
  if (i < 0 || j < 0 || j >= grp.length) return;
  [grp[i], grp[j]] = [grp[j], grp[i]];
  const other = list.filter(n => n.pinned !== pin).map(n => n.id);
  state.order = pin ? [...grp, ...other] : [...other, ...grp]; markLayout(); render();
}

// ---------- editor ----------
const editor = $('editor'), checkView = $('checkView');
const hasChecklist = t => /^[☐☑](?: |$)/m.test(t);
function showText(text, keepCaret) {
  const pos = keepCaret ? editor.selectionStart : 0;
  editor.value = text;
  if (keepCaret) editor.setSelectionRange(Math.min(pos, text.length), Math.min(pos, text.length));
  if (marking) renderChecklist();
  updateNoteChrome();
}
async function openNote(id, opts = {}) {
  await commit();
  const n = notes.get(id); if (!n?.head) return;
  if (activeId && activeId !== id) { state.cursor[activeId] = editor.selectionStart || 0; cursorDirty = true; }
  activeId = id; base = n.head; dirty = false;
  if (!state.open.includes(id)) state.open.push(id);
  if (state.active !== id) { state.active = id; if (!opts.fromRemote) markLayout(); }
  editor.disabled = false; $('emptyNote').hidden = true;
  showText(base.text, false);
  const pos = state.cursor[id];
  if (Number.isInteger(pos)) {
    editor.setSelectionRange(Math.min(pos, editor.value.length), Math.min(pos, editor.value.length));
    requestAnimationFrame(() => { editor.scrollTop = Math.max(0, editor.scrollHeight * (pos / Math.max(1, editor.value.length)) - editor.clientHeight / 3); });
  }
  setMarking(hasChecklist(base.text));
  document.body.classList.add('editing');
  render();
}
function closeEditor() {
  activeId = null; base = null; dirty = false; editor.value = ''; editor.disabled = true; $('emptyNote').hidden = false;
  setMarking(false); document.body.classList.remove('editing'); render();
}
function updateNoteChrome() {
  const n = activeId ? notes.get(activeId) : null, open = !!(n && n.head);
  for (const id of ['itemBtn', 'noteMenuBtn']) $(id).hidden = !open;
  $('conflictBar').hidden = !(open && n.conflict);
  if (open && n.conflict) $('conflictBar').textContent = (n.live.length === 2 ? 'Esta nota tem duas versões' : `Esta nota tem ${n.live.length} versões`) + ' · Resolver';
  $('modeSwitch').hidden = !(open && hasChecklist(editor.value));
  $('noteInfo').textContent = open ? 'Editado ' + (when(base.time).includes(':') ? 'hoje, ' + when(base.time) : when(base.time)) + (base.device ? ' · ' + base.device : '') : '';
  const s = $('saveStatus'); s.replaceChildren();
  if (open) s.append(el('span', {class: 'dot-' + (dirty ? 'busy' : 'ok'), text: dirty ? '○ ' : '● '}), document.createTextNode(dirty ? 'Salvando…' : (pendingCount ? 'Salvo no aparelho' : 'Salvo e enviado')));
}
function noteChanged() {
  if (!activeId) return;
  if (!dirty) firstAt = Date.now();
  dirty = true; changedAt = lastInput = Date.now();
  $('modeSwitch').hidden = !hasChecklist(editor.value);
  saveDraft(); updateNoteChrome();
}
let draftTimer;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(async () => {
    if (!activeId || !dirty) return;
    const raw = await C.sealRevision(keys, {note: activeId, id: C.newId(), parent: base.id, state: 'O', time: C.nowTicks(), text: editor.value, device: DEVICE});
    await iput('meta', 'draft', {raw});
  }, 300);
}
async function commit() {
  if (!activeId || !dirty) return;
  dirty = false; clearTimeout(draftTimer);
  if (editor.value !== base.text) base = await writeRev(activeId, base, editor.value, 'O');
  await idel('meta', 'draft'); updateNoteChrome();
}
editor.addEventListener('input', noteChanged);
editor.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) continueChecklist(e); });
editor.addEventListener('beforeinput', e => { if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') continueChecklist(e); });
editor.addEventListener('select', () => { if (activeId) { state.cursor[activeId] = editor.selectionStart; cursorDirty = true; } });

// checklist
const lineStart = (t, o) => o === 0 ? 0 : t.lastIndexOf('\n', o - 1) + 1;
const itemAt = (t, s) => (t[s] === '☐' || t[s] === '☑') && (t[s + 1] === undefined || t[s + 1] === ' ' || t[s + 1] === '\n');
function edit(start, end, text, caret) { editor.setRangeText(text, start, end, 'end'); if (caret !== undefined) editor.setSelectionRange(caret, caret); noteChanged(); }
function toggleItem() {
  if (!activeId) return; setMarking(false); editor.focus();
  const t = editor.value, s = lineStart(t, editor.selectionStart);
  if (itemAt(t, s)) { const l = t[s + 1] === ' ' ? 2 : 1; edit(s, s + l, '', Math.max(s, editor.selectionStart - l)); }
  else edit(s, s, '☐ ', editor.selectionStart + 2);
}
function continueChecklist(e) {
  if (e.isComposing || !e.cancelable || editor.selectionStart !== editor.selectionEnd) return;
  const t = editor.value, c = editor.selectionStart, s = lineStart(t, c);
  if (!itemAt(t, s) || c <= s) return;
  e.preventDefault();
  const nl = t.indexOf('\n', s), end = nl < 0 ? t.length : nl;
  if (!t.slice(s + 1, end).trim()) edit(s, end, '');
  else { const at = Math.max(c, s + (t[s + 1] === ' ' ? 2 : 1)); edit(at, at, '\n☐ '); }
}
function setMarking(on) {
  marking = on && !editor.disabled && hasChecklist(editor.value);
  $('modeWrite').setAttribute('aria-pressed', String(!marking)); $('modeMark').setAttribute('aria-pressed', String(marking));
  checkView.hidden = !marking; editor.hidden = marking;
  if (marking) renderChecklist();
}
function renderChecklist() {
  const t = editor.value; let off = 0;
  checkView.replaceChildren(...t.split('\n').map(line => {
    const start = off; off += line.length + 1;
    if (!itemAt(t, start)) return el('div', {class: 'ck-text', text: line});
    const done = t[start] === '☑';
    const row = el('button', {type: 'button', role: 'checkbox', 'aria-checked': String(done), class: 'ck-row' + (done ? ' done' : '')},
      el('span', {class: 'ck-box', 'aria-hidden': 'true', text: done ? '✓' : ''}), el('span', {class: 'ck-label', text: line.slice(line[1] === ' ' ? 2 : 1)}));
    row.addEventListener('click', () => {
      if (!itemAt(editor.value, start)) return;
      const m = editor.value[start] === '☑' ? '☐' : '☑';
      editor.value = editor.value.slice(0, start) + m + editor.value.slice(start + 1);
      noteChanged(); renderChecklist();
    });
    return row;
  }));
}
$('modeWrite').onclick = () => { setMarking(false); editor.focus(); };
$('modeMark').onclick = () => setMarking(true);
$('itemBtn').onclick = toggleItem;

// pinça para mudar a letra (só neste aparelho)
let pinch = null;
$('editorWrap').addEventListener('touchstart', e => {
  if (e.touches.length === 2) { const [a, b] = e.touches; pinch = {d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), size: fontSize}; }
}, {passive: true});
$('editorWrap').addEventListener('touchmove', e => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const [a, b] = e.touches, d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  fontSize = Math.round(Math.max(12, Math.min(40, pinch.size * d / pinch.d))); applyFont();
}, {passive: false});
$('editorWrap').addEventListener('touchend', () => { if (pinch) { pinch = null; iput('meta', 'fontSize', fontSize); } });
document.addEventListener('gesturestart', e => e.preventDefault());
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key === '+' || e.key === '=') fontSize = Math.min(40, fontSize + 1); else if (e.key === '-') fontSize = Math.max(12, fontSize - 1); else if (e.key === '0') fontSize = 17; else return;
  e.preventDefault(); applyFont(); iput('meta', 'fontSize', fontSize);
});
document.addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); fontSize = Math.max(12, Math.min(40, fontSize + (e.deltaY < 0 ? 1 : -1))); applyFont(); iput('meta', 'fontSize', fontSize); }, {passive: false});

// ---------- ações ----------
async function create(text) {
  await commit();
  const r = await writeRev(null, null, text, 'O');
  const vis = ordered().map(n => n.id).filter(id => id !== r.note), firstFree = vis.findIndex(id => !state.pinned.includes(id));
  vis.splice(firstFree < 0 ? vis.length : firstFree, 0, r.note); state.order = vis; markLayout();
  await openNote(r.note); setMarking(false); editor.focus();
}
async function trash(id) {
  if (id === activeId) await commit();
  const n = notes.get(id); if (!n?.head) return;
  const wasPinned = state.pinned.includes(id), wasOpen = state.open.includes(id), order = [...ordered().map(x => x.id)];
  for (const h of [...n.live]) await writeRev(id, h, h.text, 'D');
  state.open = state.open.filter(x => x !== id); state.pinned = state.pinned.filter(x => x !== id); markLayout();
  if (id === activeId) closeEditor(); else render();
  toast('Nota na lixeira por 30 dias', 'Desfazer', async () => {
    const m = notes.get(id); if (!m?.dead[0]) return;
    await writeRev(id, m.dead[0], m.dead[0].text, 'O');
    if (wasPinned && !state.pinned.includes(id)) state.pinned.push(id);
    if (wasOpen && !state.open.includes(id)) state.open.push(id);
    state.order = order; markLayout(); render();
  });
}
function noteMenu() {
  const n = notes.get(activeId); if (!n?.head) return;
  const pinned = state.pinned.includes(activeId);
  sheet(title(editor.value), [
    [pinned ? 'Desafixar' : 'Fixar no topo', () => togglePin(activeId)],
    ['Histórico desta nota', showHistory],
    ['Duplicar', () => create(editor.value)],
    ['Fechar (tirar das abas abertas)', async () => { await commit(); state.open = state.open.filter(x => x !== activeId); if (state.active === activeId) state.active = null; markLayout(); closeEditor(); }],
    ['Mover para a lixeira', () => trash(activeId), true],
  ]);
}
function panel(heading, ...content) { $('panelTitle').textContent = heading; $('panelBody').replaceChildren(...content); $('panel').hidden = false; }
const closePanel = () => { $('panel').hidden = true; };
$('panelClose').onclick = closePanel;
async function resolveConflict() {
  await commit();
  const n = notes.get(activeId); if (!n?.conflict) return updateNoteChrome();
  const heads = [...n.live];
  const keep = async chosen => {
    for (const h of heads) if (h.id !== chosen.id) await writeRev(n.id, h, h.text, 'D');
    closePanel(); base = notes.get(n.id).head; showText(base.text, false); render(); toast('Conflito resolvido');
  };
  const merge = async () => {
    const [first, ...others] = heads;
    const text = first.text + others.map(h => `\n\n——— versão de ${h.device || 'outro aparelho'} (${whenLong(h.time)}) ———\n` + h.text).join('');
    const m = await writeRev(n.id, first, text, 'O');
    for (const h of others) await writeRev(n.id, h, h.text, 'D');
    closePanel(); base = notes.get(n.id).head; showText(base.text, false); setMarking(false); render(); editor.focus();
  };
  panel('Resolver versões',
    el('p', {class: 'muted', text: 'Esta nota foi editada em dois aparelhos antes de sincronizar. Nada foi perdido: escolha qual fica ou junte as duas. A versão descartada fica no histórico por 30 dias.'}),
    ...heads.map(h => el('div', {class: 'version'}, el('header', {}, el('b', {text: h.device || 'Aparelho desconhecido'}), el('span', {text: whenLong(h.time)})), el('pre', {text: h.text}),
      el('button', {type: 'button', class: 'primary', text: 'Manter esta versão', onclick: () => keep(h)}))),
    el('button', {type: 'button', class: 'secondary', text: 'Juntar as versões e editar', onclick: merge}));
}
$('conflictBar').onclick = resolveConflict;
async function showHistory() {
  await commit();
  const n = notes.get(activeId); if (!n) return;
  const items = [...n.revs].sort((a, b) => (b.time > a.time ? 1 : -1));
  panel('Histórico · ' + title(n.head?.text),
    el('p', {class: 'muted', text: 'Versões dos últimos 30 dias.'}),
    ...items.map(r => el('div', {class: 'version'}, el('header', {}, el('b', {text: whenLong(r.time)}), el('span', {text: (r.device || '?') + (r.state === 'D' ? ' · lixeira' : '') + (n.live.some(h => h.id === r.id) ? ' · atual' : '')})),
      el('pre', {text: r.text}),
      n.live.some(h => h.id === r.id) ? null : el('button', {type: 'button', class: 'secondary', text: 'Restaurar esta versão', onclick: async () => { editor.value = r.text; noteChanged(); await commit(); closePanel(); showText(editor.value, false); render(); toast('Versão restaurada'); }}))));
}
function showTrash() {
  const items = [...notes.values()].filter(n => n.trashed).sort((a, b) => (b.dead[0].time > a.dead[0].time ? 1 : -1));
  const rows = items.map(n => {
    const days = Math.max(0, 30 - Number((C.nowTicks() - n.dead[0].time) / C.TICKS_PER_DAY));
    return el('div', {class: 'version'}, el('header', {}, el('b', {text: title(n.dead[0].text)}), el('span', {text: `apaga em ${days} dia(s)`})), el('pre', {text: n.dead[0].text}),
      el('div', {class: 'opt'},
        el('button', {type: 'button', text: 'Restaurar', onclick: async () => { await writeRev(n.id, n.dead[0], n.dead[0].text, 'O'); closePanel(); await openNote(n.id); toast('Nota restaurada'); }}),
        el('button', {type: 'button', text: 'Excluir definitivamente', onclick: async () => {
          if (!confirm('Apagar esta nota e todas as versões agora? Não há como desfazer.')) return;
          for (const r of n.revs) { const name = 'Notas/' + r.id + '.ns3'; await iput('deletes', name, 1); await idel('files', name); await idel('pending', name); parsed.delete(name); }
          rebuild(); showTrash(); render(); scheduleSync(500);
        }})));
  });
  panel('Lixeira', ...(rows.length ? rows : [el('p', {class: 'muted', text: 'A lixeira está vazia.'})]));
}
function showSettings() {
  const themeBtn = (v, l) => el('button', {type: 'button', 'aria-pressed': String(theme === v), text: l, onclick: async () => { theme = v; await iput('meta', 'theme', v); applyTheme(); showSettings(); }});
  const fontBtn = (d, l) => el('button', {type: 'button', text: l, onclick: async () => { fontSize = d === 0 ? 17 : Math.max(12, Math.min(40, fontSize + d)); applyFont(); await iput('meta', 'fontSize', fontSize); showSettings(); }});
  panel('Configurações',
    el('div', {class: 'row'}, el('span', {text: 'Lixeira'}), el('button', {type: 'button', text: 'Abrir', onclick: showTrash})),
    el('h3', {text: 'Tema neste aparelho'}), el('div', {class: 'opt'}, themeBtn('auto', 'Automático'), themeBtn('light', 'Claro'), themeBtn('dark', 'Escuro')),
    el('h3', {text: `Tamanho da letra neste aparelho: ${fontSize}`}), el('div', {class: 'opt'}, fontBtn(-1, 'A−'), fontBtn(1, 'A+'), fontBtn(0, 'Padrão')),
    el('h3', {text: 'Sincronização'}),
    el('p', {class: 'muted', text: syncError ? 'Último erro: ' + syncError : lastSyncOk ? 'Última sincronização: ' + new Date(lastSyncOk).toLocaleTimeString('pt-BR') : 'Ainda não sincronizado nesta sessão.'}),
    bad.length ? el('p', {class: 'error', text: `${bad.length} arquivo(s) ignorado(s): ` + bad.slice(0, 5).map(b => b.name.split('/')[1] + ' (' + b.reason + ')').join('; ')}) : null,
    el('div', {class: 'opt'}, el('button', {type: 'button', text: 'Sincronizar agora', onclick: () => { closePanel(); sync(); }})),
    el('h3', {text: 'Segurança'}),
    el('p', {class: 'muted', text: 'Notas cifradas com AES-256. O app só acessa a própria pasta no OneDrive. A chave fica guardada neste aparelho.'}),
    el('div', {class: 'opt'},
      el('button', {type: 'button', text: 'Sair da conta Microsoft', onclick: async () => { await commit(); await logout(); location.reload(); }}),
      el('button', {type: 'button', text: 'Esquecer a chave neste aparelho', onclick: async () => {
        if (!confirm('Apagar a chave e as notas guardadas neste aparelho? As notas continuam no OneDrive; para abrir de novo será preciso digitar a senha.')) return;
        await commit(); if (layoutDirtyAt || cursorDirty) await writeState(); await sync();
        if ((await iall('pending')).length && !confirm('Ainda há alterações não enviadas. Apagar mesmo assim?')) return;
        for (const s of ['files', 'pending', 'deletes']) await iclear(s);
        for (const k of ['keys', 'master', 'draft', 'vaultTag', 'vaultText']) await idel('meta', k);
        location.reload();
      }})),
    el('p', {class: 'muted', text: 'Notas Simples ' + VERSION + ' · ' + DEVICE}));
}
$('menuBtn').onclick = showSettings;
$('newBtn').onclick = () => create('');
$('noteMenuBtn').onclick = noteMenu;
$('search').addEventListener('input', render);
$('backBtn').onclick = async () => { await commit(); if (activeId) { state.cursor[activeId] = editor.selectionStart; cursorDirty = true; } document.body.classList.remove('editing'); render(); };

// ---------- ciclo de vida ----------
setInterval(async () => {
  if (!keys) return;
  if (dirty && (Date.now() - changedAt >= 2000 || Date.now() - firstAt >= 15000)) await commit();
  if (layoutDirtyAt && Date.now() - layoutDirtyAt >= 1000 && !syncing) sync();
}, 500);
setInterval(() => { if (keys && session && document.visibilityState === 'visible') sync(); }, 30000);
addEventListener('online', () => sync());
document.addEventListener('visibilitychange', async () => {
  if (!keys) return;
  if (document.visibilityState === 'hidden') { await commit(); if (activeId) { state.cursor[activeId] = editor.selectionStart; cursorDirty = true; } sync(); }
  else sync();
});
addEventListener('pagehide', () => { commit(); });

// ---------- início ----------
function showStart(heading, text, mode) {
  $('app').hidden = true; $('screenStart').hidden = false;
  $('startTitle').textContent = heading; $('startText').textContent = text; $('startError').textContent = '';
  $('unlockForm').hidden = mode !== 'unlock'; $('loginBtn').hidden = mode !== 'login';
  if (mode === 'unlock') setTimeout(() => $('secret').focus(), 50);
}
$('loginBtn').onclick = () => login().catch(e => $('startError').textContent = e.message);
async function saveKeys(k, master) {
  try { await iput('meta', 'keys', {enc: k.enc, mac: k.mac, check: k.check}); await idel('meta', 'master'); }
  catch { await iput('meta', 'master', master); }  // navegador que não guarda chaves não exportáveis
}
async function loadKeys() {
  const k = await iget('meta', 'keys');
  if (k?.enc && k?.mac && k?.check) return k;
  const m = await iget('meta', 'master');
  return m ? C.keysFromMaster(new Uint8Array(m)) : null;
}
async function keyChanged(text) {
  await iput('meta', 'vaultText', text);
  keys = null;
  showStart('A chave das notas mudou', 'A senha mestra foi trocada em outro aparelho. Digite a senha nova uma vez para continuar.', 'unlock');
}
$('unlockForm').addEventListener('submit', async e => {
  e.preventDefault();
  const secret = $('secret').value; if (!secret) return;
  $('unlockBtn').disabled = true; $('startError').textContent = 'Conferindo…';
  try {
    const text = await iget('meta', 'vaultText');
    const res = await C.unlockVault(text, secret);
    if (!res) { $('startError').textContent = 'Senha ou chave incorreta.'; return; }
    const oldCheck = (await loadKeys())?.check;
    if (oldCheck && oldCheck !== res.keys.check) { for (const s of ['files', 'pending', 'deletes']) await iclear(s); }
    await saveKeys(res.keys, res.master); keys = res.keys; $('secret').value = '';
    await iput('meta', 'vaultTag', null);
    await startApp();
  } catch (err) { $('startError').textContent = err.message; }
  finally { $('unlockBtn').disabled = false; }
});
/** Notas que a versão 2.x deixou neste aparelho sem enviar: entram como revisões cifradas e o texto aberto é apagado. */
async function importLegacy() {
  const key = 'ns-mobile-appfolder-v1-real';
  let old; try { old = JSON.parse(localStorage.getItem(key) || 'null'); } catch { old = null; }
  if (old) {
    const rows = new Map((old.rows || []).map(r => [r.id, r]));
    for (const id of old.pending || []) {
      const r = rows.get(id); if (!r || !/^[0-9a-f]{32}$/.test(r.note) || !/^[0-9a-f]{32}$/.test(r.id)) continue;
      const rev = {note: r.note, id: r.id, parent: /^[0-9a-f]{32}$/.test(r.parent || '') ? r.parent : '', state: r.state === 'D' ? 'D' : 'O', time: BigInt(r.time || C.nowTicks()), text: String(r.text || ''), device: DEVICE + ' (2.x)'};
      const raw = await C.sealRevision(keys, rev), name = 'Notas/' + rev.id + '.ns3';
      await iput('files', name, raw); await iput('pending', name, raw);
    }
    if (old.draft?.base?.id && typeof old.draft.text === 'string') {
      const b = old.draft.base, rev = {note: b.note, id: C.newId(), parent: b.id, state: 'O', time: C.nowTicks(), text: old.draft.text, device: DEVICE + ' (2.x)'};
      if (/^[0-9a-f]{32}$/.test(b.note)) { const raw = await C.sealRevision(keys, rev), name = 'Notas/' + rev.id + '.ns3'; await iput('files', name, raw); await iput('pending', name, raw); }
    }
  }
  for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && (k.startsWith('ns-mobile') || k.startsWith('ns-appfolder-root'))) localStorage.removeItem(k); }
  try { for (const k of ['ns-ms-session-v1', 'ns-auth', 'ns-ms-appfolder-v1-' + client, 'ns-auth-appfolder-v1-' + client]) sessionStorage.removeItem(k); } catch {}
}
async function startApp() {
  await importLegacy();
  await loadCache();
  const d = await iget('meta', 'draft');
  if (d?.raw) { try { const r = await C.openRevision(keys, d.raw); const parent = revs.get(r.parent); if (parent && parent.text !== r.text) await writeRev(r.note, parent, r.text, 'O'); } catch {} await idel('meta', 'draft'); }
  $('screenStart').hidden = true; $('app').hidden = false;
  render(); updateChip();
  const wide = matchMedia('(min-width:700px)').matches;
  if (state.active && notes.get(state.active)?.head) await openNote(state.active, {fromRemote: true});
  else if (wide) { const first = ordered()[0]; if (first) await openNote(first.id, {fromRemote: true}); }
  sync();
}
async function start() {
  theme = (await iget('meta', 'theme')) || 'auto'; fontSize = Number(await iget('meta', 'fontSize')) || 17; applyTheme(); applyFont();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'}).catch(() => {});
  try {
    const q = new URLSearchParams(location.search);
    if (q.has('code') || q.has('error')) {
      const saved = JSON.parse(sessionStorage.getItem(authKey) || 'null');
      history.replaceState(null, '', new URL(redirect).pathname); sessionStorage.removeItem(authKey);
      if (!saved?.verifier || saved.state !== q.get('state')) throw Error('Não foi possível concluir o login nesta janela. Tente de novo.');
      if (q.has('error')) throw Error('Login Microsoft interrompido. Tente de novo.');
      await exchange({grant_type: 'authorization_code', code: q.get('code'), code_verifier: saved.verifier});
    }
  } catch (e) { showStart('Notas Simples', 'Entre com a conta Microsoft que guarda suas notas.', 'login'); $('startError').textContent = e.message; return; }
  session = await iget('meta', 'session') || null;
  if (session && !restrictedScope(session.scope)) { await logout(); }
  keys = await loadKeys();
  if (keys) return startApp();
  if (!session) return showStart('Notas Simples', 'Entre com a conta Microsoft que guarda suas notas. O app só tem acesso à própria pasta no OneDrive.', 'login');
  showStart('Notas Simples', 'Procurando suas notas no OneDrive…', 'none');
  try {
    await appRoot();
    const v = (await listChildren(['Dados'])).find(i => i.name === 'cofre.nsk');
    if (!v) return showStart('Ainda não há notas cifradas', 'Abra primeiro o Notas Simples 3.0 no PC de mesa: ele cria a senha mestra e cifra as notas. Depois volte aqui.', 'login');
    await iput('meta', 'vaultText', await download(v));
    showStart('Desbloquear suas notas neste aparelho', 'Suas notas estão cifradas no OneDrive. Digite a senha mestra uma única vez: este aparelho guarda a chave e não pede de novo.', 'unlock');
  } catch (e) { showStart('Notas Simples', 'Não foi possível acessar o OneDrive.', 'login'); $('startError').textContent = e.message; }
}
start();

// Ganchos para testes automatizados (não usados pela interface).
globalThis.__ns = {get notes() { return notes; }, get state() { return state; }, get bad() { return bad; }, sync, create, commit, get activeId() { return activeId; }, get pendingCount() { return pendingCount; }};
