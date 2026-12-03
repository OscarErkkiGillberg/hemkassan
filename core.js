// Hemkassan core rules (SPEC v1.1), ported 1:1 from hemkassan/core.py.
// Pure functions, no DOM: loaded by the page and by the Node tests.
(function (root) {
'use strict';

const DEFAULT_CURRENCY = 'kr';
const DEFAULT_CATEGORIES = {
  expense: ['Boende', 'Matvaror', 'Räkningar', 'Transport', 'Hälsa', 'Restaurang', 'Nöje', 'Kläder', 'Barn', 'Övrigt'],
  income: ['Lön', 'Bidrag', 'Gåvor', 'Återbetalningar', 'Övrigt'],
  saving: ['Sparkonto', 'Buffert', 'Pension', 'Fonder', 'Övrigt'], // v1.3 FR-13
};
const TYPES = ['income', 'expense', 'saving'];
const TYPE_SV = {income: 'inkomst', expense: 'utgift', saving: 'sparande'};
const NOTE_MAX = 120, CATEGORY_MAX = 30, CAUTION_RATIO = 0.8; // AC-6.2

class ValidationError extends Error {} // message is Swedish, user-facing (NFR-5)

/* ---------- amounts ---------- */

// AC-1.3: "12,50", "12.5", "1 200,00", "1.200,50" -> cents. The last , or . is the decimal mark.
// AC-1.1: empty, 0, negative or not a number -> null.
function parseAmount(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).replace(/[\s  ']/g, '');
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  if (lc >= 0 && ld >= 0) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else s = s.replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2)); // exact, no float maths
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

// sv-SE: "1 234,50 kr" (no-break spaces), minus sign U+2212.
function formatMoney(cents, currency = DEFAULT_CURRENCY) {
  const sign = cents < 0 ? '−' : '';
  const a = Math.abs(cents), whole = Math.floor(a / 100), frac = a % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${sign}${grouped},${String(frac).padStart(2, '0')} ${currency}`;
}

const centsToInput = c => `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`;

/* ---------- dates ---------- */

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number), dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
const validMonth = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const currentMonth = (today = new Date()) => ymd(today).slice(0, 7); // AC-3.1
function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number), d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/* ---------- settings ---------- */

function defaultSettings() {
  return {currency: DEFAULT_CURRENCY, budgets: {},
    categories: Object.fromEntries(TYPES.map(t => [t, [...DEFAULT_CATEGORIES[t]]]))};
}
function settingsFrom(d) {
  const s = defaultSettings();
  if (!d || typeof d !== 'object') return s;
  if (typeof d.currency === 'string' && d.currency.trim()) s.currency = d.currency.trim().slice(0, 10);
  if (d.budgets && typeof d.budgets === 'object')
    for (const [k, v] of Object.entries(d.budgets)) if (Number.isSafeInteger(v) && v > 0) s.budgets[k] = v;
  if (d.categories && typeof d.categories === 'object')
    for (const t of TYPES) if (Array.isArray(d.categories[t]) && d.categories[t].length) s.categories[t] = d.categories[t].map(String);
  return s;
}

/* ---------- transactions ---------- */

const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function validateTransaction(data, settings, existing = null) {
  if (!data || typeof data !== 'object') throw new ValidationError('Ogiltig post.');
  const type = data.type;
  if (!TYPES.includes(type)) throw new ValidationError('Välj utgift, inkomst eller sparande.');
  let amount = data.amount;
  if (!Number.isSafeInteger(amount)) amount = typeof amount === 'number' ? null : parseAmount(amount);
  if (amount === null || amount <= 0) throw new ValidationError('Ange ett belopp större än 0, t.ex. 12,50');
  if (!validDate(data.date)) throw new ValidationError('Välj ett datum.');
  if (!settings.categories[type].includes(data.category)) throw new ValidationError('Välj en kategori som finns.');
  const note = typeof data.note === 'string' ? data.note.trim() : '';
  if (note.length > NOTE_MAX) throw new ValidationError(`Anteckningen får vara högst ${NOTE_MAX} tecken.`);
  const id = typeof data.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(data.id) ? data.id : newId();
  const createdAt = (existing && existing.createdAt) || (typeof data.createdAt === 'string' && data.createdAt) || new Date().toISOString();
  return {id, date: data.date, type, amount, category: data.category, note, createdAt};
}

/* ---------- settings changes ---------- */

function addCategory(settings, kind, name) { // FR-7
  if (!TYPES.includes(kind)) throw new ValidationError('Välj utgift, inkomst eller sparande.');
  name = String(name || '').trim();
  if (!name) throw new ValidationError('Skriv ett namn.');
  if (name.length > CATEGORY_MAX) throw new ValidationError(`Namnet får vara högst ${CATEGORY_MAX} tecken.`);
  const k = name.toLocaleLowerCase('sv-SE');
  if (settings.categories[kind].some(c => c.toLocaleLowerCase('sv-SE') === k)) throw new ValidationError('Kategorin finns redan.');
  return {...settings, categories: {...settings.categories, [kind]: [...settings.categories[kind], name]}};
}

function parseBudgets(raw, settings) { // FR-6, AC-6.3: empty or 0 = no budget
  const out = {};
  for (const [cat, v] of Object.entries(raw || {})) {
    if (!settings.categories.expense.includes(cat)) continue;
    if (Number.isSafeInteger(v)) { if (v > 0) out[cat] = v; continue; }
    const s = String(v ?? '').trim();
    if (['', '0', '0,00', '0.00'].includes(s)) continue;
    const c = parseAmount(s);
    if (c === null) throw new ValidationError('Budget måste vara ett positivt belopp (eller tomt).');
    out[cat] = c;
  }
  return out;
}

function setCurrency(settings, cur) {
  cur = String(cur || '').trim();
  if (!cur || cur.length > 10) throw new ValidationError('Valutan ska vara 1–10 tecken, t.ex. kr.');
  return {...settings, currency: cur};
}

/* ---------- month view (FR-3 .. FR-8) ---------- */

const inMonth = (txs, month) => txs.filter(t => t.date.slice(0, 7) === month);

const sortNewestFirst = txs => [...txs].sort((a, b) => // AC-3.2
  b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));

function totals(txs) { // FR-4: balance = income − expenses − savings (v1.3)
  let income = 0, expense = 0, saving = 0;
  for (const t of txs) {
    if (t.type === 'income') income += t.amount;
    else if (t.type === 'saving') saving += t.amount;
    else expense += t.amount;
  }
  return {income, expense, saving, balance: income - expense - saving};
}

function budgetRows(txs, budgets) { // FR-5 + FR-6
  const spent = {};
  for (const t of txs) if (t.type === 'expense') spent[t.category] = (spent[t.category] || 0) + t.amount;
  const cats = new Set([...Object.keys(spent), ...Object.keys(budgets).filter(c => budgets[c] > 0)]);
  const rows = [...cats].map(c => {
    const s = spent[c] || 0, b = budgets[c] || 0, ratio = b ? s / b : null;
    const status = !b ? 'none' : s > b ? 'over' : ratio >= CAUTION_RATIO ? 'caution' : 'ok';
    return {category: c, spent: s, budget: b, fill: ratio === null ? null : Math.min(1, ratio), over: b ? Math.max(0, s - b) : 0, status};
  });
  return rows.sort((a, b) => b.spent - a.spent || a.category.localeCompare(b.category, 'sv-SE'));
}

function filterList(txs, query = '', category = '') { // FR-8
  const q = String(query).trim().toLocaleLowerCase('sv-SE');
  return txs.filter(t => (!category || t.category === category) &&
    (!q || (t.note || '').toLocaleLowerCase('sv-SE').includes(q) || t.category.toLocaleLowerCase('sv-SE').includes(q)));
}

/* ---------- export (FR-10) ---------- */

const csvField = v => /[;"\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
function toCsv(txs) {
  const rows = [...txs].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''));
  return ['datum;typ;kategori;belopp;anteckning', ...rows.map(t => [
    t.date, TYPE_SV[t.type] || 'utgift', csvField(t.category), centsToInput(t.amount), csvField(t.note || ''),
  ].join(';'))].join('\n');
}

const HK = {DEFAULT_CATEGORIES, TYPES, ValidationError, parseAmount, formatMoney, centsToInput, ymd, validDate, validMonth,
  currentMonth, shiftMonth, defaultSettings, settingsFrom, validateTransaction, addCategory, parseBudgets, setCurrency,
  inMonth, sortNewestFirst, totals, budgetRows, filterList, toCsv};
if (typeof module !== 'undefined' && module.exports) module.exports = HK; else root.HK = HK;
})(typeof self !== 'undefined' ? self : this);
