(function () {
  "use strict";
  var api = window.TriviaAPI;
  var el = api.el;
  var L = window.ScoresLib;
  var cfg = api.cfg;
  var $ = function (id) { return document.getElementById(id); };

  var SESSION_KEY = "trivia_admin_session";
  var FORMAT_LABELS = { regular: "Regular", brunch: "Brunch", pop_up: "Pop-up", "private": "Private" };

  var S = {
    session: null,
    scoresReady: false,
    layout: null, map: null, entries: [], skipped: [],
    review: [], decisions: {},
    index: null, teamByName: {},
    seq: 0, saving: false, countsTouched: false, lastClicked: -1,
  };

  // ============================================================
  // Small helpers
  // ============================================================
  function say(id, text) {
    var box = $(id);
    box.textContent = text || "";
    box.hidden = !text;
  }
  function clearMessages(ids) { ids.forEach(function (id) { say(id, ""); }); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function todayISO() { var d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function fmtDateTime(iso) { try { return new Date(iso).toLocaleString(); } catch (e) { return String(iso); } }

  // ============================================================
  // Login session (kept only for this browser tab)
  // ============================================================
  function loadSession() {
    try {
      var s = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return s && s.access_token ? s : null;
    } catch (e) { return null; }
  }
  function saveSession(s) {
    try {
      if (s) sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
      else sessionStorage.removeItem(SESSION_KEY);
    } catch (e) { /* storage blocked: the login just won't survive a reload */ }
  }

  function authCall(path, body) {
    return fetch(cfg.supabaseUrl + "/auth/v1/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.anonKey },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, status: res.status, data: d }; });
    });
  }
  function toSession(d, email) {
    return {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
      email: (d.user && d.user.email) || email,
    };
  }
  function login(email, password) {
    return authCall("token?grant_type=password", { email: email, password: password }).then(function (r) {
      if (!r.ok) {
        var code = r.data && (r.data.error_code || r.data.code);
        if (code === "email_not_confirmed") {
          throw new Error("That account's email isn't confirmed yet. In Supabase (Authentication > Users), delete it and create it again with \"Auto Confirm User\" ticked.");
        }
        throw new Error(r.status === 400 ? "Wrong email or password." : "Could not log in (error " + r.status + ").");
      }
      S.session = toSession(r.data, email);
      saveSession(S.session);
    });
  }
  var refreshing = null;   // if several requests find the login expired at once, they share ONE refresh
  function refreshSession() {
    if (refreshing) return refreshing;
    if (!S.session || !S.session.refresh_token) return Promise.reject(new Error("expired"));
    refreshing = authCall("token?grant_type=refresh_token", { refresh_token: S.session.refresh_token }).then(function (r) {
      if (!r.ok) throw new Error("expired");
      S.session = toSession(r.data, S.session.email);
      saveSession(S.session);
    }).then(function () { refreshing = null; }, function (e) { refreshing = null; throw e; });
    return refreshing;
  }
  function ensureFresh() {
    if (!S.session) return Promise.reject(new Error("expired"));
    if (S.session.expires_at - 60 > Date.now() / 1000) return Promise.resolve();
    return refreshSession();
  }

  function rawRpc(fn, args) {
    return fetch(cfg.supabaseUrl + "/rest/v1/rpc/" + fn, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.anonKey, Authorization: "Bearer " + S.session.access_token },
      body: JSON.stringify(args || {}),
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (d) { return { ok: res.ok, status: res.status, data: d }; });
    });
  }

  /** Calls an admin database function. Throws Error(message) with a person-friendly message. */
  function arpc(fn, args) {
    return ensureFresh()
      .then(function () { return rawRpc(fn, args); })
      .then(function (r) {
        if (r.status === 401) return refreshSession().then(function () { return rawRpc(fn, args); });
        return r;
      })
      .then(function (r) {
        if (r.status === 416) return [];
        if (!r.ok) {
          var raw = (r.data && (r.data.message || r.data.msg)) || ("Server error " + r.status);
          var e = new Error(String(raw).replace(/^[a-z_]+: /, ""));
          e.raw = String(raw);
          throw e;
        }
        return Array.isArray(r) ? r : r.data;
      }, function (e) {
        if (e && e.message === "expired") { signOut("Your session ended. Please log in again."); throw new Error("Session ended"); }
        if (e && e.name === "TypeError") throw new Error("Couldn't reach the server. Check the internet connection and try again.");
        throw e;
      });
  }

  /** Like arpc(), but for lists that might pass 1000 rows (the API returns at most 1000 per request). */
  function arpcAll(fn, args) {
    var PAGE = 1000, all = [], prevFirst = null;
    function page(n) {
      return arpc(fn + "?limit=" + PAGE + "&offset=" + n * PAGE, args).then(function (rows) {
        var first = rows.length ? JSON.stringify(rows[0]) : null;
        if (n > 0 && first !== null && first === prevFirst) return all;     // offset ignored: don't loop
        prevFirst = first;
        all = all.concat(rows);
        return rows.length === PAGE && n < 99 ? page(n + 1) : all;
      });
    }
    return page(0);
  }

  // ============================================================
  // Screens: boot / login / app
  // ============================================================
  function showLogin(message) {
    $("boot").hidden = true;
    $("app").hidden = true;
    $("login").hidden = false;
    say("login-error", message || "");
  }
  function showApp() {
    $("boot").hidden = true;
    $("login").hidden = true;
    $("app").hidden = false;
    $("who").textContent = S.session ? S.session.email : "";
  }
  function signOut(message) {
    S.session = null;
    saveSession(null);
    S.index = null;
    showLogin(message || "");
  }

  function enterApp() {
    return arpc("admin_get_token").then(function (rows) {
      showApp();
      renderQR(rows[0]);
    }).catch(function (e) {
      if (e.message === "Session ended") return;
      var notAdmin = e.message === "admins only";
      signOut(notAdmin ? "That account isn't set up as an admin." : e.message);
    });
  }

  // ============================================================
  // Tabs
  // ============================================================
  function showTab(name) {
    ["qr", "scores", "history", "emails"].forEach(function (t) { $("tab-" + t).hidden = t !== name; });
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (b) {
      b.className = "tab" + (b.getAttribute("data-tab") === name ? " active" : "");
    });
    if (name === "qr") loadQR();
    if (name === "scores") initScores();
    if (name === "history") loadHistory();
    if (name === "emails") loadContacts();
  }

  // ============================================================
  // QR code tab
  // ============================================================
  function drawQR(text) {
    var qr = window.QRCodeLib.make(text);
    var quiet = 4;
    var cells = qr.size + quiet * 2;
    var scale = Math.max(4, Math.floor(480 / cells));
    var canvas = $("qr-canvas");
    canvas.width = canvas.height = cells * scale;
    var ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000";
    for (var r = 0; r < qr.size; r++) {
      for (var c = 0; c < qr.size; c++) {
        if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }

  function renderQR(tok) {
    var base = String(cfg.siteUrl || window.location.origin).replace(/\/$/, "") + (cfg.base || "");
    var url = base + "/join/?t=" + encodeURIComponent(tok.token);
    drawQR(url);
    $("qr-link").value = url;
    $("qr-caption").textContent = "Scan to join Bravo Trivia Night! (code " + tok.token + ")";
    $("qr-expiry").textContent = "This code stops working " + fmtDateTime(tok.expires_at) + ".";
    say("qr-error", "");
  }

  function loadQR() {
    return arpc("admin_get_token").then(function (rows) { renderQR(rows[0]); })
      .catch(function (e) { say("qr-error", e.message); });
  }

  // ============================================================
  // Scores tab: event details
  // ============================================================
  function readEvent() {
    var drag = $("ev-drag").checked;
    return {
      event_date: $("ev-date").value,
      theme: $("ev-theme").value.trim(),
      format: $("ev-format").value,
      start_slot: $("ev-slot").value,
      has_drag: drag,
      performer: drag ? $("ev-performer").value.trim() : "",
      host: $("ev-host").value.trim(),
      ticketed: $("ev-ticketed").checked,
      sold_out: $("ev-soldout").checked,
      headcount: $("ev-headcount").value,
      headcount_estimated: $("ev-estimated").checked,
      counts_for_leaderboard: $("ev-counts").checked,
      notes: $("ev-notes").value.trim(),
    };
  }

  function syncCounts() {
    var regular = $("ev-format").value === "regular";
    if (!S.countsTouched) $("ev-counts").checked = regular;
    $("ev-counts-hint").textContent = regular ? "" : " Brunches, pop-ups and private events don't count unless you tick this.";
  }

  function loadThemes() {
    api.rpc("get_recent_events", { p_limit: 100 }).then(function (rows) {
      var seen = {}, list = $("theme-list");
      list.textContent = "";
      rows.forEach(function (r) {
        if (r.theme && !seen[r.theme.toLowerCase()]) {
          seen[r.theme.toLowerCase()] = true;
          var o = document.createElement("option");
          o.value = r.theme;
          list.appendChild(o);
        }
      });
    }).catch(function () { /* suggestions are optional */ });
  }

  // ============================================================
  // Scores tab: reading the file and choosing columns
  // ============================================================
  function resetImport() {
    S.layout = null; S.entries = []; S.review = []; S.seq++;
    $("mapping").hidden = true;
    $("review-card").hidden = true;
  }

  function onText() {
    clearMessages(["parse-error", "import-ok", "import-error"]);
    var text = $("paste").value;
    if (!text.trim()) { resetImport(); return; }
    var rows = L.parseDelimited(text);
    if (!rows.length) { resetImport(); say("parse-error", "Couldn't find any rows in that."); return; }
    S.rows = rows;
    useLayout(L.guessLayout(rows));
  }

  function useLayout(layout) {
    S.layout = layout;
    S.map = { teamCol: layout.teamCol, mode: layout.mode, totalCol: layout.totalCol, sumCols: layout.sumCols.slice() };
    renderMapping();
    refreshEntries();
  }

  function colLabel(i) { return (S.layout.header[i] || "Column " + (i + 1)); }

  function renderMapping() {
    var lay = S.layout, map = S.map, i;
    $("mapping").hidden = false;
    $("map-header").checked = lay.hasHeader;

    var team = $("map-team"), total = $("map-total"), sums = $("map-sum");
    team.textContent = ""; total.textContent = ""; sums.textContent = "";
    for (i = 0; i < lay.width; i++) {
      var o1 = el("option", "", colLabel(i)); o1.value = String(i); team.appendChild(o1);
      var o2 = el("option", "", colLabel(i)); o2.value = String(i); total.appendChild(o2);
    }
    team.value = String(map.teamCol);
    total.value = String(map.totalCol >= 0 ? map.totalCol : (lay.numericCols[0] || 0));

    document.querySelector('input[name="map-mode"][value="' + map.mode + '"]').checked = true;
    for (i = 0; i < lay.width; i++) {
      var label = el("label", "inline");
      var cb = document.createElement("input");
      cb.type = "checkbox"; cb.value = String(i); cb.checked = map.sumCols.indexOf(i) !== -1;
      cb.addEventListener("change", readMapping);
      label.appendChild(cb);
      label.appendChild(document.createTextNode(" " + colLabel(i)));
      sums.appendChild(label);
    }

    var note;
    if (!lay.numericCols.length) note = "I couldn't find a column of numbers. Pick the points column below.";
    else if (map.mode === "total") note = "Using \"" + colLabel(map.totalCol) + "\" as each team's total.";
    else note = "No total column found, so I'm adding up: " + map.sumCols.map(colLabel).join(", ") + ".";
    $("mapping-note").textContent = note + (lay.hasHeader ? "" : " (No header row detected.)");
  }

  function readMapping() {
    var sumCols = [];
    Array.prototype.forEach.call($("map-sum").querySelectorAll("input"), function (cb) { if (cb.checked) sumCols.push(Number(cb.value)); });
    S.map = {
      teamCol: Number($("map-team").value),
      mode: document.querySelector('input[name="map-mode"]:checked').value,
      totalCol: Number($("map-total").value),
      sumCols: sumCols,
    };
    refreshEntries();
  }

  // ============================================================
  // Scores tab: matching names to teams
  // ============================================================
  function ensureIndex() {
    if (S.index) return Promise.resolve(S.index);
    return arpcAll("admin_list_team_names").then(function (list) {
      S.index = L.buildIndex(list);
      S.teamByName = {};
      var dl = $("all-teams");
      dl.textContent = "";
      list.forEach(function (r) {
        if (!r.is_current) return;
        S.teamByName[r.name.toLowerCase()] = { team_id: r.team_id, team_name: r.name };
        var o = document.createElement("option");
        o.value = r.name;
        dl.appendChild(o);
      });
      return S.index;
    });
  }

  function isNameIssue(msg) { return msg.indexOf("team name") !== -1 || msg.indexOf("Name is longer") !== -1; }

  function refreshEntries() {
    clearMessages(["import-ok", "import-error", "bulk-msg"]);
    S.lastClicked = -1;
    var res = L.buildEntries(S.layout, S.map);
    S.entries = res.entries;
    S.skipped = res.skipped;
    var mine = ++S.seq;

    if (!S.entries.length) {
      S.review = [];
      $("review-card").hidden = true;
      say("parse-error", "No scores found with those settings. Check the columns above.");
      return;
    }
    say("parse-error", "");
    $("review-card").hidden = false;

    Promise.all([ensureIndex(), arpc("admin_match_names", { p_names: S.entries.map(function (e) { return e.name; }) })])
      .then(function (res2) {
        if (mine !== S.seq) return;   // the file or columns changed while we were asking
        var exact = {};
        res2[1].forEach(function (m) { exact[m.idx - 1] = m; });
        S.review = S.entries.map(function (e, i) {
          var rec = {
            entry: e, state: "unresolved", teamId: null, teamName: "", exact: null, suggestions: [],
            nameIssues: e.issues.filter(isNameIssue),
            pointsIssue: e.issues.filter(function (m) { return !isNameIssue(m); })[0] || "",
            pickMsg: "", selected: false,
          };
          if (exact[i] && e.name) {
            rec.exact = { team_id: exact[i].team_id, team_name: exact[i].team_name };
            rec.state = "matched"; rec.teamId = rec.exact.team_id; rec.teamName = rec.exact.team_name;
          } else if (e.name) {
            rec.suggestions = L.suggest(e.name, S.index, 3);
          }
          var d = S.decisions[L.normalizeKey(e.name)];
          if (d) {
            rec.state = d.state === "team" ? "matched" : d.state;
            if (d.state === "team") { rec.teamId = d.teamId; rec.teamName = d.teamName; }
          }
          return rec;
        });
        renderReview();
      })
      .catch(function (e) { if (e.message !== "Session ended") say("import-error", e.message); });
  }

  function remember(rec, state, team) {
    var key = L.normalizeKey(rec.entry.name);
    rec.pickMsg = "";
    if (state === "team") {
      rec.state = "matched"; rec.teamId = team.team_id; rec.teamName = team.team_name;
      S.decisions[key] = { state: "team", teamId: team.team_id, teamName: team.team_name };
    } else if (state === "new" || state === "skip") {
      rec.state = state; rec.teamId = null; rec.teamName = "";
      S.decisions[key] = { state: state };
    } else {
      rec.state = "unresolved"; rec.teamId = null; rec.teamName = "";
      delete S.decisions[key];
    }
  }

  function onChoose(i, value) {
    var rec = S.review[i];
    if (value === "new" || value === "skip") remember(rec, value);
    else if (value.indexOf("t:") === 0) {
      var id = value.slice(2), name = "";
      if (rec.teamId === id) name = rec.teamName;
      rec.suggestions.forEach(function (s) { if (s.team_id === id) name = s.team_name; });
      remember(rec, "team", { team_id: id, team_name: name });
    } else remember(rec, "unresolved");
    renderReview();
  }

  function onPick(i, text) {
    var rec = S.review[i], t = S.teamByName[text.trim().toLowerCase()];
    if (t) remember(rec, "team", t);
    else rec.pickMsg = text.trim() ? "No team with exactly that name." : "";
    renderReview();
  }

  // ============================================================
  // Scores tab: the review table
  // ============================================================
  function nameCanBeNew(rec) { return !!rec.entry.name && !rec.exact && rec.nameIssues.length === 0; }

  function teamCell(rec, i) {
    var td = el("td", "teamcell");
    var sel = el("select", "team-select");
    sel.setAttribute("aria-label", "Team for row " + rec.entry.line);
    function opt(value, text) { var o = el("option", "", text); o.value = value; sel.appendChild(o); }
    if (rec.state === "unresolved") opt("", "-- choose --");
    if (rec.teamId) opt("t:" + rec.teamId, (rec.exact && rec.exact.team_id === rec.teamId ? "\u2713 " : "\u2192 ") + rec.teamName);
    rec.suggestions.forEach(function (s) {
      if (s.team_id === rec.teamId) return;
      opt("t:" + s.team_id, "\u2248 " + s.team_name + (s.matched_on !== s.team_name ? " (was " + s.matched_on + ")" : ""));
    });
    if (nameCanBeNew(rec)) opt("new", "+ New team: " + rec.entry.name);
    opt("skip", "Skip this row");
    sel.value = rec.state === "matched" ? "t:" + rec.teamId : rec.state === "new" ? "new" : rec.state === "skip" ? "skip" : "";
    sel.addEventListener("change", function () { onChoose(i, sel.value); });
    td.appendChild(sel);

    var pick = el("input", "pick");
    pick.type = "text";
    pick.setAttribute("list", "all-teams");
    pick.setAttribute("placeholder", "or type another team's exact name");
    pick.setAttribute("aria-label", "Pick a different team for row " + rec.entry.line);
    pick.addEventListener("change", function () { onPick(i, pick.value); });
    td.appendChild(pick);
    if (rec.pickMsg) td.appendChild(el("div", "rowmsg bad", rec.pickMsg));
    return td;
  }

  // ---------- multi-select ----------
  function selectCell(rec, i) {
    var td = el("td", "num selcell");
    var label = el("label", "selrow");
    var cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!rec.selected;
    cb.setAttribute("aria-label", "Select row " + rec.entry.line);
    cb.addEventListener("click", function (ev) { onSelectClick(i, cb.checked, ev.shiftKey); });
    label.appendChild(cb);
    label.appendChild(el("span", "rownum", String(rec.entry.line)));
    td.appendChild(label);
    return td;
  }

  function onSelectClick(i, checked, shift) {
    var from = shift && S.lastClicked >= 0 ? Math.min(S.lastClicked, i) : i;
    var to = shift && S.lastClicked >= 0 ? Math.max(S.lastClicked, i) : i;
    for (var k = from; k <= to; k++) S.review[k].selected = checked;
    S.lastClicked = i;
    syncSelectionUI();
  }

  /** Updates checkboxes, row highlighting, the count, and which bulk buttons are enabled. */
  function syncSelectionUI() {
    var rowEls = $("review-rows").children, n = 0;
    S.review.forEach(function (rec, i) {
      if (rec.selected) n++;
      var tr = rowEls[i];
      if (!tr) return;
      var cb = tr.querySelector(".selcell input");
      if (cb) cb.checked = !!rec.selected;
      tr.classList.toggle("selected", !!rec.selected);
    });
    $("sel-count").textContent = n + " selected";
    $("bulk-new").disabled = n === 0;
    $("bulk-skip").disabled = n === 0;
  }

  function selectWhere(test) {
    S.review.forEach(function (rec) { rec.selected = test(rec); });
    S.lastClicked = -1;
    say("bulk-msg", "");
    syncSelectionUI();
  }

  /** Applies "new" or "skip" to every selected row. Rows that can't become new teams are left as they were. */
  function applyBulk(state) {
    var changed = 0, left = 0;
    S.review.forEach(function (rec) {
      if (!rec.selected) return;
      if (state === "new" && !nameCanBeNew(rec)) { left++; return; }
      remember(rec, state);
      changed++;
    });
    S.review.forEach(function (rec) { rec.selected = false; });
    S.lastClicked = -1;
    renderReview();
    var msg = changed + (state === "new" ? " row" + (changed === 1 ? "" : "s") + " set to create new teams." : " row" + (changed === 1 ? "" : "s") + " skipped.");
    if (left) msg += " " + left + " selected row" + (left === 1 ? " was" : "s were") + " left alone because " + (left === 1 ? "it already matches" : "they already match") + " an existing team or " + (left === 1 ? "has" : "have") + " a name problem.";
    say("bulk-msg", msg);
  }

  function renderReview() {
    var tbody = $("review-rows");
    tbody.textContent = "";
    S.review.forEach(function (rec, i) {
      var tr = el("tr", "state-" + rec.state);
      tr.setAttribute("data-row", String(i));
      tr.appendChild(selectCell(rec, i));

      var src = el("td", "src");
      src.appendChild(el("div", "", rec.entry.rawName || "(blank)"));
      rec.nameIssues.forEach(function (m) { src.appendChild(el("div", "rowmsg bad", m)); });
      src.appendChild(el("div", "rowmsg dupmsg"));
      tr.appendChild(src);

      tr.appendChild(teamCell(rec, i));

      var pts = el("td", "num");
      var inp = el("input", "pts");
      inp.type = "text"; inp.inputMode = "numeric"; inp.size = 5;
      inp.value = isNaN(rec.entry.points) ? "" : String(rec.entry.points);
      inp.setAttribute("aria-label", "Points for row " + rec.entry.line);
      inp.addEventListener("input", function () { onPoints(i, inp.value, pts); });
      pts.appendChild(inp);
      pts.appendChild(el("div", "rowmsg bad pmsg", rec.pointsIssue));
      tr.appendChild(pts);
      tbody.appendChild(tr);
    });
    $("bulk").hidden = S.review.length === 0;
    syncSelectionUI();
    analyze();
  }

  function onPoints(i, text, cell) {
    var rec = S.review[i], n = L.toNumber(text), msg = "";
    if (isNaN(n)) msg = "Needs a number";
    else if (n !== Math.round(n)) msg = "Whole numbers only";
    else if (n < 0) msg = "Can't be negative";
    rec.pointsIssue = msg;
    rec.entry.points = msg ? NaN : n;
    var m = cell.querySelector(".pmsg");
    m.textContent = msg;
    analyze();
  }

  /** Recomputes the summary, the list of things blocking a save, and the Save button. */
  function analyze() {
    var active = 0, matched = 0, created = 0, skipped = 0, unresolved = 0, total = 0, top = null;
    var bad = 0, dupGroups = {}, dupRows = 0;

    S.review.forEach(function (rec, i) {
      if (rec.state === "skip") { skipped++; return; }
      if (rec.state === "unresolved") { unresolved++; return; }
      active++;
      if (rec.state === "matched") matched++; else created++;
      if (rec.nameIssues.length || rec.pointsIssue) bad++;
      else {
        total += rec.entry.points;
        var label = rec.state === "matched" ? rec.teamName : rec.entry.name;
        if (!top || rec.entry.points > top.points) top = { name: label, points: rec.entry.points };
      }
      var key = rec.state === "matched" ? "t:" + rec.teamId : "n:" + L.normalizeKey(rec.entry.name);
      (dupGroups[key] = dupGroups[key] || []).push(i);
    });
    var rowEls = $("review-rows").children;
    Object.keys(dupGroups).forEach(function (k) {
      var g = dupGroups[k];
      if (g.length < 2) return;
      g.forEach(function (i) {
        dupRows++;
        var others = g.filter(function (x) { return x !== i; }).map(function (x) { return S.review[x].entry.line; });
        var m = rowEls[i] && rowEls[i].querySelector(".dupmsg");
        if (m) { m.textContent = "Same team as row " + others.join(", "); m.className = "rowmsg dupmsg bad"; }
      });
    });
    Array.prototype.forEach.call(rowEls, function (tr, i) {
      var m = tr.querySelector(".dupmsg");
      var inDup = Object.keys(dupGroups).some(function (k) { return dupGroups[k].length > 1 && dupGroups[k].indexOf(i) !== -1; });
      if (m && !inDup) { m.textContent = ""; }
    });

    var parts = [active + " team" + (active === 1 ? "" : "s") + " to save (" + matched + " matched, " + created + " new)"];
    if (skipped) parts.push(skipped + " skipped");
    if (unresolved) parts.push(unresolved + " still need a decision");
    var text = parts.join(", ") + ". Total points: " + total + ".";
    if (top) text += " Top score: " + top.name + " with " + top.points + ".";
    if (S.skipped.length) text += " Ignored summary row" + (S.skipped.length === 1 ? "" : "s") + ": " +
      S.skipped.map(function (s) { return "\"" + s.name + "\" (row " + s.line + ")"; }).join(", ") + ".";
    $("summary").textContent = text;

    var blockers = [];
    if (unresolved) blockers.push(unresolved + " row" + (unresolved === 1 ? " needs" : "s need") + " a team choice (match it, create a new team, or skip it).");
    if (bad) blockers.push(bad + " row" + (bad === 1 ? " has" : "s have") + " a problem with the name or points (see the red text).");
    if (dupRows) blockers.push("The same team appears more than once. Skip or fix the extra rows.");
    if (!$("ev-date").value) blockers.push("Pick the date of the night (step 1).");
    if (!active && !unresolved) blockers.push("Nothing to save yet.");
    var ul = $("blockers");
    ul.textContent = "";
    blockers.forEach(function (b) { ul.appendChild(el("li", "", b)); });
    ul.hidden = blockers.length === 0;
    $("confirm").disabled = blockers.length > 0 || S.saving;
    S.stats = { active: active, created: created, total: total };
  }

  // ============================================================
  // Scores tab: saving
  // ============================================================
  function save() {
    if (S.saving) return;
    var ev = readEvent();
    var rows = [];
    S.review.forEach(function (rec) {
      if (rec.state === "skip" || rec.state === "unresolved") return;
      rows.push({
        team_id: rec.state === "matched" ? rec.teamId : null,
        new_name: rec.state === "new" ? rec.entry.name : null,
        points: rec.entry.points,
      });
    });
    var msg = "Save " + rows.length + " teams (" + S.stats.total + " points) for " + api.fmtDate(ev.event_date) +
      (ev.theme ? " - " + ev.theme : "") + "?";
    if (S.stats.created) msg += "\n" + S.stats.created + " new team" + (S.stats.created === 1 ? "" : "s") + " will be created.";
    if (!ev.counts_for_leaderboard) msg += "\nThis night will NOT count toward the leaderboard.";
    if (!window.confirm(msg)) return;

    S.saving = true;
    $("confirm").disabled = true;
    clearMessages(["import-ok", "import-error"]);
    arpc("admin_import_event", { p_event: ev, p_rows: rows }).then(function (r) {
      var box = $("import-ok");
      box.textContent = "Saved! " + r.teams + " team" + (r.teams === 1 ? "" : "s") + " recorded" +
        (r.created_teams ? " (" + r.created_teams + " new)" : "") + ". Teams can rename themselves for about a week. ";
      var a = el("a", "", "See the leaderboard");
      a.href = (cfg.base || "") + "/";
      box.appendChild(a);
      box.hidden = false;
      $("paste").value = "";
      $("file").value = "";
      resetImport();
      S.decisions = {};
      S.index = null;
    }).catch(function (e) {
      if (e.message !== "Session ended") say("import-error", e.message);
    }).then(function () { S.saving = false; if (S.review.length) analyze(); });
  }

  // ============================================================
  // History tab
  // ============================================================
  function loadHistory() {
    clearMessages(["history-msg", "history-error"]);
    return arpc("admin_recent_batches", { p_limit: 20 }).then(function (rows) {
      var tbody = $("history-rows");
      tbody.textContent = "";
      $("history-empty").hidden = rows.length > 0;
      rows.forEach(function (b) {
        var tr = el("tr", b.undone_at ? "undone" : "");
        tr.appendChild(el("td", "", api.fmtDate(b.event_date) + (b.theme ? " - " + b.theme : "")));
        tr.appendChild(el("td", "", FORMAT_LABELS[b.format] || b.format));
        tr.appendChild(el("td", "num", String(b.teams)));
        tr.appendChild(el("td", "", fmtDateTime(b.created_at)));
        var act = el("td", "");
        if (b.undone_at) act.textContent = "undone";
        else {
          var btn = el("button", "small", "Undo");
          btn.type = "button";
          btn.addEventListener("click", function () { undo(b); });
          act.appendChild(btn);
        }
        tr.appendChild(act);
        tbody.appendChild(tr);
      });
    }).catch(function (e) { if (e.message !== "Session ended") say("history-error", e.message); });
  }

  function undo(b) {
    var what = api.fmtDate(b.event_date) + (b.theme ? " - " + b.theme : "");
    if (!window.confirm("Undo the scores for " + what + "?\n\nIts " + b.teams + " scores are removed and the leaderboard goes back to how it was.")) return;
    clearMessages(["history-msg", "history-error"]);
    arpc("admin_undo_batch", { p_batch_id: b.batch_id }).then(function (r) {
      S.index = null;
      return loadHistory().then(function () {
        say("history-msg", "Undone. " + r.scores_removed + " score" + (r.scores_removed === 1 ? "" : "s") + " removed" +
          (r.teams_removed ? " and " + r.teams_removed + " new team" + (r.teams_removed === 1 ? "" : "s") + " deleted" : "") + ".");
      });
    }).catch(function (e) { if (e.message !== "Session ended") say("history-error", e.message); });
  }

  // ============================================================
  // Emails tab: download the ENCRYPTED contact list
  // ============================================================
  function csvField(v) {
    var t = String(v == null ? "" : v);
    return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }

  /** ciphertext,team,signed_up  (the decrypt script reads exactly this layout) */
  function contactsCsv(rows) {
    var lines = ["ciphertext,team,signed_up"];
    rows.forEach(function (r) { lines.push([csvField(r.ciphertext), csvField(r.team || ""), csvField(r.signed_up || "")].join(",")); });
    return lines.join("\r\n") + "\r\n";
  }

  function loadContacts() {
    say("export-error", "");
    return arpc("admin_contact_counts").then(function (c) {
      var n = function (x) { return Number(x || 0).toLocaleString(); };
      $("contact-counts").textContent = n(c.players) + " players have signed up. " + n(c.contactable) +
        " opted in to emails and haven't unsubscribed (they'll be in the list). " + n(c.unsubscribed) + " unsubscribed.";
      $("export-btn").disabled = !Number(c.contactable);
      $("last-export").textContent = c.last_export_at
        ? "Last download: " + fmtDateTime(c.last_export_at) + (c.last_export_by ? " by " + c.last_export_by : "") +
          " (" + n(c.last_export_rows) + " addresses)."
        : "Nobody has downloaded the list yet.";
    }).catch(function (e) { if (e.message !== "Session ended") say("export-error", e.message); });
  }

  function downloadContacts() {
    var btn = $("export-btn");
    btn.disabled = true;
    say("export-error", "");
    say("export-ok", "");
    arpc("admin_export_contacts").then(function (rows) {
      var name = "trivia-contacts-ENCRYPTED-" + todayISO() + ".csv";
      var blob = new Blob([contactsCsv(rows)], { type: "text/csv" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      say("export-ok", "Downloaded " + rows.length.toLocaleString() + " encrypted address" + (rows.length === 1 ? "" : "es") +
        " as " + name + ". Decrypt it on your own computer (steps below).");
    }).catch(function (e) {
      if (e.message !== "Session ended") say("export-error", e.message);
    }).then(function () { return loadContacts(); });
  }

  // ============================================================
  // Wiring
  // ============================================================
  function initScores() {
    if (S.scoresReady) return;
    S.scoresReady = true;
    $("ev-date").value = todayISO();
    syncCounts();
    loadThemes();
  }

  function wire() {
    $("login").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var btn = $("login-submit");
      btn.disabled = true;
      say("login-error", "");
      login($("login-email").value.trim(), $("login-password").value)
        .then(function () { $("login-password").value = ""; return enterApp(); })
        .catch(function (e) { say("login-error", e.message); })
        .then(function () { btn.disabled = false; });
    });
    $("logout").addEventListener("click", function () { signOut(""); });

    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (b) {
      b.addEventListener("click", function () { showTab(b.getAttribute("data-tab")); });
    });

    // QR tab
    $("copy-link").addEventListener("click", function () {
      var btn = $("copy-link"), url = $("qr-link").value;
      var done = function () { btn.textContent = "Copied!"; setTimeout(function () { btn.textContent = "Copy link"; }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { $("qr-link").select(); });
      else { $("qr-link").select(); }
    });
    $("qr-full").addEventListener("click", function () {
      var st = $("qr-stage");
      var fn = st.requestFullscreen || st.webkitRequestFullscreen;
      if (fn) fn.call(st);
    });
    $("qr-print").addEventListener("click", function () { window.print(); });
    $("qr-new").addEventListener("click", function () {
      if (!window.confirm("Make a new code? The current QR code stops working immediately.")) return;
      arpc("admin_mint_token", { p_hours: 24 }).then(loadQR)
        .catch(function (e) { if (e.message !== "Session ended") say("qr-error", e.message); });
    });

    // Emails tab
    $("export-btn").addEventListener("click", downloadContacts);

    // Scores tab
    $("ev-format").addEventListener("change", syncCounts);
    $("ev-counts").addEventListener("change", function () { S.countsTouched = true; });
    $("ev-date").addEventListener("change", function () { if (S.review.length) analyze(); });
    $("file").addEventListener("change", function () {
      var f = $("file").files[0];
      if (!f) return;
      f.text().then(function (t) { $("paste").value = t; onText(); });
    });
    var timer = null;
    $("paste").addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(onText, 250); });

    $("map-header").addEventListener("change", function () {
      useLayout(L.guessLayout(S.rows, { hasHeader: $("map-header").checked }));
    });
    $("map-team").addEventListener("change", readMapping);
    $("map-total").addEventListener("change", function () {
      document.querySelector('input[name="map-mode"][value="total"]').checked = true;
      readMapping();
    });
    Array.prototype.forEach.call(document.querySelectorAll('input[name="map-mode"]'), function (r) { r.addEventListener("change", readMapping); });

    $("sel-unmatched").addEventListener("click", function () { selectWhere(function (r) { return r.state === "unresolved"; }); });
    $("sel-none").addEventListener("click", function () { selectWhere(function () { return false; }); });
    $("bulk-new").addEventListener("click", function () { applyBulk("new"); });
    $("bulk-skip").addEventListener("click", function () { applyBulk("skip"); });
    $("confirm").addEventListener("click", save);
  }

  function boot() {
    var missing = [];
    if (!window.QRCodeLib) missing.push("qrcode.js");
    if (!window.ScoresLib) missing.push("scores-lib.js");
    if (missing.length) {
      $("boot").textContent = "Part of this page didn't load: " + missing.join(", ") +
        ". Check that the file(s) are in assets/js/ and pushed to GitHub, then hard-refresh (Ctrl+Shift+R).";
      $("boot").className = "status error";
      return;
    }
    if (!api.configured()) {
      $("boot").textContent = "This site isn't connected yet: add the Supabase anon key to _config.yml.";
      $("boot").className = "status error";
      return;
    }
    wire();
    S.session = loadSession();
    if (!S.session) { showLogin(""); return; }
    enterApp();
  }

  boot();
})();
