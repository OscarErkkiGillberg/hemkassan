// Hemkassan web app UI. Rules come from core.js; data is stored on this device only (FR-9).
'use strict';
{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); // NFR-3
const L = 'sv-SE'; // NFR-5
const KEY = 'hemkassan.v1';

/* ---------- FR-9 storage: this device only ---------- */
let S = HK.defaultSettings(), TX = [], storageOk = true;
function loadData() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY)) || {};
    S = HK.settingsFrom(d.settings);
    TX = Array.isArray(d.txs) ? d.txs.filter(t => t && t.id && HK.validDate(t.date) && Number.isSafeInteger(t.amount)) : [];
  } catch (e) { storageOk = false; }
}
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify({settings: S, txs: TX})); storageOk = true; }
  catch (e) { storageOk = false; }
  setStatus();
}
function setStatus() {
  $('#status').textContent = storageOk
    ? 'Sparas automatiskt på den här enheten · bara synligt för dig'
    : 'Kunde inte spara – webbläsaren tillåter inte lagring (privat läge?).';
}

/* ---------- state ---------- */
let month = HK.currentMonth(), type = 'expense', editId = null, editBud = false, lastDel = null, undoT = null;
const money = c => HK.formatMoney(c, S.currency);
const monthTx = () => HK.inMonth(TX, month);

/* ---------- rendering ---------- */
function render() {
  const [y, m] = month.split('-').map(Number);
  const ml = new Date(y, m - 1, 1).toLocaleDateString(L, {month: 'long', year: 'numeric'});
  $('#mlabel').textContent = ml.charAt(0).toUpperCase() + ml.slice(1); // FR-3
  const mt = monthTx(), T = HK.totals(mt); // FR-4 (unfiltered, FR-8)
  $('#bal').textContent = money(T.balance); $('#bal').classList.toggle('neg', T.balance < 0); // AC-4.1
  $('#inc').textContent = money(T.income); $('#exp').textContent = money(T.expense);
  if (document.activeElement !== $('#cur')) $('#cur').value = S.currency;
  renderCats(); renderList(mt); renderBudgets(mt);
}

function renderCats() {
  const sel = $('#cat'), keep = sel.value, list = S.categories[type];
  sel.innerHTML = list.map(c => `<option>${esc(c)}</option>`).join('');
  if (list.includes(keep)) sel.value = keep;
  const f = $('#fcat'), fk = f.value;
  const all = [...new Set([...S.categories.expense, ...S.categories.income])];
  f.innerHTML = '<option value="">Alla kategorier</option>' + all.map(c => `<option>${esc(c)}</option>`).join('');
  if (all.includes(fk)) f.value = fk;
}

function renderList(mt = monthTx()) { // AC-3.2, FR-8
  const rows = HK.sortNewestFirst(HK.filterList(mt, $('#q').value, $('#fcat').value));
  $('#list').innerHTML = rows.length ? rows.map(t => {
    const d = new Date(t.date + 'T00:00'), inc = t.type === 'income';
    return `<li class="${t.id === editId ? 'ed' : ''}">
      <div class="d">${d.getDate()}<small>${esc(d.toLocaleDateString(L, {weekday: 'short'}))}</small></div>
      <button class="m" type="button" data-edit="${esc(t.id)}" aria-label="Ändra ${esc(t.category)}"><div class="c">${esc(t.category)}</div>${t.note ? `<div class="n">${esc(t.note)}</div>` : ''}</button>
      <div class="a ${inc ? 'in' : ''}">${inc ? '+' : '−'}${esc(money(t.amount))}</div>
      <button class="x" type="button" data-del="${esc(t.id)}" aria-label="Ta bort ${esc(t.category)}">×</button></li>`;
  }).join('')
    : `<li class="empty">${mt.length ? 'Inga poster matchar sökningen.' : 'Inga poster den här månaden ännu. Lägg till en med formuläret.'}</li>`;
}

function renderBudgets(mt = monthTx()) { // FR-5 + FR-6
  const box = $('#budgets');
  if (editBud) {
    box.innerHTML = S.categories.expense.map((c, i) =>
      `<div class="be"><label for="b${i}">${esc(c)}</label><input id="b${i}" data-cat="${esc(c)}" inputmode="decimal" placeholder="Ingen budget" value="${S.budgets[c] ? HK.centsToInput(S.budgets[c]) : ''}"></div>`).join('')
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

/* ---------- FR-1 / FR-2 form ---------- */
function setType(t) {
  type = t;
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === t));
  renderCats();
}
function resetForm(full) {
  editId = null; $('#amt').value = ''; $('#note').value = ''; $('#ferr').textContent = '';
  $('#ftitle').textContent = 'Ny post'; $('#cancel').hidden = true;
  if (full) $('#date').value = HK.ymd(new Date());
}
document.querySelectorAll('.seg button').forEach(b => b.onclick = () => setType(b.dataset.t));

$('#form').onsubmit = e => {
  e.preventDefault();
  const existing = editId ? TX.find(t => t.id === editId) : null;
  let t;
  try {
    t = HK.validateTransaction({id: editId || undefined, type, amount: $('#amt').value, date: $('#date').value,
      category: $('#cat').value, note: $('#note').value}, S, existing);
  } catch (err) {
    if (!(err instanceof HK.ValidationError)) throw err;
    $('#ferr').textContent = err.message; $('#amt').focus(); return; // AC-1.1
  }
  TX = TX.filter(x => x.id !== t.id).concat(t); persist(); // AC-2.1 same id
  if (t.date.slice(0, 7) !== month) month = t.date.slice(0, 7);
  resetForm(false); render(); $('#amt').focus(); // AC-1.2 keeps date, type, category
};
$('#cancel').onclick = () => { resetForm(true); render(); };

$('#list').onclick = e => {
  const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
  if (ed) { // AC-2.1
    const t = TX.find(x => x.id === ed.dataset.edit); if (!t) return;
    editId = t.id; setType(t.type);
    $('#amt').value = HK.centsToInput(t.amount); $('#date').value = t.date; $('#cat').value = t.category; $('#note').value = t.note || '';
    $('#ftitle').textContent = 'Ändra post'; $('#cancel').hidden = false; $('#ferr').textContent = '';
    render(); $('#form').scrollIntoView({behavior: 'smooth', block: 'start'}); $('#amt').focus({preventScroll: true});
  }
  if (del) { // AC-2.2
    const t = TX.find(x => x.id === del.dataset.del); if (!t) return;
    if (editId === t.id) resetForm(true);
    TX = TX.filter(x => x.id !== t.id); persist(); lastDel = t;
    $('#tmsg').textContent = `Tog bort ${t.category} ${money(t.amount)}`; $('#toast').hidden = false;
    clearTimeout(undoT); undoT = setTimeout(() => { $('#toast').hidden = true; lastDel = null; }, 6000);
    render();
  }
};
$('#undo').onclick = () => {
  clearTimeout(undoT); $('#toast').hidden = true;
  if (lastDel) { TX = TX.filter(x => x.id !== lastDel.id).concat(lastDel); lastDel = null; persist(); render(); }
};

/* ---------- FR-3 month nav, FR-8 filters ---------- */
$('#prev').onclick = () => { month = HK.shiftMonth(month, -1); render(); };
$('#next').onclick = () => { month = HK.shiftMonth(month, 1); render(); };
$('#today').onclick = () => { month = HK.currentMonth(); render(); };
$('#q').oninput = () => renderList();
$('#fcat').onchange = () => renderList();

/* ---------- FR-6 budgets editing ---------- */
$('#bedit').onclick = () => { editBud = true; renderBudgets(); };
$('#budgets').onclick = e => {
  if (e.target.id === 'bcancel') { editBud = false; renderBudgets(); }
  if (e.target.id === 'bsave') {
    const raw = {};
    document.querySelectorAll('#budgets input').forEach(i => { raw[i.dataset.cat] = i.value; });
    try { S = {...S, budgets: HK.parseBudgets(raw, S)}; } catch (err) { $('#berr').textContent = err.message; return; } // AC-6.3
    editBud = false; persist(); render();
  }
};

/* ---------- FR-7 categories, settings ---------- */
$('#ncadd').onclick = () => {
  try { S = HK.addCategory(S, $('#nctype').value, $('#ncname').value); }
  catch (err) { $('#ncerr').textContent = err.message; return; }
  $('#ncname').value = ''; $('#ncerr').textContent = ''; persist(); render();
};
$('#cur').onchange = () => {
  try { S = HK.setCurrency(S, $('#cur').value); $('#curerr').textContent = ''; }
  catch (err) { $('#curerr').textContent = err.message; return; }
  persist(); render();
};

/* ---------- FR-10 CSV export ---------- */
$('#csv').onclick = async () => {
  const csv = HK.toCsv(monthTx());
  try {
    await navigator.clipboard.writeText(csv);
    $('#csv').textContent = 'Kopierat ✓'; setTimeout(() => $('#csv').textContent = 'Kopiera CSV', 1800); $('#csvbox').innerHTML = '';
  } catch (e) {
    $('#csvbox').innerHTML = '<p class="small">Kopiering blockerades — markera texten nedan och kopiera den.</p><textarea readonly aria-label="CSV"></textarea>';
    $('#csvbox textarea').value = csv;
  }
};

/* ---------- start ---------- */
loadData();
$('#date').value = HK.ymd(new Date());
setStatus(); render();
// Keep data even when the phone is low on space, and make the app work offline.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
// Another tab changed the data: reload it.
addEventListener('storage', e => { if (e.key === KEY) { loadData(); render(); } });
}
