// Notas Simples 3.0 — núcleo comum da versão web (formato em FORMATO-3.0.md).
// Sem dependências: usa apenas a Web Crypto API (navegador ou Node 20+).
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', {fatal: true});

export const ITERATIONS = 600000;
export const TICKS_EPOCH = 621355968000000000n;
export const TICKS_PER_DAY = 864000000000n;
export const RETENTION_DAYS = 30n;

export const newId = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
};
export const nowTicks = () => BigInt(Date.now()) * 10000n + TICKS_EPOCH;
export const ticksToDate = t => new Date(Number((BigInt(t) - TICKS_EPOCH) / 10000n));
const isId = s => /^[0-9a-f]{32}$/.test(s);

export function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function fromB64(s) {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw Error('Base64 inválido');
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}
const toHex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
function fromHex(h) {
  if (!/^[0-9A-Fa-f]*$/.test(h) || h.length % 2) throw Error('Hex inválido');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

// ---------- chaves ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export const normalizeRecovery = s => String(s).toUpperCase().replace(/[\s-]/g, '');
export const looksLikeRecovery = s => /^[A-Z2-7]{32}$/.test(normalizeRecovery(s));
export const formatRecovery = s => normalizeRecovery(s).match(/.{1,4}/g).join('-');
const secretBytes = (secret, recovery) =>
  enc.encode(recovery ? normalizeRecovery(secret) : String(secret).normalize('NFC'));

async function derive(secretB, salt, iterations) {
  const base = await subtle.importKey('raw', secretB, 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt, iterations}, base, 512));
  return {enc: bits.slice(0, 32), mac: bits.slice(32)};
}
async function aesEncrypt(keyBytesOrKey, plain) {
  const key = keyBytesOrKey instanceof Uint8Array
    ? await subtle.importKey('raw', keyBytesOrKey, 'AES-CBC', false, ['encrypt']) : keyBytesOrKey;
  const iv = crypto.getRandomValues(new Uint8Array(16));
  return concat(iv, new Uint8Array(await subtle.encrypt({name: 'AES-CBC', iv}, key, plain)));
}
async function aesDecrypt(keyBytesOrKey, data) {
  if (data.length < 32 || data.length % 16) throw Error('Conteúdo cifrado inválido');
  const key = keyBytesOrKey instanceof Uint8Array
    ? await subtle.importKey('raw', keyBytesOrKey, 'AES-CBC', false, ['decrypt']) : keyBytesOrKey;
  return new Uint8Array(await subtle.decrypt({name: 'AES-CBC', iv: data.slice(0, 16)}, key, data.slice(16)));
}
async function hmacKey(bytes, extractable = false) {
  return subtle.importKey('raw', bytes, {name: 'HMAC', hash: 'SHA-256'}, extractable, ['sign', 'verify']);
}
async function hmac(key, data) {
  return new Uint8Array(await subtle.sign('HMAC', key, data));
}

async function wrap(master, secretB, salt, iterations) {
  const k = await derive(secretB, salt, iterations);
  const ct = await aesEncrypt(k.enc, master);
  return toB64(concat(ct, await hmac(await hmacKey(k.mac), ct)));
}
async function unwrap(wrapped, secretB, salt, iterations) {
  const data = fromB64(wrapped);
  if (data.length < 64) throw Error('Cofre inválido');
  const k = await derive(secretB, salt, iterations);
  const ct = data.slice(0, data.length - 32), tag = data.slice(data.length - 32);
  if (!await subtle.verify('HMAC', await hmacKey(k.mac), tag, ct)) return null;
  return aesDecrypt(k.enc, ct);
}

/** Chaves de trabalho, não exportáveis. */
export async function keysFromMaster(master) {
  if (master.length !== 64) throw Error('Chave mestra inválida');
  const encK = await subtle.importKey('raw', master.slice(0, 32), 'AES-CBC', false, ['encrypt', 'decrypt']);
  const macK = await hmacKey(master.slice(32));
  const check = toHex(await hmac(macK, enc.encode('NotasSimples-chave'))).slice(0, 32);
  return {enc: encK, mac: macK, check};
}

export async function createVault(password, iterations = ITERATIONS) {
  if (String(password).length < 8) throw Error('A senha precisa ter pelo menos 8 caracteres');
  const master = crypto.getRandomValues(new Uint8Array(64));
  const recovery = base32(crypto.getRandomValues(new Uint8Array(20)));
  const saltP = crypto.getRandomValues(new Uint8Array(16)), saltR = crypto.getRandomValues(new Uint8Array(16));
  const keys = await keysFromMaster(master);
  const text = ['NSK1', String(iterations), toB64(saltP), await wrap(master, secretBytes(password, false), saltP, iterations),
    toB64(saltR), await wrap(master, secretBytes(recovery, true), saltR, iterations), keys.check].join('\n') + '\n';
  return {text, recovery: formatRecovery(recovery), keys, master};
}

export function parseVault(text) {
  const a = text.replace(/^﻿/, '').split(/\r?\n/);
  if (a.at(-1) === '') a.pop();
  if (a.length !== 7 || a[0] !== 'NSK1' || !/^\d+$/.test(a[1])) throw Error('Cofre em formato desconhecido');
  const iterations = Number(a[1]);
  if (iterations < 100000 || iterations > 10000000) throw Error('Cofre inválido');
  return {iterations, saltP: fromB64(a[2]), wrapP: a[3], saltR: fromB64(a[4]), wrapR: a[5], check: a[6]};
}

/** Abre o cofre com a senha ou com a chave de recuperação. Retorna null se não confere. */
export async function unlockVault(text, secret) {
  const v = parseVault(text);
  let master = await unwrap(v.wrapP, secretBytes(secret, false), v.saltP, v.iterations);
  if (!master && looksLikeRecovery(secret)) master = await unwrap(v.wrapR, secretBytes(secret, true), v.saltR, v.iterations);
  if (!master) return null;
  const keys = await keysFromMaster(master);
  if (keys.check !== v.check) throw Error('Cofre corrompido');
  return {keys, master};
}

/** Troca a senha mantendo a mesma chave mestra. */
export async function rewrapVault(text, master, newPassword) {
  const v = parseVault(text);
  if (String(newPassword).length < 8) throw Error('A senha precisa ter pelo menos 8 caracteres');
  const saltP = crypto.getRandomValues(new Uint8Array(16));
  return ['NSK1', String(v.iterations), toB64(saltP), await wrap(master, secretBytes(newPassword, false), saltP, v.iterations),
    toB64(v.saltR), v.wrapR, v.check].join('\n') + '\n';
}

// ---------- registros ----------
async function seal(keys, lines, payloadObj) {
  const payload = toB64(await aesEncrypt(keys.enc, enc.encode(JSON.stringify(payloadObj))));
  const body = [...lines, payload].join('\n');
  return body + '\n' + toHex(await hmac(keys.mac, enc.encode(body))) + '\n';
}
async function open(keys, a, count) {
  const body = a.slice(0, count).join('\n');
  if (!await subtle.verify('HMAC', keys.mac, fromHex(a[count]), enc.encode(body))) throw Error('Autenticação falhou (chave diferente ou arquivo alterado)');
  return JSON.parse(dec.decode(await aesDecrypt(keys.enc, fromB64(a[count - 1]))));
}
const splitLines = raw => { const a = raw.replace(/^﻿/, '').split(/\r?\n/); if (a.at(-1) === '') a.pop(); return a; };

export async function sealRevision(keys, r) {
  if (!isId(r.note) || !isId(r.id) || (r.parent && !isId(r.parent)) || !['O', 'D'].includes(r.state)) throw Error('Revisão inválida');
  return seal(keys, ['NS3', r.note, r.id, r.parent || '', r.state, String(r.time)], {text: r.text, device: r.device || ''});
}
export async function openRevision(keys, raw, fileName) {
  const a = splitLines(raw);
  if (a.length !== 8 || a[0] !== 'NS3') throw Error('Formato desconhecido');
  const [, note, id, parent, state, time] = a;
  if (!isId(note) || !isId(id) || (parent && !isId(parent)) || parent === id || !['O', 'D'].includes(state) || !/^\d{1,19}$/.test(time)) throw Error('Identificador inválido');
  if (fileName && fileName !== id + '.ns3') throw Error('Nome do arquivo não confere');
  const p = await open(keys, a, 7);
  if (typeof p.text !== 'string') throw Error('Conteúdo inválido');
  return {note, id, parent, state, time: BigInt(time), text: p.text, device: typeof p.device === 'string' ? p.device : ''};
}

export async function sealState(keys, s) {
  if (!isId(s.id)) throw Error('Estado inválido');
  return seal(keys, ['NS3S', s.id, String(s.time)], {v: 1, order: s.order || [], pinned: s.pinned || [], open: s.open || [], active: s.active || null, cursor: s.cursor || {}});
}
export async function openState(keys, raw, fileName) {
  const a = splitLines(raw);
  if (a.length !== 5 || a[0] !== 'NS3S' || !isId(a[1]) || !/^\d{1,19}$/.test(a[2])) throw Error('Formato desconhecido');
  if (fileName && fileName !== a[1] + '.ns3s') throw Error('Nome do arquivo não confere');
  const p = await open(keys, a, 4);
  const ids = x => Array.isArray(x) ? x.filter(isId) : [];
  const cursor = {};
  if (p.cursor && typeof p.cursor === 'object') for (const [k, v] of Object.entries(p.cursor)) if (isId(k) && Number.isInteger(v) && v >= 0) cursor[k] = v;
  return {id: a[1], time: BigInt(a[2]), order: ids(p.order), pinned: ids(p.pinned), open: ids(p.open), active: isId(p.active) ? p.active : null, cursor};
}

// ---------- modelo ----------
/** Agrupa revisões em notas. revs: Map ou array de revisões abertas. */
export function buildNotes(revs) {
  const list = [...(revs.values ? revs.values() : revs)];
  const parents = new Set(list.map(r => r.parent).filter(Boolean));
  const notes = new Map();
  for (const r of list) {
    let n = notes.get(r.note);
    if (!n) notes.set(r.note, n = {id: r.note, revs: [], live: [], dead: [], created: r.time, updated: r.time});
    n.revs.push(r);
    if (r.time < n.created) n.created = r.time;
    if (r.time > n.updated) n.updated = r.time;
    if (!parents.has(r.id)) (r.state === 'O' ? n.live : n.dead).push(r);
  }
  const byTime = (x, y) => (y.time > x.time ? 1 : y.time < x.time ? -1 : y.id.localeCompare(x.id));
  for (const n of notes.values()) {
    n.live.sort(byTime); n.dead.sort(byTime);
    n.head = n.live[0] || null;
    n.conflict = n.live.length > 1;
    n.trashed = !n.head && n.dead.length > 0;
  }
  return notes;
}

/** Ordem de exibição: fixadas primeiro, depois as outras; ambas seguindo state.order. */
export function orderNotes(notes, state) {
  const visible = [...notes.values()].filter(n => n.head);
  const pos = new Map((state?.order || []).map((id, i) => [id, i]));
  const pinned = new Set(state?.pinned || []);
  const key = n => pos.has(n.id) ? [0, pos.get(n.id), 0n] : [1, 0, n.created];
  visible.sort((a, b) => {
    const pa = pinned.has(a.id) ? 0 : 1, pb = pinned.has(b.id) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ka = key(a), kb = key(b);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    return ka[2] < kb[2] ? -1 : ka[2] > kb[2] ? 1 : a.id.localeCompare(b.id);
  });
  return visible.map(n => ({...n, pinned: pinned.has(n.id)}));
}

export function latestState(states) {
  let best = null;
  for (const s of states) if (!best || s.time > best.time || (s.time === best.time && s.id > best.id)) best = s;
  return best;
}

/** O que a limpeza de 30 dias deve apagar. */
export function retentionPlan(revs, states, now = nowTicks()) {
  const cutoff = now - RETENTION_DAYS * TICKS_PER_DAY;
  const notes = buildNotes(revs);
  const keepLive = new Set();
  for (const n of notes.values()) for (const h of n.live) keepLive.add(h.id);
  const deleteRevs = [...(revs.values ? revs.values() : revs)].filter(r => r.time < cutoff && !keepLive.has(r.id)).map(r => r.id);
  const sorted = [...states].sort((a, b) => (b.time > a.time ? 1 : b.time < a.time ? -1 : 0));
  const dayAgo = now - TICKS_PER_DAY;
  const deleteStates = sorted.slice(5).filter(s => s.time < dayAgo).map(s => s.id);
  return {deleteRevs, deleteStates};
}
