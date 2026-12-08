// Hemkassan core rules (SPEC v1.1), ported 1:1 from hemkassan/core.py.
// Pure functions, no DOM: loaded by the page and by the Node tests.
(function (root) {
'use strict';

const DEFAULT_CURRENCY = 'kr';
const DEFAULT_CATEGORIES = {
  expense: ['Boende', 'Matvaror', 'Räkningar', 'Transport', 'Hälsa', 'Restaurang', 'Nöje', 'Kläder', 'Barn', 'Övrigt'],
  income: ['Lön', 'Bidrag', 'Gåvor', 'Återbetalningar', 'Övrigt'],
  saving: ['Bank', 'Aktier', 'Fonder'], // savings accounts (v1.4 FR-14)
};
const TYPES = ['income', 'expense', 'saving'];
const TYPE_SV = {income: 'inkomst', expense: 'utgift', saving: 'sparande'};
const OWNERS = ['p1', 'p2', 'shared', 'savings']; // v1.5 FR-15; savings = expense paid from a savings account (v1.6)
const DEFAULT_PEOPLE = {p1: 'Oscar', p2: 'Bella'};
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
  return {currency: DEFAULT_CURRENCY, budgets: {}, savingsStart: {}, people: {...DEFAULT_PEOPLE}, rules: {},
    categories: Object.fromEntries(TYPES.map(t => [t, [...DEFAULT_CATEGORIES[t]]]))};
}
function settingsFrom(d) {
  const s = defaultSettings();
  if (!d || typeof d !== 'object') return s;
  // v1.3.2: currency is always kr; any stored value is ignored.
  if (d.budgets && typeof d.budgets === 'object')
    for (const [k, v] of Object.entries(d.budgets)) if (Number.isSafeInteger(v) && v > 0) s.budgets[k] = v;
  if (d.categories && typeof d.categories === 'object')
    for (const t of TYPES) if (Array.isArray(d.categories[t]) && d.categories[t].length) s.categories[t] = d.categories[t].map(String);
  if (d.savingsStart && typeof d.savingsStart === 'object') // v1.4: start balance per savings account
    for (const [k, v] of Object.entries(d.savingsStart))
      if (v && Number.isSafeInteger(v.amount) && v.amount > 0 && validMonth(v.month)) s.savingsStart[k] = {amount: v.amount, month: v.month};
  if (d.rules && typeof d.rules === 'object') // v1.7 FR-16: learned import categories
    for (const [k, v] of Object.entries(d.rules).slice(-150))
      if (/^[ie]:/.test(k) && k.length <= 42 && typeof v === 'string' && v.length <= 32) s.rules[k] = v;
  if (d.people && typeof d.people === 'object') // v1.5: display names
    for (const k of ['p1', 'p2']) { const n = String(d.people[k] ?? '').trim(); if (n && n.length <= 20) s.people[k] = n; }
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
  const owner = OWNERS.includes(data.owner) ? data.owner : 'shared'; // AC-15.1
  let account = null;
  if (owner === 'savings') { // AC-15.6
    if (type !== 'expense') throw new ValidationError('Bara utgifter kan betalas från sparande.');
    if (!settings.categories.saving.includes(data.account)) throw new ValidationError('Välj vilket sparkonto pengarna tas från.');
    account = data.account;
  }
  return {id, date: data.date, type, amount, category: data.category, note, createdAt, owner, account};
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

/* ---------- savings accounts (v1.4: FR-13, FR-14) ---------- */

// AC-13.1 / AC-13.5: per account, total up to the end of `month` (start balance from its month on,
// plus deposits) and the deposits made in `month`.
function savingsOverview(txs, settings, month) {
  const names = [...settings.categories.saving];
  const fromSav = t => t.type === 'expense' && t.owner === 'savings' && t.account; // v1.6 AC-15.6
  for (const t of txs) {
    const n = t.type === 'saving' ? t.category : fromSav(t) ? t.account : null;
    if (n && !names.includes(n)) names.push(n);
  }
  const accounts = names.map(name => {
    const st = settings.savingsStart[name];
    let total = st && st.month <= month ? st.amount : 0, inMonthAmt = 0;
    for (const t of txs) {
      const v = t.type === 'saving' && t.category === name ? t.amount : fromSav(t) && t.account === name ? -t.amount : 0;
      if (!v) continue;
      const m = t.date.slice(0, 7);
      if (m <= month) total += v;
      if (m === month) inMonthAmt += v;
    }
    return {name, total, month: inMonthAmt, listed: settings.categories.saving.includes(name)};
  }).filter(a => a.listed || a.total || a.month);
  return {total: accounts.reduce((n, a) => n + a.total, 0), month: accounts.reduce((n, a) => n + a.month, 0), accounts};
}

// FR-14: apply the "Ändra sparkonton" form. rows = [{orig, name, start, remove}], orig = null for a new row.
// Returns the new settings and the savings transactions that must move to a renamed account.
function editAccounts(settings, txs, rows, nowMonth) {
  const kept = [], seen = new Set(), renames = {}, start = {};
  for (const r of rows) {
    const name = String(r.name || '').trim();
    if (r.remove) continue;
    if (!name) { if (!r.orig) continue; throw new ValidationError('Skriv ett namn på kontot.'); }
    if (name.length > CATEGORY_MAX) throw new ValidationError(`Kontonamnet får vara högst ${CATEGORY_MAX} tecken.`);
    const k = name.toLocaleLowerCase('sv-SE');
    if (seen.has(k)) throw new ValidationError(`Det finns redan ett konto som heter ${name}.`);
    seen.add(k); kept.push(name);
    if (r.orig && r.orig !== name) renames[r.orig] = name;
    const raw = String(r.start ?? '').trim();
    if (!['', '0', '0,00', '0.00'].includes(raw)) {
      const amount = parseAmount(raw);
      if (amount === null) throw new ValidationError(`Startsaldot för ${name} måste vara ett positivt belopp (eller tomt).`);
      const prev = r.orig ? settings.savingsStart[r.orig] : null;
      start[name] = {amount, month: prev && prev.amount === amount ? prev.month : nowMonth}; // AC-14.4
    }
  }
  if (!kept.length) throw new ValidationError('Det måste finnas minst ett sparkonto.');
  const live = txs.filter(t => !t.deleted && t.type === 'saving');
  const paid = txs.filter(t => !t.deleted && t.type === 'expense' && t.owner === 'savings'); // v1.6
  const keptOrig = new Set(rows.filter(r => r.orig && !r.remove && String(r.name || '').trim()).map(r => r.orig));
  for (const old of settings.categories.saving)
    if (!keptOrig.has(old) && (live.some(t => t.category === old) || paid.some(t => t.account === old))) // AC-14.3
      throw new ValidationError(`Kontot ${old} har poster och kan inte tas bort. Byt namn på det eller ändra posterna först.`);
  const moved = [...live.filter(t => renames[t.category]).map(t => ({...t, category: renames[t.category]})), // AC-14.2
                 ...paid.filter(t => renames[t.account]).map(t => ({...t, account: renames[t.account]}))];
  return {settings: {...settings, categories: {...settings.categories, saving: kept}, savingsStart: start}, moved};
}


/* ---------- month view (FR-3 .. FR-8) ---------- */

const inMonth = (txs, month) => txs.filter(t => t.date.slice(0, 7) === month);

const sortNewestFirst = txs => [...txs].sort((a, b) => // AC-3.2
  b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));

function totals(txs) { // FR-4: balance = income − expenses; savings shown separately (v1.3.4)
  let income = 0, expense = 0, saving = 0, fromSavings = 0;
  for (const t of txs) {
    if (t.type === 'income') income += t.amount;
    else if (t.type === 'saving') saving += t.amount;
    else { expense += t.amount; if (t.owner === 'savings') fromSavings += t.amount; }
  }
  // v1.6: expenses paid from savings count in Utgifter but not in Saldo
  return {income, expense, saving, fromSavings, balance: income - (expense - fromSavings)};
}

// AC-15.2 / AC-15.3: personal saldo. Shared income/expenses are split 50/50, the odd öre goes to p1,
// so p1 + p2 always equals totals().balance. Savings do not count (FR-4).
const ownerOf = t => OWNERS.includes(t.owner) ? t.owner : 'shared';
function personTotals(txs) {
  const own = {p1: 0, p2: 0}; let shared = 0;
  for (const t of txs) {
    if (t.type === 'saving' || t.owner === 'savings') continue; // v1.6: paid from savings, not from a person
    const v = t.type === 'income' ? t.amount : -t.amount, o = ownerOf(t);
    if (o === 'shared') shared += v; else own[o] += v;
  }
  const half = Math.trunc(shared / 2), rest = shared - half; // rest has the odd öre, same sign as shared
  return {p1: own.p1 + rest, p2: own.p2 + half};
}
const ownerName = (owner, settings, account) => owner === 'p1' || owner === 'p2' ? settings.people[owner]
  : owner === 'savings' ? `Sparande (${account || '?'})` : 'Gemensamt';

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

// AC-10.1 (v1.8.3): a leading = + - @ tab or CR would make Excel run the field as a formula
const csvField = s => { const v = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; return /[;"\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function toCsv(txs, settings = defaultSettings()) {
  const rows = [...txs].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''));
  return ['datum;typ;kategori;belopp;anteckning;vem', ...rows.map(t => [
    t.date, TYPE_SV[t.type] || 'utgift', csvField(t.category), centsToInput(t.amount), csvField(t.note || ''),
    csvField(ownerName(ownerOf(t), settings, t.account)),
  ].join(';'))].join('\n');
}

const HK = {DEFAULT_CATEGORIES, TYPES, OWNERS, ownerOf, ownerName, personTotals, ValidationError, parseAmount, formatMoney, centsToInput, ymd, validDate, validMonth,
  currentMonth, shiftMonth, defaultSettings, settingsFrom, validateTransaction, addCategory, parseBudgets,
  inMonth, sortNewestFirst, totals, budgetRows, savingsOverview, editAccounts, filterList, toCsv};
if (typeof module !== 'undefined' && module.exports) module.exports = HK; else root.HK = HK;
})(typeof self !== 'undefined' ? self : this);
