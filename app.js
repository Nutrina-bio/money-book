'use strict';

/* =========================================================
   บันทึกรายรับรายจ่าย — ทำงานในเครื่อง เก็บข้อมูลใน IndexedDB
   ========================================================= */

const DB_NAME = 'money-book';
const DB_VER = 1;
const SETTINGS_KEY = 'money-book-settings';

const CDN_JSQR = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
const CDN_TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

const DEFAULT_CATS = {
  expense: ['🍜 อาหาร', '🛵 เดินทาง', '🛒 ของใช้', '🛍️ ช้อปปิ้ง', '💡 บิล/ค่าน้ำไฟ', '🏠 ที่พัก',
            '💊 สุขภาพ', '🎬 บันเทิง', '👪 ครอบครัว', '🔁 โอนให้คนอื่น', '📦 อื่นๆ'],
  income: ['💼 เงินเดือน', '🛒 ขายของ', '🔁 รับโอน', '🎁 ของขวัญ', '📈 ดอกเบี้ย/ปันผล', '📦 อื่นๆ'],
};

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/* ---------------- settings ---------------- */
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return { cats: s.cats || structuredClone(DEFAULT_CATS), lastBackup: s.lastBackup || null, sync: s.sync, accounts: s.accounts || [], lastAccount: s.lastAccount || null };
  } catch { return { cats: structuredClone(DEFAULT_CATS), lastBackup: null, accounts: [], lastAccount: null }; }
}
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
let settings = loadSettings();

/* ---------------- IndexedDB ---------------- */
let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('tx')) {
          const s = d.createObjectStore('tx', { keyPath: 'id' });
          s.createIndex('date', 'date');
          s.createIndex('slipRef', 'slipRef');
        }
        if (!d.objectStoreNames.contains('images')) d.createObjectStore('images', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}
function reqP(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function store(name, mode = 'readonly') { return (await db()).transaction(name, mode).objectStore(name); }
const dbAll = async (name) => reqP((await store(name)).getAll());
const dbGet = async (name, key) => reqP((await store(name)).get(key));
const dbPut = async (name, val) => reqP((await store(name, 'readwrite')).put(val));
const dbDel = async (name, key) => reqP((await store(name, 'readwrite')).delete(key));
const dbClear = async (name) => reqP((await store(name, 'readwrite')).clear());

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------------- formatting ---------------- */
const fmtMoney = (n) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtShort = (n) => n.toLocaleString('th-TH', { maximumFractionDigits: 0 });
const pad = (n) => String(n).padStart(2, '0');
const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (y, m) => `${y}-${pad(m + 1)}`;
function monthLabel(y, m) {
  return new Date(y, m, 1).toLocaleDateString('th-TH', { month: 'long', year: 'numeric' });
}
function dayLabel(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const today = toISODate(new Date());
  const yest = toISODate(new Date(Date.now() - 864e5));
  if (iso === today) return 'วันนี้';
  if (iso === yest) return 'เมื่อวาน';
  return dt.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' });
}
const escapeHTML = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function catEmoji(cat) {
  const m = /^(\p{Extended_Pictographic}[️‍\p{Extended_Pictographic}]*)\s*/u.exec(cat || '');
  return m ? m[1] : '•';
}
function catName(cat) { return (cat || '').replace(/^(\p{Extended_Pictographic}[️‍\p{Extended_Pictographic}]*)\s*/u, '') || cat; }

function toast(msg, ms = 2600) {
  const t = $('#toast');
  const open = $('dialog[open]');
  (open || document.body).appendChild(t);
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------------- state ---------------- */
const now = new Date();
const state = { y: now.getFullYear(), m: now.getMonth(), view: 'home', filter: 'all', search: '', all: [] };

async function reload() {
  state.all = await dbAll('tx');
  state.all.sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')) || b.createdAt - a.createdAt);
  render();
}

function monthTx(y = state.y, m = state.m) {
  const k = monthKey(y, m);
  return state.all.filter((t) => t.date.startsWith(k));
}
function totals(list) {
  const r = { income: 0, expense: 0, slipIn: 0, slipOut: 0, cashIn: 0, cashOut: 0 };
  for (const t of list) {
    r[t.type] += t.amount;
    if (t.method === 'slip') t.type === 'income' ? (r.slipIn += t.amount) : (r.slipOut += t.amount);
    else t.type === 'income' ? (r.cashIn += t.amount) : (r.cashOut += t.amount);
  }
  return r;
}

/* ---------------- render ---------------- */
function render() {
  $('#monthLabel').textContent = monthLabel(state.y, state.m);
  const list = monthTx();
  const tt = totals(list);
  $('#sumIncome').textContent = fmtMoney(tt.income);
  $('#sumExpense').textContent = fmtMoney(tt.expense);
  const bal = tt.income - tt.expense;
  $('#sumBalance').textContent = (bal < 0 ? '−' : '') + fmtMoney(Math.abs(bal));
  $('#sumBalance').style.color = bal < 0 ? 'var(--expense)' : 'var(--income)';
  $('#methodSplit').textContent = list.length
    ? `จ่ายด้วยสลิป ${fmtShort(tt.slipOut)} · เงินสด ${fmtShort(tt.cashOut)} บาท  |  ${list.length} รายการ`
    : '';

  renderAccSummary();
  if (state.view === 'home') renderList(list);
  if (state.view === 'report') renderReport(list, tt);
  if (state.view === 'settings') renderSettings();
}

/* ---------------- บัญชีธนาคาร ---------------- */
const accBalance = (a) => Math.round(state.all.reduce(
  (s, t) => (t.accountId === a.id && t.date >= a.since ? s + (t.type === 'income' ? t.amount : -t.amount) : s), a.opening) * 100) / 100;
const signed = (n) => (n < 0 ? '−' : '') + fmtMoney(Math.abs(n));

function renderAccSummary() {
  const box = $('#accSummary');
  const accs = settings.accounts;
  box.hidden = !accs.length;
  if (!accs.length) return;
  const bals = accs.map((a) => [a, accBalance(a)]);
  $('#accTotal').textContent = signed(bals.reduce((s, [, b]) => s + b, 0));
  $('#accChips').innerHTML = bals.map(([a, b]) => `<span>${escapeHTML(a.name)} ${signed(b)}</span>`).join('');
}

function renderAccSettings() {
  const accs = settings.accounts;
  $('#accList').innerHTML = accs.length ? accs.map((a) => `
    <div class="acc-row">
      <div class="mid"><b>${escapeHTML(a.name)}</b><div class="sub">ตั้งต้น ${fmtMoney(a.opening)} ณ ${a.since}</div></div>
      <strong>${signed(accBalance(a))}</strong>
      <button class="chip" data-act="adjust" data-id="${a.id}">ปรับยอด</button>
      <button class="chip" data-act="del" data-id="${a.id}" aria-label="ลบบัญชี ${escapeHTML(a.name)}">×</button>
    </div>`).join('') : '<p class="hint">ยังไม่มีบัญชี</p>';
}

function saveAccounts() {
  saveSettings();
  queue({ op: 'accounts', id: '__accounts__', accounts: settings.accounts });
  render();
}

$('#accForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = e.target.name.value.trim();
  const opening = parseAmount(e.target.opening.value);
  if (!name || !Number.isFinite(opening)) { toast('กรุณาใส่ชื่อและยอดเงิน'); return; }
  if (settings.accounts.some((a) => a.name === name)) { toast('มีบัญชีชื่อนี้แล้ว'); return; }
  settings.accounts.push({ id: uid(), name, opening, since: toISODate(new Date()) });
  e.target.reset(); saveAccounts(); toast('เพิ่มบัญชีแล้ว');
});

$('#accList').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const a = settings.accounts.find((x) => x.id === b.dataset.id); if (!a) return;
  if (b.dataset.act === 'del') {
    if (!confirm(`ลบบัญชี "${a.name}"? (รายการเดิมยังอยู่ แต่จะไม่นับยอดบัญชีนี้)`)) return;
    settings.accounts = settings.accounts.filter((x) => x !== a);
    if (settings.lastAccount === a.id) settings.lastAccount = null;
    saveAccounts();
  } else {
    const v = prompt(`ยอดเงินจริงในบัญชี "${a.name}" ตอนนี้ (ตามแอพธนาคาร)`, String(accBalance(a)));
    if (v === null) return;
    const actual = parseAmount(v);
    if (!Number.isFinite(actual)) { toast('ตัวเลขไม่ถูกต้อง'); return; }
    a.opening = Math.round((a.opening + actual - accBalance(a)) * 100) / 100;
    saveAccounts(); toast('ปรับยอดแล้ว');
  }
});

function fillAccountSelect(selected) {
  const sel = $('#account');
  sel.innerHTML = '<option value="">ไม่ระบุบัญชี</option>' +
    settings.accounts.map((a) => `<option value="${a.id}">${escapeHTML(a.name)}</option>`).join('');
  sel.value = settings.accounts.some((a) => a.id === selected) ? selected : '';
}
function updateAccField() {
  $('#accField').hidden = form.method !== 'slip' || !settings.accounts.length;
}

function renderList(list) {
  const q = state.search.trim().toLowerCase();
  const shown = list.filter((t) =>
    (state.filter === 'all' || t.method === state.filter) &&
    (!q || `${t.note} ${t.category} ${t.amount}`.toLowerCase().includes(q)));
  const box = $('#txList');
  if (!shown.length) {
    box.innerHTML = `<div class="empty">${list.length ? 'ไม่พบรายการที่ค้นหา' : 'ยังไม่มีรายการในเดือนนี้<br>กดปุ่ม ＋ เพื่อเพิ่มรายการแรก'}</div>`;
    return;
  }
  const groups = new Map();
  for (const t of shown) {
    if (!groups.has(t.date)) groups.set(t.date, []);
    groups.get(t.date).push(t);
  }
  let html = '';
  for (const [date, items] of groups) {
    const net = items.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
    html += `<div class="day-group"><div class="day-head"><span>${dayLabel(date)}</span><span>${net >= 0 ? '+' : '−'}${fmtMoney(Math.abs(net))}</span></div>`;
    for (const t of items) {
      html += `<button class="tx" data-id="${t.id}">
        <span class="emoji">${catEmoji(t.category)}</span>
        <span class="mid">
          <div class="title">${escapeHTML(t.note || catName(t.category))}</div>
          <div class="sub"><span class="badge">${t.method === 'slip' ? '🧾 สลิป' : '💵 เงินสด'}</span>${escapeHTML(catName(t.category))}${t.accountId ? ' · 🏦' + escapeHTML(settings.accounts.find((a) => a.id === t.accountId)?.name || '') : ''}${t.time ? ' · ' + t.time : ''}</div>
        </span>
        <span class="amt ${t.type}">${t.type === 'income' ? '+' : '−'}${fmtMoney(t.amount)}</span>
      </button>`;
    }
    html += '</div>';
  }
  box.innerHTML = html;
}

function bars(el, list, type) {
  const by = new Map();
  for (const t of list) if (t.type === type) by.set(t.category, (by.get(t.category) || 0) + t.amount);
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  const rows = [...by.entries()].sort((a, b) => b[1] - a[1]);
  el.classList.toggle('income', type === 'income');
  if (!rows.length) { el.innerHTML = '<p class="hint">ยังไม่มีข้อมูล</p>'; return; }
  const max = rows[0][1];
  el.innerHTML = rows.map(([cat, v]) => `
    <div class="bar-row">
      <div class="bar-label"><span>${escapeHTML(cat)}</span><b>${fmtMoney(v)} <small>(${Math.round((v / total) * 100)}%)</small></b></div>
      <div class="bar-track"><div class="bar-fill" style="width:${(v / max) * 100}%"></div></div>
    </div>`).join('');
}

function renderReport(list, tt) {
  bars($('#expenseBars'), list, 'expense');
  bars($('#incomeBars'), list, 'income');
  $('#methodTable').innerHTML = `
    <tr><th></th><th>รายรับ</th><th>รายจ่าย</th></tr>
    <tr><td>🧾 สลิป/โอน</td><td>${fmtMoney(tt.slipIn)}</td><td>${fmtMoney(tt.slipOut)}</td></tr>
    <tr><td>💵 เงินสด</td><td>${fmtMoney(tt.cashIn)}</td><td>${fmtMoney(tt.cashOut)}</td></tr>
    <tr><td><b>รวม</b></td><td><b>${fmtMoney(tt.income)}</b></td><td><b>${fmtMoney(tt.expense)}</b></td></tr>`;
  let rows = '<tr><th>เดือน</th><th>รับ</th><th>จ่าย</th><th>เหลือ</th></tr>';
  for (let i = 0; i < 6; i++) {
    const d = new Date(state.y, state.m - i, 1);
    const t = totals(monthTx(d.getFullYear(), d.getMonth()));
    const b = t.income - t.expense;
    rows += `<tr><td>${d.toLocaleDateString('th-TH', { month: 'short', year: '2-digit' })}</td><td>${fmtShort(t.income)}</td><td>${fmtShort(t.expense)}</td><td style="color:${b < 0 ? 'var(--expense)' : 'var(--income)'}">${b < 0 ? '−' : ''}${fmtShort(Math.abs(b))}</td></tr>`;
  }
  $('#trendTable').innerHTML = rows;
}

async function renderSettings() {
  for (const type of ['expense', 'income']) {
    const el = type === 'expense' ? $('#catExpense') : $('#catIncome');
    el.innerHTML = settings.cats[type].map((c, i) =>
      `<span class="chip">${escapeHTML(c)}<button data-type="${type}" data-i="${i}" aria-label="ลบหมวด ${escapeHTML(c)}">×</button></span>`).join('');
  }
  if (document.activeElement !== $('#syncUrl') && document.activeElement !== $('#syncToken')) {
    $('#syncUrl').value = settings.sync?.url || ''; $('#syncToken').value = settings.sync?.token || '';
  }
  updateSyncStatus();
  updatePinUI();
  renderAccSettings();
  $('#lastBackup').textContent = settings.lastBackup
    ? `สำรองล่าสุด: ${new Date(settings.lastBackup).toLocaleString('th-TH')}`
    : 'ยังไม่เคยสำรองข้อมูล';
  const n = state.all.length;
  let info = `มีทั้งหมด ${n} รายการ`;
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    info += ` · ใช้พื้นที่ประมาณ ${(e.usage / 1048576).toFixed(1)} MB`;
  }
  if (navigator.storage?.persisted) info += (await navigator.storage.persisted()) ? ' · ระบบจะไม่ลบข้อมูลอัตโนมัติ' : '';
  $('#storageInfo').textContent = info;
}

/* ---------------- navigation ---------------- */
function setView(v) {
  state.view = v;
  $$('.view').forEach((el) => el.classList.toggle('active', el.id === 'view-' + v));
  $$('.tab').forEach((el) => el.classList.toggle('active', el.dataset.view === v));
  $('#fab').style.display = v === 'settings' || v === 'calc' ? 'none' : '';
  render();
  window.scrollTo(0, 0);
}
$$('.tab').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('#prevMonth').addEventListener('click', () => { const d = new Date(state.y, state.m - 1, 1); state.y = d.getFullYear(); state.m = d.getMonth(); render(); });
$('#nextMonth').addEventListener('click', () => { const d = new Date(state.y, state.m + 1, 1); state.y = d.getFullYear(); state.m = d.getMonth(); render(); });
$$('.filters .chip').forEach((b) => b.addEventListener('click', () => {
  state.filter = b.dataset.filter;
  $$('.filters .chip').forEach((x) => x.classList.toggle('active', x === b));
  render();
}));
$('#searchBox').addEventListener('input', (e) => { state.search = e.target.value; render(); });

/* ---------------- form ---------------- */
const dlg = $('#txDialog');
const form = {
  id: null, type: 'expense', method: 'slip', category: null,
  imageBlob: null, imageId: null, slipRef: null, imgURL: null, ocrRun: 0,
};

function setSeg(segId, value) {
  $$(`#${segId} button`).forEach((b) => b.classList.toggle('active', b.dataset.value === value));
}
function renderCatPick() {
  const cats = settings.cats[form.type];
  if (!cats.includes(form.category)) form.category = null;
  $('#catPick').innerHTML = cats.map((c) =>
    `<button type="button" class="chip ${c === form.category ? 'active' : ''}" data-cat="${escapeHTML(c)}">${escapeHTML(c)}</button>`).join('');
}
function updateSlipUI() {
  $('#slipBox').hidden = form.method !== 'slip';
  const has = !!(form.imageBlob || form.imageId);
  $('#slipPick').hidden = has;
  $('#slipPreview').hidden = !has;
}
function setImagePreview(blob) {
  if (form.imgURL) URL.revokeObjectURL(form.imgURL);
  form.imgURL = blob ? URL.createObjectURL(blob) : null;
  $('#slipImg').src = form.imgURL || '';
}

async function openForm(tx) {
  form.id = tx?.id || null;
  form.type = tx?.type || 'expense';
  form.method = tx?.method || 'slip';
  form.category = tx?.category || null;
  form.imageBlob = null;
  form.imageId = null;
  form.slipRef = tx?.slipRef || null;
  form.ocrRun++;
  setImagePreview(null);
  $('#ocrStatus').textContent = '';
  $('#ocrProgress').hidden = true;

  $('#dialogTitle').textContent = tx ? 'แก้ไขรายการ' : 'เพิ่มรายการ';
  $('#amount').value = tx ? String(tx.amount) : '';
  const today = new Date();
  const defDate = (state.y === today.getFullYear() && state.m === today.getMonth()) || tx
    ? (tx?.date || toISODate(today))
    : toISODate(new Date(state.y, state.m, 1));
  $('#date').value = defDate;
  $('#time').value = tx ? (tx.time || '') : `${pad(today.getHours())}:${pad(today.getMinutes())}`;
  $('#note').value = tx?.note || '';
  $('#deleteBtn').hidden = !tx;
  setSeg('typeSeg', form.type);
  setSeg('methodSeg', form.method);
  renderCatPick();
  fillAccountSelect(tx ? tx.accountId : settings.lastAccount);
  updateAccField();
  updateSlipUI();
  dlg.showModal();
}

$('#fab').addEventListener('click', () => openForm(null));
$('#closeDialog').addEventListener('click', () => dlg.close());
dlg.addEventListener('close', () => { form.ocrRun++; setImagePreview(null); document.body.appendChild($('#toast')); });

$('#txList').addEventListener('click', (e) => {
  const b = e.target.closest('.tx');
  if (!b) return;
  const tx = state.all.find((t) => t.id === b.dataset.id);
  if (tx) openForm(tx);
});

$('#typeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  form.type = b.dataset.value; setSeg('typeSeg', form.type); renderCatPick();
});
$('#methodSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  form.method = b.dataset.value; setSeg('methodSeg', form.method); updateSlipUI(); updateAccField();
});
$('#catPick').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  form.category = b.dataset.cat; renderCatPick();
});
$('#slipImg').addEventListener('click', () => {
  if (!form.imgURL) return;
  $('#bigImg').src = form.imgURL;
  $('#imgDialog').showModal();
});
$('#slipRemove').addEventListener('click', () => {
  form.ocrRun++;
  form.imageBlob = null; form.imageId = null; form.slipRef = null;
  setImagePreview(null);
  $('#ocrStatus').textContent = '';
  $('#ocrProgress').hidden = true;
  updateSlipUI();
});

function parseAmount(s) {
  const n = Number(String(s).replace(/[,\s฿บาท]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

$('#txForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = parseAmount($('#amount').value);
  if (!(amount > 0)) { toast('กรุณาใส่จำนวนเงิน'); $('#amount').focus(); return; }
  if (!form.category) { toast('กรุณาเลือกหมวด'); return; }
  const date = $('#date').value;
  if (!date) { toast('กรุณาเลือกวันที่'); return; }

  const old = form.id ? await dbGet('tx', form.id) : null;

  // กันสลิปซ้ำ (ใช้ข้อมูลจาก QR บนสลิป)
  if (form.method === 'slip' && form.slipRef) {
    const dup = state.all.find((t) => t.slipRef === form.slipRef && t.id !== form.id);
    if (dup && !confirm(`สลิปนี้เคยบันทึกแล้ว (${fmtMoney(dup.amount)} บาท วันที่ ${dup.date})\nต้องการบันทึกซ้ำอีกครั้งหรือไม่?`)) return;
  }

  const tx = {
    id: form.id || uid(),
    type: form.type,
    method: form.method,
    amount,
    category: form.category,
    date,
    time: $('#time').value || '',
    note: $('#note').value.trim(),
    slipRef: form.method === 'slip' ? (form.slipRef || null) : null,
    accountId: form.method === 'slip' && settings.accounts.length ? ($('#account').value || null) : null,
    createdAt: old?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  await dbPut('tx', tx);
  if (tx.accountId) { settings.lastAccount = tx.accountId; saveSettings(); }
  queue({ op: 'upsert', tx });
  dlg.close();
  const [y, m] = date.split('-').map(Number);
  state.y = y; state.m = m - 1;
  await reload();
  toast(form.id ? 'แก้ไขแล้ว' : 'บันทึกแล้ว');
  requestPersist();
});

$('#deleteBtn').addEventListener('click', async () => {
  if (!form.id || !confirm('ลบรายการนี้?')) return;
  await dbDel('tx', form.id);
  queue({ op: 'delete', id: form.id });
  dlg.close();
  await reload();
  toast('ลบแล้ว');
});

/* ---------------- สลิป: บีบรูป + อ่าน QR + OCR ---------------- */
function loadScript(src) {
  return new Promise((res, rej) => {
    if ($(`script[src="${src}"]`)) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('โหลดไม่สำเร็จ: ' + src));
    document.head.appendChild(s);
  });
}

async function fileToCanvas(file, maxSide) {
  const bmp = await createImageBitmap(file).catch(async () => {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    return img;
  });
  const w = bmp.width, h = bmp.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}
const canvasToBlob = (c, q = 0.72) => new Promise((r) => c.toBlob(r, 'image/jpeg', q));

async function handleSlipFile(file) {
  if (!file) return;
  const run = ++form.ocrRun;
  $('#ocrStatus').textContent = 'กำลังเตรียมรูป…';
  let canvas;
  try {
    canvas = await fileToCanvas(file, 1400);
  } catch {
    toast('เปิดรูปนี้ไม่ได้'); return;
  }
  form.imageBlob = await canvasToBlob(canvas);
  form.imageId = null;
  form.slipRef = null;
  setImagePreview(form.imageBlob);
  updateSlipUI();

  // 1) QR บนสลิป — ใช้กันบันทึกสลิปซ้ำ
  try {
    await loadScript(CDN_JSQR);
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const qr = window.jsQR?.(data.data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
    if (qr?.data && run === form.ocrRun) {
      form.slipRef = qr.data;
      const dup = state.all.find((t) => t.slipRef === qr.data && t.id !== form.id);
      if (dup) toast(`⚠️ สลิปนี้เคยบันทึกแล้ว (${fmtMoney(dup.amount)} บาท)`, 4000);
    }
  } catch { /* ออฟไลน์หรือไม่มี QR ก็ข้ามไป */ }

  // 2) อ่านตัวหนังสือบนสลิป
  if (run !== form.ocrRun) return;
  await runOCR(canvas, run);
}
$('#slipCamera').addEventListener('change', (e) => { handleSlipFile(e.target.files[0]); e.target.value = ''; });
$('#slipFile').addEventListener('change', (e) => { handleSlipFile(e.target.files[0]); e.target.value = ''; });

let ocrWorkerP = null;
let ocrProgressCb = null;
function getOcrWorker() {
  if (!ocrWorkerP) {
    ocrWorkerP = (async () => {
      await loadScript(CDN_TESSERACT);
      return Tesseract.createWorker(['tha', 'eng'], 1, {
        logger: (m) => ocrProgressCb?.(m),
      });
    })().catch((err) => { ocrWorkerP = null; throw err; });
  }
  return ocrWorkerP;
}

function preprocessForOCR(src) {
  // ขยายรูปเล็กให้ใหญ่ขึ้น + ทำเป็นขาวดำ เพื่อให้อ่านตัวเลขได้แม่นขึ้น
  const scale = src.width < 900 ? 900 / src.width : 1;
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * scale); c.height = Math.round(src.height * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

async function runOCR(canvas, run) {
  const status = $('#ocrStatus');
  const bar = $('#ocrProgress');
  bar.hidden = false; bar.firstElementChild.style.width = '5%';
  status.textContent = navigator.onLine ? 'กำลังอ่านสลิป… (ครั้งแรกอาจนานหน่อย)' : 'กำลังอ่านสลิป…';
  ocrProgressCb = (m) => {
    if (run !== form.ocrRun) return;
    if (m.status === 'recognizing text') {
      bar.firstElementChild.style.width = `${30 + m.progress * 70}%`;
      status.textContent = `กำลังอ่านสลิป… ${Math.round(m.progress * 100)}%`;
    } else if (typeof m.progress === 'number') {
      bar.firstElementChild.style.width = `${5 + m.progress * 25}%`;
      status.textContent = 'กำลังโหลดตัวอ่านภาษาไทย…';
    }
  };
  try {
    const worker = await getOcrWorker();
    const { data } = await worker.recognize(preprocessForOCR(canvas));
    if (run !== form.ocrRun) return;
    const info = parseSlipText(data.text || '');
    const found = [];
    if (info.amount && !$('#amount').value) { $('#amount').value = info.amount.toFixed(2); found.push('จำนวนเงิน'); }
    if (info.date) { $('#date').value = info.date; found.push('วันที่'); }
    if (info.time) { $('#time').value = info.time; found.push('เวลา'); }
    if (info.to && !$('#note').value) { $('#note').value = info.to; found.push('ชื่อผู้รับ'); }
    bar.hidden = true;
    status.textContent = found.length
      ? `อ่านได้: ${found.join(', ')} — กรุณาตรวจตัวเลขก่อนบันทึก`
      : 'อ่านสลิปไม่ออก กรุณากรอกจำนวนเงินเอง';
    if (info.amount) $('#amount').select?.();
  } catch (err) {
    if (run !== form.ocrRun) return;
    bar.hidden = true;
    status.textContent = navigator.onLine
      ? 'อ่านสลิปไม่สำเร็จ กรุณากรอกเอง'
      : 'ต้องต่อเน็ตครั้งแรกเพื่อโหลดตัวอ่านสลิป — กรอกเองได้เลย';
    console.warn(err);
  }
}

/* แยกข้อมูลจากข้อความบนสลิปธนาคารไทย */
const TH_MONTHS = {
  'มค': 1, 'มกราคม': 1, 'กพ': 2, 'กุมภาพันธ์': 2, 'มีค': 3, 'มีนาคม': 3, 'เมย': 4, 'เมษายน': 4,
  'พค': 5, 'พฤษภาคม': 5, 'มิย': 6, 'มิถุนายน': 6, 'กค': 7, 'กรกฎาคม': 7, 'สค': 8, 'สิงหาคม': 8,
  'กย': 9, 'กันยายน': 9, 'ตค': 10, 'ตุลาคม': 10, 'พย': 11, 'พฤศจิกายน': 11, 'ธค': 12, 'ธันวาคม': 12,
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
function parseSlipText(raw) {
  const text = raw.replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0').replace(/(?<=\d)\s*[,،]\s*(?=\d{3}\b)/g, ',');
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const numRe = /(\d{1,3}(?:,\d{3})+|\d+)\s?[.,]\s?(\d{2})(?!\d)/g;
  const isFee = (l) => /ค่าธรรมเนียม|fee|คงเหลือ|balance|ยอดเงินคงเหลือ/i.test(l);
  const getNums = (l) => [...l.matchAll(numRe)].map((m) => parseFloat(m[1].replace(/,/g, '') + '.' + m[2]));

  let amount = null;
  for (let i = 0; i < lines.length && amount == null; i++) {
    if (/จำนวน|ยอดเงิน|ยอดโอน|ยอดชำระ|amount|total|รวม/i.test(lines[i]) && !isFee(lines[i])) {
      const n = getNums(lines[i]).concat(lines[i + 1] && !isFee(lines[i + 1]) ? getNums(lines[i + 1]) : []);
      const pick = n.find((v) => v > 0);
      if (pick) amount = pick;
    }
  }
  if (amount == null) {
    const lineBaht = lines.find((l) => /บาท|THB|฿/i.test(l) && !isFee(l) && getNums(l).some((v) => v > 0));
    if (lineBaht) amount = getNums(lineBaht).find((v) => v > 0);
  }
  if (amount == null) {
    const all = lines.filter((l) => !isFee(l)).flatMap(getNums).filter((v) => v > 0 && v < 1e7);
    if (all.length) amount = Math.max(...all);
  }

  // วันที่
  let date = null;
  const compact = text.replace(/\./g, '');
  const dm = /(\d{1,2})\s*([ก-๙]{2,10}|[A-Za-z]{3,9})\s*(\d{4}|\d{2})/.exec(compact);
  if (dm) {
    const key = dm[2].toLowerCase();
    const mon = TH_MONTHS[key] || TH_MONTHS[key.slice(0, 3)];
    let yr = parseInt(dm[3], 10);
    if (mon) {
      if (yr < 100) yr = yr >= 50 ? yr + 2500 : yr + 2000;
      if (yr > 2400) yr -= 543;
      const d = parseInt(dm[1], 10);
      if (d >= 1 && d <= 31 && yr > 2000 && yr < 2100) date = `${yr}-${pad(mon)}-${pad(d)}`;
    }
  }
  if (!date) {
    const nd = /(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/.exec(text);
    if (nd) {
      let yr = parseInt(nd[3], 10);
      if (yr < 100) yr = yr >= 50 ? yr + 2500 : yr + 2000;
      if (yr > 2400) yr -= 543;
      const d = +nd[1], m = +nd[2];
      if (d <= 31 && m <= 12) date = `${yr}-${pad(m)}-${pad(d)}`;
    }
  }
  if (date && date > toISODate(new Date(Date.now() + 864e5))) date = null; // วันในอนาคต = อ่านผิด

  // เวลา
  let time = null;
  const tm = /(?<!\d)([01]?\d|2[0-3])\s?[:.]\s?([0-5]\d)(?:\s?[:.]\s?[0-5]\d)?\s*(?:น|น\.|นาฬิกา)?(?![\d.,])/.exec(text.replace(numRe, ' '));
  if (tm) time = `${pad(tm[1])}:${tm[2]}`;

  // ชื่อผู้รับ (บรรทัดถัดจาก "ไปยัง/ถึง/To")
  let to = null;
  const ti = lines.findIndex((l) => /^(ไปยัง|ถึง|ไปที่|to(?![a-z]))/i.test(l) || /ผู้รับ/.test(l));
  if (ti >= 0) {
    const sameLine = lines[ti].replace(/^(ไปยัง|ถึง|ไปที่|to|ผู้รับ(เงิน)?)\s*[:：]?\s*/i, '').trim();
    const cand = sameLine.length > 2 ? sameLine : lines[ti + 1];
    if (cand && /[ก-๙A-Za-z]{2}/.test(cand) && !/\d{3}/.test(cand)) to = cand.replace(/[|_~]/g, '').slice(0, 60);
  }
  return { amount, date, time, to };
}

/* ---------------- หมวด ---------------- */
$$('.add-cat').forEach((f) => f.addEventListener('submit', (e) => {
  e.preventDefault();
  const type = f.dataset.type;
  const name = f.name.value.trim();
  if (!name) return;
  if (settings.cats[type].includes(name)) { toast('มีหมวดนี้แล้ว'); return; }
  settings.cats[type].splice(settings.cats[type].length - 1, 0, name);
  saveSettings(); f.reset(); renderSettings();
}));
$('#view-settings').addEventListener('click', (e) => {
  const b = e.target.closest('.cat-edit button'); if (!b) return;
  const { type, i } = b.dataset;
  const list = settings.cats[type];
  if (list.length <= 1) { toast('ต้องมีอย่างน้อย 1 หมวด'); return; }
  if (!confirm(`ลบหมวด "${list[i]}"? (รายการเดิมยังอยู่)`)) return;
  list.splice(+i, 1); saveSettings(); renderSettings();
});

/* ---------------- สำรอง / กู้คืน / CSV ---------------- */
const blobToDataURL = (b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
async function dataURLToBlob(u) { return (await fetch(u)).blob(); }

async function shareOrDownload(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return true; }
    catch (err) { if (err.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return true;
}

async function backup() {
  toast('กำลังเตรียมไฟล์…');
  const tx = await dbAll('tx');
  const payload = { app: 'money-book', version: 2, exportedAt: new Date().toISOString(), settings: { cats: settings.cats, accounts: settings.accounts }, tx };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const ok = await shareOrDownload(blob, `สำรองรายรับรายจ่าย-${toISODate(new Date())}.json`);
  if (ok) { settings.lastBackup = Date.now(); saveSettings(); renderSettings(); }
}
$('#btnBackup').addEventListener('click', () => backup());

$('#restoreFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch { toast('ไฟล์ไม่ถูกต้อง'); return; }
  if (data.app !== 'money-book' || !Array.isArray(data.tx)) { toast('ไม่ใช่ไฟล์สำรองของแอพนี้'); return; }
  const replace = confirm(`ไฟล์นี้มี ${data.tx.length} รายการ\n\nกด "ตกลง" = แทนที่ข้อมูลเดิมทั้งหมด\nกด "ยกเลิก" = รวมกับข้อมูลเดิม (รายการเดียวกันจะไม่ซ้ำ)`);
  if (replace) await dbClear('tx');
  for (const t of data.tx) { delete t.imageId; await dbPut('tx', t); }
  if (data.settings?.cats) { settings.cats = data.settings.cats; }
  if (Array.isArray(data.settings?.accounts)) {
    for (const a of data.settings.accounts) if (!settings.accounts.some((x) => x.id === a.id)) settings.accounts.push(a);
  }
  saveSettings();
  await reload();
  toast(`กู้คืนแล้ว ${data.tx.length} รายการ`);
});

$('#btnCsv').addEventListener('click', async () => {
  const list = monthTx().slice().reverse();
  if (!list.length) { toast('เดือนนี้ยังไม่มีรายการ'); return; }
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['วันที่', 'เวลา', 'ประเภท', 'ช่องทาง', 'หมวด', 'จำนวนเงิน', 'บันทึก'].map(q).join(',')];
  for (const t of list) {
    rows.push([t.date, t.time, t.type === 'income' ? 'รายรับ' : 'รายจ่าย', t.method === 'slip' ? 'สลิป/โอน' : 'เงินสด',
      catName(t.category), (t.type === 'income' ? 1 : -1) * t.amount, t.note].map(q).join(','));
  }
  const blob = new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  shareOrDownload(blob, `รายรับรายจ่าย-${monthKey(state.y, state.m)}.csv`);
});

$('#btnWipe').addEventListener('click', async () => {
  if (!confirm('ลบข้อมูลทั้งหมดในเครื่องนี้? ทำย้อนกลับไม่ได้')) return;
  if (prompt('พิมพ์คำว่า ลบ เพื่อยืนยัน') !== 'ลบ') return;
  await dbClear('tx'); await dbClear('images');
  setOutbox([]);
  await reload(); toast('ลบข้อมูลทั้งหมดแล้ว (ในชีตยังอยู่)');
});

/* ---------------- ซิงก์ไป Google Sheet (ผ่าน Apps Script ของผู้ใช้เอง) ---------------- */
const OUTBOX_KEY = 'money-book-outbox';
const getOutbox = () => { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); } catch { return []; } };
const setOutbox = (o) => { localStorage.setItem(OUTBOX_KEY, JSON.stringify(o)); updateSyncStatus(); };
const syncOn = () => !!(settings.sync?.url && settings.sync?.token);

function queue(op) {
  if (!syncOn()) return;
  const id = op.tx?.id || op.id;
  const ob = getOutbox().filter((x) => (x.tx?.id || x.id) !== id);
  ob.push({ ...op, k: uid() });
  setOutbox(ob);
  flush();
}

async function callSheet(body) {
  const r = await fetch(settings.sync.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // ไม่ให้เบราว์เซอร์ส่ง preflight
    body: JSON.stringify({ token: settings.sync.token, ...body }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'ซิงก์ไม่สำเร็จ');
  return j;
}

let flushing = false;
async function flush() {
  if (flushing || !syncOn() || !navigator.onLine) return;
  flushing = true;
  try {
    for (;;) {
      const batch = getOutbox().slice(0, 40);
      if (!batch.length) break;
      await callSheet({ action: 'batch', ops: batch.map((b) => (b.op === 'upsert' ? { ...b, tx: toRow(b.tx) } : b)) });
      const sent = new Set(batch.map((b) => b.k));
      setOutbox(getOutbox().filter((x) => !sent.has(x.k)));
    }
    settings.sync.lastOk = Date.now(); saveSettings();
    settings.sync.error = '';
  } catch (err) {
    settings.sync.error = err.message || String(err);
  } finally { flushing = false; saveSettings(); updateSyncStatus(); }
}
window.addEventListener('online', flush);

function updateSyncStatus() {
  const el = $('#syncStatus'); if (!el) return;
  if (!syncOn()) { el.textContent = 'ยังไม่ได้เชื่อมต่อ Google Sheet'; return; }
  const n = getOutbox().length;
  el.textContent = (settings.sync.error ? `⚠️ ${settings.sync.error}\n` : '') +
    (n ? `รอส่ง ${n} รายการ` : '✅ ส่งขึ้นชีตครบแล้ว') +
    (settings.sync.lastOk ? ` · ล่าสุด ${new Date(settings.sync.lastOk).toLocaleString('th-TH')}` : '');
}

const toRow = (t) => ({
  id: t.id, date: t.date, time: t.time || '', type: t.type === 'income' ? 'รายรับ' : 'รายจ่าย',
  method: t.method === 'slip' ? 'สลิป' : 'เงินสด', category: t.category, amount: t.amount,
  note: t.note || '', updatedAt: t.updatedAt || Date.now(),
  account: settings.accounts.find((a) => a.id === t.accountId)?.name || '',
});
const fromRow = (r) => ({
  accountId: settings.accounts.find((a) => a.name === String(r.account || ''))?.id || null,
  id: String(r.id), date: String(r.date), time: String(r.time || ''), type: r.type === 'รายรับ' || r.type === 'income' ? 'income' : 'expense',
  method: r.method === 'สลิป' || r.method === 'slip' ? 'slip' : 'cash', category: String(r.category), amount: Number(r.amount),
  note: String(r.note || ''), slipRef: null, createdAt: Number(r.updatedAt) || Date.now(), updatedAt: Number(r.updatedAt) || Date.now(),
});

$('#syncSave').addEventListener('click', async () => {
  const url = $('#syncUrl').value.trim(), token = $('#syncToken').value.trim();
  if (!url && !token) { delete settings.sync; saveSettings(); updateSyncStatus(); toast('ยกเลิกการเชื่อมต่อแล้ว'); return; }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(url)) { toast('ลิงก์ต้องขึ้นต้น https://script.google.com/macros/s/… และลงท้าย /exec'); return; }
  if (!token) { toast('กรุณาใส่รหัสลับ'); return; }
  settings.sync = { url, token };
  try {
    await callSheet({ action: 'ping' });
    saveSettings(); toast('เชื่อมต่อสำเร็จ ✅'); flush();
  } catch (err) {
    delete settings.sync; saveSettings();
    toast('เชื่อมต่อไม่สำเร็จ: ' + (err.message || 'ตรวจลิงก์/รหัส และตั้ง "ทุกคน" ตอน Deploy'), 5000);
  }
  updateSyncStatus();
});

$('#syncPushAll').addEventListener('click', async () => {
  if (!syncOn()) { toast('ยังไม่ได้เชื่อมต่อ'); return; }
  const ob = getOutbox(); const have = new Set(ob.map((x) => x.tx?.id || x.id));
  for (const t of await dbAll('tx')) if (!have.has(t.id)) ob.push({ op: 'upsert', tx: t, k: uid() });
  if (settings.accounts.length && !have.has('__accounts__')) ob.push({ op: 'accounts', id: '__accounts__', accounts: settings.accounts, k: uid() });
  setOutbox(ob); toast('กำลังส่ง…'); await flush();
  toast(getOutbox().length ? 'ส่งไม่ครบ ลองใหม่ภายหลัง' : 'ส่งครบแล้ว');
});

$('#syncPull').addEventListener('click', async () => {
  if (!syncOn()) { toast('ยังไม่ได้เชื่อมต่อ'); return; }
  try {
    await flush();
    const { rows, accounts } = await callSheet({ action: 'list' });
    let n = 0;
    for (const a of accounts || []) {
      if (a.id && a.name && !settings.accounts.some((x) => x.id === a.id || x.name === a.name)) {
        settings.accounts.push({ id: String(a.id), name: String(a.name), opening: Number(a.opening) || 0, since: String(a.since) });
      }
    }
    saveSettings();
    for (const r of rows) {
      const t = fromRow(r);
      if (!t.id || !(t.amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) continue;
      const cur = await dbGet('tx', t.id);
      if (!cur || (cur.updatedAt || 0) < t.updatedAt) { if (cur?.slipRef) t.slipRef = cur.slipRef; await dbPut('tx', t); n++; }
    }
    await reload(); toast(`ดึงจากชีตแล้ว ${n} รายการ`);
  } catch (err) { toast('ดึงไม่สำเร็จ: ' + (err.message || err), 5000); }
});

/* ---------------- รหัสผ่านเปิดแอพ (ล็อกหน้าจอ) ---------------- */
const PIN_KEY = 'money-book-pin';
const LOCK_AFTER_MS = 60 * 1000; // ออกจากแอพเกิน 1 นาที ให้ล็อกใหม่
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const getPin = () => { try { return JSON.parse(localStorage.getItem(PIN_KEY) || 'null'); } catch { return null; } };

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, key, 256));
}
async function makePin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: b64(salt), hash: await hashPin(pin, salt), len: pin.length, fails: 0, until: 0 };
}
async function checkPin(pin) {
  const p = getPin();
  return !!p && (await hashPin(pin, unb64(p.salt))) === p.hash;
}

function lockNow() {
  if (!getPin()) return;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  document.documentElement.classList.add('locked');
  $('#lockInput').value = ''; $('#lockMsg').textContent = '';
  setTimeout(() => $('#lockInput').focus(), 50);
}
async function tryUnlock() {
  const p = getPin(); if (!p) return unlock();
  const wait = p.until - Date.now();
  if (wait > 0) { $('#lockMsg').textContent = `ลองผิดหลายครั้ง รออีก ${Math.ceil(wait / 1000)} วินาที`; return; }
  const pin = $('#lockInput').value;
  if (!pin) return;
  if (await checkPin(pin)) {
    p.fails = 0; p.until = 0; localStorage.setItem(PIN_KEY, JSON.stringify(p));
    unlock();
  } else {
    p.fails = (p.fails || 0) + 1;
    if (p.fails >= 5) { p.until = Date.now() + Math.min(30000 * 2 ** (p.fails - 5), 15 * 60000); }
    localStorage.setItem(PIN_KEY, JSON.stringify(p));
    $('#lockInput').value = '';
    $('#lockMsg').textContent = p.until > Date.now() ? 'ลองผิดเกิน 5 ครั้ง กรุณารอสักครู่' : 'รหัสไม่ถูกต้อง';
  }
}
function unlock() {
  document.documentElement.classList.remove('locked');
  $('#lockInput').value = ''; $('#lockMsg').textContent = '';
}
$('#lockBtn').addEventListener('click', tryUnlock);
$('#lockInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') tryUnlock(); });
$('#lockInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '');
  const p = getPin(); if (p && e.target.value.length === p.len) tryUnlock();
});

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > LOCK_AFTER_MS) lockNow();
});

function updatePinUI() {
  const has = !!getPin();
  $('#pinState').textContent = has ? '🔒 เปิดใช้รหัสผ่านอยู่ (ล็อกเองเมื่อออกจากแอพเกิน 1 นาที)' : 'ยังไม่ได้ตั้งรหัสผ่าน ใครหยิบมือถือไปเปิดแอพก็เห็นรายการได้';
  $('#pinOldWrap').hidden = !has;
  $('#pinRemove').hidden = !has;
  $('#pinSave').textContent = has ? 'เปลี่ยนรหัส' : 'ตั้งรหัส';
}
$('#pinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const has = !!getPin();
  const n1 = $('#pinNew').value, n2 = $('#pinNew2').value;
  if (has && !(await checkPin($('#pinOld').value))) { toast('รหัสปัจจุบันไม่ถูกต้อง'); return; }
  if (!/^\d{4,6}$/.test(n1)) { toast('รหัสต้องเป็นตัวเลข 4–6 หลัก'); return; }
  if (n1 !== n2) { toast('รหัสใหม่สองช่องไม่ตรงกัน'); return; }
  localStorage.setItem(PIN_KEY, JSON.stringify(await makePin(n1)));
  e.target.reset(); updatePinUI(); toast('ตั้งรหัสผ่านแล้ว');
});
$('#pinRemove').addEventListener('click', async () => {
  if (!(await checkPin($('#pinOld').value))) { toast('ใส่รหัสปัจจุบันในช่องแรกก่อน'); return; }
  if (!confirm('ปิดการใช้รหัสผ่าน?')) return;
  localStorage.removeItem(PIN_KEY);
  $('#pinForm').reset(); updatePinUI(); toast('ปิดรหัสผ่านแล้ว');
});
if (getPin()) setTimeout(() => $('#lockInput').focus(), 100);

/* ---------------- เครื่องคิดเลข ---------------- */
const CALC_OPS = '+−×÷';
const calc = { expr: '', justEq: false };

function calcEval(s) {
  const t = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      let n = Number(s.slice(i, j));
      if (!Number.isFinite(n)) return NaN;
      i = j;
      while (s[i] === '%') { n /= 100; i++; }
      t.push(n);
    } else if (CALC_OPS.includes(c)) { t.push(c); i++; } else return NaN;
  }
  const a = [];
  for (let k = 0; k < t.length; k++) {
    if (t[k] === '−' && (k === 0 || typeof t[k - 1] === 'string') && typeof t[k + 1] === 'number') { a.push(-t[k + 1]); k++; }
    else a.push(t[k]);
  }
  while (a.length && typeof a[a.length - 1] === 'string') a.pop(); // ตัดเครื่องหมายที่ค้างท้ายสุด
  if (!a.length) return 0;
  if (typeof a[0] !== 'number') return NaN;
  const b = [a[0]];
  for (let k = 1; k < a.length; k += 2) {
    const op = a[k], v = a[k + 1];
    if (typeof v !== 'number') return NaN;
    if (op === '×') b[b.length - 1] *= v;
    else if (op === '÷') { if (v === 0) return NaN; b[b.length - 1] /= v; }
    else b.push(op, v);
  }
  let r = b[0];
  for (let k = 1; k < b.length; k += 2) r += b[k] === '+' ? b[k + 1] : -b[k + 1];
  return Math.round(r * 1e8) / 1e8;
}

const fmtCalc = (n) => n.toLocaleString('th-TH', { maximumFractionDigits: 8 });

function calcRender() {
  $('#calcExpr').textContent = calc.expr || ' ';
  const r = calcEval(calc.expr);
  const hasOp = /[+×÷%]/.test(calc.expr) || /.−/.test(calc.expr);
  let txt;
  if (!calc.expr) txt = '0';
  else if (!Number.isFinite(r)) txt = calc.expr.includes('÷') ? 'หารด้วยศูนย์ไม่ได้' : '—';
  else txt = hasOp ? fmtCalc(r) : (calc.expr.endsWith('.') ? calc.expr : fmtCalc(r));
  $('#calcRes').textContent = txt;
}

function calcPress(k) {
  const last = calc.expr.slice(-1);
  if (k === 'C') { calc.expr = ''; calc.justEq = false; }
  else if (k === '⌫') { calc.expr = calc.justEq ? '' : calc.expr.slice(0, -1); calc.justEq = false; }
  else if (k === '=') {
    const r = calcEval(calc.expr);
    if (Number.isFinite(r) && calc.expr) { calc.expr = String(Number(r.toFixed(8))).includes('e') ? r.toFixed(8) : String(Number(r.toFixed(8))); calc.justEq = true; }
  } else if (CALC_OPS.includes(k)) {
    if (!calc.expr) { if (k === '−') calc.expr = '−'; }
    else if (CALC_OPS.includes(last)) { if (calc.expr.length > 1) calc.expr = calc.expr.slice(0, -1) + k; }
    else calc.expr += k;
    calc.justEq = false;
  } else if (k === '%') {
    if (/[0-9%]$/.test(calc.expr)) calc.expr += '%';
  } else { // เลข . 00
    if (calc.justEq) { calc.expr = ''; calc.justEq = false; }
    if (k === '.') {
      const seg = calc.expr.split(/[+−×÷]/).pop();
      if (seg.includes('.') || seg.endsWith('%')) return;
      if (!seg) calc.expr += '0';
    } else if (calc.expr.endsWith('%')) return;
    if (k === '00' && !/[0-9.]$/.test(calc.expr)) k = '0';
    if (calc.expr.length < 40) calc.expr += k;
  }
  calcRender();
}

$('#calcKeys').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) calcPress(b.dataset.k); });
$('#calcUse').addEventListener('click', async () => {
  const r = calcEval(calc.expr);
  if (!Number.isFinite(r) || r <= 0) { toast('ผลลัพธ์ต้องมากกว่า 0 จึงจะใช้เป็นจำนวนเงินได้'); return; }
  await openForm(null);
  $('#amount').value = r.toFixed(2);
});
document.addEventListener('keydown', (e) => {
  if (state.view !== 'calc' || document.documentElement.classList.contains('locked')) return;
  if ($('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  const map = { '*': '×', x: '×', '/': '÷', '-': '−', Enter: '=', '=': '=', Backspace: '⌫', Escape: 'C', c: 'C', C: 'C' };
  const k = map[e.key] || (/^[0-9.%+]$/.test(e.key) ? e.key : null);
  if (!k) return;
  e.preventDefault();
  calcPress(k);
});
calcRender();

/* ---------------- อื่นๆ ---------------- */
async function requestPersist() {
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch {}
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// เปิดจากเมนูลัด "เพิ่มรายการ" บนไอคอน
if (new URLSearchParams(location.search).get('add') === '1') setTimeout(() => openForm(null), 300);

reload().then(flush);
