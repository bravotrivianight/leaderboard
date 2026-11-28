/* Tiny helper shared by every page. Talks to Supabase using only the PUBLIC anon key.
   Team names and emails are always put on the page with textContent, never innerHTML,
   so something like "<script>" is shown as plain text. */
(function () {
  "use strict";
  var cfg = window.TRIVIA || {};

  function configured() {
    return !!cfg.anonKey && cfg.anonKey.indexOf("PASTE") !== 0 && !!cfg.supabaseUrl;
  }

  function headers() {
    var h = { "Content-Type": "application/json", apikey: cfg.anonKey };
    // Legacy anon keys are JWTs and also go in Authorization; newer publishable keys do not.
    if (String(cfg.anonKey).indexOf("eyJ") === 0) h.Authorization = "Bearer " + cfg.anonKey;
    return h;
  }

  /** Calls a public database function: rpc("get_leaderboard", {p_since: null}) */
  function rpc(fn, args) {
    return fetch(cfg.supabaseUrl + "/rest/v1/rpc/" + fn, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(args || {}),
    }).then(function (res) {
      if (!res.ok) throw new Error(fn + " failed with HTTP " + res.status);
      return res.json();
    });
  }

  /** Calls a server function (signup, join, rename...). Resolves {status, data} even for 4xx/5xx. */
  function callFunction(name, opts) {
    opts = opts || {};
    var url = cfg.supabaseUrl + "/functions/v1/" + name;
    if (opts.query) url += "?" + new URLSearchParams(opts.query).toString();
    var init = { method: opts.body ? "POST" : "GET" };
    if (opts.body) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(opts.body);
    }
    return fetch(url, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data || {} };
      });
    });
  }

  /** "2026-12-03" -> "Dec 3, 2026" without timezone shifting the day. */
  function fmtDate(iso) {
    var p = String(iso || "").split("-");
    if (p.length !== 3) return String(iso || "");
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  /** Builds an element: el("td", "team", "text") */
  function el(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  window.TriviaAPI = {
    cfg: cfg, configured: configured, rpc: rpc, callFunction: callFunction, fmtDate: fmtDate, el: el,
  };
})();
