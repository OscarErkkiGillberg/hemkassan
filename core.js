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
const TYPE_SV = {income: 'inkomst', expense: 'utgift', saving: 'sparande', withdrawal: 'uttag'};
// v1.13 FR-21: a withdrawal moves money out of a savings account back to a person. It has no category list
// of its own: its category is the savings account. TYPES stays the three category lists.
const TX_TYPES = [...TYPES, 'withdrawal'];
const catKind = type => (type === 'withdrawal' ? 'saving' : type);
const isSavingsMove = t => t.type === 'saving' || t.type === 'withdrawal';
const OWNERS = ['p1', 'p2', 'shared', 'savings']; // v1.5 FR-15; savings = expense paid from a savings account (v1.6)
const DEFAULT_PEOPLE = {p1: 'Oscar', p2: 'Bella'};
const NOTE_MAX = 120, CATEGORY_MAX = 30, CAUTION_RATIO = 0.8; // AC-6.2
const blankAmount = s => ['', '0', '0,00', '0.00'].includes(s); // empty or 0 = none (budgets, start balances, goals)
const GOAL_MAX = 1e11; // v1.12: a billion kronor, in öre
// v1.12: maps keyed by user-chosen names (budgets, savingsStart, goals). Read only own keys and write with
// defineProperty, so names like "constructor" or "__proto__" are ordinary keys.
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const put = (o, k, v) => { Object.defineProperty(o, k, {value: v, enumerable: true, writable: true, configurable: true}); return o; };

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
  return {currency: DEFAULT_CURRENCY, budgets: {}, savingsStart: {}, goals: {}, people: {...DEFAULT_PEOPLE}, rules: {}, recurring: [],
    categories: Object.fromEntries(TYPES.map(t => [t, [...DEFAULT_CATEGORIES[t]]]))};
}
function settingsFrom(d) {
  const s = defaultSettings();
  if (!d || typeof d !== 'object') return s;
  // v1.3.2: currency is always kr; any stored value is ignored.
  if (d.budgets && typeof d.budgets === 'object')
    for (const [k, v] of Object.entries(d.budgets)) if (Number.isSafeInteger(v) && v > 0) put(s.budgets, k, v);
  if (d.categories && typeof d.categories === 'object')
    for (const t of TYPES) if (Array.isArray(d.categories[t]) && d.categories[t].length) s.categories[t] = d.categories[t].map(String);
  if (d.savingsStart && typeof d.savingsStart === 'object') // v1.4: start balance per savings account
    for (const [k, v] of Object.entries(d.savingsStart))
      if (v && Number.isSafeInteger(v.amount) && v.amount > 0 && validMonth(v.month)) put(s.savingsStart, k, {amount: v.amount, month: v.month});
  if (d.goals && typeof d.goals === 'object') // v1.12 FR-20: savings goal per account
    for (const [k, v] of Object.entries(d.goals))
      if (v && Number.isSafeInteger(v.amount) && v.amount > 0 && v.amount <= GOAL_MAX && k.length <= CATEGORY_MAX)
        put(s.goals, k, {amount: v.amount, month: validMonth(v.month) ? v.month : null});
  if (d.rules && typeof d.rules === 'object') // v1.7 FR-16: learned import categories
    for (const [k, v] of Object.entries(d.rules).slice(-150))
      if (/^[ie]:/.test(k) && k.length <= 42 && typeof v === 'string' && v.length <= 32) s.rules[k] = v;
  if (Array.isArray(d.recurring)) // v1.9 FR-17: recurring templates, at most REC_MAX
    s.recurring = d.recurring.map(cleanTemplate).filter(Boolean).slice(0, REC_MAX);
  if (d.people && typeof d.people === 'object') // v1.5: display names
    for (const k of ['p1', 'p2']) { const n = String(d.people[k] ?? '').trim(); if (n && n.length <= 20) s.people[k] = n; }
  return s;
}

/* ---------- transactions ---------- */

const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function validateTransaction(data, settings, existing = null) {
  if (!data || typeof data !== 'object') throw new ValidationError('Ogiltig post.');
  const type = data.type;
  if (!TX_TYPES.includes(type)) throw new ValidationError('Välj utgift, inkomst, sparande eller uttag.');
  let amount = data.amount;
  if (!Number.isSafeInteger(amount)) amount = typeof amount === 'number' ? null : parseAmount(amount);
  if (amount === null || amount <= 0) throw new ValidationError('Ange ett belopp större än 0, t.ex. 12,50');
  if (!validDate(data.date)) throw new ValidationError('Välj ett datum.');
  if (!settings.categories[catKind(type)].includes(data.category))
    throw new ValidationError(type === 'withdrawal' ? 'Välj vilket sparkonto pengarna tas ut från.' : 'Välj en kategori som finns.');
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

// FR-18 (v1.10): apply "Ändra kategorier" to the expense or income list.
// rows = the full list in its new order: [{orig, name, remove, moveTo}] (orig null = new; moveTo = orig of a kept row).
// Returns {settings, moved}; moved = live transactions whose category changed (the caller stamps and syncs them).
function editCategories(settings, txs, kind, rows) {
  if (kind !== 'expense' && kind !== 'income') throw new ValidationError('Välj utgift eller inkomst.');
  const lower = s => s.toLocaleLowerCase('sv-SE');
  // old name -> new name (rename or move), or null (removed, nothing to move). A Map, so names like
  // "constructor" or "__proto__" are never confused with built-in object properties.
  const kept = [], seen = new Set(), map = new Map();
  const finalName = orig => { const r = rows.find(x => x.orig === orig && !x.remove && String(x.name || '').trim()); return r ? String(r.name).trim() : null; };
  for (const r of rows) {
    if (r.remove) continue;
    const name = String(r.name || '').trim();
    if (!name) { if (!r.orig) continue; throw new ValidationError('Skriv ett namn på kategorin.'); }
    if (name.length > CATEGORY_MAX) throw new ValidationError(`Namnet får vara högst ${CATEGORY_MAX} tecken.`);
    if (seen.has(lower(name))) throw new ValidationError(`Det finns redan en kategori som heter ${name}.`);
    seen.add(lower(name)); kept.push(name);
    if (r.orig && r.orig !== name) map.set(r.orig, name); // AC-18.1
  }
  if (!kept.length) throw new ValidationError('Det måste finnas minst en kategori.'); // AC-18.4
  const live = txs.filter(t => !t.deleted && t.type === kind);
  const templates = settings.recurring || [];
  for (const r of rows) if (r.remove && r.orig) { // AC-18.2
    const used = live.some(t => t.category === r.orig) || templates.some(t => t.type === kind && t.category === r.orig);
    const target = r.moveTo ? finalName(r.moveTo) : null;
    if (used && !target) throw new ValidationError(`Välj vart posterna för ${r.orig} ska flyttas.`);
    map.set(r.orig, target); // null: nothing used it; its budget and learned rules go away
  }
  const to = c => (map.has(c) ? map.get(c) : c);
  const moved = live.filter(t => map.get(t.category)).map(t => ({...t, category: map.get(t.category)}));
  let budgets = settings.budgets;
  if (kind === 'expense') { // renamed with the category; a removed one is added to its target's budget
    const sum = new Map();
    for (const [cat, v] of Object.entries(settings.budgets)) {
      const dest = to(cat);
      if (dest && kept.includes(dest)) sum.set(dest, (sum.get(dest) || 0) + v);
    }
    budgets = Object.fromEntries(sum);
  }
  const prefix = kind === 'expense' ? 'e:' : 'i:', rules = {};
  for (const [k, v] of Object.entries(settings.rules || {})) {
    if (!k.startsWith(prefix) || v.startsWith('s:') || !map.has(v)) { rules[k] = v; continue; }
    if (map.get(v)) rules[k] = map.get(v);
  }
  const recurring = templates.map(t => t.type === kind && map.get(t.category) ? {...t, category: map.get(t.category)} : t);
  // renamed: old -> new for every category whose entries now live under another name (used for open forms)
  const renamed = new Map([...map].filter(([, v]) => v));
  return {settings: {...settings, categories: {...settings.categories, [kind]: kept}, budgets, rules, recurring}, moved, renamed};
}

function parseBudgets(raw, settings) { // FR-6, AC-6.3: empty or 0 = no budget
  const out = {};
  for (const [cat, v] of Object.entries(raw || {})) {
    if (!settings.categories.expense.includes(cat)) continue;
    if (Number.isSafeInteger(v)) { if (v > 0) put(out, cat, v); continue; }
    const s = String(v ?? '').trim();
    if (blankAmount(s)) continue;
    const c = parseAmount(s);
    if (c === null) throw new ValidationError('Budget måste vara ett positivt belopp (eller tomt).');
    put(out, cat, c);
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
    const n = isSavingsMove(t) ? t.category : fromSav(t) ? t.account : null;
    if (n && !names.includes(n)) names.push(n);
  }
  const accounts = names.map(name => {
    const st = own(settings.savingsStart, name);
    let total = st && st.month <= month ? st.amount : 0, inMonthAmt = 0;
    for (const t of txs) {
      const v = t.category === name && t.type === 'saving' ? t.amount : t.category === name && t.type === 'withdrawal' ? -t.amount // v1.13 AC-21.2
        : fromSav(t) && t.account === name ? -t.amount : 0;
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
  const kept = [], seen = new Set(), renames = Object.create(null), start = {}, goals = {};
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
    if (!blankAmount(raw)) {
      const amount = parseAmount(raw);
      if (amount === null) throw new ValidationError(`Startsaldot för ${name} måste vara ett positivt belopp (eller tomt).`);
      const prev = r.orig ? own(settings.savingsStart, r.orig) : null;
      put(start, name, {amount, month: prev && prev.amount === amount ? prev.month : nowMonth}); // AC-14.4
    }
    if ('goal' in r) { // v1.12 AC-20.1: empty or 0 = no goal
      const g = String(r.goal ?? '').trim();
      if (!blankAmount(g)) {
        const amount = parseAmount(g);
        if (amount === null || amount > GOAL_MAX) throw new ValidationError(`Målet för ${name} måste vara ett positivt belopp (eller tomt).`);
        const gm = String(r.goalMonth ?? '').trim();
        if (gm && !validMonth(gm)) throw new ValidationError(`Välj en månad för ${name} (eller lämna tomt).`);
        put(goals, name, {amount, month: gm || null});
      }
    } else if (r.orig && own(settings.goals, r.orig)) put(goals, name, own(settings.goals, r.orig)); // rename keeps the goal
  }
  if (!kept.length) throw new ValidationError('Det måste finnas minst ett sparkonto.');
  const live = txs.filter(t => !t.deleted && isSavingsMove(t)); // v1.13 AC-21.5: withdrawals too
  const paid = txs.filter(t => !t.deleted && t.type === 'expense' && t.owner === 'savings'); // v1.6
  const keptOrig = new Set(rows.filter(r => r.orig && !r.remove && String(r.name || '').trim()).map(r => r.orig));
  for (const old of settings.categories.saving)
    if (!keptOrig.has(old) && (live.some(t => t.category === old) || paid.some(t => t.account === old))) // AC-14.3
      throw new ValidationError(`Kontot ${old} har poster och kan inte tas bort. Byt namn på det eller ändra posterna först.`);
  const moved = [...live.filter(t => renames[t.category]).map(t => ({...t, category: renames[t.category]})), // AC-14.2
                 ...paid.filter(t => renames[t.account]).map(t => ({...t, account: renames[t.account]}))];
  const used = (settings.recurring || []).filter(r => r.type === 'saving' || r.owner === 'savings'); // v1.9 AC-14.3
  for (const old of settings.categories.saving)
    if (!keptOrig.has(old) && used.some(r => (r.type === 'saving' ? r.category : r.account) === old))
      throw new ValidationError(`Kontot ${old} används av en återkommande post. Sluta upprepa den eller byt namn på kontot.`);
  const recurring = (settings.recurring || []).map(r => // v1.9 AC-14.2
    r.type === 'saving' && renames[r.category] ? {...r, category: renames[r.category]}
      : r.owner === 'savings' && renames[r.account] ? {...r, account: renames[r.account]} : r);
  return {settings: {...settings, categories: {...settings.categories, saving: kept}, savingsStart: start, goals, recurring}, moved};
}

// v1.12 FR-20: progress towards a savings goal. total = the account's total today; nowMonth = the current month.
const monthsBetween = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
function goalStatus(goal, total, nowMonth) {
  const reached = total >= goal.amount, left = Math.max(0, goal.amount - total);
  const pct = reached ? 100 : Math.max(0, Math.floor(total * 100 / goal.amount)); // AC-20.2: 100 % only when reached
  const fill = Math.min(1, Math.max(0, total / goal.amount));
  const late = !!goal.month && goal.month < nowMonth && !reached; // AC-20.4
  const monthsLeft = goal.month && !late ? monthsBetween(nowMonth, goal.month) + 1 : null; // AC-20.3: this month and the goal month count
  const perMonth = monthsLeft && !reached ? Math.ceil(left / monthsLeft / 100) * 100 : null; // whole kronor, rounded up
  return {pct, fill, left, reached, late, monthsLeft, perMonth};
}

/* ---------- recurring transactions (v1.9 FR-17) ---------- */

const REC_MAX = 25, REC_NOTE_MAX = 60, REC_EVERY = ['month', 'year'];
const daysIn = (y, m) => new Date(y, m, 0).getDate(); // m = 1..12
// AC-17.3: fixed id per occurrence, so both phones create the same entry (never twice)
const recurringId = (tpl, date) => `r${tpl.id}-${tpl.every === 'year' ? date.slice(0, 4) : date.slice(0, 4) + date.slice(5, 7)}`;
// AC-17.2: occurrences from start, day 29-31 -> last day of shorter months. Calls fn(date) until it returns false.
function eachOccurrence(tpl, fn) {
  const [sy, sm, sd0] = tpl.start.split('-').map(Number), sd = tpl.day || sd0; // day: set by "Ändra" (AC-17.5)
  for (let i = 0; i < 1200; i++) {
    const y = tpl.every === 'year' ? sy + i : sy + Math.floor((sm - 1 + i) / 12);
    const m = tpl.every === 'year' ? sm : (sm - 1 + i) % 12 + 1;
    if (fn(`${y}-${pad(m)}-${pad(Math.min(sd, daysIn(y, m)))}`) === false) return;
  }
}
function nextDue(tpl, today = ymd(new Date())) { // first occurrence after today
  let next = null;
  eachOccurrence(tpl, d => { if (d > today) { next = d; return false; } });
  return next;
}
const tplData = (tpl, date) => ({id: recurringId(tpl, date), type: tpl.type, amount: tpl.amount, date, category: tpl.category,
  note: tpl.note, owner: tpl.owner, account: tpl.account, createdAt: date + 'T00:00:00.000Z'});
// AC-17.5: '' if the template can still be saved, otherwise the Swedish reason
function recurringProblem(tpl, settings) {
  try { validateTransaction(tplData(tpl, tpl.start), settings); return ''; }
  catch (e) { if (e instanceof ValidationError) return e.message; throw e; }
}
// AC-17.2/17.3: the entries that are due up to today and do not exist yet (also not as deleted markers).
// updatedAt = the due date, so any real edit or delete (later) wins over a re-creation.
function dueRecurring(settings, txm, today = ymd(new Date())) {
  const out = [];
  for (const tpl of settings.recurring || []) {
    if (recurringProblem(tpl, settings)) continue;
    eachOccurrence(tpl, date => {
      if (date > today) return false;
      const t = tplData(tpl, date);
      if (!txm[t.id]) out.push({...validateTransaction(t, settings), updatedAt: t.createdAt, deleted: false});
    });
  }
  return out;
}
function cleanTemplate(r) { // settingsFrom: keep only well-formed templates
  if (!r || typeof r !== 'object' || !/^[a-z0-9]{1,12}$/.test(r.id) || !TYPES.includes(r.type) || !REC_EVERY.includes(r.every)) return null;
  if (!Number.isSafeInteger(r.amount) || r.amount <= 0 || !validDate(r.start) || !OWNERS.includes(r.owner)) return null;
  if (typeof r.category !== 'string' || !r.category || r.category.length > CATEGORY_MAX) return null;
  const note = typeof r.note === 'string' ? r.note.slice(0, REC_NOTE_MAX) : '';
  const account = r.owner === 'savings' && typeof r.account === 'string' ? r.account.slice(0, CATEGORY_MAX) : null;
  const out = {id: r.id, type: r.type, amount: r.amount, category: r.category, note, owner: r.owner, account, every: r.every, start: r.start};
  if (Number.isInteger(r.day) && r.day >= 1 && r.day <= 31) out.day = r.day;
  return out;
}
const tplDay = tpl => tpl.day || Number(tpl.start.slice(8)); // for display
// AC-17.1: tx = a validated transaction (from the form). Returns {settings, template}.
function addRecurring(settings, tx, every) {
  if (!REC_EVERY.includes(every)) throw new ValidationError('Välj varje månad eller varje år.');
  const list = settings.recurring || [];
  if (list.length >= REC_MAX) throw new ValidationError(`Du kan ha högst ${REC_MAX} återkommande poster.`);
  if (tx.note.length > REC_NOTE_MAX) throw new ValidationError(`En återkommande post får ha högst ${REC_NOTE_MAX} tecken i anteckningen.`);
  let id; do id = Math.random().toString(36).slice(2, 10); while (!/^[a-z0-9]{1,12}$/.test(id) || list.some(r => r.id === id));
  const template = cleanTemplate({...tx, id, every, start: tx.date});
  return {settings: {...settings, recurring: [...list, template]}, template};
}
// AC-17.5 "Ändra": amount, day of month, note. Affects only entries not created yet.
function updateRecurring(settings, id, {amount, day, note}) {
  const list = settings.recurring || [], tpl = list.find(r => r.id === id);
  if (!tpl) throw new ValidationError('Den återkommande posten finns inte längre.');
  const cents = parseAmount(amount);
  if (cents === null) throw new ValidationError('Ange ett belopp större än 0, t.ex. 12,50');
  const d = Number(day);
  if (!Number.isInteger(d) || d < 1 || d > 31) throw new ValidationError('Dagen måste vara 1–31.');
  const n = String(note ?? '').trim();
  if (n.length > REC_NOTE_MAX) throw new ValidationError(`Anteckningen får vara högst ${REC_NOTE_MAX} tecken.`);
  // ids hold only the month/year, so a new day never creates a second entry for a month that already has one
  const next = {...tpl, amount: cents, note: n, day: d === Number(tpl.start.slice(8)) ? undefined : d};
  return {...settings, recurring: list.map(r => r.id === id ? cleanTemplate(next) : r)};
}
const removeRecurring = (settings, id) => ({...settings, recurring: (settings.recurring || []).filter(r => r.id !== id)});

// v1.9: settings are stored as one value with a database size limit (20 000 bytes). If they would grow
// past SETTINGS_MAX bytes of JSON, drop the oldest learned import rules (only suggestions) until they fit.
const SETTINGS_MAX = 16000;
const jsonBytes = v => new TextEncoder().encode(JSON.stringify(v)).length;
function fitSettings(settings) {
  if (jsonBytes(settings) <= SETTINGS_MAX) return settings;
  const keys = Object.keys(settings.rules || {});
  let lo = 0, hi = keys.length; // smallest number of oldest rules to drop
  const without = n => ({...settings, rules: Object.fromEntries(keys.slice(n).map(k => [k, settings.rules[k]]))});
  while (lo < hi) { const mid = (lo + hi) >> 1; if (jsonBytes(without(mid)) <= SETTINGS_MAX) hi = mid; else lo = mid + 1; }
  return without(lo);
}


/* ---------- month view (FR-3 .. FR-8) ---------- */

const inMonth = (txs, month) => txs.filter(t => t.date.slice(0, 7) === month);

const sortNewestFirst = txs => [...txs].sort((a, b) => // AC-3.2
  b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));

function totals(txs) { // FR-4: balance = income − expenses; savings shown separately (v1.3.4)
  let income = 0, expense = 0, saving = 0, fromSavings = 0, withdrawal = 0;
  for (const t of txs) {
    if (t.type === 'income') income += t.amount;
    else if (t.type === 'saving') saving += t.amount;
    else if (t.type === 'withdrawal') withdrawal += t.amount;
    else if (t.type === 'expense') { expense += t.amount; if (t.owner === 'savings') fromSavings += t.amount; } // explicit: an unknown type counts nowhere
  }
  // v1.6: expenses paid from savings count in Utgifter but not in Saldo; v1.13: withdrawals raise Saldo (AC-21.3)
  return {income, expense, saving, fromSavings, withdrawal, balance: income - (expense - fromSavings) + withdrawal};
}

// v1.11 FR-19: the 12 months up to and including endMonth, plus per-category totals vs the 12 months before
function yearOverview(txs, endMonth) {
  const months = [], idx = new Map(), start = shiftMonth(endMonth, -11), prevStart = shiftMonth(endMonth, -23);
  for (let i = 0; i < 12; i++) { const m = shiftMonth(start, i); idx.set(m, i); months.push({month: m, income: 0, expense: 0, saving: 0}); }
  const cats = new Map(), cat = (t) => { const k = t.type + '\u0000' + t.category;
    if (!cats.has(k)) cats.set(k, {type: t.type, category: t.category, total: 0, prevTotal: 0}); return cats.get(k); };
  const inYear = [];
  for (const t of txs) {
    if (t.deleted) continue;
    const m = t.date.slice(0, 7);
    if (idx.has(m)) {
      inYear.push(t); // AC-19.1: expense includes paid-from-savings, as FR-4; AC-21.6: saving = deposits − withdrawals
      if (t.type === 'withdrawal') months[idx.get(m)].saving -= t.amount; else months[idx.get(m)][t.type] += t.amount;
      if (t.type === 'income' || t.type === 'expense') cat(t).total += t.amount;
    } else if (m >= prevStart && m < start && (t.type === 'income' || t.type === 'expense')) cat(t).prevTotal += t.amount;
  }
  const categories = [...cats.values()].filter(c => c.total > 0).map(c => ({...c, avg: Math.round(c.total / 12), // AC-19.3
    change: c.prevTotal > 0 ? Math.round((c.total - c.prevTotal) / c.prevTotal * 100) : null}))
    .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category, 'sv-SE'));
  return {start, end: endMonth, months, categories, totals: totals(inYear), empty: !inYear.length}; // AC-19.2, AC-19.4
}

// AC-15.2 / AC-15.3: personal saldo. Shared income/expenses are split 50/50, the odd öre goes to p1,
// so p1 + p2 always equals totals().balance. Savings do not count (FR-4).
const ownerOf = t => OWNERS.includes(t.owner) ? t.owner : 'shared';
function personTotals(txs) {
  const own = {p1: 0, p2: 0}; let shared = 0;
  for (const t of txs) {
    if (t.owner === 'savings') continue; // v1.6: paid from savings, not from a person
    const v = t.type === 'income' || t.type === 'withdrawal' ? t.amount : t.type === 'expense' ? -t.amount : 0, o = ownerOf(t); // v1.13 AC-21.3
    if (!v) continue; // savings deposits (and any unknown type) don't change a saldo
    if (o === 'shared') shared += v; else own[o] += v;
  }
  const half = Math.trunc(shared / 2), rest = shared - half; // rest has the odd öre, same sign as shared
  return {p1: own.p1 + rest, p2: own.p2 + half};
}
const ownerName = (owner, settings, account) => owner === 'p1' || owner === 'p2' ? settings.people[owner]
  : owner === 'savings' ? `Sparande (${account || '?'})` : 'Gemensamt';

function budgetRows(txs, budgets) { // FR-5 + FR-6
  const spent = new Map();
  for (const t of txs) if (t.type === 'expense') spent.set(t.category, (spent.get(t.category) || 0) + t.amount);
  const cats = new Set([...spent.keys(), ...Object.keys(budgets).filter(c => own(budgets, c) > 0)]);
  const rows = [...cats].map(c => {
    const s = spent.get(c) || 0, b = own(budgets, c) || 0, ratio = b ? s / b : null;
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

const HK = {TX_TYPES, catKind, yearOverview, goalStatus, GOAL_MAX, own, put, DEFAULT_CATEGORIES, TYPES, OWNERS, ownerOf, ownerName, personTotals, ValidationError, parseAmount, formatMoney, centsToInput, ymd, validDate, validMonth,
  currentMonth, shiftMonth, defaultSettings, settingsFrom, validateTransaction, addCategory, parseBudgets,
  inMonth, sortNewestFirst, totals, budgetRows, savingsOverview, editAccounts, filterList, toCsv,
  editCategories, SETTINGS_MAX, fitSettings, REC_MAX, REC_NOTE_MAX, recurringId, nextDue, tplDay, recurringProblem, dueRecurring, addRecurring, updateRecurring, removeRecurring};
if (typeof module !== 'undefined' && module.exports) module.exports = HK; else root.HK = HK;
})(typeof self !== 'undefined' ? self : this);
