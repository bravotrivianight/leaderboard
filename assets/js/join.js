(function () {
  "use strict";
  var api = window.TriviaAPI;
  var el = api.el;
  var $ = function (id) { return document.getElementById(id); };

  var MIN_WAIT_MS = 4000;   // the server rejects forms submitted faster than a person could type
  var PANELS = ["state-loading", "state-noscan", "state-expired", "state-error", "state-form", "state-done"];
  var state = { token: null, ticket: null, mode: "new", busy: false, waiting: false, searchTimer: null };

  function show(id) {
    PANELS.forEach(function (p) { $(p).hidden = p !== id; });
  }

  function showError(msg) {
    var box = $("form-error");
    box.textContent = msg || "";
    box.hidden = !msg;
  }

  function refreshSubmit() {
    var b = $("submit");
    b.disabled = state.busy || state.waiting;
    b.textContent = state.busy ? "Working..."
      : state.waiting ? "One sec..."
      : state.mode === "new" ? "Create my team" : "Join this team";
  }

  function holdSubmit() {
    state.waiting = true;
    refreshSubmit();
    setTimeout(function () { state.waiting = false; refreshSubmit(); }, MIN_WAIT_MS);
  }

  function obtainTicket() {
    return api.callFunction("check-token", { query: { t: state.token } }).then(function (r) {
      if (r.status === 429) throw new Error("rate limited");
      if (r.data && r.data.valid && r.data.ticket) {
        state.ticket = r.data.ticket;
        holdSubmit();
        return true;
      }
      return false;
    });
  }

  function setMode(mode) {
    state.mode = mode;
    showError("");
    if (mode === "new") {
      $("team-label").textContent = "Pick a team name";
      $("team-results").textContent = "";
      $("team-results").hidden = true;
      $("mode-help").textContent = "You'll be the team captain. You can rename the team after each trivia night, and teammates can join it with any name it has used.";
    } else {
      $("team-label").textContent = "Find your team (start typing)";
      $("mode-help").textContent = "Search by the team's current name or any former name. If you're on another team, you'll be moved.";
    }
    refreshSubmit();
  }

  /** Live team search. Shows matches as a visible list (tap one to pick it) or a clear "not found" line. */
  function bindSearch(input, list, opts) {
    var timer = null;
    var seq = 0;
    input.addEventListener("input", function () {
      clearTimeout(timer);
      var mine = ++seq;
      var q = input.value.trim();
      list.textContent = "";
      list.hidden = true;
      if (q.length < 2 || (opts.enabled && !opts.enabled())) return;
      timer = setTimeout(function () {
        api.rpc("search_teams", { p_query: q }).then(function (rows) {
          if (mine !== seq) return;               // a newer keystroke replaced this search
          list.textContent = "";
          if (!rows.length) {
            list.appendChild(el("li", "none", opts.emptyText));
          }
          rows.forEach(function (r) {
            var li = el("li");
            if (opts.onPick) {
              var b = el("button", "pick", r.team_name);
              b.type = "button";
              b.addEventListener("click", function () { opts.onPick(r.team_name); });
              li.appendChild(b);
            } else {
              li.textContent = r.team_name;
            }
            list.appendChild(li);
          });
          list.hidden = false;
        }).catch(function () {
          if (mine !== seq) return;
          list.textContent = "";
          list.appendChild(el("li", "none", "Search isn't working right now. You can still type the exact team name."));
          list.hidden = false;
        });
      }, 250);
    });
  }

  var ERRORS = {
    bad_email: "That email address doesn't look right. Please check it.",
    bad_team_name: "Team names need to be 1 to 50 characters.",
    rate_limited: "Whoa, too many tries! Wait a few minutes and try again.",
    server_error: "Something went wrong on our end. Please try again in a minute.",
    team_not_found: "We couldn't find a team with that name. Pick one from the suggestions, or start a new team.",
    name_taken: "That name is taken, or too close to one that is (old team names count too). Try another name, or choose \"Join an existing team\" if it's yours.",
  };

  /** Builds "prefix <strong>team</strong> suffix" without ever treating the name as HTML. */
  function sentence(parent, prefix, team, suffix) {
    parent.textContent = "";
    parent.appendChild(document.createTextNode(prefix));
    var s = document.createElement("strong");
    s.textContent = team;
    parent.appendChild(s);
    parent.appendChild(document.createTextNode(suffix || ""));
  }

  function done(title, prefix, team, suffix) {
    $("done-title").textContent = title;
    sentence($("done-msg"), prefix, team, suffix);
    show("state-done");
  }

  function handle(r) {
    var d = r.data || {};
    var code = d.status || d.error;
    var team = d.team_name || "";

    if (r.status === 403 && code === "invalid_or_expired_token") {
      return obtainTicket().then(function (ok) {
        if (ok) showError("Please give it a few seconds, then press the button again.");
        else show("state-expired");
      });
    }
    switch (code) {
      case "created":
        return done("Team created!", "Welcome, ", team, "! You're the captain. Your team shows up on the leaderboard after its first scored trivia night.");
      case "claimed":
        return done("Team claimed!", "You've claimed ", team, ". Its points are already on the leaderboard.");
      case "exists":
        return done("You're all set", "You're already registered, on team ", team, ". Want to switch? Choose \"Join an existing team\".");
      case "joined":
        return done("You're in!", "You joined ", team, ".");
      case "already_member":
        return done("Already on board", "You're already on ", team, ".");
      default:
        showError(ERRORS[code] || ERRORS.server_error);
    }
  }

  function submit(ev) {
    ev.preventDefault();
    if (state.busy) return;
    showError("");
    state.busy = true;
    refreshSubmit();
    var body = {
      token: state.token,
      ticket: state.ticket,
      email: $("email").value,
      team_name: $("team").value,
      contact_ok: $("contact").checked,
      website: $("hp-extra").value,   // honeypot (the server expects it under this name)
    };
    api.callFunction(state.mode === "new" ? "signup" : "join", { body: body })
      .then(handle)
      .catch(function () { showError("We couldn't reach the server. Check your connection and try again."); })
      .then(function () { state.busy = false; refreshSubmit(); });
  }

  function init() {
    if (!api.configured()) { show("state-error"); return; }
    state.token = new URLSearchParams(window.location.search).get("t");
    if (!state.token) {
      show("state-noscan");
      bindSearch($("lookup"), $("lookup-results"), {
        emptyText: "No registered team with that name yet. Check the spelling, or start a new team at the venue.",
      });
      return;
    }

    $("mode-new").addEventListener("change", function () { setMode("new"); });
    $("mode-join").addEventListener("change", function () { setMode("join"); });
    bindSearch($("team"), $("team-results"), {
      enabled: function () { return state.mode === "join"; },
      emptyText: "No team found with that name. Check the spelling, or switch to \"Start a new team\".",
      onPick: function (name) {
        $("team").value = name;
        $("team-results").textContent = "";
        $("team-results").hidden = true;
      },
    });
    $("state-form").addEventListener("submit", submit);
    $("back").addEventListener("click", function () { showError(""); show("state-form"); });
    setMode("new");

    obtainTicket()
      .then(function (ok) { show(ok ? "state-form" : "state-expired"); })
      .catch(function () { show("state-error"); });
  }

  init();
})();
