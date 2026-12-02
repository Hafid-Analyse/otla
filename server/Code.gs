/* =========================================================
   Code.gs — خادم تطبيق متابعة العطل (ايقونة)
   يعمل كواجهة API فقط، والواجهة على GitHub Pages
   يحتاج ملف Core.gs (نفس محتوى core.js في المستودع)
   السرعة: كل بيانات الشيت في الكاش، تُمسح تلقائياً عند أي تعديل يدوي
   ========================================================= */

const SHEET_ID = '1x9YMcPdBPgEENW3sqMnp8nOythhrd-hVREQRJwGDylU';
const TOKEN_DAYS = 120;
const CACHE_KEY = 'leave_all_v2';
const CACHE_TTL = 21600; // 6 ساعات (يُمسح عند أي تعديل يدوي في الشيت)

const SH = {
  settings: 'الإعدادات',
  workers: 'العمال',
  managers: 'المسؤولون',
  types: 'أنواع العطل',
  calendar: 'الرزنامة',
  requests: 'الطلبات',
  settle: 'التسويات السنوية'
};

const ST = { PENDING: 'قيد الانتظار', OK: 'مقبول', NO: 'مرفوض', TALK: 'نقاش شفوي', CANCEL: 'ملغى' };

/* ---------------- نقطة الدخول ---------------- */
function doGet() {
  return json_({ ok: true, data: 'leave-api' });
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = body.fn, args = body.args || [];
    if (fn === 'login') return json_({ ok: true, data: login_(args[0]) });
    const user = auth_(body.token);
    if (!user) return json_({ ok: false, error: 'auth' });
    const api = {
      bootstrap: bootstrap_,
      submitRequest: submitRequest_,
      cancelRequest: cancelRequest_,
      markRepliesSeen: markRepliesSeen_,
      respondRequest: respondRequest_,
      markRequestsRead: markRequestsRead_,
      settleDone: settleDone_
    };
    if (!api[fn]) return json_({ ok: false, error: 'unknown_fn' });
    return json_({ ok: true, data: api[fn](user, ...args) });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- تعديل يدوي في الشيت ← مسح الكاش ---------------- */
function onEdit() { clearCache_(); }
function onChange() { clearCache_(); }

function clearCache_() {
  const c = CacheService.getScriptCache();
  const n = Number(c.get(CACHE_KEY + '_n') || 0);
  const keys = [CACHE_KEY + '_n'];
  for (let i = 0; i < n; i++) keys.push(CACHE_KEY + '_' + i);
  c.removeAll(keys);
  MEM_ = null;
}

/* ---------------- أدوات ---------------- */
let SS_ = null, MEM_ = null;
function ss_() { return SS_ || (SS_ = SpreadsheetApp.openById(SHEET_ID)); }
function tz_() { return 'Africa/Algiers'; }
function today_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }

function d_(v) {
  if (!v) return '';
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
}
function s_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function n_(v) { const x = Number(v); return isNaN(x) ? 0 : x; }
function yes_(v) { return s_(v) === 'نعم'; }

// قراءة ورقة كاملة دفعة واحدة كقائمة كائنات حسب عناوين الأعمدة
function readTable_(sheets, name) {
  const sh = sheets[name];
  if (!sh) throw new Error('الورقة غير موجودة: ' + name);
  const vals = sh.getDataRange().getValues();
  const head = vals.shift().map(s_);
  const rows = [];
  vals.forEach((r, i) => {
    if (r.every(c => c === '' || c === null)) return;
    const o = { _row: i + 2 };
    head.forEach((h, j) => { if (h) o[h] = r[j]; });
    rows.push(o);
  });
  return { head: head, rows: rows };
}

// كتابة سطر واحد بعملية واحدة (بدل خلية بخلية)
function writeRow_(name, head, row, obj) {
  const rg = ss_().getSheetByName(name).getRange(row, 1, 1, head.length);
  const line = rg.getValues()[0];
  Object.keys(obj).forEach(h => {
    const i = head.indexOf(h);
    if (i < 0) throw new Error('العمود غير موجود: ' + h);
    line[i] = obj[h];
  });
  rg.setValues([line]);
}
function appendObj_(name, head, obj) {
  ss_().getSheetByName(name).appendRow(head.map(h => (h in obj ? obj[h] : '')));
}
// كتابة عمود كامل بعملية واحدة
function writeColumn_(name, head, header, rowsMap) {
  const c = head.indexOf(header);
  if (c < 0) throw new Error('العمود غير موجود: ' + header);
  const sh = ss_().getSheetByName(name);
  const last = sh.getLastRow();
  if (last < 2) return;
  const rg = sh.getRange(2, c + 1, last - 1, 1);
  const vals = rg.getValues();
  Object.keys(rowsMap).forEach(r => { vals[Number(r) - 2][0] = rowsMap[r]; });
  rg.setValues(vals);
}

/* ---------------- تحميل البيانات (من الكاش أولاً) ---------------- */
function loadAll_() {
  if (MEM_) return MEM_;
  const c = CacheService.getScriptCache();
  const n = Number(c.get(CACHE_KEY + '_n') || 0);
  if (n) {
    const keys = [];
    for (let i = 0; i < n; i++) keys.push(CACHE_KEY + '_' + i);
    const got = c.getAll(keys);
    if (keys.every(k => got[k] != null)) {
      try { MEM_ = JSON.parse(keys.map(k => got[k]).join('')); return MEM_; } catch (e) {}
    }
  }
  MEM_ = readAll_();
  MEM_.ver = String(Date.now());
  saveCache_();
  return MEM_;
}

function saveCache_(bump) {
  if (bump) MEM_.ver = String(Date.now());
  const txt = JSON.stringify(MEM_), size = 90000, parts = {};
  let n = 0;
  for (let i = 0; i < txt.length; i += size) parts[CACHE_KEY + '_' + (n++)] = txt.slice(i, i + size);
  parts[CACHE_KEY + '_n'] = String(n);
  try { CacheService.getScriptCache().putAll(parts, CACHE_TTL); } catch (e) {}
}

function readAll_() {
  const sheets = {};
  ss_().getSheets().forEach(sh => { sheets[sh.getName()] = sh; });

  const set = {};
  readTable_(sheets, SH.settings).rows.forEach(r => { set[s_(r['الإعداد'])] = r['القيمة']; });
  const cfg = {
    company: s_(set['اسم الشركة']) || 'ايقونة',
    workMode: s_(set['طريقة عدّ الأيام']) === 'أيام عمل',
    weekend: LeaveCore.parseWeekend(set['أيام الراحة الأسبوعية']),
    monthly: yes_(set['الرصيد يتراكم شهرياً']),
    notice: n_(set['المهلة المسبقة للطلب (أيام)']),
    maxAbsent: n_(set['الحد الأقصى للغائبين في نفس اليوم (للشركة كلها)']),
    halfDay: yes_(set['السماح بنصف يوم']),
    mandatoryDeduct: yes_(set['خصم الأيام الإجبارية تلقائياً']),
    holidaysDeducted: yes_(set['العطلة الرسمية داخل العطلة تُخصم']),
    notify: s_(set['طريقة الإشعار']),
    telegramToken: s_(set['رمز بوت تيليغرام']),
    appStart: d_(set['تاريخ بدء العمل بالتطبيق'])
  };

  const workers = readTable_(sheets, SH.workers).rows.map(r => ({
    id: s_(r['رقم العامل']),
    name: s_(r['الاسم الكامل']),
    hire: d_(r['تاريخ الدخول']),
    annual: n_(r['الرصيد السنوي (يوم)']),
    opening: n_(r['أيام مأخوذة قبل التطبيق']),
    code: s_(r['رمز الدخول']),
    phone: s_(r['الهاتف']),
    status: s_(r['الحالة']) || 'نشط',
    left: d_(r['تاريخ مغادرة الشركة'])
  })).filter(w => w.id && w.hire);

  const managers = readTable_(sheets, SH.managers).rows.map(r => ({
    id: s_(r['رقم المسؤول']),
    name: s_(r['الاسم']),
    title: s_(r['الصفة']),
    code: s_(r['رمز الدخول']),
    email: s_(r['البريد الإلكتروني']),
    telegram: s_(r['معرّف تيليغرام']),
    canEdit: s_(r['الصلاحية']) !== 'قراءة فقط'
  })).filter(m => m.id);

  const types = readTable_(sheets, SH.types).rows.map(r => ({
    code: s_(r['الرمز']),
    name: s_(r['نوع العطلة']),
    deduct: yes_(r['يُخصم من الرصيد السنوي']),
    paid: yes_(r['مدفوعة الأجر']),
    max: n_(r['الحد الأقصى للطلب الواحد (يوم)']),
    doc: yes_(r['يحتاج وثيقة']),
    active: s_(r['نشط']) !== 'لا',
    emergency: yes_(r['طارئة (معفاة من المهلة والمنع)'])
  })).filter(t => t.code && t.name);

  const kindOf = { 'عطلة رسمية': 'holiday', 'ممنوع': 'forbidden', 'إجباري': 'mandatory' };
  const cal = readTable_(sheets, SH.calendar).rows.map(r => ({
    from: d_(r['من تاريخ']),
    to: d_(r['إلى تاريخ']) || d_(r['من تاريخ']),
    kind: kindOf[s_(r['النوع'])] || '',
    label: s_(r['الوصف']),
    note: s_(r['ملاحظة'])
  })).filter(c => c.from && c.kind && c.to >= c.from);

  const D = { cfg, workers, managers, types, cal };

  const reqT = readTable_(sheets, SH.requests);
  D.reqHead = reqT.head;
  D.requests = reqT.rows.map(r => parseReq_(D, {
    _row: r._row,
    id: s_(r['رقم الطلب']),
    created: d_(r['تاريخ الطلب']),
    worker: s_(r['رقم العامل']),
    workerName: s_(r['اسم العامل']),
    type: s_(r['نوع العطلة']),
    reason: s_(r['السبب']),
    start: d_(r['يوم الخروج']),
    count: n_(r['عدد الأيام']),
    ret: d_(r['يوم العودة']),
    status: s_(r['الحالة']) || ST.PENDING,
    reply: s_(r['رد المسؤول']),
    replyDate: d_(r['تاريخ الرد']),
    manager: s_(r['المسؤول']),
    readByManager: yes_(r['قرأه المسؤول']),
    readByWorker: s_(r['قرأه العامل']) !== 'لا'
  })).filter(q => q.id);

  const stT = readTable_(sheets, SH.settle);
  D.settleHead = stT.head;
  D.settle = stT.rows.map(r => ({
    _row: r._row,
    id: s_(r['رقم التسوية']),
    worker: s_(r['رقم العامل']),
    workerName: s_(r['اسم العامل']),
    kind: s_(r['نوع التسوية']),
    from: d_(r['بداية السنة']),
    date: d_(r['تاريخ التسوية']),
    accrued: n_(r['الأيام المستحقة']),
    taken: n_(r['الأيام المأخوذة']),
    balance: n_(r['الرصيد (يوم)']),
    status: s_(r['حالة التسوية']),
    doneDate: d_(r['تاريخ المعالجة']),
    manager: s_(r['المسيّر']),
    note: s_(r['ملاحظة'])
  })).filter(s => s.id);
  return D;
}

// يحسب أيام الطلب ويضيف خاصية الخصم حسب نوعه
function parseReq_(D, q) {
  const tp = D.types.find(t => t.name === q.type) || { deduct: true };
  const calc = q.start && q.count ? LeaveCore.leaveDays(q.start, q.count, D.cfg, D.cal) : { days: [] };
  q.deduct = !!tp.deduct;
  q.days = calc.days;
  q.end = calc.end || q.start;
  return q;
}

/* ---------------- الدخول والجلسة ---------------- */
function secret_() {
  const p = PropertiesService.getScriptProperties();
  let k = p.getProperty('TOKEN_SECRET');
  if (!k) { k = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('TOKEN_SECRET', k); }
  return k;
}
function sign_(txt) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(txt, secret_())).replace(/=+$/, '');
}
function codeHash_(code) { return sign_('code:' + code).slice(0, 10); }

function login_(code) {
  code = s_(code);
  if (!code) return { success: false, message: 'أدخل رمز الدخول' };
  const D = loadAll_();
  const m = D.managers.find(x => x.code === code);
  const w = D.workers.find(x => x.code === code);
  let role, id;
  if (m) { role = 'M'; id = m.id; }
  else if (w) {
    if (w.status !== 'نشط') return { success: false, message: 'الحساب غير نشط' };
    role = 'W'; id = w.id;
  } else return { success: false, message: 'الرمز غير صحيح' };
  const payload = [role, id, Date.now(), codeHash_(code)].join('|');
  const token = Utilities.base64EncodeWebSafe(payload) + '.' + sign_(payload);
  const u = auth_(token);
  return { success: true, token: token, data: bootstrap_(u) };
}

function auth_(token) {
  if (!token || token.indexOf('.') < 0) return null;
  const parts = token.split('.');
  let payload;
  try { payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString(); }
  catch (e) { return null; }
  if (sign_(payload) !== parts[1]) return null;
  const p = payload.split('|');
  if (Date.now() - Number(p[2]) > TOKEN_DAYS * 86400000) return null;
  const D = loadAll_();
  if (p[0] === 'M') {
    const m = D.managers.find(x => x.id === p[1]);
    if (!m || codeHash_(m.code) !== p[3]) return null;
    return { role: 'manager', id: m.id };
  }
  const w = D.workers.find(x => x.id === p[1]);
  if (!w || w.status !== 'نشط' || codeHash_(w.code) !== p[3]) return null;
  return { role: 'worker', id: w.id };
}

function meOf_(u) {
  const D = loadAll_();
  return u.role === 'manager' ? D.managers.find(x => x.id === u.id) : D.workers.find(x => x.id === u.id);
}

/* ---------------- البيانات الأولية ---------------- */
// ver: نسخة البيانات عند الواجهة؛ إن لم يتغير شيء يُرد بـ same فقط (رد خفيف جداً)
function bootstrap_(u, ver) {
  const D = loadAll_(), today = today_(), me = meOf_(u);
  if (u.role === 'manager') checkSettlementsDaily_();
  const stamp = D.ver + '|' + today;
  if (ver && ver === stamp) return { same: true };

  const base = {
    ver: stamp,
    role: u.role,
    today: today,
    company: D.cfg.company,
    cfg: publicCfg_(D.cfg),
    types: D.types.filter(t => t.active),
    calendar: D.cal
  };
  if (u.role === 'worker') {
    const mine = D.requests.filter(q => q.worker === me.id);
    return Object.assign(base, {
      me: { id: me.id, name: me.name, hire: me.hire, annual: me.annual, opening: me.opening, left: me.left },
      balance: LeaveCore.balance(me, mine, D.cal, D.cfg, today),
      requests: mine.map(pubReq_).reverse(),
      settlements: D.settle.filter(s => s.worker === me.id).slice().reverse(),
      unseen: mine.filter(q => !q.readByWorker).length
    });
  }
  const byWorker = {};
  D.requests.forEach(q => { (byWorker[q.worker] = byWorker[q.worker] || []).push(q); });
  const workers = D.workers.map(w => ({
    id: w.id, name: w.name, hire: w.hire, annual: w.annual, status: w.status, left: w.left, phone: w.phone,
    balance: LeaveCore.balance(w, byWorker[w.id] || [], D.cal, D.cfg, today)
  }));
  const reqs = D.requests.map(q => {
    const o = pubReq_(q);
    o.readByManager = q.readByManager;
    if (q.status === ST.PENDING || q.status === ST.TALK) {
      const w = D.workers.find(x => x.id === q.worker);
      if (w && q.deduct && q.start) o.available = LeaveCore.availableFor(w, byWorker[q.worker] || [], D.cal, D.cfg, q.start, q.id).available;
      o.conflicts = conflicts_(D, q);
    }
    return o;
  }).reverse();
  return Object.assign(base, {
    me: { id: me.id, name: me.name, title: me.title, canEdit: me.canEdit },
    workers: workers,
    requests: reqs,
    settlements: D.settle.slice().reverse(),
    unread: D.requests.filter(q => !q.readByManager).length
  });
}

function publicCfg_(c) {
  return {
    workMode: c.workMode, weekend: c.weekend, monthly: c.monthly, notice: c.notice,
    maxAbsent: c.maxAbsent, halfDay: c.halfDay, mandatoryDeduct: c.mandatoryDeduct,
    holidaysDeducted: c.holidaysDeducted, appStart: c.appStart
  };
}

function pubReq_(q) {
  return {
    id: q.id, created: q.created, worker: q.worker, workerName: q.workerName, type: q.type,
    reason: q.reason, start: q.start, count: q.count, ret: q.ret, end: q.end, status: q.status,
    reply: q.reply, replyDate: q.replyDate, manager: q.manager, deduct: q.deduct,
    days: q.days, readByWorker: q.readByWorker
  };
}

// العمال الغائبون في نفس أيام الطلب
function conflicts_(D, q) {
  const set = {};
  q.days.forEach(d => { set[d.date] = 1; });
  const out = {};
  D.requests.forEach(x => {
    if (x.id === q.id || x.worker === q.worker || x.status !== ST.OK) return;
    x.days.forEach(d => {
      if (set[d.date]) { (out[d.date] = out[d.date] || []).push(x.workerName); }
    });
  });
  let maxN = 0;
  Object.keys(out).forEach(k => { if (out[k].length > maxN) maxN = out[k].length; });
  const names = {};
  Object.keys(out).forEach(k => out[k].forEach(n => { names[n] = 1; }));
  return { names: Object.keys(names), maxCount: maxN, over: D.cfg.maxAbsent > 0 && maxN + 1 > D.cfg.maxAbsent };
}

/* ---------------- العامل ---------------- */
function submitRequest_(u, f) {
  if (u.role !== 'worker') throw new Error('غير مسموح');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const D = loadAll_(), w = meOf_(u), today = today_();
    const type = D.types.find(t => t.code === s_(f.type) && t.active);
    const mine = D.requests.filter(q => q.worker === w.id);
    const v = LeaveCore.validate({
      cfg: D.cfg, cal: D.cal, type: type, start: d_(f.start), days: n_(f.days),
      today: today, worker: w, reqs: mine
    });
    if (v.errors.length) return { success: false, errors: v.errors };
    if (!s_(f.reason)) return { success: false, errors: ['اكتب سبب العطلة'] };

    const last = D.requests.reduce((m, q) => Math.max(m, n_(q.id.replace(/\D/g, ''))), 0);
    const id = 'R' + ('000' + (last + 1)).slice(-4);
    const rowObj = {
      'رقم الطلب': id, 'تاريخ الطلب': today, 'رقم العامل': w.id, 'اسم العامل': w.name,
      'نوع العطلة': type.name, 'السبب': s_(f.reason), 'يوم الخروج': d_(f.start), 'عدد الأيام': n_(f.days),
      'يوم العودة': v.calc.ret, 'الحالة': ST.PENDING, 'قرأه المسؤول': 'لا', 'قرأه العامل': 'نعم'
    };
    appendObj_(SH.requests, D.reqHead, rowObj);
    const lastRow = D.requests.reduce((m, q) => Math.max(m, q._row), 1) + 1;
    D.requests.push(parseReq_(D, {
      _row: lastRow, id: id, created: today, worker: w.id, workerName: w.name, type: type.name,
      reason: s_(f.reason), start: d_(f.start), count: n_(f.days), ret: v.calc.ret, status: ST.PENDING,
      reply: '', replyDate: '', manager: '', readByManager: false, readByWorker: true
    }));
    saveCache_(true);
    try { notifyManagers_(D, w, type, f, v.calc, id); } catch (e) {}
    return { success: true, id: id, warnings: v.warnings, data: bootstrap_(u) };
  } finally {
    lock.releaseLock();
  }
}

function cancelRequest_(u, id) {
  if (u.role !== 'worker') throw new Error('غير مسموح');
  const D = loadAll_(), q = D.requests.find(x => x.id === id && x.worker === u.id);
  if (!q) throw new Error('الطلب غير موجود');
  if (q.status !== ST.PENDING) return { success: false, message: 'لا يمكن إلغاء طلب تمت معالجته' };
  writeRow_(SH.requests, D.reqHead, q._row, { 'الحالة': ST.CANCEL, 'قرأه المسؤول': 'نعم' });
  q.status = ST.CANCEL; q.readByManager = true;
  saveCache_(true);
  return { success: true, data: bootstrap_(u) };
}

function markRepliesSeen_(u) {
  if (u.role !== 'worker') return { success: true };
  const D = loadAll_(), map = {};
  D.requests.filter(q => q.worker === u.id && !q.readByWorker).forEach(q => { map[q._row] = 'نعم'; q.readByWorker = true; });
  if (Object.keys(map).length) { writeColumn_(SH.requests, D.reqHead, 'قرأه العامل', map); saveCache_(true); }
  return { success: true };
}

/* ---------------- المسؤول ---------------- */
function respondRequest_(u, id, status, note) {
  const me = meOf_(u);
  if (u.role !== 'manager' || !me.canEdit) throw new Error('صلاحية القراءة فقط');
  if ([ST.OK, ST.NO, ST.TALK].indexOf(status) < 0) throw new Error('حالة غير صحيحة');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const D = loadAll_(), q = D.requests.find(x => x.id === id);
    if (!q) throw new Error('الطلب غير موجود');
    if (q.status !== ST.PENDING && q.status !== ST.TALK) {
      return { success: false, message: 'تمت معالجة هذا الطلب من قبل (' + q.status + ' — ' + q.manager + ')', data: bootstrap_(u) };
    }
    const today = today_();
    writeRow_(SH.requests, D.reqHead, q._row, {
      'الحالة': status, 'رد المسؤول': s_(note), 'تاريخ الرد': today, 'المسؤول': me.name,
      'قرأه المسؤول': 'نعم', 'قرأه العامل': 'لا'
    });
    Object.assign(q, { status: status, reply: s_(note), replyDate: today, manager: me.name, readByManager: true, readByWorker: false });
    saveCache_(true);
    return { success: true, data: bootstrap_(u) };
  } finally {
    lock.releaseLock();
  }
}

function markRequestsRead_(u) {
  if (u.role !== 'manager') return { success: true };
  const D = loadAll_(), map = {};
  D.requests.filter(q => !q.readByManager).forEach(q => { map[q._row] = 'نعم'; q.readByManager = true; });
  if (Object.keys(map).length) { writeColumn_(SH.requests, D.reqHead, 'قرأه المسؤول', map); saveCache_(true); }
  return { success: true };
}

/* ---------------- التسويات ---------------- */
// مرة واحدة في اليوم فقط (وليس مع كل فتح للتطبيق)
function checkSettlementsDaily_() {
  const c = CacheService.getScriptCache(), key = 'settle_checked_' + today_();
  if (c.get(key)) return;
  checkSettlements_();
  c.put(key, '1', 21600);
}

function checkSettlements_() {
  const D = loadAll_(), today = today_();
  const existing = {};
  D.settle.forEach(s => { existing[s.worker + '|' + s.kind + '|' + s.from] = 1; });
  let last = D.settle.reduce((m, s) => Math.max(m, n_(s.id.replace(/\D/g, ''))), 0);
  let lastRow = D.settle.reduce((m, s) => Math.max(m, s._row), 1);
  const startFrom = D.cfg.appStart || today;
  const add = [];

  D.workers.forEach(w => {
    const mine = D.requests.filter(q => q.worker === w.id);
    const stopAt = w.left && w.left < today ? w.left : today;
    let cy = LeaveCore.cycleFor(w.hire, startFrom), guard = 0;
    while (cy.end <= stopAt && guard < 50) {
      const key = w.id + '|ذكرى الدخول|' + cy.start;
      if (!existing[key]) {
        const s = LeaveCore.cycleStats(w, mine, D.cal, D.cfg, cy, cy.last);
        add.push(settleObj_(++last, w, 'ذكرى الدخول', cy.start, cy.end, w.annual, s.used, w.annual - s.used));
        existing[key] = 1;
      }
      cy = LeaveCore.cycleFor(w.hire, cy.end);
      guard++;
    }
    if (w.status === 'غادر الشركة' && w.left && w.left <= today) {
      const lc = LeaveCore.cycleFor(w.hire, w.left);
      const key = w.id + '|مغادرة الشركة|' + lc.start;
      if (!existing[key]) {
        const s = LeaveCore.cycleStats(w, mine, D.cal, D.cfg, lc, w.left);
        add.push(settleObj_(++last, w, 'مغادرة الشركة', lc.start, w.left, s.accrued, s.used, s.remaining));
        existing[key] = 1;
      }
    }
  });

  if (!add.length) return 0;
  const sh = ss_().getSheetByName(SH.settle);
  const rows = add.map(o => D.settleHead.map(h => (h in o.row ? o.row[h] : '')));
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, D.settleHead.length).setValues(rows);
  add.forEach(o => { o.obj._row = ++lastRow; D.settle.push(o.obj); });
  saveCache_(true);
  return add.length;
}

function settleObj_(n, w, kind, from, date, accrued, used, bal) {
  const r2 = x => Math.round(x * 100) / 100;
  const id = 'S' + ('000' + n).slice(-4);
  return {
    row: {
      'رقم التسوية': id, 'رقم العامل': w.id, 'اسم العامل': w.name, 'نوع التسوية': kind,
      'بداية السنة': from, 'تاريخ التسوية': date, 'الأيام المستحقة': r2(accrued),
      'الأيام المأخوذة': r2(used), 'الرصيد (يوم)': r2(bal), 'حالة التسوية': 'في الانتظار'
    },
    obj: {
      id: id, worker: w.id, workerName: w.name, kind: kind, from: from, date: date,
      accrued: r2(accrued), taken: r2(used), balance: r2(bal), status: 'في الانتظار', doneDate: '', manager: '', note: ''
    }
  };
}

function settleDone_(u, id, note) {
  const me = meOf_(u);
  if (u.role !== 'manager' || !me.canEdit) throw new Error('صلاحية القراءة فقط');
  const D = loadAll_(), s = D.settle.find(x => x.id === id);
  if (!s) throw new Error('التسوية غير موجودة');
  const today = today_();
  writeRow_(SH.settle, D.settleHead, s._row, {
    'حالة التسوية': 'تمت المعالجة', 'تاريخ المعالجة': today, 'المسيّر': me.name, 'ملاحظة': s_(note) || s.note
  });
  Object.assign(s, { status: 'تمت المعالجة', doneDate: today, manager: me.name, note: s_(note) || s.note });
  saveCache_(true);
  return { success: true, data: bootstrap_(u) };
}

/* ---------------- الإشعارات (بريد / تيليغرام) ---------------- */
function notifyManagers_(D, w, type, f, calc, id) {
  const mode = D.cfg.notify;
  if (mode !== 'بريد إلكتروني' && mode !== 'تيليغرام') return;
  const txt = 'طلب عطلة جديد ' + id + '\n' + w.name + ' — ' + type.name +
    '\nمن ' + d_(f.start) + ' لمدة ' + f.days + ' يوم (العودة ' + calc.ret + ')\nالسبب: ' + s_(f.reason);
  D.managers.filter(m => m.canEdit).forEach(m => {
    if (mode === 'بريد إلكتروني' && m.email && m.email.indexOf('@example.') < 0) {
      MailApp.sendEmail(m.email, D.cfg.company + ' — طلب عطلة ' + id, txt);
    }
    if (mode === 'تيليغرام' && D.cfg.telegramToken && m.telegram) {
      UrlFetchApp.fetch('https://api.telegram.org/bot' + D.cfg.telegramToken + '/sendMessage', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        payload: JSON.stringify({ chat_id: m.telegram, text: txt })
      });
    }
  });
}

/* ---------------- تُشغَّل مرة واحدة يدوياً من المحرر ---------------- */
function installTriggers() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  ScriptApp.getProjectTriggers().forEach(t => {
    if (['dailyJob', 'onChange'].indexOf(t.getHandlerFunction()) > -1) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(6).create();
  ScriptApp.newTrigger('onChange').forSpreadsheet(ss).onChange().create();
}
function installDailyTrigger() { installTriggers(); }

function dailyJob() {
  clearCache_();
  checkSettlements_();
}

// زر يدوي: مسح الكاش إذا عدّلت الشيت ولم يظهر التعديل
function resetCache() { clearCache_(); }

function testSetup() {
  clearCache_();
  const t = Date.now(), D = loadAll_();
  Logger.log('القراءة من الشيت: ' + (Date.now() - t) + ' ms');
  MEM_ = null;
  const t2 = Date.now(); loadAll_();
  Logger.log('القراءة من الكاش: ' + (Date.now() - t2) + ' ms');
  Logger.log('العمال: ' + D.workers.length + ' | المسؤولون: ' + D.managers.length +
    ' | الأنواع: ' + D.types.length + ' | الرزنامة: ' + D.cal.length + ' | الطلبات: ' + D.requests.length);
}
