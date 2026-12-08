// Hemkassan v1.2 sync rules (FR-11, FR-12). Pure functions, no network or DOM:
// used by app.js and by the Node tests.
(function (root) {
'use strict';

const ms = iso => { const n = Date.parse(iso); return Number.isFinite(n) ? n : 0; };

// Local transaction  <->  database row
function toRow(t) {
  return {id: t.id, date: t.date, type: t.type, amount: t.amount, category: t.category, note: t.note || '',
    created_at: t.createdAt, client_updated_at: t.updatedAt, deleted: !!t.deleted,
    owner: ['p1', 'p2', 'savings'].includes(t.owner) ? t.owner : 'shared', // v1.5
    account: t.owner === 'savings' ? t.account || null : null}; // v1.6
}
function fromRow(r) {
  return {id: r.id, date: String(r.date).slice(0, 10), type: r.type, amount: Number(r.amount), category: r.category,
    note: r.note || '', createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.client_updated_at).toISOString(), deleted: !!r.deleted,
    owner: ['p1', 'p2', 'savings'].includes(r.owner) ? r.owner : 'shared',
    account: r.owner === 'savings' ? r.account || null : null};
}

// A local change: stamp updatedAt strictly later than the previous version (AC-12.3),
// even if the phone's clock went backwards.
function stamp(tx, prev, now = Date.now()) {
  const t = Math.max(now, prev ? ms(prev.updatedAt) + 1 : 0);
  return {...tx, updatedAt: new Date(t).toISOString()};
}

// Merge pulled rows into the local map (id -> tx). Remote wins unless this device has a
// newer, not-yet-sent change for the same transaction (AC-12.2, AC-12.3).
function mergeRemote(txs, pending, rows) {
  const out = {...txs};
  let changed = false;
  for (const r of rows) {
    const remote = fromRow(r), local = out[remote.id];
    if (local && pending.includes(remote.id) && ms(local.updatedAt) >= ms(remote.updatedAt)) continue;
    if (local && ms(local.updatedAt) > ms(remote.updatedAt)) continue;
    if (!local || !sameTx(local, remote)) { out[remote.id] = remote; changed = true; }
  }
  return {txs: out, changed};
}
// v1.13.1: compare field by field, so our own rows echoed back (same values, other key order) are not "changed"
const TX_FIELDS = ['id', 'date', 'type', 'amount', 'category', 'note', 'createdAt', 'updatedAt', 'owner', 'account'];
const sameTx = (a, b) => TX_FIELDS.every(k => (a[k] ?? null) === (b[k] ?? null)) && !!a.deleted === !!b.deleted
  && Object.keys(a).every(k => k === 'deleted' || TX_FIELDS.includes(k));

// After a successful push: drop from pending only what was sent unchanged.
function afterPush(pending, sent, txs) {
  const sentAt = Object.fromEntries(sent.map(t => [t.id, t.updatedAt]));
  return pending.filter(id => !(id in sentAt) || (txs[id] && txs[id].updatedAt !== sentAt[id]));
}

// Pull cursor: newest server_updated_at seen. Re-read a small overlap each time so rows
// committed slightly out of order are never missed (merging is idempotent).
const OVERLAP_MS = 10000;
function nextCursor(cursor, rows) {
  let best = ms(cursor);
  for (const r of rows) best = Math.max(best, ms(r.server_updated_at));
  return best ? new Date(best).toISOString() : null;
}
const pullFrom = cursor => new Date(Math.max(0, ms(cursor) - OVERLAP_MS)).toISOString();

// Settings travel as one unit; the newer one wins (AC-12.3).
function mergeSettings(local, localAt, pendingSettings, remote, remoteAt) {
  if (pendingSettings && ms(localAt) >= ms(remoteAt)) return {settings: local, at: localAt, changed: false};
  const changed = JSON.stringify(local) !== JSON.stringify(remote);
  return {settings: remote, at: remoteAt, changed};
}

// AC-11.3: bring this device's pre-v1.2 data into the household once.
// Old transactions keep their ids, so sending them twice cannot create duplicates.
function migrateLocal(old, HK, now = Date.now()) {
  if (!old || typeof old !== 'object') return {txs: [], settings: null};
  const settings = old.settings ? HK.settingsFrom(old.settings) : null;
  const txs = (Array.isArray(old.txs) ? old.txs : [])
    .filter(t => t && !t.deleted && typeof t.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(t.id) && HK.validDate(t.date)
      && HK.TX_TYPES.includes(t.type) && Number.isSafeInteger(t.amount) && t.amount > 0
      && typeof t.category === 'string' && t.category.length >= 1 && t.category.length <= 30)
    .map(t => ({id: t.id, date: t.date, type: t.type, amount: t.amount, category: t.category,
      note: String(t.note || '').slice(0, 120), createdAt: t.createdAt && ms(t.createdAt) ? new Date(t.createdAt).toISOString() : new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(), deleted: false}));
  return {txs, settings};
}

// Joining a household that already has settings: keep its currency and budgets,
// add any categories this device used that the household lacks.
function unionCategories(base, extra, usedTxs = []) {
  const out = {...base, categories: Object.fromEntries(Object.entries(base.categories).map(([k, v]) => [k, [...v]]))};
  let changed = false;
  const add = (kind, name) => {
    if (!out.categories[kind]) return;
    if (!out.categories[kind].some(c => c.toLocaleLowerCase('sv-SE') === name.toLocaleLowerCase('sv-SE'))) {
      out.categories[kind].push(name); changed = true;
    }
  };
  if (extra) for (const k of Object.keys(out.categories)) for (const c of extra.categories[k] || []) add(k, c);
  for (const t of usedTxs) add(t.type === 'withdrawal' ? 'saving' : t.type, t.category); // v1.13: a withdrawal's category is a savings account
  return {settings: out, changed};
}

// Database error code -> Swedish message (NFR-5)
const ERRORS = {
  already_member: 'Du är redan med i ett hushåll.',
  bad_code: 'Koden stämmer inte. Kontrollera den och försök igen.',
  household_full: 'Hushållet har redan två medlemmar.',
  no_household: 'Du är inte med i något hushåll.',
  not_logged_in: 'Du är inte inloggad.',
  'Invalid login credentials': 'Fel e-post eller lösenord.',
  'Email not confirmed': 'Bekräfta din e-post först – klicka på länken i mejlet.',
  'User already registered': 'Det finns redan ett konto med den e-posten. Logga in i stället.',
};
function errorText(err) {
  const m = String((err && (err.message || err.msg || err.error_description)) || err || '');
  for (const [k, v] of Object.entries(ERRORS)) if (m.includes(k)) return v;
  if (/password.*(6|characters|short)/i.test(m)) return 'Lösenordet måste ha minst 6 tecken.';
  if (/rate limit|too many/i.test(m)) return 'För många försök. Vänta en stund och försök igen.';
  if (/fetch|network|Failed to/i.test(m)) return 'Ingen kontakt med servern. Kontrollera internet.';
  return 'Något gick fel. Försök igen.';
}

const SYNC = {toRow, fromRow, stamp, mergeRemote, afterPush, nextCursor, pullFrom, mergeSettings, migrateLocal, unionCategories, errorText, OVERLAP_MS};
if (typeof module !== 'undefined' && module.exports) module.exports = SYNC; else root.SYNC = SYNC;
})(typeof self !== 'undefined' ? self : this);
