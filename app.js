// Hemkassan web app v1.2. Rules: core.js. Sync rules: sync.js. Data: Supabase (shared household)
// with an offline copy on the device; falls back to device-only storage when config.js is empty.
'use strict';
{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); // NFR-3
const L = 'sv-SE'; // NFR-5
const CFG = self.HEMKASSAN_CONFIG || {};
const CLOUD = !!(CFG.supabaseUrl && CFG.supabaseAnonKey && self.supabase);
const V1 = 'hemkassan.v1', V1_BACKUP = 'hemkassan.v1.backup', V2 = 'hemkassan.v2';

/* =====================================================================
   State. TXM = id -> transaction (including deleted markers in cloud mode).
   ===================================================================== */
let S = HK.defaultSettings(), TXM = {};
const emptyD = () => ({userId: null, email: '', household: null, members: 0, me: 'p1', settingsAt: new Date(0).toISOString(),
  pending: [], pendingSettings: false, cursor: null}); // one definition for start, user switch and logout
let D = emptyD();
let storageOk = true;

function readJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
function loadLocal() {
  if (CLOUD) {
    const d = readJSON(V2);
    if (d && d.userId) {
      D = {...D, ...d, pending: Array.isArray(d.pending) ? d.pending : []};
      S = HK.settingsFrom(d.settings); TXM = d.txs && typeof d.txs === 'object' ? d.txs : {};
    }
  } else {
    const d = readJSON(V1) || {};
    S = HK.settingsFrom(d.settings);
    TXM = Object.fromEntries((Array.isArray(d.txs) ? d.txs : []).filter(t => t && t.id).map(t => [t.id, t]));
  }
}
function saveLocal() {
  try {
    if (CLOUD) localStorage.setItem(V2, JSON.stringify({...D, settings: S, txs: TXM}));
    else localStorage.setItem(V1, JSON.stringify({settings: S, txs: Object.values(TXM).filter(t => !t.deleted || isRecurringTx(t))})); // FR-17: keep deleted recurring markers
    storageOk = true;
  } catch (e) { storageOk = false; }
}
const visibleTx = () => Object.values(TXM).filter(t => !t.deleted);

/* ---------- local changes (each one is saved, shown, then synced) ---------- */
function changed() { if (!CLOUD) addDueRecurring(); saveLocal(); render(); scheduleSync(); }
// v1.9 FR-17 (AC-17.2/17.3): add recurring entries that are due. Fixed ids + updatedAt = due date,
// so both phones agree and a delete is never undone. Cloud mode calls this only after a successful pull.
function addDueRecurring() {
  const due = HK.dueRecurring(S, TXM, HK.ymd(new Date()));
  for (const t of due) { TXM[t.id] = t; markPending(t.id); }
  return due.length;
}
const isRecurringTx = t => /^r[a-z0-9]{1,12}-\d{4}(\d{2})?$/.test(t.id);
function markPending(id) { if (CLOUD && !D.pending.includes(id)) D.pending.push(id); }
function putTx(t) {
  const prev = TXM[t.id];
  TXM[t.id] = SYNC.stamp({...t, deleted: false}, prev);
  markPending(t.id); changed();
}
function removeTx(id) {
  const prev = TXM[id]; if (!prev) return;
  if (CLOUD) { TXM[id] = SYNC.stamp({...prev, deleted: true}, prev); markPending(id); }
  else if (isRecurringTx(prev)) TXM[id] = SYNC.stamp({...prev, deleted: true}, prev); // AC-17.3: never re-created
  else delete TXM[id];
  changed();
}
function putSettings(next) {
  S = HK.fitSettings(next); // v1.9: stay under the database size limit
  D.settingsAt = new Date(Math.max(Date.now(), Date.parse(D.settingsAt) + 1 || 0)).toISOString();
  D.pendingSettings = CLOUD; changed();
}

/* =====================================================================
   Views
   ===================================================================== */
function show(view) {
  for (const v of ['authview', 'pwview', 'setupview', 'appview']) $('#' + v).hidden = v !== view;
}

/* ---------- status line (AC-9.2, AC-12.4) ---------- */
let syncState = 'idle', syncErr = '';
function setStatus() {
  const n = D.pending.length + (D.pendingSettings ? 1 : 0);
  let t;
  if (!storageOk) t = 'Kunde inte spara på enheten – webbläsaren tillåter inte lagring (privat läge?).';
  else if (!CLOUD) t = 'Sparas automatiskt på den här enheten · bara synligt för dig';
  else if (syncState === 'offline') t = n ? `Offline – ${n} ${n === 1 ? 'ändring väntar' : 'ändringar väntar'} på att synkas` : 'Offline – allt är sparat på enheten';
  else if (syncState === 'syncing') t = 'Synkar…';
  else if (syncState === 'error') t = `Kunde inte synka (${syncErr}) – försöker igen snart`;
  else t = `Synkad · ${D.household ? D.household.name : ''}` + (n ? ` · ${n} väntar` : '');
  $('#status').textContent = t;
}

/* ---------- main app ---------- */
let month = HK.currentMonth(), type = 'expense', owner = null, ownerChosen = false, editId = null, editBud = false, lastDel = null, undoT = null;
const money = c => HK.formatMoney(c); // always kr (v1.3.2)
const signed = c => (c > 0 ? '+' : '') + money(c); // v1.6: savings can go down
const monthTx = () => HK.inMonth(visibleTx(), month);

let renderedNow = null; // the real current month at the last render (goal lines depend on it)
function render() {
  if ($('#appview').hidden) return;
  renderedNow = HK.currentMonth();
  $('#mlabel').textContent = monLong(month); // FR-3
  const vis = visibleTx(), mt = HK.inMonth(vis, month), T = HK.totals(mt); // FR-4 (unfiltered, FR-8); vis once per render
  const sav = HK.savingsOverview(vis, S, month);
  $('#bal').textContent = money(T.balance); $('#bal').classList.toggle('neg', T.balance < 0); // AC-4.1
  $('#inc').textContent = money(T.income); $('#exp').textContent = money(T.expense);
  const P = HK.personTotals(mt); // AC-15.2
  for (const k of ['p1', 'p2']) {
    $('#' + k + 'lab').textContent = S.people[k] + ' saldo';
    $('#' + k + 'bal').textContent = money(P[k]); $('#' + k + 'bal').classList.toggle('neg', P[k] < 0);
    $(`#who [data-o=${k}]`).textContent = S.people[k];
    $(`#impwho option[value=${k}]`).textContent = S.people[k];
  }
  setOwner(ownerChosen ? owner : D.me || 'p1');
  renderSavings(sav);
  renderCats(); renderList(mt); renderBudgets(mt); renderYear(vis); renderAccounts(vis, sav); renderRecurring(); renderHousehold(); setStatus();
}

function renderCats() {
  const sel = $('#cat'), keep = sel.value, list = S.categories[HK.catKind(type)]; // v1.13: Uttag lists the savings accounts
  sel.innerHTML = list.map(c => `<option>${esc(c)}</option>`).join('');
  if (list.includes(keep)) sel.value = keep;
  const a = $('#acc'), ak = a.value; // v1.6
  a.innerHTML = S.categories.saving.map(c => `<option>${esc(c)}</option>`).join('');
  if (S.categories.saving.includes(ak)) a.value = ak;
  const f = $('#fcat'), fk = f.value;
  const all = [...new Set(HK.TYPES.flatMap(k => S.categories[k] || []))];
  f.innerHTML = '<option value="">Alla kategorier</option>' + all.map(c => `<option>${esc(c)}</option>`).join('');
  if (all.includes(fk)) f.value = fk;
}

function renderList(mt = monthTx()) { // AC-3.2, FR-8
  const rows = HK.sortNewestFirst(HK.filterList(mt, $('#q').value, $('#fcat').value));
  $('#list').innerHTML = rows.length ? rows.map(t => {
    const d = new Date(t.date + 'T00:00'), inc = t.type === 'income' || t.type === 'withdrawal', sav = t.type === 'saving' || t.type === 'withdrawal';
    const label = t.type === 'withdrawal' ? 'Uttag från ' + t.category : t.category; // AC-21.4
    return `<li class="${t.id === editId ? 'ed' : ''}">
      <div class="d">${d.getDate()}<small>${esc(d.toLocaleDateString(L, {weekday: 'short'}))}</small></div>
      <button class="m" type="button" data-edit="${esc(t.id)}" aria-label="Ändra ${esc(label)}"><div class="c">${esc(label)} <span class="w">· ${esc(HK.ownerName(HK.ownerOf(t), S, t.account))}</span>${isRecurringTx(t) ? ' <span class="rp" title="Återkommande">↻</span>' : ''}</div>${t.note ? `<div class="n">${esc(t.note)}</div>` : ''}</button>
      <div class="a ${inc ? 'in' : sav ? 'sv' : ''}">${inc ? '+' : sav ? '' : '−'}${esc(money(t.amount))}</div>
      <button class="x" type="button" data-del="${esc(t.id)}" aria-label="Ta bort ${esc(t.category)}">×</button></li>`;
  }).join('')
    : `<li class="empty">${mt.length ? 'Inga poster matchar sökningen.' : 'Inga poster den här månaden ännu. Lägg till en med formuläret.'}</li>`;
}

function renderBudgets(mt = monthTx()) { // FR-5 + FR-6
  const box = $('#budgets');
  if (editBud) {
    if (box.querySelector('#bsave')) return; // don't wipe what the user is typing when a sync arrives
    box.innerHTML = S.categories.expense.map((c, i) =>
      `<div class="be"><label for="b${i}">${esc(c)}</label><input id="b${i}" data-cat="${esc(c)}" inputmode="decimal" placeholder="Ingen budget" value="${HK.own(S.budgets, c) ? HK.centsToInput(HK.own(S.budgets, c)) : ''}"></div>`).join('')
      + `<div class="err" id="berr" role="alert"></div><div class="acts"><button class="pri" id="bsave" type="button">Spara budget</button><button id="bcancel" type="button">Avbryt</button></div>`;
    return;
  }
  const rows = HK.budgetRows(mt, S.budgets);
  if (!rows.length) { box.innerHTML = '<p class="small">Inga utgifter ännu den här månaden. Sätt en budget för att följa varje kategori.</p>'; return; }
  box.innerHTML = rows.map(r => `<div class="bud">
      <div class="h"><span>${esc(r.category)}</span><span>${esc(money(r.spent))}${r.budget ? ' / ' + esc(money(r.budget)) : ''}</span></div>
      ${r.budget ? `<div class="bar" role="img" aria-label="${Math.round(r.spent / r.budget * 100)} procent av budget"><i class="${r.status}" style="width:${(r.fill * 100).toFixed(1)}%"></i></div>` : ''}
      ${r.status === 'over' ? `<div class="o">${esc(money(r.over))} över budget</div>` : ''}</div>`).join('');
}

/* ---------- v1.4 savings accounts (AC-13.1, AC-13.5, FR-14) ---------- */
let editAcc = false;
function renderSavings(o = HK.savingsOverview(visibleTx(), S, month)) {
  $('#savsum').textContent = `totalt ${money(o.total)} · ${signed(o.month)} denna månad`;
  $('#accs').innerHTML = o.accounts.map(a => `<div class="acc"><div class="an">${esc(a.name)}</div>
    <div class="at">${esc(money(a.total))}</div><div class="am">${a.month ? esc(signed(a.month)) + ' denna månad' : 'inget denna månad'}</div></div>`).join('');
}
function renderAccounts(vis = visibleTx(), o = null) {
  const box = $('#accounts');
  if (editAcc) {
    if (box.querySelector('#asave')) return; // keep what the user is typing when a sync arrives
    box.innerHTML = `<div class="ahead"><span>Namn</span><span>Startsaldo</span><span></span></div>
      <div id="arows">${S.categories.saving.map(n => accRow(n, HK.own(S.savingsStart, n) ? HK.centsToInput(HK.own(S.savingsStart, n).amount) : '', false, HK.own(S.goals, n))).join('')}</div>
      <button type="button" id="aadd" style="margin:4px 0 10px">+ Lägg till konto</button>
      <p class="small" style="margin:0 0 8px">Startsaldo = det som redan finns på kontot. Det räknas från den här månaden. Mål och datum är valfria.</p>
      <div class="err" id="aerr" role="alert"></div>
      <div class="acts"><button class="pri" id="asave" type="button">Spara</button><button id="acancel" type="button">Avbryt</button></div>`;
    return;
  }
  o = o || HK.savingsOverview(vis, S, month);
  const now = HK.currentMonth(), anyGoal = Object.keys(S.goals || {}).length > 0;
  const today = !anyGoal ? [] : now === month ? o.accounts : HK.savingsOverview(vis, S, now).accounts; // v1.12 AC-20.2: goals use the total today
  box.innerHTML = o.accounts.map(a => `<div class="arow"><span>${esc(a.name)}</span><span>${esc(money(a.total))}</span></div>${
    HK.own(S.goals, a.name) ? goalHtml(a.name, HK.own(S.goals, a.name), (today.find(t => t.name === a.name) || {total: 0}).total, now) : ''}`).join('');
}
const monYear = m => new Date(m + '-01T00:00').toLocaleDateString(L, {month: 'long', year: 'numeric'});
function goalHtml(name, goal, total, now) { // v1.12 FR-20
  const g = HK.goalStatus(goal, total, now);
  const tail = g.reached ? ' · Mål nått ✓' : g.late ? ` · Datumet har passerat · ${kr(g.left)} kvar`
    : g.perMonth ? ` · ${kr(g.perMonth)}/mån till ${monYear(goal.month)}` : ` · ${kr(g.left)} kvar`;
  return `<div class="goal"><div class="bar" role="img" aria-label="${esc(name)}: ${g.pct} procent av målet"><i class="${g.reached ? 'done' : ''}" style="width:${(g.fill * 100).toFixed(1)}%"></i></div>
    <div class="small">${g.pct} % av ${esc(kr(goal.amount))}${esc(tail)}</div></div>`;
}
function accRow(name, start, isNew = false, goal = null) {
  return `<div class="aed" data-orig="${isNew ? '' : esc(name)}">
    <input aria-label="Kontonamn" maxlength="30" value="${esc(name)}" placeholder="Nytt konto">
    <input aria-label="Startsaldo" inputmode="decimal" placeholder="0,00" value="${esc(start)}">
    <button type="button" class="x" aria-label="Ta bort konto">×</button>
    <div class="agoal"><label>Mål (valfritt)<input data-g="amt" inputmode="decimal" placeholder="Inget mål" value="${goal ? esc(HK.centsToInput(goal.amount)) : ''}"></label>
      <label>Klart senast<input data-g="month" type="month" value="${goal && goal.month ? esc(goal.month) : ''}"></label></div></div>`;
}
$('#aedit').onclick = () => { editAcc = true; renderAccounts(); };
$('#accounts').onclick = e => {
  if (e.target.id === 'acancel') { editAcc = false; renderAccounts(); return; }
  if (e.target.id === 'aadd') { $('#arows').insertAdjacentHTML('beforeend', accRow('', '', true)); $('#arows .aed:last-child input').focus(); return; }
  const x = e.target.closest('.aed .x');
  if (x) { const r = x.parentElement; r.classList.toggle('rm'); x.textContent = r.classList.contains('rm') ? '↶' : '×';
    x.setAttribute('aria-label', r.classList.contains('rm') ? 'Ångra borttagning' : 'Ta bort konto'); return; }
  if (e.target.id === 'asave') {
    const rows = [...document.querySelectorAll('#arows .aed')].map(r => {
      const [n, st] = r.querySelectorAll('input');
      return {orig: r.dataset.orig || null, name: n.value, start: st.value, remove: r.classList.contains('rm'),
        goal: r.querySelector('[data-g=amt]').value, goalMonth: r.querySelector('[data-g=month]').value};
    });
    let res;
    try { res = HK.editAccounts(S, Object.values(TXM), rows, HK.currentMonth()); }
    catch (err) { if (!(err instanceof HK.ValidationError)) throw err; $('#aerr').textContent = err.message; return; }
    for (const t of res.moved) { TXM[t.id] = SYNC.stamp(t, TXM[t.id]); markPending(t.id); } // AC-14.2
    editAcc = false; putSettings(res.settings);
  }
};

function renderHousehold() {
  const box = $('#hhbox');
  if (!CLOUD || !D.household) { box.hidden = true; return; }
  box.hidden = false;
  $('#hhname').textContent = D.household.name;
  $('#hhwho').textContent = D.email;
  const full = D.members >= 2;
  $('#hhinvite').hidden = full;
  $('#hhcode').textContent = D.household.joinCode || '';
  $('#hhmembers').textContent = D.members ? `${D.members} av 2 medlemmar` : '';
}

/* ---------- FR-1 / FR-2 form ---------- */
function setType(t) {
  type = t;
  document.querySelectorAll('#form .seg button[data-t]').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === t));
  $('label[for=cat]').textContent = t === 'saving' ? 'Sparkonto' : t === 'withdrawal' ? 'Från sparkonto' : 'Kategori';
  if (t === 'withdrawal') { $('#repf').hidden = true; $('#rep').value = ''; } else if (!editId) $('#repf').hidden = false; // AC-21.1: no Upprepa
  const exp = t === 'expense'; // AC-15.1 (v1.6): expenses = Oscar / Bella / Sparande, others = Oscar / Bella / Gemensamt
  $('#who [data-o=shared]').hidden = exp; $('#who [data-o=savings]').hidden = !exp;
  if ((exp && owner === 'shared') || (!exp && owner === 'savings')) { ownerChosen = false; owner = D.me; }
  renderCats(); setOwner(owner || D.me);
}
function resetForm(full) {
  editId = null; $('#amt').value = ''; $('#note').value = ''; $('#ferr').textContent = '';
  $('#ftitle').textContent = 'Ny post'; $('#cancel').hidden = true; $('#repf').hidden = type === 'withdrawal'; $('#rep').value = '';
  if (full) $('#date').value = HK.ymd(new Date());
  if (type === 'expense' && owner === 'shared') { ownerChosen = false; setOwner(D.me); } // after editing an old shared expense
}
document.querySelectorAll('#form .seg button[data-t]').forEach(b => b.onclick = () => setType(b.dataset.t));
function setOwner(o) { // AC-15.1: keeps the last choice for the next entry
  owner = o;
  document.querySelectorAll('#who button').forEach(b => b.setAttribute('aria-pressed', b.dataset.o === o));
  $('#accf').hidden = o !== 'savings'; // AC-15.6
}
document.querySelectorAll('#who button').forEach(b => b.onclick = () => { ownerChosen = true; setOwner(b.dataset.o); });

$('#form').onsubmit = e => {
  e.preventDefault();
  const existing = editId ? TXM[editId] : null;
  let t;
  try {
    t = HK.validateTransaction({id: editId || undefined, type, amount: $('#amt').value, date: $('#date').value,
      category: $('#cat').value, note: $('#note').value, owner: owner || D.me, account: $('#acc').value}, S, existing);
    if (t.type === 'expense' && t.owner === 'shared') throw new HK.ValidationError('Välj vem som betalar: Oscar, Bella eller Sparande.'); // AC-15.7
  } catch (err) {
    if (!(err instanceof HK.ValidationError)) throw err;
    $('#ferr').textContent = err.message; $('#amt').focus(); return; // AC-1.1
  }
  let rec = null;
  const every = editId ? '' : $('#rep').value; // AC-17.1: only for new entries
  if (every) {
    try { rec = HK.addRecurring(S, t, every); }
    catch (err) { if (!(err instanceof HK.ValidationError)) throw err; $('#ferr').textContent = err.message; return; }
    t = {...t, id: HK.recurringId(rec.template, t.date)}; // this period is never created a second time
  }
  if (t.date.slice(0, 7) !== month) month = t.date.slice(0, 7);
  resetForm(false); putTx(t); $('#amt').focus(); // AC-1.2, AC-2.1 same id
  if (rec) putSettings(rec.settings); // after the entry, so generation sees it
};
$('#cancel').onclick = () => { resetForm(true); render(); };

$('#list').onclick = e => {
  const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
  if (ed) { // AC-2.1
    const t = TXM[ed.dataset.edit]; if (!t || t.deleted) return;
    editId = t.id; setType(t.type); ownerChosen = true; setOwner(HK.ownerOf(t)); if (t.account) $('#acc').value = t.account; // AC-15.4
    $('#amt').value = HK.centsToInput(t.amount); $('#date').value = t.date; $('#cat').value = t.category; $('#note').value = t.note || '';
    $('#ftitle').textContent = 'Ändra post'; $('#cancel').hidden = false; $('#ferr').textContent = ''; $('#repf').hidden = true;
    render(); $('#form').scrollIntoView({behavior: 'smooth', block: 'start'}); $('#amt').focus({preventScroll: true});
  }
  if (del) { // AC-2.2
    const t = TXM[del.dataset.del]; if (!t || t.deleted) return;
    if (editId === t.id) resetForm(true);
    lastDel = {...t};
    removeTx(t.id);
    $('#tmsg').textContent = `Tog bort ${t.category} ${money(t.amount)}`; $('#toast').hidden = false;
    clearTimeout(undoT); undoT = setTimeout(() => { $('#toast').hidden = true; lastDel = null; }, 6000);
  }
};
$('#undo').onclick = () => {
  clearTimeout(undoT); $('#toast').hidden = true;
  if (lastDel) { const t = lastDel; lastDel = null; putTx(t); }
};

/* ---------- FR-3 month nav, FR-8 filters ---------- */
$('#prev').onclick = () => { month = HK.shiftMonth(month, -1); render(); };
$('#next').onclick = () => { month = HK.shiftMonth(month, 1); render(); };
$('#today').onclick = () => { month = HK.currentMonth(); render(); };
$('#q').oninput = () => renderList();
$('#fcat').onchange = () => renderList();

/* ---------- v1.11 FR-19 Året (year overview) ---------- */
let yearSel = null, yearAll = {expense: false, income: false}, Y = null;
const kr = c => Math.round(c / 100).toLocaleString(L) + ' kr'; // whole kronor in the year view
const monShort = m => new Date(m + '-01T00:00').toLocaleDateString(L, {month: 'short'}).replace('.', '');
const monLong = m => { const s = new Date(m + '-01T00:00').toLocaleDateString(L, {month: 'long', year: 'numeric'}); return s.charAt(0).toUpperCase() + s.slice(1); };
function niceStep(max) { // ~3 gridlines on round numbers
  const raw = max / 3, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
const axisKr = c => { const k = c / 100; return k >= 1000 ? (k / 1000).toLocaleString(L) + ' tkr' : k.toLocaleString(L); };
function barPath(x, base, w, h) { // 4px-style rounded data end, flat on the baseline
  const r = Math.min(2, h, w / 2), t = base - h;
  return `M${x},${base}V${t + r}Q${x},${t} ${x + r},${t}H${x + w - r}Q${x + w},${t} ${x + w},${t + r}V${base}Z`;
}
function yearRead(i) { // AC-19.1: the amounts of one month
  const m = Y.months[i];
  $('#yread').innerHTML = `<b>${esc(monLong(m.month))}</b><br><span class="yleg" style="display:inline"><i class="yi"></i></span>Inkomster ${esc(money(m.income))} · <span class="yleg" style="display:inline"><i class="ye"></i></span>Utgifter ${esc(money(m.expense))} · <span class="yleg" style="display:inline"><i class="ys"></i></span>Sparat ${esc(money(m.saving))}`;
  document.querySelectorAll('#ysvg .bg').forEach((r, j) => r.setAttribute('class', 'bg' + (j === 11 ? ' sel' : j === i ? ' hov' : '')));
}
function yearTable(kind, title) {
  const rows = Y.categories.filter(c => c.type === kind);
  if (!rows.length) return '';
  const shown = yearAll[kind] ? rows : rows.slice(0, 8);
  const ch = c => c.change === null ? 'ny' : c.change > 0 ? `▲ ${c.change} %` : c.change < 0 ? `▼ ${-c.change} %` : '±0 %';
  return `<table class="ytab"><caption>${title}</caption>
    <thead><tr><th scope="col">Kategori</th><th scope="col">Totalt</th><th scope="col">Snitt/mån</th><th scope="col">Förändring</th></tr></thead><tbody>${
    shown.map(c => `<tr><td>${esc(c.category)}</td><td>${esc(kr(c.total))}</td><td>${esc(kr(c.avg))}</td><td title="${c.prevTotal ? 'Året innan: ' + esc(kr(c.prevTotal)) : 'Inget året innan'}">${ch(c)}</td></tr>`).join('')}</tbody></table>${
    rows.length > 8 ? `<button type="button" class="link" data-yall="${kind}">${yearAll[kind] ? 'Visa färre' : `Visa alla (${rows.length})`}</button>` : ''}`;
}
function renderYear(vis = visibleTx()) {
  if (Y && Y.end !== month) yearSel = null; // the month switcher moved: highlight the selected month again
  Y = HK.yearOverview(vis, month);
  const box = $('#year'), fy = document.activeElement?.closest?.('#year [data-yi]')?.dataset.yi, span = `${monShort(Y.start)} ${Y.start.slice(0, 4)}–${monShort(Y.end)} ${Y.end.slice(0, 4)}`;
  if (Y.empty) { box.innerHTML = `<p class="small" style="margin:0">Inga poster ${esc(span)}.</p>`; return; } // AC-19.4
  const W = 300, H = 150, left = 40, top = 8, bottom = 18, base = H - bottom, gw = (W - left) / 12, bw = 5, gap = 2;
  const max = Math.max(100, ...Y.months.flatMap(m => [m.income, m.expense, m.saving]));
  const step = niceStep(max), ymax = Math.ceil(max / step) * step, sy = v => v / ymax * (base - top);
  let g = '';
  for (let v = 0; v <= ymax; v += step) { const y = base - sy(v); g += `<line class="gl" x1="${left}" x2="${W}" y1="${y}" y2="${y}"/><text x="${left - 4}" y="${y + 3}" text-anchor="end">${esc(axisKr(v))}</text>`; }
  Y.months.forEach((m, i) => {
    const x0 = left + i * gw, bx = x0 + (gw - (3 * bw + 2 * gap)) / 2;
    const bars = [['yi', m.income], ['ye', m.expense], ['ys', m.saving]].map(([c, v], k) => v > 0 ? `<path class="${c}" d="${barPath(bx + k * (bw + gap), base, bw, Math.max(1, sy(v)))}"/>` : '').join('');
    g += `<g tabindex="0" data-yi="${i}" role="listitem" aria-label="${esc(monLong(m.month))}: inkomster ${esc(money(m.income))}, utgifter ${esc(money(m.expense))}, sparat ${esc(money(m.saving))}">
      <rect class="bg${i === 11 ? ' sel' : ''}" x="${x0 + 0.5}" y="${top - 4}" width="${gw - 1}" height="${base - top + 4}" rx="3"/>${bars}
      <text x="${x0 + gw / 2}" y="${H - 5}" text-anchor="middle"${i === 11 ? ' class="cur"' : ''}>${esc(monShort(m.month))}</text>
      <rect class="hit" x="${x0}" y="0" width="${gw}" height="${H}"/></g>`;
  });
  g += `<line class="gl" x1="${left}" x2="${W}" y1="${base}" y2="${base}" style="stroke:var(--mute)"/>`;
  const T = Y.totals;
  box.innerHTML = `<p class="small" style="margin:0 0 6px">${esc(span)}</p>
    <div class="yleg" aria-hidden="true"><span><i class="yi"></i>Inkomster</span><span><i class="ye"></i>Utgifter</span><span><i class="ys"></i>Sparat</span></div>
    <svg id="ysvg" viewBox="0 0 ${W} ${H}" role="list" aria-label="Inkomster, utgifter och sparande per månad, ${esc(span)}">${g}</svg>
    <div class="yread" id="yread" aria-live="polite"></div>
    <div class="ytot"><span>Inkomster</span><span>${esc(money(T.income))}</span><span>Utgifter</span><span>${esc(money(T.expense))}</span>
      <span>Sparat</span><span>${esc(money(T.saving - T.withdrawal))}</span><span><b>Saldo</b></span><span><b>${esc(money(T.balance))}</b></span></div>
    ${yearTable('expense', 'Utgifter per kategori')}${yearTable('income', 'Inkomster per kategori')}`;
  yearRead(yearSel ?? 11);
  if (fy !== undefined) box.querySelector(`[data-yi="${fy}"]`)?.focus(); // keep keyboard focus across re-renders
}
$('#year').addEventListener('pointerover', e => { const gr = e.target.closest('[data-yi]'); if (gr) yearRead(+gr.dataset.yi); });
$('#year').addEventListener('focusin', e => { const gr = e.target.closest('[data-yi]'); if (gr) yearRead(+gr.dataset.yi); });
$('#year').addEventListener('pointerleave', () => { if (Y && !Y.empty) yearRead(yearSel ?? 11); });
$('#year').onclick = e => {
  const gr = e.target.closest('[data-yi]'); if (gr) { yearSel = +gr.dataset.yi; yearRead(yearSel); return; } // tap keeps it shown
  const a = e.target.closest('[data-yall]'); if (a) { yearAll[a.dataset.yall] = !yearAll[a.dataset.yall]; renderYear(); $(`#year [data-yall=${a.dataset.yall}]`)?.focus(); }
};

/* ---------- FR-6 budgets editing ---------- */
$('#bedit').onclick = () => { editBud = true; renderBudgets(); };
$('#budgets').onclick = e => {
  if (e.target.id === 'bcancel') { editBud = false; renderBudgets(); }
  if (e.target.id === 'bsave') {
    const raw = {};
    document.querySelectorAll('#budgets input').forEach(i => { HK.put(raw, i.dataset.cat, i.value); });
    let budgets;
    try { budgets = HK.parseBudgets(raw, S); } catch (err) { $('#berr').textContent = err.message; return; } // AC-6.3
    for (const [c, v] of Object.entries(S.budgets || {})) if (!Object.hasOwn(raw, c) && !Object.hasOwn(budgets, c)) HK.put(budgets, c, v); // added/renamed on the other phone while open
    editBud = false; putSettings({...S, budgets});
  }
};

/* ---------- v1.9 FR-17 Återkommande card (AC-17.5) ---------- */
let editRec = null;
const dayMonth = d => new Date(d + 'T00:00').toLocaleDateString(L, {day: 'numeric', month: 'long'});
function renderRecurring() {
  const box = $('#recs'), list = S.recurring || [];
  if (editRec && !list.some(r => r.id === editRec)) editRec = null; // removed on the other phone
  if (editRec && box.querySelector('#rsave')) return; // keep what the user is typing when a sync arrives
  if (!list.length) { box.innerHTML = '<p class="small" style="margin:0">Inga ännu. Välj <b>Upprepa</b> när du sparar en post, t.ex. hyra, lön eller ett abonnemang.</p>'; return; }
  box.innerHTML = list.map(r => {
    const day = HK.tplDay(r), who = HK.ownerName(r.owner, S, r.account);
    const when = r.every === 'year' ? `varje år ${day} ${new Date(r.start + 'T00:00').toLocaleDateString(L, {month: 'long'})}` : `den ${day}${[1, 2].includes(day % 10) && ![11, 12].includes(day) ? ':a' : ':e'} varje månad`;
    if (r.id === editRec) return `<div class="rec ed"><div class="rh">${esc(r.category)} · ${esc(who)} · ${esc(when)}</div>
      <div class="row2"><div><label for="ramt">Belopp</label><input id="ramt" inputmode="decimal" autocomplete="off" value="${esc(HK.centsToInput(r.amount))}"></div>
      <div><label for="rday">Dag i månaden</label><input id="rday" inputmode="numeric" maxlength="2" value="${day}"></div></div>
      <div class="f"><label for="rnote">Anteckning (valfritt)</label><input id="rnote" maxlength="${HK.REC_NOTE_MAX}" value="${esc(r.note)}"></div>
      <p class="small" style="margin:0 0 8px">Ändringen gäller kommande poster. Poster som redan finns ändras inte.</p>
      <div class="err" id="rerr" role="alert"></div>
      <div class="acts"><button class="pri" type="button" id="rsave">Spara</button><button type="button" id="rcancel">Avbryt</button><button type="button" id="rstop">Sluta upprepa</button></div></div>`;
    const bad = HK.recurringProblem(r, S), next = HK.nextDue(r);
    const cls = r.type === 'income' ? 'in' : r.type === 'saving' ? 'sv' : '', sign = r.type === 'income' ? '+' : r.type === 'saving' ? '' : '−';
    return `<div class="rec"><div class="rt">${esc(r.category)}${r.note ? ' · ' + esc(r.note) : ''}
        <small>${esc(when)} · ${esc(who)}${next && !bad ? ' · nästa ' + esc(dayMonth(next)) : ''}</small>${bad ? `<small class="warn">⚠ Läggs inte till: ${esc(bad)}</small>` : ''}</div>
      <div class="ra ${cls}">${sign}${esc(money(r.amount))}</div>
      <button type="button" class="link" data-redit="${esc(r.id)}" aria-label="Ändra ${esc(r.category)}">Ändra</button></div>`;
  }).join('');
}
$('#recs').onclick = e => {
  const ed = e.target.closest('[data-redit]');
  if (ed) { editRec = ed.dataset.redit; $('#recs').innerHTML = ''; renderRecurring(); $('#ramt').focus(); return; }
  if (e.target.id === 'rcancel') { editRec = null; $('#recs').innerHTML = ''; renderRecurring(); return; }
  if (e.target.id === 'rstop') {
    const r = (S.recurring || []).find(x => x.id === editRec); if (!r) return;
    if (!confirm(`Sluta upprepa ${r.category}? Poster som redan finns ligger kvar.`)) return;
    editRec = null; putSettings(HK.removeRecurring(S, r.id)); return;
  }
  if (e.target.id === 'rsave') {
    let next;
    try { next = HK.updateRecurring(S, editRec, {amount: $('#ramt').value, day: $('#rday').value.trim(), note: $('#rnote').value}); }
    catch (err) { if (!(err instanceof HK.ValidationError)) throw err; $('#rerr').textContent = err.message; return; }
    editRec = null; $('#recs').innerHTML = ''; putSettings(next);
  }
};

/* ---------- FR-7 categories, settings ---------- */
$('#ncadd').onclick = () => {
  let next;
  try { next = HK.addCategory(S, $('#nctype').value, $('#ncname').value); }
  catch (err) { $('#ncerr').textContent = err.message; return; }
  $('#ncname').value = ''; $('#ncerr').textContent = ''; putSettings(next);
};

/* ---------- v1.10 FR-18 manage categories ---------- */
let editCat = null; // 'expense' | 'income' while editing
const catUse = (kind, c) => ({n: visibleTx().filter(t => t.type === kind && t.category === c).length,
  r: (S.recurring || []).filter(t => t.type === kind && t.category === c).length});
function renderCatEdit() {
  const box = $('#cats');
  if (!editCat) { box.innerHTML = ''; return; }
  box.innerHTML = `<p class="small" style="margin:4px 0 8px">Byt namn, ändra ordning med ↑ ↓ eller ta bort med ×. Poster, budget och återkommande följer med.</p>
    <div id="crows">${S.categories[editCat].map(c => `<div class="ced" data-orig="${esc(c)}">
      <input aria-label="Kategorinamn" maxlength="30" value="${esc(c)}">
      <button type="button" data-cm="up" aria-label="Flytta ${esc(c)} upp">↑</button><button type="button" data-cm="down" aria-label="Flytta ${esc(c)} ned">↓</button>
      <button type="button" data-cm="rm" aria-label="Ta bort ${esc(c)}">×</button></div>`).join('')}</div>
    <div class="err" id="cerr" role="alert"></div>
    <div class="acts"><button class="pri" type="button" id="csave">Spara</button><button type="button" id="ccancel">Avbryt</button></div>`;
}
$('#ceedit').onclick = () => { editCat = $('#cetype').value; renderCatEdit(); };
$('#cetype').onchange = () => { if (editCat) { editCat = $('#cetype').value; renderCatEdit(); } };
$('#cats').onclick = e => {
  if (e.target.id === 'ccancel') { editCat = null; renderCatEdit(); return; }
  const b = e.target.closest('[data-cm]');
  if (b) {
    const row = b.parentElement, cm = b.dataset.cm;
    if (cm === 'up' && row.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
    if (cm === 'down' && row.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
    if (cm === 'rm') { // AC-18.2: a used category needs a target
      row.classList.toggle('rm'); const rm = row.classList.contains('rm');
      b.textContent = rm ? '↶' : '×'; b.setAttribute('aria-label', (rm ? 'Ångra borttagning av ' : 'Ta bort ') + row.dataset.orig);
      row.querySelector('.cmv')?.remove();
      const {n, r} = catUse(editCat, row.dataset.orig);
      if (rm && (n || r)) {
        const what = [n ? `${n} ${n === 1 ? 'post' : 'poster'}` : '', r ? `${r} återkommande` : ''].filter(Boolean).join(' och ');
        const others = [...document.querySelectorAll('#crows .ced:not(.rm)')].map(r => r.dataset.orig);
        row.insertAdjacentHTML('beforeend', `<div class="cmv"><label>Flytta ${what} till:</label><select aria-label="Flytta poster från ${esc(row.dataset.orig)} till">${
          others.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select></div>`);
      }
    }
    b.focus(); return;
  }
  if (e.target.id === 'csave') {
    const live = S.categories[editCat];
    const rows = [...document.querySelectorAll('#crows .ced')].filter(r => live.includes(r.dataset.orig)) // renamed/removed on the other phone meanwhile
      .map(r => ({orig: r.dataset.orig, name: r.querySelector('input').value,
        remove: r.classList.contains('rm'), moveTo: r.querySelector('.cmv select')?.value}));
    for (const r of rows) if (r.moveTo && !live.includes(r.moveTo)) r.moveTo = undefined;
    for (const c of S.categories[editCat]) if (!rows.some(r => r.orig === c)) rows.push({orig: c, name: c}); // added on the other phone meanwhile
    let res;
    try { res = HK.editCategories(S, Object.values(TXM), editCat, rows); }
    catch (err) { if (!(err instanceof HK.ValidationError)) throw err; $('#cerr').textContent = err.message; return; }
    for (const t of res.moved) { TXM[t.id] = SYNC.stamp(t, TXM[t.id]); markPending(t.id); } // AC-18.5
    if (imp) imp.rows.forEach((r, i) => { // an open import review follows the rename/move
      if (r.type !== editCat) return;
      if (res.renamed.has(imp.choice[i])) imp.choice[i] = res.renamed.get(imp.choice[i]);
      if (res.renamed.has(imp.orig[i])) imp.orig[i] = res.renamed.get(imp.orig[i]);
    });
    editCat = null; renderCatEdit(); putSettings(res.settings);
  }
};

/* ---------- FR-10 CSV export ---------- */
$('#csv').onclick = async () => {
  const csv = HK.toCsv(monthTx(), S);
  try {
    await navigator.clipboard.writeText(csv);
    $('#csv').textContent = 'Kopierat ✓'; setTimeout(() => $('#csv').textContent = 'Kopiera CSV', 1800); $('#csvbox').innerHTML = '';
  } catch (e) {
    $('#csvbox').innerHTML = '<p class="small">Kopiering blockerades — markera texten nedan och kopiera den.</p><textarea readonly aria-label="CSV"></textarea>';
    $('#csvbox textarea').value = csv;
  }
};

/* ---------- FR-16 import from bank file (v1.7) ---------- */
let imp = null; // {rows, choice[], orig[] (suggested), on[]}
$('#imppick').onclick = () => { $('#impfile').value = ''; $('#impfile').click(); };
$('#impfile').onchange = async () => {
  const f = $('#impfile').files[0]; if (!f) return;
  $('#imperr').textContent = ''; $('#impok').textContent = 'Läser filen…'; $('#imprev').innerHTML = ''; imp = null;
  try {
    const rows = await IMP.readBankFile(f.name, await f.arrayBuffer(), HK.parseAmount);
    const sug = rows.map(r => IMP.suggest(r, S));
    const recTx = visibleTx().filter(isRecurringTx);
    const rec = rows.map(r => !TXM[r.id] && IMP.matchesRecurring(r, recTx)); // AC-16.10
    imp = {rows, rec, choice: [...sug], orig: sug, on: rows.map((r, i) => !TXM[r.id] && !IMP.isOwnTransfer(r) && !rec[i])}; // AC-16.5, AC-16.9
    $('#impok').textContent = '';
    renderImport();
  } catch (err) {
    $('#impok').textContent = '';
    $('#imperr').textContent = err instanceof IMP.ImportError ? err.message : 'Kunde inte läsa filen. Exportera från banken som Excel (.xlsx) eller CSV och försök igen.';
  }
};
function impOptions(r, sel) { // AC-16.2
  const o = c => `<option value="${esc(c)}"${c === sel ? ' selected' : ''}>${esc(c)}</option>`;
  if (r.type === 'income') return S.categories.income.map(o).join('');
  const fresh = IMP.missingCats(S, IMP.NEW_CATS).map(c => `<option value="${esc(c)}"${c === sel ? ' selected' : ''}>${esc(c)} (ny)</option>`).join(''); // AC-16.8
  return `<optgroup label="Utgift">${S.categories.expense.map(o).join('')}${fresh}</optgroup><optgroup label="Till sparande">${
    S.categories.saving.map(a => `<option value="s:${esc(a)}"${'s:' + a === sel ? ' selected' : ''}>${esc(a)}</option>`).join('')}</optgroup>`;
}
function renderImport() {
  if (!imp) { $('#imprev').innerHTML = ''; return; }
  const done = imp.rows.filter(r => TXM[r.id]).length, n = imp.on.filter((x, i) => x && !TXM[imp.rows[i].id]).length;
  $('#imprev').innerHTML = `<div class="ihead"><span>${imp.rows.length} rader${done ? ` · ${done} redan importerade` : ''}</span>
      <button type="button" class="link" id="impall">Markera alla</button><button type="button" class="link" id="impnone">Avmarkera alla</button></div>
    <div id="improws">${imp.rows.map((r, i) => {
      const d = !!TXM[r.id];
      return `<div class="ir${d ? ' done' : ''}"><input type="checkbox" data-i="${i}" aria-label="Importera ${esc(r.text)}"${imp.on[i] && !d ? ' checked' : ''}${d ? ' disabled' : ''}>
        <div class="it">${esc(r.text || '(ingen text)')}<small>${esc(r.date)}${d ? ' · redan importerad' : imp.rec[i] ? ' · finns redan (återkommande)' : ''}</small></div>
        <div class="ia ${r.type === 'income' ? 'in' : ''}">${r.type === 'income' ? '+' : '−'}${esc(money(r.amount))}</div>
        ${d ? '' : `<select data-i="${i}" aria-label="Kategori för ${esc(r.text)}">${impOptions(r, imp.choice[i])}</select>`}</div>`;
    }).join('')}</div>
    <div class="acts" style="margin-top:12px"><button class="pri" type="button" id="impgo"${n ? '' : ' disabled'}>Importera ${n} ${n === 1 ? 'post' : 'poster'}</button><button type="button" id="impcancel">Avbryt</button></div>`;
}
$('#imprev').onchange = e => {
  const i = Number(e.target.dataset.i); if (!imp || Number.isNaN(i)) return;
  if (e.target.type === 'checkbox') imp.on[i] = e.target.checked;
  else { // same shop elsewhere in the file follows, unless that row was changed by hand
    const r = imp.rows[i], v = e.target.value;
    imp.rows.forEach((x, j) => {
      if (j === i || x.key !== r.key || x.type !== r.type || imp.choice[j] !== imp.orig[j]) return;
      imp.choice[j] = v; const sel = $(`#improws select[data-i="${j}"]`); if (sel) sel.value = v;
    });
    imp.choice[i] = v;
  }
  const n = imp.on.filter((x, j) => x && !TXM[imp.rows[j].id]).length;
  $('#impgo').textContent = `Importera ${n} ${n === 1 ? 'post' : 'poster'}`; $('#impgo').disabled = !n;
};
$('#imprev').onclick = e => {
  if (!imp) return;
  if (e.target.id === 'impall' || e.target.id === 'impnone') { imp.on = imp.on.map(() => e.target.id === 'impall'); renderImport(); }
  if (e.target.id === 'impcancel') { imp = null; renderImport(); }
  if (e.target.id === 'impgo') { // AC-16.4
    const who = $('#impwho').value, picks = []; let n = 0, bad = 0, last = null;
    const used = imp.choice.filter((c, i) => imp.on[i] && !TXM[imp.rows[i].id]);
    const add = IMP.missingCats(S, used), S2 = add.length ? IMP.addCats(S, add) : S; // AC-16.8
    imp.rows.forEach((r, i) => {
      if (!imp.on[i] || TXM[r.id]) return;
      let t;
      try { t = HK.validateTransaction(IMP.toTransaction(r, imp.choice[i], who), S2); } catch (err) { bad++; return; }
      TXM[t.id] = SYNC.stamp({...t, deleted: false}, null); markPending(t.id);
      if (imp.choice[i] !== imp.orig[i]) picks.push({type: r.type, key: r.key, choice: imp.choice[i]}); // learn only real changes
      n++;
      if (!last || t.date > last) last = t.date;
    });
    imp = null; renderImport();
    if (last) month = last.slice(0, 7);
    $('#impok').textContent = `Importerade ${n} ${n === 1 ? 'post' : 'poster'}.` + (bad ? ` ${bad} kunde inte sparas.` : '');
    if (picks.length || S2 !== S) putSettings({...S2, rules: IMP.learn(S2.rules, picks)}); else changed(); // learning syncs like settings
  }
};

/* =====================================================================
   Cloud: login (FR-11), household (FR-11), sync (FR-12)
   ===================================================================== */
let sb = null, channel = null, syncing = false, syncAgain = false, syncTimer = null;
const here = () => location.origin + location.pathname;
const isNetErr = e => !navigator.onLine || /fetch|network|Failed to|Load failed/i.test(String(e && e.message || e));

/* ---------- login screen ---------- */
let authMode = 'login';
function setAuthMode(m) {
  authMode = m;
  document.querySelectorAll('#authview .seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === m));
  $('#authsubmit').textContent = m === 'login' ? 'Logga in' : 'Skapa konto';
  $('#authpw').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('#autherr').textContent = '';
}
document.querySelectorAll('#authview .seg button').forEach(b => b.onclick = () => setAuthMode(b.dataset.mode));

$('#authform').onsubmit = async e => {
  e.preventDefault();
  const email = $('#authemail').value.trim(), password = $('#authpw').value;
  $('#autherr').textContent = ''; $('#authmsg').textContent = '';
  if (!/^\S+@\S+\.\S+$/.test(email)) { $('#autherr').textContent = 'Skriv en giltig e-postadress.'; return; }
  if (password.length < 6) { $('#autherr').textContent = 'Lösenordet måste ha minst 6 tecken.'; return; }
  $('#authsubmit').disabled = true;
  try {
    if (authMode === 'signup') {
      const {data, error} = await sb.auth.signUp({email, password, options: {emailRedirectTo: here()}});
      if (error) throw error;
      if (data.session) await enter(data.session.user);
      else { $('#authmsg').textContent = 'Klart! Vi har skickat ett mejl till ' + email + '. Klicka på länken i mejlet och logga sedan in här.'; setAuthMode('login'); }
    } else {
      const {data, error} = await sb.auth.signInWithPassword({email, password});
      if (error) throw error;
      await enter(data.user);
    }
  } catch (err) { $('#autherr').textContent = SYNC.errorText(err); }
  finally { $('#authsubmit').disabled = false; }
};
$('#forgot').onclick = async () => {
  const email = $('#authemail').value.trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) { $('#autherr').textContent = 'Skriv din e-postadress först.'; return; }
  const {error} = await sb.auth.resetPasswordForEmail(email, {redirectTo: here()});
  if (error) $('#autherr').textContent = SYNC.errorText(error);
  else $('#authmsg').textContent = 'Om kontot finns har vi skickat ett mejl med en länk för att välja nytt lösenord.';
};
$('#pwform').onsubmit = async e => {
  e.preventDefault();
  const password = $('#newpw').value;
  if (password.length < 6) { $('#pwerr').textContent = 'Lösenordet måste ha minst 6 tecken.'; return; }
  const {data, error} = await sb.auth.updateUser({password});
  if (error) { $('#pwerr').textContent = SYNC.errorText(error); return; }
  history.replaceState(null, '', here());
  await enter(data.user);
};

/* ---------- household setup (AC-11.1, AC-11.3) ---------- */
function oldDeviceData() { return SYNC.migrateLocal(readJSON(V1), HK); }
function retireOldData() {
  const raw = localStorage.getItem(V1);
  if (raw) { try { localStorage.setItem(V1_BACKUP, raw); } catch (e) {} localStorage.removeItem(V1); }
}
function adoptHousehold(h, members) {
  D.household = {id: h.id, name: h.name, joinCode: h.join_code};
  if (Array.isArray(members)) { // v1.5: first member (by join time) is p1, the second p2
    D.members = members.length;
    const i = members.findIndex(m => m.user_id === D.userId);
    if (i >= 0) D.me = i === 1 ? 'p2' : 'p1';
  } else if (members) { D.members = members; D.me = members === 2 ? 'p2' : 'p1'; }
  const m = SYNC.mergeSettings(S, D.settingsAt, D.pendingSettings, HK.settingsFrom(h.settings), h.settings_updated_at);
  if (m.changed || m.at !== D.settingsAt) { S = m.settings; D.settingsAt = m.at; }
}
function bringOldData(old) { // AC-11.3: queue this device's earlier entries once
  for (const t of old.txs) if (!TXM[t.id]) { TXM[t.id] = t; markPending(t.id); }
  retireOldData();
}

$('#hhcreate').onclick = async () => {
  $('#setuperr').textContent = '';
  const old = oldDeviceData();
  const base = old.settings || HK.defaultSettings();
  const settings = SYNC.unionCategories(base, null, old.txs).settings;
  const {data, error} = await sb.rpc('create_household', {p_name: $('#hhnewname').value.trim() || 'Vårt hushåll', p_settings: settings});
  if (error) { $('#setuperr').textContent = SYNC.errorText(error); return; }
  S = HK.settingsFrom(data.settings); D.settingsAt = data.settings_updated_at; D.pendingSettings = false;
  adoptHousehold(data, 1); bringOldData(old); openApp();
};
$('#hhjoin').onclick = async () => {
  $('#setuperr').textContent = '';
  const {data, error} = await sb.rpc('join_household', {p_code: $('#hhjoincode').value});
  if (error) { $('#setuperr').textContent = SYNC.errorText(error); return; }
  const old = oldDeviceData();
  S = HK.settingsFrom(data.settings); D.settingsAt = data.settings_updated_at; D.pendingSettings = false;
  adoptHousehold(data, 2);
  const u = SYNC.unionCategories(S, old.settings, old.txs);
  if (u.changed) putSettings(u.settings);
  bringOldData(old); openApp();
};

/* ---------- entering the app ---------- */
async function enter(user) {
  if (D.userId && D.userId !== user.id) { // someone else used this device before: start clean
    S = HK.defaultSettings(); TXM = {};
    D = emptyD();
  }
  D.userId = user.id; D.email = user.email || D.email; saveLocal();
  if (D.household) { openApp(); return; }
  show('setupview'); $('#setupemail').textContent = D.email; $('#setuperr').textContent = 'Kollar ditt konto…';
  try {
    const {data: mem, error} = await sb.from('members').select('household_id').eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    $('#setuperr').textContent = '';
    if (!mem) return; // stay on the setup screen: create or join
    const {data: h, error: he} = await sb.from('households').select('*').eq('id', mem.household_id).single();
    if (he) throw he;
    S = HK.settingsFrom(h.settings); D.settingsAt = h.settings_updated_at;
    adoptHousehold(h); bringOldData(oldDeviceData()); openApp();
  } catch (err) { $('#setuperr').textContent = SYNC.errorText(err); }
}

function openApp() {
  saveLocal(); show('appview'); resetForm(true); render(); $('#impwho').value = D.me || 'p1';
  subscribe(); scheduleSync(0);
}

$('#logout').onclick = $('#setuplogout').onclick = async () => { // AC-11.4
  const n = D.pending.length + (D.pendingSettings ? 1 : 0);
  if (n && !confirm(`${n} ändringar har inte synkats än och försvinner om du loggar ut. Logga ut ändå?`)) return;
  if (channel) { sb.removeChannel(channel); channel = null; }
  await sb.auth.signOut({scope: 'local'}).catch(() => {});
  localStorage.removeItem(V2);
  S = HK.defaultSettings(); TXM = {}; ownerChosen = false;
  D = emptyD();
  setAuthMode('login'); show('authview');
};
$('#hhrename').onclick = async () => {
  const name = prompt('Nytt namn på hushållet:', D.household.name);
  if (!name || !name.trim()) return;
  const {data, error} = await sb.rpc('rename_household', {p_name: name.trim()});
  if (error) { alert(SYNC.errorText(error)); return; }
  D.household.name = data.name; saveLocal(); render();
};

/* ---------- sync engine (FR-12) ---------- */
function scheduleSync(delay = 400) {
  if (!CLOUD || !D.household) return;
  clearTimeout(syncTimer); syncTimer = setTimeout(sync, delay);
}
async function sync() {
  if (!CLOUD || !D.household || !sb) return;
  if (syncing) { syncAgain = true; return; }
  if (!navigator.onLine) { syncState = 'offline'; setStatus(); return; }
  syncing = true; syncState = 'syncing'; setStatus();
  const hid = D.household.id, S0 = S, hh0 = JSON.stringify([D.household, D.members, D.me]);
  let dirty = false, cursorMoved = false; // dirty = something to show; cursorMoved = only the local copy needs saving
  try {
    // 1. push this device's changes
    D.pending = D.pending.filter(id => TXM[id]);
    while (D.pending.length) {
      const batch = D.pending.slice(0, 200).map(id => ({...TXM[id]}));
      const {error} = await sb.rpc('push_transactions', {p_rows: batch.map(SYNC.toRow)});
      if (error) throw error;
      const before = D.pending.length;
      D.pending = SYNC.afterPush(D.pending, batch, TXM); saveLocal(); dirty = true; // the status note changes
      if (D.pending.length >= before) break; // everything left changed meanwhile; next round sends it
    }
    if (D.pendingSettings) {
      const at = D.settingsAt;
      const {error} = await sb.rpc('push_settings', {p_settings: S, p_updated_at: at});
      if (error) throw error;
      if (D.settingsAt === at) D.pendingSettings = false;
      dirty = true;
    }
    // 2. pull the household (settings, name, members)
    const {data: h, error: he} = await sb.from('households').select('*').eq('id', hid).maybeSingle();
    if (he) throw he;
    if (!h) throw new Error('no_household');
    const {data: mem, error: me} = await sb.from('members').select('user_id, joined_at').eq('household_id', hid)
      .order('joined_at').order('user_id');
    if (me) throw me;
    adoptHousehold(h, mem && mem.length ? mem : null);
    // 3. pull transactions changed since last time
    let from = SYNC.pullFrom(D.cursor); const c0 = D.cursor;
    for (let page = 0; page < 50; page++) {
      const {data: rows, error} = await sb.from('transactions').select('*').eq('household_id', hid)
        .gte('server_updated_at', from).order('server_updated_at').limit(1000);
      if (error) throw error;
      const m = SYNC.mergeRemote(TXM, D.pending, rows);
      TXM = m.txs; D.cursor = SYNC.nextCursor(D.cursor, rows);
      if (m.changed) dirty = true;
      if (rows.length < 1000 || rows[rows.length - 1].server_updated_at === from) break;
      from = rows[rows.length - 1].server_updated_at;
    }
    if (addDueRecurring()) { syncAgain = true; dirty = true; } // FR-17: only now, when deletes from the other phone are known
    adoptOrphans(); // FR-18: an entry saved on the other phone in a category this phone just removed
    if (!D.pending.length) { // AC-11.3 (v1.4.1): everything is confirmed in the cloud -> drop old device copies
      retireOldData();
      try { localStorage.removeItem(V1_BACKUP); } catch (e) {}
    }
    if (D.cursor !== c0) cursorMoved = true; // the pull overlaps, so rows come back even when nothing is new
    if (S !== S0 || JSON.stringify([D.household, D.members, D.me]) !== hh0) dirty = true; // settings, name or members
    if (HK.currentMonth() !== renderedNow) dirty = true; // a new month began: goal lines (AC-20.3) must update
    if (dirty || cursorMoved) saveLocal(); // an idle sync writes nothing (v1.13.1)
    syncState = 'synced';
  } catch (err) {
    dirty = true; // show the error and anything that arrived before it
    if (isNetErr(err)) syncState = 'offline';
    else { syncState = 'error'; syncErr = SYNC.errorText(err); setTimeout(() => scheduleSync(0), 30000); }
  } finally {
    syncing = false;
    if (dirty) render(); else setStatus();
    if (syncAgain) { syncAgain = false; scheduleSync(0); }
  }
}
function subscribe() { // AC-12.1: live updates from the other device
  if (!sb || !D.household || channel) return;
  const id = D.household.id;
  channel = sb.channel('hh-' + id)
    .on('postgres_changes', {event: '*', schema: 'public', table: 'transactions', filter: 'household_id=eq.' + id}, () => scheduleSync(600))
    .on('postgres_changes', {event: '*', schema: 'public', table: 'households', filter: 'id=eq.' + id}, () => scheduleSync(600))
    .subscribe();
}
addEventListener('online', () => scheduleSync(0));
addEventListener('offline', () => { syncState = 'offline'; setStatus(); });
function adoptOrphans() { // AC-18.4: every category in use stays in the list
  const u = SYNC.unionCategories(S, null, visibleTx());
  if (u.changed) putSettings(u.settings);
}
const localRecurring = () => { if (!CLOUD && addDueRecurring()) { saveLocal(); render(); } }; // FR-17 device-only
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { scheduleSync(0); localRecurring(); } });
setInterval(() => { scheduleSync(0); localRecurring(); }, 60000);

/* =====================================================================
   Start
   ===================================================================== */
async function start() {
  loadLocal();
  $('#date').value = HK.ymd(new Date());
  if (!CLOUD) { show('appview'); if (addDueRecurring()) saveLocal(); render(); return; }
  sb = supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
    auth: {persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'hemkassan.auth'}});
  sb.auth.onAuthStateChange(ev => { if (ev === 'PASSWORD_RECOVERY') { show('pwview'); $('#newpw').focus(); } });
  if (/type=recovery/.test(location.hash)) { show('pwview'); return; }
  // Offline start: open straight from the device copy (NFR-7).
  if (D.userId && D.household) openApp();
  let session = null;
  try { ({data: {session}} = await sb.auth.getSession()); } catch (e) {}
  if (session) { if (!D.household || D.userId !== session.user.id) await enter(session.user); }
  else if (!(D.userId && D.household && !navigator.onLine)) { setAuthMode('login'); show('authview'); }
}
start();

// Keep data even when the phone is low on space, and make the app work offline.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
// Another tab changed the data: reload it.
addEventListener('storage', e => { if (e.key === (CLOUD ? V2 : V1)) { loadLocal(); render(); } });
}
