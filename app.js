/* =========================================================
   app.js — واجهة تطبيق متابعة العطل (العامل + المسؤول)
   ========================================================= */
(function () {
  var C = LeaveCore;
  var CACHE_KEY = 'ik_leave_data';
  var THEME_KEY = 'ik_leave_theme';
  var S = { data: null, tab: null, form: { type: '', reason: '', start: '', days: 1 }, reqFilter: 'open', busy: false };
  var $ = function (id) { return document.getElementById(id); };
  var main = $('main');

  /* ---------------- أدوات العرض ---------------- */
  var SHORT_DAYS = ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
  var MONTHS = ['جانفي', 'فيفري', 'مارس', 'أفريل', 'ماي', 'جوان', 'جويلية', 'أوت', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fd(s, withDay) {
    if (!s) return '—';
    var p = s.split('-');
    var t = +p[2] + ' ' + MONTHS[+p[1] - 1] + ' ' + p[0];
    return withDay ? C.DAY_NAMES[C.dow(s)] + ' ' + t : t;
  }
  function fds(s) { if (!s) return ''; var p = s.split('-'); return +p[2] + ' ' + MONTHS[+p[1] - 1]; }
  function num(x) { return C.fmtNum(Number(x) || 0); }
  function dayWord(n) { n = Number(n); return n === 1 ? 'يوم' : (n === 2 ? 'يومان' : 'يوم'); }
  function stClass(s) {
    return { 'قيد الانتظار': 'st-pending', 'مقبول': 'st-ok', 'مرفوض': 'st-no', 'نقاش شفوي': 'st-talk', 'ملغى': 'st-cancel' }[s] || 'st-pending';
  }
  function stBadge(s) { return '<span class="st ' + stClass(s) + '">' + esc(s) + '</span>'; }

  function toast(msg, ms) {
    var t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, ms || 2600);
  }

  function modal(title, html, onMount) {
    var root = $('modal-root');
    root.innerHTML = '<div class="overlay" id="ov"><div class="sheet"><div class="sheet-head"><h3>' + esc(title) +
      '</h3><button class="x" id="ov-x">✕</button></div><div id="ov-body">' + html + '</div></div></div>';
    $('ov').addEventListener('click', function (e) { if (e.target.id === 'ov') closeModal(); });
    $('ov-x').onclick = closeModal;
    if (onMount) onMount($('ov-body'));
  }
  function closeModal() { $('modal-root').innerHTML = ''; }

  /* ---------------- الوضع الليلي والتثبيت ---------------- */
  function applyTheme() {
    var dark = localStorage.getItem(THEME_KEY) === 'dark';
    document.body.classList.toggle('dark', dark);
    $('btn-theme').textContent = dark ? '☀' : '🌙';
  }
  $('btn-theme').onclick = function () {
    localStorage.setItem(THEME_KEY, document.body.classList.contains('dark') ? 'light' : 'dark');
    applyTheme();
  };
  applyTheme();

  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferredPrompt = e; $('btn-install').classList.remove('hidden');
  });
  $('btn-install').onclick = function () {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    deferredPrompt.userChoice.finally(function () { deferredPrompt = null; $('btn-install').classList.add('hidden'); });
  };

  $('btn-logout').onclick = function () {
    if (!confirm('تسجيل الخروج؟')) return;
    API.setToken('');
    localStorage.removeItem(CACHE_KEY);
    location.reload();
  };

  /* ---------------- التشغيل ---------------- */
  function start(fresh) {
    if (!API.getToken()) return renderLogin();
    if (fresh) setData(fresh);
    else {
      try {
        var cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
        if (cached) { S.data = cached; renderApp(); }
      } catch (e) {}
      refresh(true);
    }
    // المسيّر فقط يتحدّث دورياً (رد خفيف إن لم يتغير شيء)، والعامل عند العودة للتطبيق
    setInterval(function () { if (!document.hidden && !$('ov') && S.data && S.data.role === 'manager') refresh(false); }, (window.APP_CONFIG.REFRESH_SECONDS || 60) * 1000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(false); });
  }

  function setData(d) {
    if (!d || d.same) return;
    S.data = d;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch (e) {}
    renderApp();
  }

  function refresh(showErrors) {
    if (S.busy) return Promise.resolve();
    S.busy = true;
    var sp = null;
    if (S.data && showErrors) { sp = document.createElement('div'); sp.className = 'spinner refreshing'; document.body.appendChild(sp); }
    return API.call('bootstrap', S.data ? S.data.ver : '').then(setData).catch(function (err) {
      if (err.auth) { API.setToken(''); localStorage.removeItem(CACHE_KEY); return renderLogin('انتهت الجلسة، أدخل رمزك من جديد'); }
      if (!S.data) main.innerHTML = '<div class="card center"><p class="msg err">' + esc(err.message) + '</p><button class="btn btn-primary mt" id="retry">إعادة المحاولة</button></div>';
      if ($('retry')) $('retry').onclick = function () { refresh(true); };
      else if (showErrors) toast(err.message);
    }).finally(function () { S.busy = false; if (sp) sp.remove(); });
  }

  /* ---------------- الدخول ---------------- */
  function renderLogin(msg) {
    $('tabbar').classList.add('hidden');
    $('btn-logout').classList.add('hidden');
    $('btn-bell').classList.add('hidden');
    $('alert-bar').classList.add('hidden');
    $('h-title').textContent = 'متابعة العطل';
    $('h-sub').textContent = 'ايقونة';
    main.innerHTML =
      '<div class="login"><div class="card center">' +
      '<div class="logo"><img src="icons/icon-192.png" alt=""></div>' +
      '<p class="card-title" style="justify-content:center">ايقونة — متابعة العطل</p>' +
      '<p class="muted" style="margin-bottom:16px">أدخل رمز الدخول الخاص بك</p>' +
      '<input id="code" class="code-input" type="password" inputmode="numeric" autocomplete="off" maxlength="12">' +
      '<button class="btn btn-primary" id="btn-login">دخول</button>' +
      '<p class="msg err ' + (msg ? '' : 'hidden') + '" id="login-msg">' + esc(msg || '') + '</p>' +
      '</div></div>';
    var go = function () {
      var code = $('code').value.trim();
      if (!code) return;
      $('btn-login').disabled = true; $('btn-login').textContent = 'جارٍ الدخول...';
      API.call('login', code).then(function (r) {
        if (!r.success) throw new Error(r.message);
        start(r.data);
      }).catch(function (e) {
        $('login-msg').textContent = e.message; $('login-msg').classList.remove('hidden');
        $('btn-login').disabled = false; $('btn-login').textContent = 'دخول';
      });
    };
    $('btn-login').onclick = go;
    $('code').addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    $('code').focus();
  }

  /* ---------------- الهيكل العام ---------------- */
  var TABS = {
    worker: [['home', '🏠', 'رصيدي'], ['request', '➕', 'طلب عطلة'], ['history', '📋', 'سجلي']],
    manager: [['dash', '📊', 'اللوحة'], ['requests', '📥', 'الطلبات'], ['workers', '👥', 'العمال'], ['settle', '💰', 'التسويات']]
  };

  function renderApp() {
    var d = S.data, isM = d.role === 'manager';
    document.body.classList.toggle('wide', isM);
    $('h-title').textContent = isM ? 'لوحة المسيّر' : 'مرحباً ' + d.me.name.split(' ')[0];
    $('h-sub').textContent = d.company + ' — ' + (isM ? d.me.name + (d.me.canEdit ? '' : ' (قراءة فقط)') : 'متابعة العطل');
    $('btn-logout').classList.remove('hidden');
    $('btn-bell').classList.remove('hidden');
    var list = TABS[d.role];
    if (!S.tab || !list.some(function (t) { return t[0] === S.tab; })) S.tab = list[0][0];

    var count = isM ? d.unread : d.unseen;
    var attention = isM ? d.requests.filter(function (q) { return q.status === 'قيد الانتظار'; }).length : d.unseen;
    document.title = (attention ? '(' + attention + ') ' : '') + 'ايقونة — متابعة العطل';
    try {
      if (navigator.setAppBadge) attention ? navigator.setAppBadge(attention) : navigator.clearAppBadge();
    } catch (e) {}
    $('bell-badge').textContent = count;
    $('bell-badge').classList.toggle('hidden', !count);
    $('btn-bell').onclick = function () { go(isM ? 'requests' : 'history'); };

    var bar = $('alert-bar');
    var pending = isM ? d.requests.filter(function (q) { return q.status === 'قيد الانتظار'; }).length : 0;
    if (isM && pending) {
      bar.textContent = '🔴 لديك ' + pending + ' طلب عطلة في الانتظار';
      bar.classList.remove('hidden');
      bar.onclick = function () { S.reqFilter = 'open'; go('requests'); };
    } else if (!isM && d.unseen) {
      bar.textContent = '🔴 وصلك رد على ' + d.unseen + ' من طلباتك';
      bar.classList.remove('hidden');
      bar.onclick = function () { go('history'); };
    } else bar.classList.add('hidden');

    $('tabbar').classList.remove('hidden');
    $('tabs').innerHTML = list.map(function (t) {
      var b = '';
      if (t[0] === 'requests' && d.unread) b = '<span class="badge">' + d.unread + '</span>';
      if (t[0] === 'history' && d.unseen) b = '<span class="badge">' + d.unseen + '</span>';
      if (t[0] === 'settle') {
        var sp = d.settlements.filter(function (s) { return s.status !== 'تمت المعالجة'; }).length;
        if (sp) b = '<span class="badge">' + sp + '</span>';
      }
      return '<button class="tab' + (S.tab === t[0] ? ' on' : '') + '" data-t="' + t[0] + '"><span class="ic">' + t[1] + '</span>' + t[2] + b + '</button>';
    }).join('');
    Array.prototype.forEach.call($('tabs').children, function (b) { b.onclick = function () { go(b.dataset.t); }; });

    var views = {
      home: wHome, request: wRequest, history: wHistory,
      dash: mDash, requests: mRequests, workers: mWorkers, settle: mSettle
    };
    views[S.tab]();
  }

  function go(tab) {
    S.tab = tab;
    var d = S.data;
    if (tab === 'requests' && d.unread) {
      d.unread = 0;
      d.requests.forEach(function (q) { q.readByManager = true; });
      API.call('markRequestsRead').catch(function () {});
    }
    if (tab === 'history' && d.unseen) {
      d.unseen = 0;
      setTimeout(function () { d.requests.forEach(function (q) { q.readByWorker = true; }); }, 4000);
      API.call('markRepliesSeen').catch(function () {});
    }
    renderApp();
    window.scrollTo(0, 0);
  }

  /* ---------------- مكونات مشتركة ---------------- */
  function ring(remaining, accrued, annual) {
    var r = 70, c = 2 * Math.PI * r;
    var pctAcc = annual ? Math.max(0, Math.min(1, accrued / annual)) : 0;
    var pctRem = annual ? Math.max(0, Math.min(1, remaining / annual)) : 0;
    return '<div class="ring"><svg viewBox="0 0 170 170">' +
      '<circle cx="85" cy="85" r="' + r + '" fill="none" stroke="rgba(214,51,108,0.12)" stroke-width="14"/>' +
      '<circle cx="85" cy="85" r="' + r + '" fill="none" stroke="#FFC93C" stroke-width="14" stroke-linecap="round" stroke-dasharray="' + (c * pctAcc) + ' ' + c + '"/>' +
      '<circle cx="85" cy="85" r="' + r + '" fill="none" stroke="#D6336C" stroke-width="14" stroke-linecap="round" stroke-dasharray="' + (c * pctRem) + ' ' + c + '"/>' +
      '</svg><div class="val"><div class="num' + (remaining < 0 ? ' neg' : '') + '">' + num(remaining) + '</div><div class="lbl">يوم متبقٍ</div></div></div>';
  }

  function upcomingEvents(days) {
    var d = S.data, today = d.today, until = C.addDays(today, days);
    var names = { holiday: 'عطلة رسمية', forbidden: 'فترة ممنوعة', mandatory: 'عطلة إجبارية' };
    var ev = d.calendar.filter(function (c) { return c.to >= today && c.from <= until; })
      .sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    if (!ev.length) return '<p class="empty">لا توجد أيام خاصة في الفترة القادمة</p>';
    return ev.map(function (c) {
      return '<div class="ev"><span class="dot ' + c.kind + '"></span><div class="grow"><b>' + esc(c.label || names[c.kind]) + '</b>' +
        '<div class="muted">' + names[c.kind] + ' — ' + (c.from === c.to ? fd(c.from, true) : fds(c.from) + ' ← ' + fd(c.to)) + '</div></div></div>';
    }).join('');
  }

  function reqCard(q, opts) {
    opts = opts || {};
    var h = '<div class="item' + (opts.unread ? ' unread' : '') + (opts.click ? ' click' : '') + '" data-id="' + esc(q.id) + '">' +
      '<div class="row between"><h4>' + (opts.showName ? esc(q.workerName) + ' — ' : '') + esc(q.type) + '</h4>' + stBadge(q.status) + '</div>' +
      '<div class="kv">' +
      '<span>الخروج</span><span>' + fd(q.start, true) + '</span>' +
      '<span>المدة</span><span>' + num(q.count) + ' ' + dayWord(q.count) + '</span>' +
      '<span>العودة</span><span>' + fd(q.ret, true) + '</span>' +
      (q.reason ? '<span>السبب</span><span>' + esc(q.reason) + '</span>' : '') +
      '<span>رقم الطلب</span><span><bdi>' + esc(q.id) + '</bdi> • قُدّم في ' + fd(q.created) + '</span>' +
      '</div>';
    if (q.reply || q.manager) {
      h += '<div class="reply">💬 ' + (q.reply ? esc(q.reply) : 'بدون تعليق') + '<div class="muted">' + esc(q.manager) + (q.replyDate ? ' — ' + fd(q.replyDate) : '') + '</div></div>';
    }
    if (opts.extra) h += opts.extra;
    return h + '</div>';
  }

  /* =========================================================
     العامل
     ========================================================= */
  function wHome() {
    var d = S.data, b = d.balance;
    var anniv = b.daysToAnniv;
    var h = '<div class="card hero">' + ring(b.remaining, b.accrued, b.annual) +
      '<p class="cycle-line">سنتك الحالية من <b>' + fd(b.cycle.start) + '</b> إلى <b>' + fd(b.cycle.last) + '</b></p>' +
      '<p class="cycle-line">بقي <b>' + anniv + '</b> يوماً على ذكرى دخولك</p>' +
      (b.remaining > 0 && anniv <= 45 ? '<p class="msg warn">ما يبقى من رصيدك في ذكرى دخولك يُعوَّض مالياً</p>' : '') +
      (b.remaining < 0 ? '<p class="msg err">رصيدك سالب، سيُخصم في التسوية</p>' : '') +
      '</div>';

    h += '<div class="card"><p class="card-title">📊 تفاصيل الرصيد</p><div class="stats">' +
      stat('الحق السنوي', b.annual, '') +
      stat('المستحق حتى اليوم', b.accrued, 'yellow') +
      stat('المأخوذ', b.taken, 'pink') +
      stat('قيد الانتظار', b.pending, '') +
      (d.cfg.mandatoryDeduct ? stat('أيام إجبارية مخصومة', b.mandatoryPast, '') : '') +
      (b.opening ? stat('مأخوذ قبل التطبيق', b.opening, '') : '') +
      (b.mandatoryFuture ? stat('أيام إجبارية قادمة', b.mandatoryFuture, 'red') : '') +
      '</div>' +
      (d.cfg.monthly ? '<p class="muted mt">يزيد رصيدك ' + num(b.annual / 12) + ' يوم عن كل شهر عمل في سنتك.</p>' : '') +
      '</div>';

    var next = d.requests.filter(function (q) { return q.status === 'مقبول' && q.end >= d.today; })
      .sort(function (a, b) { return a.start < b.start ? -1 : 1; })[0];
    if (next) {
      h += '<div class="card"><p class="card-title">🧳 عطلتك القادمة</p>' + reqCard(next) + '</div>';
    }

    h += '<div class="card"><p class="card-title">📅 أيام مهمة (90 يوماً)</p>' + upcomingEvents(90) + '</div>';
    h += '<button class="btn btn-primary" id="go-req">➕ طلب عطلة جديد</button>';
    main.innerHTML = h;
    $('go-req').onclick = function () { go('request'); };
  }

  function stat(k, v, cls) {
    return '<div class="stat ' + cls + '"><div class="v">' + num(v) + '</div><div class="k">' + k + '</div></div>';
  }

  function wRequest() {
    var d = S.data, f = S.form;
    if (!f.type && d.types.length) f.type = d.types[0].code;
    if (!f.start) f.start = C.addDays(d.today, d.cfg.notice || 0);
    var step = d.cfg.halfDay ? 0.5 : 1;

    var h = '<div class="card"><p class="card-title">➕ طلب عطلة</p>' +
      '<label class="f">نوع العطلة</label><div class="chips" id="types">' +
      d.types.map(function (t) {
        return '<span class="chip' + (f.type === t.code ? ' on' : '') + '" data-c="' + esc(t.code) + '">' + esc(t.name) +
          (t.max ? ' <small>(' + t.max + ' كحد أقصى)</small>' : '') + '</span>';
      }).join('') + '</div>' +
      '<p class="muted" id="type-note" style="margin:-4px 0 10px"></p>' +
      '<label class="f">يوم الخروج</label><input type="date" id="f-start" value="' + esc(f.start) + '">' +
      '<label class="f">عدد الأيام</label>' +
      '<div class="stepper"><button id="minus">−</button><input id="f-days" type="number" inputmode="decimal" min="' + step + '" step="' + step + '" value="' + f.days + '"><button id="plus">+</button></div>' +
      '<label class="f">السبب</label><textarea id="f-reason" placeholder="اكتب سبب العطلة">' + esc(f.reason) + '</textarea>' +
      '</div>' +
      '<div class="card summary" id="summary"></div>' +
      '<button class="btn btn-primary" id="send">إرسال الطلب</button>';
    main.innerHTML = h;

    Array.prototype.forEach.call($('types').children, function (c) {
      c.onclick = function () { f.type = c.dataset.c; wRequest(); };
    });
    $('f-start').onchange = function () { f.start = this.value; preview(); };
    $('f-days').oninput = function () { f.days = Number(this.value) || 0; preview(); };
    $('f-reason').oninput = function () { f.reason = this.value; };
    $('minus').onclick = function () { f.days = Math.max(step, (Number(f.days) || 0) - step); $('f-days').value = f.days; preview(); };
    $('plus').onclick = function () { f.days = (Number(f.days) || 0) + step; $('f-days').value = f.days; preview(); };
    $('send').onclick = sendRequest;
    preview();
  }

  function currentType() {
    var f = S.form;
    return S.data.types.filter(function (t) { return t.code === f.type; })[0];
  }

  function validateForm() {
    var d = S.data, f = S.form;
    return C.validate({
      cfg: d.cfg, cal: d.calendar, type: currentType(), start: f.start, days: f.days,
      today: d.today, worker: d.me, reqs: d.requests
    });
  }

  function preview() {
    var t = currentType(), notes = [];
    if (t) {
      notes.push(t.deduct ? 'يُخصم من رصيدك السنوي' : 'لا يُخصم من رصيدك');
      if (!t.paid) notes.push('بدون أجر');
      if (t.doc) notes.push('يحتاج وثيقة تُقدَّم للإدارة');
      if (t.emergency) notes.push('طارئة: معفاة من المهلة والفترات الممنوعة');
    }
    $('type-note').textContent = notes.join(' • ');

    var v = validateForm(), h = '';
    if (v.calc && v.calc.days.length) {
      h += '<div class="row between"><span class="muted">يوم العودة</span><span class="big">' + fd(v.calc.ret, true) + (v.calc.halfReturn ? ' (بعد الظهر)' : '') + '</span></div>' +
        '<div class="kv"><span>آخر يوم عطلة</span><span>' + fd(v.calc.end, true) + '</span>' +
        (v.avail ? '<span>رصيدك المتاح يومها</span><span><b>' + num(v.avail.available) + '</b> يوم</span>' +
          '<span>بعد الطلب</span><span><b>' + num(v.avail.available - S.form.days) + '</b> يوم</span>' : '') +
        '</div>';
      var skipped = C.diffDays(S.form.start, v.calc.end) + 1 - v.calc.days.length;
      if (skipped > 0) h += '<p class="muted mt">' + skipped + ' يوم داخل الفترة لا يُحسب (راحة/عطلة رسمية/إجبارية)</p>';
    }
    v.errors.forEach(function (e) { h += '<p class="msg err">✕ ' + esc(e) + '</p>'; });
    v.warnings.forEach(function (e) { h += '<p class="msg warn">⚠ ' + esc(e) + '</p>'; });
    if (!v.errors.length) h += '<p class="msg ok">✓ الطلب جاهز للإرسال</p>';
    $('summary').innerHTML = h;
    $('send').disabled = v.errors.length > 0;
  }

  function sendRequest() {
    var f = S.form;
    if (!f.reason.trim()) { toast('اكتب سبب العطلة'); $('f-reason').focus(); return; }
    var btn = $('send');
    btn.disabled = true; btn.textContent = 'جارٍ الإرسال...';
    API.call('submitRequest', { type: f.type, reason: f.reason.trim(), start: f.start, days: f.days }).then(function (r) {
      if (!r.success) {
        $('summary').innerHTML += r.errors.map(function (e) { return '<p class="msg err">✕ ' + esc(e) + '</p>'; }).join('');
        btn.disabled = false; btn.textContent = 'إرسال الطلب';
        return;
      }
      toast('تم إرسال الطلب ' + r.id + ' ✓');
      S.form = { type: '', reason: '', start: '', days: 1 };
      S.tab = 'history';
      setData(r.data);
    }).catch(function (e) {
      toast(e.message); btn.disabled = false; btn.textContent = 'إرسال الطلب';
    });
  }

  function wHistory() {
    var d = S.data, b = d.balance;
    var h = '<div class="card"><p class="card-title">📋 طلباتي</p>';
    if (!d.requests.length) h += '<p class="empty">لم تقدّم أي طلب بعد</p>';
    d.requests.forEach(function (q) {
      var extra = q.status === 'قيد الانتظار' ? '<button class="btn btn-outline btn-sm mt cancel" data-id="' + esc(q.id) + '">إلغاء الطلب</button>' : '';
      h += reqCard(q, { unread: !q.readByWorker, extra: extra });
    });
    h += '</div>';

    var mand = C.mandatoryList(d.calendar, d.cfg).filter(function (x) { return x >= b.cycle.start && x <= b.cycle.last && x >= d.me.hire; });
    if (d.cfg.mandatoryDeduct && mand.length) {
      h += '<div class="card"><p class="card-title">📌 الأيام الإجبارية في سنتك</p>' +
        mand.map(function (x) { return '<div class="ev"><span class="dot mandatory"></span><span class="grow">' + fd(x, true) + '</span><span class="st st-mand">' + (x <= d.today ? 'مخصوم' : 'قادم') + '</span></div>'; }).join('') +
        '</div>';
    }

    if (d.settlements.length) {
      h += '<div class="card"><p class="card-title">💰 تسوياتي</p>' + d.settlements.map(settleCard).join('') + '</div>';
    }
    main.innerHTML = h;
    Array.prototype.forEach.call(main.querySelectorAll('.cancel'), function (b) {
      b.onclick = function () {
        if (!confirm('إلغاء الطلب ' + b.dataset.id + '؟')) return;
        b.disabled = true;
        API.call('cancelRequest', b.dataset.id).then(function (r) {
          if (!r.success) throw new Error(r.message);
          toast('تم إلغاء الطلب'); setData(r.data);
        }).catch(function (e) { toast(e.message); b.disabled = false; });
      };
    });
  }

  function settleCard(s, canAct) {
    var cls = s.balance < 0 ? 'red' : 'green';
    return '<div class="item">' +
      '<div class="row between"><h4>' + (canAct === true || canAct === 'show' ? esc(s.workerName) + ' — ' : '') + esc(s.kind) + '</h4>' +
      '<span class="st ' + (s.status === 'تمت المعالجة' ? 'st-ok' : 'st-pending') + '">' + esc(s.status) + '</span></div>' +
      '<div class="kv"><span>السنة</span><span>' + fd(s.from) + ' ← ' + fd(s.date) + '</span>' +
      '<span>المستحق</span><span>' + num(s.accrued) + ' يوم</span>' +
      '<span>المأخوذ</span><span>' + num(s.taken) + ' يوم</span>' +
      '<span>الرصيد</span><span class="stat ' + cls + '" style="padding:0;background:none;border:none;text-align:right"><b class="v" style="font-size:18px">' + num(s.balance) + ' يوم</b></span>' +
      (s.doneDate ? '<span>المعالجة</span><span>' + fd(s.doneDate) + ' — ' + esc(s.manager) + '</span>' : '') +
      (s.note ? '<span>ملاحظة</span><span>' + esc(s.note) + '</span>' : '') +
      '</div>' +
      (canAct === true && s.status !== 'تمت المعالجة' ? '<button class="btn btn-yellow btn-sm mt settle-do" data-id="' + esc(s.id) + '">تمت المعالجة</button>' : '') +
      '</div>';
  }

  /* =========================================================
     المسؤول
     ========================================================= */
  function absentOn(date) {
    return S.data.requests.filter(function (q) {
      return q.status === 'مقبول' && q.days.some(function (x) { return x.date === date; });
    });
  }

  function mDash() {
    var d = S.data, today = d.today;
    var pending = d.requests.filter(function (q) { return q.status === 'قيد الانتظار'; }).length;
    var talk = d.requests.filter(function (q) { return q.status === 'نقاش شفوي'; }).length;
    var abs = absentOn(today);
    var sp = d.settlements.filter(function (s) { return s.status !== 'تمت المعالجة'; }).length;
    var active = d.workers.filter(function (w) { return w.status === 'نشط'; }).length;

    var h = '<div class="card"><div class="stats four">' +
      stat('طلبات في الانتظار', pending, pending ? 'red' : '') +
      stat('نقاش شفوي', talk, '') +
      stat('غائبون اليوم', abs.length, 'pink') +
      stat('تسويات في الانتظار', sp, sp ? 'yellow' : '') +
      '</div></div>';

    h += '<div class="grid2"><div>';
    h += '<div class="card"><p class="card-title">🟢 الغائبون اليوم — ' + fd(today, true) + '</p>' +
      (abs.length ? abs.map(function (q) { return '<div class="ev"><span class="dot forbidden" style="background:var(--pink-deep)"></span><span class="grow"><b>' + esc(q.workerName) + '</b> — ' + esc(q.type) + '</span><span class="muted">يعود ' + fds(q.ret) + '</span></div>'; }).join('') : '<p class="empty">لا أحد في عطلة اليوم</p>') +
      '</div>';

    // 14 يوماً قادمة
    h += '<div class="card"><p class="card-title">📆 الأسبوعان القادمان</p><div class="days-strip">';
    for (var i = 0; i < 14; i++) {
      var dt = C.addDays(today, i), n = absentOn(dt).length, cls = '';
      if (i === 0) cls += ' today';
      if (d.cfg.maxAbsent && n >= d.cfg.maxAbsent) cls += ' over';
      if (C.isHoliday(dt, d.calendar)) cls += ' hol';
      if (C.isMandatory(dt, d.calendar)) cls += ' mand';
      if (C.rangeHit(dt, d.calendar, 'forbidden')) cls += ' forb';
      h += '<div class="dcell' + cls + '" data-d="' + dt + '">' + SHORT_DAYS[C.dow(dt)] + '<b>' + dt.slice(8) + '</b><span class="n">' + (n || '·') + '</span></div>';
    }
    h += '</div><p class="muted mt">الرقم = عدد الغائبين. أحمر = بلغ الحد (' + (d.cfg.maxAbsent || '—') + ')، أخضر = عطلة رسمية، أصفر = إجبارية، إطار أحمر = ممنوع.</p></div>';
    h += '</div><div>';

    var soon = d.workers.filter(function (w) { return w.status === 'نشط' && w.balance.daysToAnniv <= 30; })
      .sort(function (a, b) { return a.balance.daysToAnniv - b.balance.daysToAnniv; });
    if (soon.length) {
      h += '<div class="card"><p class="card-title">🎂 ذكرى دخول خلال 30 يوماً</p>' + soon.map(function (w) {
        return '<div class="ev"><span class="grow"><b>' + esc(w.name) + '</b><div class="muted">' + fd(w.balance.cycle.end) + ' (بعد ' + w.balance.daysToAnniv + ' يوم)</div></div><b style="color:' + (w.balance.remaining < 0 ? 'var(--red)' : 'var(--green)') + '">' + num(w.balance.remaining) + ' يوم</b></div>';
      }).join('') + '</div>';
    }
    h += '<div class="card"><p class="card-title">📅 أيام مهمة (60 يوماً)</p>' + upcomingEvents(60) + '</div>';
    h += '</div></div>';
    main.innerHTML = h;
    Array.prototype.forEach.call(main.querySelectorAll('.dcell'), function (c) {
      c.onclick = function () {
        var list = absentOn(c.dataset.d);
        modal(fd(c.dataset.d, true), list.length ? list.map(function (q) { return reqCard(q, { showName: true }); }).join('') : '<p class="empty">لا أحد في عطلة</p>');
      };
    });
  }

  function mRequests() {
    var d = S.data, f = S.reqFilter;
    var filters = [['open', 'تحتاج رداً'], ['ok', 'مقبولة'], ['no', 'مرفوضة'], ['all', 'الكل']];
    var list = d.requests.filter(function (q) {
      if (f === 'open') return q.status === 'قيد الانتظار' || q.status === 'نقاش شفوي';
      if (f === 'ok') return q.status === 'مقبول';
      if (f === 'no') return q.status === 'مرفوض' || q.status === 'ملغى';
      return true;
    });
    var h = '<div class="chips" id="rf">' + filters.map(function (x) {
      return '<span class="chip' + (f === x[0] ? ' on' : '') + '" data-f="' + x[0] + '">' + x[1] + '</span>';
    }).join('') + '</div>';
    if (!list.length) h += '<div class="card"><p class="empty">لا توجد طلبات</p></div>';
    h += '<div class="grid2">';
    list.forEach(function (q) {
      var extra = '';
      if (q.status === 'قيد الانتظار' || q.status === 'نقاش شفوي') {
        if (q.available != null) {
          extra += '<p class="msg ' + (q.available < q.count ? 'err' : 'ok') + '">رصيده المتاح في ذلك اليوم: ' + num(q.available) + ' يوم</p>';
        }
        if (q.conflicts && q.conflicts.names.length) {
          extra += '<p class="msg ' + (q.conflicts.over ? 'err' : 'warn') + '">' + (q.conflicts.over ? '⛔ يتجاوز الحد الأقصى للغائبين' : '⚠ غائبون في نفس الفترة') + ': ' + esc(q.conflicts.names.join('، ')) + '</p>';
        }
        if (d.me.canEdit) extra += '<button class="btn btn-primary btn-sm mt respond" data-id="' + esc(q.id) + '">الرد على الطلب</button>';
      }
      h += reqCard(q, { showName: true, unread: !q.readByManager, extra: extra });
    });
    h += '</div>';
    main.innerHTML = h;
    Array.prototype.forEach.call($('rf').children, function (c) { c.onclick = function () { S.reqFilter = c.dataset.f; mRequests(); }; });
    Array.prototype.forEach.call(main.querySelectorAll('.respond'), function (b) { b.onclick = function () { respond(b.dataset.id); }; });
  }

  function respond(id) {
    var q = S.data.requests.filter(function (x) { return x.id === id; })[0];
    modal('الرد على ' + q.workerName, reqCard(q) +
      '<label class="f">ملاحظة للعامل (اختيارية)</label><textarea id="r-note" placeholder="مثلاً: نلتقي في المكتب"></textarea>' +
      '<div class="btn-row"><button class="btn btn-green" data-s="مقبول">✓ قبول</button><button class="btn btn-red" data-s="مرفوض">✕ رفض</button><button class="btn btn-blue" data-s="نقاش شفوي">💬 نقاش</button></div>',
      function (body) {
        Array.prototype.forEach.call(body.querySelectorAll('.btn-row .btn'), function (b) {
          b.onclick = function () {
            var status = b.dataset.s;
            if (!confirm(status + ' — ' + q.workerName + '؟')) return;
            Array.prototype.forEach.call(body.querySelectorAll('.btn-row .btn'), function (x) { x.disabled = true; });
            API.call('respondRequest', id, status, $('r-note').value.trim()).then(function (r) {
              if (!r.success) { if (r.data) setData(r.data); throw new Error(r.message); }
              closeModal(); toast('تم: ' + status); setData(r.data);
            }).catch(function (e) {
              toast(e.message, 4000);
              Array.prototype.forEach.call(body.querySelectorAll('.btn-row .btn'), function (x) { x.disabled = false; });
            });
          };
        });
      });
  }

  function mWorkers() {
    var d = S.data;
    var h = '<div class="grid2">';
    d.workers.forEach(function (w) {
      var b = w.balance, pct = b.annual ? Math.max(0, Math.min(100, b.used / b.annual * 100)) : 0;
      h += '<div class="item click wk" data-id="' + esc(w.id) + '">' +
        '<div class="row between"><h4>' + esc(w.name) + ' <span class="tag">' + esc(w.id) + '</span></h4>' +
        '<b style="font-size:20px;color:' + (b.remaining < 0 ? 'var(--red)' : 'var(--pink-deep)') + '">' + num(b.remaining) + '</b></div>' +
        '<div class="muted">' + (w.status !== 'نشط' ? esc(w.status) + ' — ' : '') + 'سنته: ' + fds(b.cycle.start) + ' ← ' + fd(b.cycle.last) + '</div>' +
        '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="muted mt">مستحق ' + num(b.accrued) + ' • مأخوذ ' + num(b.used) + ' • انتظار ' + num(b.pending) + ' • من ' + b.annual + '</div>' +
        '</div>';
    });
    h += '</div>';
    main.innerHTML = h;
    Array.prototype.forEach.call(main.querySelectorAll('.wk'), function (c) { c.onclick = function () { workerDetail(c.dataset.id); }; });
  }

  function workerDetail(id) {
    var d = S.data, w = d.workers.filter(function (x) { return x.id === id; })[0], b = w.balance;
    var reqs = d.requests.filter(function (q) { return q.worker === id; });
    var sets = d.settlements.filter(function (s) { return s.worker === id; });
    var h = '<div class="card hero">' + ring(b.remaining, b.accrued, b.annual) +
      '<p class="cycle-line">دخل في <b>' + fd(w.hire) + '</b>' + (w.left ? ' — غادر في <b>' + fd(w.left) + '</b>' : '') + '</p>' +
      '<p class="cycle-line">ذكرى الدخول القادمة: <b>' + fd(b.cycle.end) + '</b> (بعد ' + b.daysToAnniv + ' يوم)</p></div>' +
      '<div class="stats">' + stat('الحق السنوي', b.annual, '') + stat('المستحق', b.accrued, 'yellow') +
      stat('المأخوذ', b.taken, 'pink') + stat('قيد الانتظار', b.pending, '') +
      stat('إجبارية مخصومة', b.mandatoryPast, '') + stat('قبل التطبيق', b.opening, '') + '</div>' +
      (w.phone ? '<a class="btn btn-outline mt" href="tel:' + esc(w.phone) + '">📞 اتصال ' + esc(w.phone) + '</a>' : '') +
      '<p class="card-title mt">الطلبات</p>' + (reqs.length ? reqs.map(function (q) { return reqCard(q); }).join('') : '<p class="empty">لا توجد طلبات</p>') +
      (sets.length ? '<p class="card-title mt">التسويات</p>' + sets.map(function (s) { return settleCard(s); }).join('') : '');
    modal(w.name, h);
  }

  function mSettle() {
    var d = S.data, canAct = d.me.canEdit ? true : 'show';
    var open = d.settlements.filter(function (s) { return s.status !== 'تمت المعالجة'; });
    var done = d.settlements.filter(function (s) { return s.status === 'تمت المعالجة'; });
    var h = '<div class="card"><p class="muted">في ذكرى دخول كل عامل أو يوم مغادرته، يحسب التطبيق رصيده بالأيام (موجب يُعوَّض، سالب يُخصم). التحويل إلى الدينار يتم خارج التطبيق، ثم اضغط «تمت المعالجة».</p></div>';
    h += '<div class="card"><p class="card-title">⏳ في الانتظار (' + open.length + ')</p>' + (open.length ? '<div class="grid2">' + open.map(function (s) { return settleCard(s, canAct); }).join('') + '</div>' : '<p class="empty">لا توجد تسويات في الانتظار</p>') + '</div>';
    h += '<div class="card"><p class="card-title">✓ تمت معالجتها (' + done.length + ')</p>' + (done.length ? '<div class="grid2">' + done.map(function (s) { return settleCard(s, 'show'); }).join('') + '</div>' : '<p class="empty">—</p>') + '</div>';
    main.innerHTML = h;
    Array.prototype.forEach.call(main.querySelectorAll('.settle-do'), function (b) {
      b.onclick = function () {
        var note = prompt('ملاحظة (اختيارية): مثلاً المبلغ أو رقم الوصل', '');
        if (note === null) return;
        b.disabled = true;
        API.call('settleDone', b.dataset.id, note).then(function (r) { toast('تمت المعالجة ✓'); setData(r.data); })
          .catch(function (e) { toast(e.message); b.disabled = false; });
      };
    });
  }

  start();
})();
