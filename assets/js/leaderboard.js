(function () {
  "use strict";
  var api = window.TriviaAPI;
  var el = api.el;
  var $ = function (id) { return document.getElementById(id); };

  var PAGE_SIZE = 50;       // rows shown before "show all"
  var SEARCH_LIMIT = 200;   // max rows while searching
  var NO_SCORES = "No scores yet! Come play trivia and be the first on the board.";
  var NOT_FOUND = "No team found with that name. Check the spelling!";
  var state = { rows: [], events: [], waiting: [], showAll: false };

  function setStatus(msg, kind) {
    var s = $("status");
    s.textContent = msg || "";
    s.className = "status" + (kind ? " " + kind : "");
    s.hidden = !msg;
  }

  function fillSeasons(seasons) {
    var sel = $("season");
    sel.textContent = "";
    var all = el("option", "", "All time");
    all.value = "";
    sel.appendChild(all);
    seasons.forEach(function (s) {
      var o = el("option", "", s.name + " (since " + api.fmtDate(s.starts_on) + ")");
      o.value = s.starts_on;
      sel.appendChild(o);
    });
    $("season-wrap").hidden = seasons.length === 0;
  }

  function fillNights() {
    var since = $("season").value;
    var sel = $("night");
    sel.textContent = "";
    var latest = el("option", "", "Latest night");
    latest.value = "";
    sel.appendChild(latest);
    state.events
      .filter(function (e) { return !since || e.event_date >= since; })
      .forEach(function (e) {
        var o = el("option", "", api.fmtDate(e.event_date) + (e.theme ? " - " + e.theme : ""));
        o.value = e.event_id;
        sel.appendChild(o);
      });
  }

  function moveCell(row, anyPrev) {
    var td = el("td", "move");
    var c = row.rank_change;
    if (c === null || c === undefined) {
      if (anyPrev) { td.className += " new"; td.textContent = "NEW!"; }
      else { td.className += " same"; td.textContent = "-"; }
    } else if (c > 0) {
      td.className += " up"; td.textContent = "\u25B2 " + c; td.title = "Up " + c + (c === 1 ? " place" : " places");
    } else if (c < 0) {
      td.className += " down"; td.textContent = "\u25BC " + Math.abs(c); td.title = "Down " + Math.abs(c) + (c === -1 ? " place" : " places");
    } else {
      td.className += " same"; td.textContent = "-"; td.title = "No change";
    }
    return td;
  }

  var MEDALS = { 1: "\uD83E\uDD47", 2: "\uD83E\uDD48", 3: "\uD83E\uDD49" };

  function matches(name, q) { return String(name).toLowerCase().indexOf(q) !== -1; }

  /** The collapsed "registered, waiting for first score" list. Returns how many names are showing. */
  function renderWaiting(q) {
    var names = q ? state.waiting.filter(function (n) { return matches(n, q); }) : state.waiting;
    var box = $("waiting");
    var list = $("waiting-list");
    list.textContent = "";
    names.forEach(function (n) { list.appendChild(el("li", "", n)); });
    $("waiting-count").textContent = q ? names.length + " of " + state.waiting.length : String(state.waiting.length);
    box.hidden = names.length === 0;
    if (q && names.length) box.open = true;   // a search hit in here should be visible, not hidden away
    return names.length;
  }

  function render() {
    var q = $("search").value.trim().toLowerCase();
    var rows = q ? state.rows.filter(function (r) { return matches(r.display_name, q); }) : state.rows;

    var limit = q ? SEARCH_LIMIT : (state.showAll ? rows.length : PAGE_SIZE);
    var anyPrev = state.rows.some(function (r) { return r.prev_place !== null; });
    var tbody = $("rows");
    tbody.textContent = "";

    rows.slice(0, limit).forEach(function (r) {
      var tr = el("tr", r.place <= 3 ? "top" + r.place : "");
      var place = el("td", "place num", (MEDALS[r.place] ? MEDALS[r.place] + " " : "") + r.place);
      var team = el("td", "team");
      var bdi = document.createElement("bdi");   // keeps right-to-left names from scrambling the row
      bdi.textContent = r.display_name;
      team.appendChild(bdi);
      tr.appendChild(place);
      tr.appendChild(team);
      tr.appendChild(el("td", "num", Number(r.total_points).toLocaleString()));
      tr.appendChild(el("td", "num", r.last_points > 0 ? "+" + r.last_points : "0"));
      tr.appendChild(moveCell(r, anyPrev));
      tbody.appendChild(tr);
    });

    $("table-wrap").hidden = rows.length === 0;
    var hidden = rows.length - Math.min(rows.length, limit);
    $("more").hidden = !(hidden > 0 && !q);
    $("show-all").textContent = "Show all " + rows.length + " teams";

    var waitingHits = renderWaiting(q);
    if (q && !rows.length && !waitingHits) setStatus(NOT_FOUND);
    else if (!state.rows.length && !q) setStatus(NO_SCORES);
    else setStatus("");
  }

  function describeNight() {
    var id = $("night").value;
    var ev = id
      ? state.events.filter(function (e) { return e.event_id === id; })[0]
      : state.events[0];
    var span = $("when");
    span.textContent = ev ? api.fmtDate(ev.event_date) + (ev.theme ? " - " + ev.theme : "") : "";
  }

  function load() {
    setStatus("Loading the standings... please wait (dial-up speed)");
    $("table-wrap").hidden = true;
    var args = { p_event_id: $("night").value || null, p_since: $("season").value || null };
    return api.rpcAll("get_event_standings", args).then(function (rows) {
      state.rows = rows;
      state.showAll = false;
      describeNight();
      $("team-count").textContent = rows.length;
      if (!rows.length) $("waiting").open = true;   // empty board: show who has signed up
      render();
    });
  }

  function fail(e) {
    console.error(e);
    $("table-wrap").hidden = true;
    setStatus("Oops! The leaderboard is taking a nap. Please try again in a minute.", "error");
  }

  function init() {
    if (!api.configured()) {
      setStatus("This site isn't connected yet: add the Supabase anon key to _config.yml.", "error");
      return;
    }
    // The waiting list is a nicety: if it fails to load, the leaderboard still works.
    var waiting = api.rpc("get_unranked_teams", { p_days: 60 })
      .then(function (rows) { return rows.map(function (r) { return r.team_name; }); })
      .catch(function () { return []; });

    Promise.all([api.rpc("get_seasons"), api.rpc("get_recent_events", { p_limit: 40 }), waiting])
      .then(function (res) {
        state.events = res[1];
        state.waiting = res[2];
        fillSeasons(res[0]);
        fillNights();
        return load();
      })
      .catch(fail);

    $("season").addEventListener("change", function () { fillNights(); load().catch(fail); });
    $("night").addEventListener("change", function () { load().catch(fail); });
    $("search").addEventListener("input", render);
    $("show-all").addEventListener("click", function () { state.showAll = true; render(); });
  }

  init();
})();
