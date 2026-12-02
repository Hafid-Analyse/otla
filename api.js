/* =========================================================
   api.js — الاتصال بخادم Apps Script
   الرمز (Token) يُحفظ بعد الدخول ويُرسل مع كل طلب
   ========================================================= */
var API = (function () {
  var TOKEN_KEY = 'ik_leave_token';
  var TIMEOUT_MS = 30000;

  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) {} }

  function call(fn) {
    var args = Array.prototype.slice.call(arguments, 1);
    var url = (window.APP_CONFIG || {}).API_URL || '';
    if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) {
      return Promise.reject(new Error('رابط الخادم غير مضبوط في config.js'));
    }
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS) : null;
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ fn: fn, args: args, token: getToken() }),
      redirect: 'follow',
      signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (timer) clearTimeout(timer);
        if (res && res.ok) {
          if (fn === 'login' && res.data && res.data.success) { setToken(res.data.token); delete res.data.token; }
          return res.data;
        }
        var err = new Error((res && res.error) || 'خطأ في الخادم');
        if (res && res.error === 'auth') err.auth = true;
        throw err;
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        if (err && err.name === 'AbortError') throw new Error('انتهت مهلة الاتصال، حاول مجدداً');
        if (err instanceof TypeError) throw new Error('تعذر الاتصال بالخادم، تحقق من الإنترنت');
        throw err;
      });
  }

  return { call: call, getToken: getToken, setToken: setToken };
})();
