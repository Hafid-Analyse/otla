/* =========================================================
   core.js — منطق حساب العطل (نسخة واحدة للخادم والواجهة)
   في Apps Script: ملف Core.gs بنفس المحتوى
   التواريخ كلها نصوص بصيغة yyyy-mm-dd
   ========================================================= */
var LeaveCore = (function () {

  /* ---------- التواريخ ---------- */
  function toUTC(s) {
    var p = String(s).split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  function fromUTC(t) {
    var d = new Date(t);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function addDays(s, n) { return fromUTC(toUTC(s) + n * 86400000); }
  function diffDays(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); }
  function dow(s) { return new Date(toUTC(s)).getUTCDay(); }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }
  function addMonths(s, n) {
    var p = String(s).split('-'), y = +p[0], m = +p[1] - 1 + n, d = +p[2];
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return y + '-' + pad(m + 1) + '-' + pad(Math.min(d, daysInMonth(y, m)));
  }
  function inRange(s, a, b) { return s >= a && s <= b; }

  /* ---------- سنة العامل (من ذكرى الدخول) ---------- */
  function cycleFor(hire, date) {
    var years = +date.slice(0, 4) - +hire.slice(0, 4);
    var start = addMonths(hire, years * 12);
    if (start > date) start = addMonths(hire, (years - 1) * 12);
    if (start < hire) start = hire;
    return { start: start, end: addMonths(start, 12), last: addDays(addMonths(start, 12), -1) };
  }
  function monthsCompleted(start, date) {
    var m = 0;
    while (m < 12 && addMonths(start, m + 1) <= date) m++;
    return m;
  }
  function accruedAt(annual, cycleStart, date, monthly) {
    if (!monthly) return annual;
    return round2(annual * monthsCompleted(cycleStart, date) / 12);
  }
  function round2(x) { return Math.round(x * 100) / 100; }

  /* ---------- طبيعة الأيام ---------- */
  var DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  function parseWeekend(txt) {
    var out = [];
    DAY_NAMES.forEach(function (n, i) { if (String(txt || '').indexOf(n) > -1) out.push(i); });
    return out;
  }
  function rangeHit(s, cal, kind) {
    for (var i = 0; i < cal.length; i++) {
      var c = cal[i];
      if (c.kind === kind && inRange(s, c.from, c.to)) return c;
    }
    return null;
  }
  function isRest(s, cfg) { return cfg.weekend.indexOf(dow(s)) > -1; }
  function isHoliday(s, cal) { return !!rangeHit(s, cal, 'holiday'); }

  // هل يُحسب هذا اليوم من الرصيد؟
  function countable(s, cfg, cal) {
    if (cfg.workMode && isRest(s, cfg)) return false;
    if (isHoliday(s, cal) && (cfg.workMode || !cfg.holidaysDeducted)) return false;
    return true;
  }
  // يوم عمل حقيقي (للعودة)
  function workDay(s, cfg, cal) { return !isRest(s, cfg) && !isHoliday(s, cal); }

  /* ---------- أيام العطلة الإجبارية ---------- */
  function mandatoryList(cal, cfg) {
    var out = [];
    cal.forEach(function (c) {
      if (c.kind !== 'mandatory') return;
      for (var d = c.from; d <= c.to; d = addDays(d, 1)) {
        if (countable(d, cfg, cal) && out.indexOf(d) < 0) out.push(d);
      }
    });
    return out.sort();
  }
  function isMandatory(s, cal) { return !!rangeHit(s, cal, 'mandatory'); }

  /* ---------- حساب أيام طلب ويوم العودة ---------- */
  function leaveDays(start, n, cfg, cal) {
    var days = [], sum = 0, d = start, guard = 0;
    n = Number(n) || 0;
    while (sum < n && guard < 400) {
      if (countable(d, cfg, cal) && !isMandatory(d, cal)) {
        var w = Math.min(1, n - sum);
        days.push({ date: d, w: w });
        sum += w;
      }
      if (sum < n) d = addDays(d, 1);
      guard++;
    }
    var end = days.length ? days[days.length - 1].date : start;
    var half = days.length && days[days.length - 1].w < 1;
    var ret = half ? end : addDays(end, 1);
    guard = 0;
    while (!half && (!workDay(ret, cfg, cal) || isMandatory(ret, cal)) && guard < 60) { ret = addDays(ret, 1); guard++; }
    return { days: days, end: end, ret: ret, halfReturn: !!half };
  }

  /* ---------- الرصيد ---------- */
  // reqs: طلبات العامل [{start, days:[{date,w}], status, deduct}]
  function balance(w, reqs, cal, cfg, asOf) {
    var refDate = w.left && w.left < asOf ? w.left : asOf;
    var cy = cycleFor(w.hire, refDate);
    var r = cycleStats(w, reqs, cal, cfg, cy, refDate);
    r.cycle = cy;
    r.refDate = refDate;
    r.daysToAnniv = diffDays(asOf, cy.end);
    return r;
  }

  function cycleStats(w, reqs, cal, cfg, cy, asOf) {
    var taken = 0, pending = 0, takenFuture = 0;
    reqs.forEach(function (q) {
      if (!q.deduct) return;
      q.days.forEach(function (d) {
        if (d.date < cy.start || d.date > cy.last) return;
        if (q.status === 'مقبول') { taken += d.w; if (d.date > asOf) takenFuture += d.w; }
        else if (q.status === 'قيد الانتظار' || q.status === 'نقاش شفوي') pending += d.w;
      });
    });
    var mandPast = 0, mandFuture = 0;
    if (cfg.mandatoryDeduct) {
      mandatoryList(cal, cfg).forEach(function (d) {
        if (d < cy.start || d > cy.last || d < w.hire) return;
        if (w.left && d > w.left) return;
        if (d <= asOf) mandPast++; else mandFuture++;
      });
    }
    var opening = (cfg.appStart && inRange(cfg.appStart, cy.start, cy.last)) ? (Number(w.opening) || 0) : 0;
    var accrued = accruedAt(w.annual, cy.start, asOf, cfg.monthly);
    var used = round2(taken + mandPast + opening);
    return {
      annual: w.annual,
      accrued: accrued,
      taken: round2(taken),
      takenFuture: round2(takenFuture),
      pending: round2(pending),
      mandatoryPast: mandPast,
      mandatoryFuture: mandFuture,
      opening: opening,
      used: used,
      remaining: round2(accrued - used)
    };
  }

  // الرصيد المتاح لطلب يبدأ في start
  function availableFor(w, reqs, cal, cfg, start, excludeId) {
    var cy = cycleFor(w.hire, start);
    var list = reqs.filter(function (q) { return q.id !== excludeId; });
    var s = cycleStats(w, list, cal, cfg, cy, start);
    var avail = round2(s.accrued - s.taken - s.pending - s.opening - s.mandatoryPast);
    return { cycle: cy, accrued: s.accrued, available: avail };
  }

  /* ---------- التحقق من طلب ---------- */
  // type: {code,name,deduct,max,emergency}
  function validate(o) {
    var errors = [], warnings = [];
    var cfg = o.cfg, cal = o.cal, n = Number(o.days);
    if (!o.type) errors.push('اختر نوع العطلة');
    if (!o.start) errors.push('اختر يوم الخروج');
    if (!(n > 0)) errors.push('أدخل عدد الأيام');
    if (n > 0 && !cfg.halfDay && n % 1 !== 0) errors.push('نصف اليوم غير مسموح');
    if (n > 0 && (n * 2) % 1 !== 0) errors.push('عدد الأيام: عدد صحيح أو نصف يوم');
    if (errors.length) return { errors: errors, warnings: warnings };

    var t = o.type;
    if (t.max && n > t.max) errors.push('الحد الأقصى لهذا النوع ' + t.max + ' يوم في الطلب الواحد');
    if (!countable(o.start, cfg, cal) || isMandatory(o.start, cal)) errors.push('يوم الخروج ليس يوم عمل، اختر يوماً آخر');
    if (o.worker.left && o.start > o.worker.left) errors.push('التاريخ بعد مغادرة الشركة');

    var calc = leaveDays(o.start, n, cfg, cal);

    if (!t.emergency) {
      var minStart = addDays(o.today, cfg.notice || 0);
      if (o.start < minStart) errors.push('يجب تقديم الطلب قبل ' + (cfg.notice || 0) + ' أيام على الأقل (أقرب تاريخ: ' + minStart + ')');
      for (var i = 0; i < calc.days.length; i++) {
        var hit = rangeHit(calc.days[i].date, cal, 'forbidden');
        if (hit) { errors.push('فترة ممنوعة: ' + (hit.label || '') + ' (' + hit.from + ' → ' + hit.to + ')'); break; }
      }
    } else if (o.start < addDays(o.today, -30)) {
      errors.push('التاريخ قديم جداً');
    }

    // تداخل مع طلب آخر للعامل
    var mine = {};
    calc.days.forEach(function (d) { mine[d.date] = 1; });
    o.reqs.forEach(function (q) {
      if (q.id === o.excludeId) return;
      if (['مقبول', 'قيد الانتظار', 'نقاش شفوي'].indexOf(q.status) < 0) return;
      for (var j = 0; j < q.days.length; j++) {
        if (mine[q.days[j].date]) { errors.push('يتداخل مع طلبك رقم ' + q.id); break; }
      }
    });

    var av = null;
    if (t.deduct) {
      av = availableFor(o.worker, o.reqs, cal, cfg, o.start, o.excludeId);
      if (calc.days.length && calc.days[calc.days.length - 1].date > av.cycle.last) {
        warnings.push('الطلب يتجاوز ذكرى دخولك (' + av.cycle.end + ')، يُحسب كله من السنة الحالية');
      }
      if (n > av.available) {
        if (t.emergency) warnings.push('الرصيد غير كافٍ، سيظهر رصيدك بالسالب');
        else errors.push('رصيدك المتاح في ' + o.start + ' هو ' + fmtNum(av.available) + ' يوم فقط');
      }
    }
    return { errors: errors, warnings: warnings, calc: calc, avail: av };
  }

  function fmtNum(x) { return (Math.round(x * 100) / 100).toString(); }

  return {
    addDays: addDays, addMonths: addMonths, diffDays: diffDays, dow: dow,
    cycleFor: cycleFor, accruedAt: accruedAt, monthsCompleted: monthsCompleted,
    parseWeekend: parseWeekend, countable: countable, workDay: workDay,
    isHoliday: isHoliday, isMandatory: isMandatory, rangeHit: rangeHit,
    mandatoryList: mandatoryList, leaveDays: leaveDays,
    balance: balance, cycleStats: cycleStats, availableFor: availableFor,
    validate: validate, fmtNum: fmtNum, DAY_NAMES: DAY_NAMES
  };
})();
