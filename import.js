// Hemkassan v1.7 FR-16: read a bank export (.xlsx / .csv from Swedbank, Nordea) into rows for the review list.
// Pure functions, no DOM: loaded by the page and by the Node tests. No libraries: .xlsx is unzipped with
// DecompressionStream('deflate-raw') (Safari 16.4+, Chrome, Node 18+).
(function (root) {
'use strict';

const MAX_ROWS = 1000;
class ImportError extends Error {} // message is Swedish, user-facing (NFR-5)
const BAD_FILE = 'Kunde inte läsa filen. Exportera från banken som Excel (.xlsx) eller CSV och försök igen.';
// v1.8.3 AC-16.1: size limits, so a hostile file cannot fill the phone's memory (zip bomb)
const MAX_FILE = 10 * 1024 * 1024, MAX_UNZIPPED = 50 * 1024 * 1024;
const TOO_BIG = 'Filen är för stor (max 10 MB). Exportera en kortare period.';

/* ---------- text decoding ---------- */

function decodeText(bytes) { // UTF-8 if valid, otherwise Windows-1252 (Swedbank CSV)
  let s;
  try { s = new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
  catch (e) { s = new TextDecoder('windows-1252').decode(bytes); }
  return s.replace(/^﻿/, '');
}

/* ---------- CSV ---------- */

function parseCsv(text) {
  const lines = text.split(/\r\n|\n|\r/);
  // separator: the one that splits the most lines into >= 3 cells
  const score = sep => lines.slice(0, 40).filter(l => splitLine(l, sep).length >= 3).length;
  const sep = [';', '\t', ','].reduce((a, b) => score(b) > score(a) ? b : a);
  const rows = []; let buf = null;
  for (const line of lines) { // quoted fields may span lines
    buf = buf === null ? line : buf + '\n' + line;
    if ((buf.match(/"/g) || []).length % 2) continue;
    rows.push(splitLine(buf, sep)); buf = null;
  }
  if (buf !== null) rows.push(splitLine(buf, sep));
  return rows;
}
function splitLine(line, sep) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === sep) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

/* ---------- XLSX (zip + XML) ---------- */

async function inflate(data, max) { // stops as soon as more than max bytes come out
  const r = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = []; let n = 0;
  for (;;) {
    const {done, value} = await r.read();
    if (done) break;
    n += value.length;
    if (n > max) { r.cancel().catch(() => {}); throw new ImportError(TOO_BIG); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function unzip(buf) { // -> Map name -> Uint8Array (only the files we need)
  const b = new Uint8Array(buf), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ImportError(BAD_FILE);
  const count = v.getUint16(eocd + 10, true); let p = v.getUint32(eocd + 16, true);
  const files = new Map(); let total = 0;
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new ImportError(BAD_FILE);
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const off = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (!/^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    const start = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
    const data = b.subarray(start, start + csize);
    let out;
    if (method === 0) out = data;
    else if (method === 8) out = await inflate(data, MAX_UNZIPPED - total);
    else throw new ImportError(BAD_FILE);
    total += out.length; if (total > MAX_UNZIPPED) throw new ImportError(TOO_BIG);
    files.set(name, out);
  }
  return files;
}
const xmlText = s => s.replace(/&(lt|gt|quot|apos|amp|#x?[0-9a-fA-F]+);/g, (m, e) =>
  ({lt: '<', gt: '>', quot: '"', apos: "'", amp: '&'})[e] ?? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))));
const attr = (tag, name) => { const m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag); return m ? xmlText(m[1]) : null; };
const colIndex = ref => { let n = 0; for (const c of ref.replace(/\d+$/, '')) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };

async function parseXlsx(buf) {
  const files = await unzip(buf), dec = f => files.has(f) ? new TextDecoder().decode(files.get(f)) : '';
  const shared = [...dec('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(m => xmlText([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  // first sheet in workbook order
  let sheet = null;
  const first = /<sheet\b[^>]*>/.exec(dec('xl/workbook.xml')), rid = first && attr(first[0], 'r:id');
  if (rid) for (const m of dec('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g))
    if (attr(m[0], 'Id') === rid) sheet = 'xl/' + attr(m[0], 'Target').replace(/^\/?xl\//, '');
  if (!sheet || !files.has(sheet)) sheet = [...files.keys()].filter(k => k.startsWith('xl/worksheets/')).sort()[0];
  if (!sheet) throw new ImportError(BAD_FILE);
  const rows = [];
  for (const r of dec(sheet).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = '<c ' + c[1] + '>', ref = attr(tag, 'r'), t = attr(tag, 't'), inner = c[2] || '';
      const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
      let val = '';
      if (t === 's') val = vm ? shared[Number(vm[1])] ?? '' : '';
      else if (t === 'inlineStr') val = xmlText([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
      else if (vm) val = t === 'str' || t === 'b' || t === 'e' ? xmlText(vm[1]) : Number(vm[1]);
      row[ref ? colIndex(ref) : row.length] = val;
    }
    rows.push(Array.from(row, x => x ?? ''));
  }
  return rows;
}

/* ---------- table -> bank rows ---------- */

const norm = s => String(s ?? '').trim().toLocaleLowerCase('sv-SE');
const DATE_COLS = ['transaktionsdag', 'transaktionsdatum', 'bokföringsdag', 'bokföringsdatum', 'datum', 'bokförd', 'valutadag'];
const TEXT_COLS = ['beskrivning', 'rubrik', 'namn', 'text', 'transaktionstext', 'mottagare', 'avsändare', 'referens', 'meddelande'];

function findColumns(rows) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const h = rows[i].map(norm);
    const amount = h.indexOf('belopp');
    const date = DATE_COLS.map(c => h.indexOf(c)).find(x => x >= 0);
    if (amount < 0 || date === undefined) continue;
    const text = TEXT_COLS.map(c => h.indexOf(c)).filter(x => x >= 0);
    if (!text.length) continue;
    return {header: i, date, amount, text};
  }
  return null;
}

const pad = n => String(n).padStart(2, '0');
function parseDate(v) {
  if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial day (1900 system)
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = String(v ?? '').trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s) || /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  let y, mo, d;
  if (m) [, y, mo, d] = m.map(Number);
  else if ((m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s))) [, d, mo, y] = m.map(Number);
  else return null;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d ? `${y}-${pad(mo)}-${pad(d)}` : null;
}
function parseSigned(v, parseAmount) { // -> signed cents or null
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v ?? '').trim().replace(/\s*(kr|sek)$/i, '');
  const neg = /^[-−–]/.test(s) || /[-−–]$/.test(s);
  s = s.replace(/^[-−–+]|[-−–]$/g, '');
  const c = parseAmount(s);
  return c === null ? null : neg ? -c : c;
}

function hash(s) { // FNV-1a, 2 x 32 bit -> base36, for stable import ids (AC-16.5)
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

// AC-16.3: "ICA MAXI 4711" and "Ica Maxi 0815" share a rule.
function ruleKey(text) {
  return norm(text).replace(/[^a-zåäöéü ]+/g, ' ').split(/\s+/).filter(w => w.length > 1).slice(0, 3).join(' ').slice(0, 40);
}

function rowsFromTable(table, parseAmount) {
  const cols = findColumns(table);
  if (!cols) throw new ImportError('Hittade inga kolumner för datum, belopp och text i filen. Är det en export av kontohändelser från Swedbank eller Nordea?');
  const out = [], seen = {};
  for (const r of table.slice(cols.header + 1)) {
    const date = parseDate(r[cols.date]), cents = parseSigned(r[cols.amount], parseAmount);
    if (!date || !cents) continue; // reserved / empty / summary rows
    const text = cols.text.map(i => String(r[i] ?? '').trim()).find(Boolean) || '';
    const base = `${date}|${cents}|${norm(text)}`;
    seen[base] = (seen[base] || 0) + 1;
    out.push({id: 'b' + hash(base + '|' + seen[base]), date, type: cents > 0 ? 'income' : 'expense',
      amount: Math.abs(cents), text: text.slice(0, 120), key: ruleKey(text)});
    if (out.length > MAX_ROWS) throw new ImportError(`Filen har fler än ${MAX_ROWS} rader. Exportera en kortare period.`);
  }
  if (!out.length) throw new ImportError('Filen innehöll inga transaktioner med datum och belopp.');
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

async function readBankFile(name, buf, parseAmount) {
  const b = new Uint8Array(buf);
  if (b.length > MAX_FILE) throw new ImportError(TOO_BIG);
  const isZip = b[0] === 0x50 && b[1] === 0x4b;
  if (/\.xls$/i.test(name) && !isZip) { // old binary Excel, or HTML saved as .xls
    const t = decodeText(b);
    if (!/[;,\t]/.test(t.slice(0, 2000)) || /^\s*</.test(t)) throw new ImportError('Gamla Excel-filer (.xls) kan inte läsas. Spara som .xlsx eller exportera som CSV.');
  }
  let table;
  try { table = isZip ? await parseXlsx(buf) : parseCsv(decodeText(b)); }
  catch (e) { if (e instanceof ImportError) throw e; throw new ImportError(BAD_FILE); }
  return rowsFromTable(table, parseAmount);
}

/* ---------- suggestions and learned rules ---------- */

const RULES_MAX = 150;

// v1.8 AC-16.7: built-in list of common Swedish shops/payees. Shop names only, never personal data.
// [row type ('e' expense, 'i' income), choice, keywords]. A keyword matches whole words in order;
// a keyword word longer than 3 letters also matches the start of a word ("barber" -> "BARBERSHO").
const SHOPS = [
  ['e', 'Matvaror', 'ica|coop|willys|hemkop|lidl|city gross|netto|tempo|mathem|matsmart|matse|hemmakvall'],
  ['e', 'Restaurang', 'foodora|wolt|uber eats|espresso house|wayne|starbucks|max burgers|max hamburgare|mcdonalds|burger king|subway|sushi|pizzeria|pizza|pub|restaurang|cafe|kafe|bar'],
  ['e', 'Transport', 'vasttrafik|sl|skanetrafiken|ostgotatrafiken|sj|preem|circle k|okq8|st1|ingo|shell|easypark|parkering|bolt|uber|biltema'],
  ['e', 'Kläder', 'kappahl|stadium|lindex|hm|h m|zalando|dressmann|cubus|intersport|jack jones|vero moda|boozt'],
  ['e', 'Hälsa', 'apotek|apoteket|kronans|hjartat|vardcentral|tandlak|folktandvarden|barber|frisor|frisersalong|sats|friskis|nordic wellness|gym'],
  ['e', 'Barn', 'jollyroom|familjeradgiv|babyland|lekia|br leksaker|polarn|barnklader'],
  ['e', 'Nöje', 'systembolaget|dollarstore|eko|filmstaden|sf bio|ticketmaster|tickster|steam|playstation|nintendo'],
  ['e', 'Abonnemang', 'netflix|hbomax|hbo max|hbo|amazon prime|prime video|spotify|viaplay|tv4|disney|youtube|storytel|bookbeat|openai|chatgpt|google|microsoft|apple com|icloud|adobe'],
  ['e', 'Försäkring', 'trygg hansa|bliwa|folksam|lansforsakringar|if skadeforsakring|dina forsakringar|moderna forsakringar|gjensidige|skandia|svedea|hedvig'],
  ['e', 'Räkningar', 'unionen|akassa|a kassa|kommunal|telia|tele2|telenor|comviq|halebop|vattenfall|ellevio|eon|tibber|csn|skatteverket'],
  ['e', 'Boende', 'ikea|bauhaus|hornbach|byggmax|jula|clas ohlson'],
  ['e', 's:Fonder', 'lysa'],
  ['e', 's:Aktier', 'avanza|nordnet'],
  ['i', 'Bidrag', 'barnbidrag|forsakringskassan|bostadsbidrag'],
  ['i', 'Övrigt', 'swish mottagen'],
].map(([t, choice, kw]) => ({t, choice, kws: kw.split('|').map(k => k.split(' '))}));
// v1.8 AC-16.8: categories the list may create in the household when a row using them is imported
const NEW_CATS = ['Abonnemang', 'Försäkring'];
// v1.8 AC-16.9: money moved between the user's own accounts starts unticked
const OWN_TRANSFER = [['overforing', 'via', 'internet'], ['egen', 'overforing']];

const words = t => norm(t).replace(/[åä]/g, 'a').replace(/ö/g, 'o').replace(/[éè]/g, 'e').replace(/ü/g, 'u').split(/[^a-z0-9]+/).filter(Boolean);
const wordHit = (k, w) => w === k || (k.length > 3 && w.startsWith(k));
function hasPhrase(ws, kw) {
  for (let i = 0; i + kw.length <= ws.length; i++) if (kw.every((k, j) => wordHit(k, ws[i + j]))) return true;
  return false;
}
function shopChoices(text, type) { // all matching choices, list order
  const ws = words(text), t = type === 'income' ? 'i' : 'e';
  return SHOPS.filter(s => s.t === t && s.kws.some(kw => hasPhrase(ws, kw))).map(s => s.choice);
}
const isOwnTransfer = row => { const ws = words(row.text); return OWN_TRANSFER.some(kw => hasPhrase(ws, kw)); };
function missingCats(settings, choices) { // NEW_CATS chosen but not yet in the household
  return NEW_CATS.filter(c => choices.includes(c) && !settings.categories.expense.includes(c));
}
function addCats(settings, names) { // inserted before "Övrigt" so it stays last
  const list = [...settings.categories.expense];
  for (const n of names) {
    if (list.some(c => c.toLocaleLowerCase('sv-SE') === n.toLocaleLowerCase('sv-SE'))) continue;
    const at = list.indexOf('Övrigt'); list.splice(at < 0 ? list.length : at, 0, n);
  }
  return {...settings, categories: {...settings.categories, expense: list}};
}

// v1.9 AC-16.10: the bank row is already in the ledger as a recurring entry (same amount, same
// direction, at most 5 days apart). recTxs = the household's live entries created by FR-17.
const dayNo = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
function matchesRecurring(row, recTxs) {
  return recTxs.some(t => t.amount === row.amount && !t.deleted
    && (row.type === 'income' ? t.type === 'income' : t.type === 'expense' || t.type === 'saving')
    && Math.abs(dayNo(t.date) - dayNo(row.date)) <= 5);
}

// choice: a category name, or 's:' + savings account (expense rows only)
function suggest(row, settings) {
  const learned = (settings.rules || {})[(row.type === 'income' ? 'i:' : 'e:') + row.key];
  const ok = c => row.type === 'income' ? settings.categories.income.includes(c)
    : settings.categories.expense.includes(c) || NEW_CATS.includes(c) || (c.startsWith('s:') && settings.categories.saving.includes(c.slice(2)));
  if (learned && ok(learned)) return learned;
  const shop = shopChoices(row.text || '', row.type).find(ok);
  if (shop) return shop;
  if (row.type === 'income') return settings.categories.income[0];
  return settings.categories.expense.includes('Övrigt') ? 'Övrigt' : settings.categories.expense[settings.categories.expense.length - 1];
}
function learn(rules, picks) { // picks: [{type, key, choice}] -> new rules (newest last, oldest dropped)
  const r = {...(rules || {})};
  for (const p of picks) {
    if (!p.key) continue;
    const k = (p.type === 'income' ? 'i:' : 'e:') + p.key;
    delete r[k]; r[k] = p.choice;
  }
  const keys = Object.keys(r);
  for (const k of keys.slice(0, Math.max(0, keys.length - RULES_MAX))) delete r[k];
  return r;
}
function toTransaction(row, choice, owner) { // -> data for HK.validateTransaction
  const saving = row.type === 'expense' && choice.startsWith('s:');
  return {id: row.id, type: saving ? 'saving' : row.type, amount: row.amount, date: row.date,
    category: saving ? choice.slice(2) : choice, note: row.text, owner};
}

const IMP = {ImportError, MAX_ROWS, MAX_FILE, MAX_UNZIPPED, RULES_MAX, matchesRecurring, NEW_CATS, shopChoices, isOwnTransfer, missingCats, addCats, decodeText, parseCsv, parseXlsx, readBankFile, rowsFromTable, parseDate, ruleKey, suggest, learn, toTransaction};
if (typeof module !== 'undefined' && module.exports) module.exports = IMP; else root.IMP = IMP;
})(typeof self !== 'undefined' ? self : this);
