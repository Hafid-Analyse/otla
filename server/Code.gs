/* =========================================================
   Code.gs — خادم تطبيق متابعة العطل (ايقونة)
   يعمل كواجهة API فقط، والواجهة على GitHub Pages
   يحتاج ملف Core.gs (نفس محتوى core.js في المستودع)
   ========================================================= */

const SHEET_ID = '1x9YMcPdBPgEENW3sqMnp8nOythhrd-hVREQRJwGDylU';
const TOKEN_DAYS = 120;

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

/* ---------------- أدوات القراءة ---------------- */
let SS_ = null;
function ss_() { return SS_ || (SS_ = SpreadsheetApp.openById(SHEET_ID)); }
function tz_() { return ss_().getSpreadsheetTimeZone() || 'Africa/Algiers'; }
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

// يقرأ ورقة كقائمة كائنات حسب عناوين الأعمدة
function table_(name) {
  const sh = ss_().getSheetByName(name);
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
  return { sh: sh, head: head, rows: rows };
}
function col_(t, header) {
  const i = t.head.indexOf(header);
  if (i < 0) throw new Error('العمود غير موجود: ' + header);
  return i + 1;
}
function setCells_(t, row, obj) {
  Object.keys(obj).forEach(h => t.sh.getRange(row, col_(t, h)).setValue(obj[h]));
}
function appendObj_(t, obj) {
  const line = t.head.map(h => (h in obj ? obj[h] : ''));
  t.sh.appendRow(line);
}

/* ---------------- تحميل كل البيانات ---------------- */
function loadAll_() {
  const set = {};
  table_(SH.settings).rows.forEach(r => { set[s_(r['الإعداد'])] = r['القيمة']; });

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

  const workers = table_(SH.workers).rows.map(r => ({
    _row: r._row,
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

  const managers = table_(SH.managers).rows.map(r => ({
    id: s_(r['رقم المسؤول']),
    name: s_(r['الاسم']),
    title: s_(r['الصفة']),
    code: s_(r['رمز الدخول']),
    email: s_(r['البريد الإلكتروني']),
    telegram: s_(r['معرّف تيليغرام']),
    canEdit: s_(r['الصلاحية']) !== 'قراءة فقط'
  })).filter(m => m.id);

  const types = table_(SH.types).rows.map(r => ({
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
  const cal = table_(SH.calendar).rows.map(r => ({
    from: d_(r['من تاريخ']),
    to: d_(r['إلى تاريخ']) || d_(r['من تاريخ']),
    kind: kindOf[s_(r['النوع'])] || '',
    label: s_(r['الوصف']),
    note: s_(r['ملاحظة'])
  })).filter(c => c.from && c.kind && c.to >= c.from);

  const reqT = table_(SH.requests);
  const typeByName = {};
  types.forEach(t => { typeByName[t.name] = t; });
  const requests = reqT.rows.map(r => {
    const start = d_(r['يوم الخروج']);
    const days = n_(r['عدد الأيام']);
    const tp = typeByName[s_(r['نوع العطلة'])] || { deduct: true };
    const calc = start && days ? LeaveCore.leaveDays(start, days, cfg, cal) : { days: [] };
    return {
      _row: r._row,
      id: s_(r['رقم الطلب']),
      created: d_(r['تاريخ الطلب']),
      worker: s_(r['رقم العامل']),
      workerName: s_(r['اسم العامل']),
      type: s_(r['نوع العطلة']),
      reason: s_(r['السبب']),
      start: start,
      count: days,
      ret: d_(r['يوم العودة']),
      status: s_(r['الحالة']) || ST.PENDING,
      reply: s_(r['رد المسؤول']),
      replyDate: d_(r['تاريخ الرد']),
      manager: s_(r['المسؤول']),
      readByManager: yes_(r['قرأه المسؤول']),
      readByWorker: s_(r['قرأه العامل']) !== 'لا',
      deduct: !!tp.deduct,
      days: calc.days,
      end: calc.end || start
    };
  }).filter(q => q.id);

  return { cfg, workers, managers, types, cal, requests, reqT };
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
  return { success: true, token: Utilities.base64EncodeWebSafe(payload) + '.' + sign_(payload) };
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
    return { role: 'manager', me: m, D: D };
  }
  const w = D.workers.find(x => x.id === p[1]);
  if (!w || w.status !== 'نشط' || codeHash_(w.code) !== p[3]) return null;
  return { role: 'worker', me: w, D: D };
}

/* ---------------- البيانات الأولية ---------------- */
function bootstrap_(u) {
  const D = u.D, today = today_();
  const base = {
    role: u.role,
    today: today,
    company: D.cfg.company,
    cfg: publicCfg_(D.cfg),
    types: D.types.filter(t => t.active),
    calendar: D.cal
  };
  if (u.role === 'worker') {
    const w = u.me;
    const mine = D.requests.filter(q => q.worker === w.id);
    return Object.assign(base, {
      me: { id: w.id, name: w.name, hire: w.hire, annual: w.annual, opening: w.opening, left: w.left },
      balance: LeaveCore.balance(w, mine, D.cal, D.cfg, today),
      requests: mine.map(pubReq_).reverse(),
      settlements: settlements_(D).filter(s => s.worker === w.id),
      unseen: mine.filter(q => !q.readByWorker).length
    });
  }
  // المسؤول
  checkSettlements_(D);
  const sett = settlements_(D);
  const workers = D.workers.map(w => {
    const mine = D.requests.filter(q => q.worker === w.id);
    return {
      id: w.id, name: w.name, hire: w.hire, annual: w.annual, status: w.status, left: w.left, phone: w.phone,
      balance: LeaveCore.balance(w, mine, D.cal, D.cfg, today)
    };
  });
  const reqs = D.requests.map(q => {
    const o = pubReq_(q);
    o.readByManager = q.readByManager;
    if (q.status === ST.PENDING || q.status === ST.TALK) {
      const w = D.workers.find(x => x.id === q.worker);
      const mine = D.requests.filter(x => x.worker === q.worker);
      if (w && q.deduct && q.start) o.available = LeaveCore.availableFor(w, mine, D.cal, D.cfg, q.start, q.id).available;
      o.conflicts = conflicts_(D, q);
    }
    return o;
  }).reverse();
  return Object.assign(base, {
    me: { id: u.me.id, name: u.me.name, title: u.me.title, canEdit: u.me.canEdit },
    workers: workers,
    requests: reqs,
    settlements: sett,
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
  let maxDay = '', maxN = 0;
  Object.keys(out).forEach(k => { if (out[k].length > maxN) { maxN = out[k].length; maxDay = k; } });
  const names = {};
  Object.keys(out).forEach(k => out[k].forEach(n => { names[n] = 1; }));
  return { names: Object.keys(names), maxDay: maxDay, maxCount: maxN, over: D.cfg.maxAbsent > 0 && maxN + 1 > D.cfg.maxAbsent };
}

/* ---------------- العامل: تقديم طلب ---------------- */
function submitRequest_(u, f) {
  if (u.role !== 'worker') throw new Error('غير مسموح');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const D = loadAll_(), w = D.workers.find(x => x.id === u.me.id), today = today_();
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
    appendObj_(D.reqT, {
      'رقم الطلب': id,
      'تاريخ الطلب': today,
      'رقم العامل': w.id,
      'اسم العامل': w.name,
      'نوع العطلة': type.name,
      'السبب': s_(f.reason),
      'يوم الخروج': d_(f.start),
      'عدد الأيام': n_(f.days),
      'يوم العودة': v.calc.ret,
      'الحالة': ST.PENDING,
      'قرأه المسؤول': 'لا',
      'قرأه العامل': 'نعم'
    });
    SpreadsheetApp.flush();
    try { notifyManagers_(D, w, type, f, v.calc, id); } catch (e) {}
    return { success: true, id: id, warnings: v.warnings };
  } finally {
    lock.releaseLock();
  }
}

function cancelRequest_(u, id) {
  if (u.role !== 'worker') throw new Error('غير مسموح');
  const D = u.D, q = D.requests.find(x => x.id === id && x.worker === u.me.id);
  if (!q) throw new Error('الطلب غير موجود');
  if (q.status !== ST.PENDING) return { success: false, message: 'لا يمكن إلغاء طلب تمت معالجته' };
  setCells_(D.reqT, q._row, { 'الحالة': ST.CANCEL, 'قرأه المسؤول': 'نعم' });
  return { success: true };
}

function markRepliesSeen_(u) {
  if (u.role !== 'worker') return { success: true };
  const D = u.D;
  const c = col_(D.reqT, 'قرأه العامل');
  D.requests.filter(q => q.worker === u.me.id && !q.readByWorker)
    .forEach(q => D.reqT.sh.getRange(q._row, c).setValue('نعم'));
  return { success: true };
}

/* ---------------- المسؤول ---------------- */
function respondRequest_(u, id, status, note) {
  if (u.role !== 'manager' || !u.me.canEdit) throw new Error('صلاحية القراءة فقط');
  if ([ST.OK, ST.NO, ST.TALK].indexOf(status) < 0) throw new Error('حالة غير صحيحة');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const D = loadAll_(), q = D.requests.find(x => x.id === id);
    if (!q) throw new Error('الطلب غير موجود');
    if (q.status !== ST.PENDING && q.status !== ST.TALK) {
      return { success: false, message: 'تمت معالجة هذا الطلب من قبل (' + q.status + ' — ' + q.manager + ')' };
    }
    setCells_(D.reqT, q._row, {
      'الحالة': status,
      'رد المسؤول': s_(note),
      'تاريخ الرد': today_(),
      'المسؤول': u.me.name,
      'قرأه المسؤول': 'نعم',
      'قرأه العامل': 'لا'
    });
    return { success: true };
  } finally {
    lock.releaseLock();
  }
}

function markRequestsRead_(u) {
  if (u.role !== 'manager') return { success: true };
  const D = u.D, c = col_(D.reqT, 'قرأه المسؤول');
  D.requests.filter(q => !q.readByManager).forEach(q => D.reqT.sh.getRange(q._row, c).setValue('نعم'));
  return { success: true };
}

/* ---------------- التسويات ---------------- */
function settlements_(D) {
  return table_(SH.settle).rows.map(r => ({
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
  })).filter(s => s.id).reverse();
}

// ينشئ تسويات ذكرى الدخول والمغادرة التي لم تُسجَّل بعد
function checkSettlements_(D) {
  D = D || loadAll_();
  const today = today_();
  const t = table_(SH.settle);
  const existing = {};
  t.rows.forEach(r => { existing[s_(r['رقم العامل']) + '|' + s_(r['نوع التسوية']) + '|' + d_(r['بداية السنة'])] = 1; });
  let last = t.rows.reduce((m, r) => Math.max(m, n_(s_(r['رقم التسوية']).replace(/\D/g, ''))), 0);
  const startFrom = D.cfg.appStart || today;
  const add = [];

  D.workers.forEach(w => {
    const mine = D.requests.filter(q => q.worker === w.id);
    const stopAt = w.left && w.left < today ? w.left : today;
    // سنوات انتهت بعد بدء التطبيق
    let cy = LeaveCore.cycleFor(w.hire, startFrom);
    let guard = 0;
    while (cy.end <= stopAt && guard < 50) {
      if (cy.end > startFrom || (cy.end === startFrom)) {
        const key = w.id + '|ذكرى الدخول|' + cy.start;
        if (!existing[key]) {
          const s = LeaveCore.cycleStats(w, mine, D.cal, D.cfg, cy, cy.last);
          add.push(row_(++last, w, 'ذكرى الدخول', cy.start, cy.end, w.annual, s.used, w.annual - s.used));
          existing[key] = 1;
        }
      }
      cy = LeaveCore.cycleFor(w.hire, cy.end);
      guard++;
    }
    // المغادرة
    if (w.status === 'غادر الشركة' && w.left && w.left <= today) {
      const lc = LeaveCore.cycleFor(w.hire, w.left);
      const key = w.id + '|مغادرة الشركة|' + lc.start;
      if (!existing[key]) {
        const s = LeaveCore.cycleStats(w, mine, D.cal, D.cfg, lc, w.left);
        add.push(row_(++last, w, 'مغادرة الشركة', lc.start, w.left, s.accrued, s.used, s.remaining));
        existing[key] = 1;
      }
    }
  });

  if (add.length) {
    add.forEach(o => appendObj_(t, o));
    SpreadsheetApp.flush();
  }
  return add.length;
}

function row_(n, w, kind, from, date, accrued, used, bal) {
  return {
    'رقم التسوية': 'S' + ('000' + n).slice(-4),
    'رقم العامل': w.id,
    'اسم العامل': w.name,
    'نوع التسوية': kind,
    'بداية السنة': from,
    'تاريخ التسوية': date,
    'الأيام المستحقة': Math.round(accrued * 100) / 100,
    'الأيام المأخوذة': Math.round(used * 100) / 100,
    'الرصيد (يوم)': Math.round(bal * 100) / 100,
    'حالة التسوية': 'في الانتظار'
  };
}

function settleDone_(u, id, note) {
  if (u.role !== 'manager' || !u.me.canEdit) throw new Error('صلاحية القراءة فقط');
  const t = table_(SH.settle);
  const r = t.rows.find(x => s_(x['رقم التسوية']) === id);
  if (!r) throw new Error('التسوية غير موجودة');
  setCells_(t, r._row, {
    'حالة التسوية': 'تمت المعالجة',
    'تاريخ المعالجة': today_(),
    'المسيّر': u.me.name,
    'ملاحظة': s_(note) || s_(r['ملاحظة'])
  });
  return { success: true };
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

/* ---------------- مهمة يومية (تُشغَّل مرة واحدة يدوياً) ---------------- */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'dailyJob') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(6).create();
}

function dailyJob() {
  checkSettlements_();
}

/* ---------------- اختبار سريع من المحرر ---------------- */
function testSetup() {
  const D = loadAll_();
  Logger.log('العمال: ' + D.workers.length + ' | المسؤولون: ' + D.managers.length +
    ' | الأنواع: ' + D.types.length + ' | الرزنامة: ' + D.cal.length + ' | الطلبات: ' + D.requests.length);
  Logger.log(JSON.stringify(D.cfg));
}
