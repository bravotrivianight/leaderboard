(function () {
  "use strict";
  var api = window.TriviaAPI;
  var $ = function (id) { return document.getElementById(id); };
  var busy = false;

  var MESSAGES = {
    not_found: "We don't recognize that email on a team. Join a team at the venue on trivia night first.",
    not_captain: "Only your team captain can rename the team. That's usually whoever started it.",
    rename_closed: "Renaming isn't open right now. It opens when each night's scores are posted and stays open for about a week.",
    already_renamed: "Your team already used its rename for this trivia night. Next event, new name!",
    name_taken: "That name is taken, or too close to one that is (old team names count too). Try another!",
    bad_email: "That email address doesn't look right.",
    bad_team_name: "Team names need to be 1 to 50 characters.",
    rate_limited: "Too many tries! Wait a little while and try again.",
    server_error: "Something went wrong on our end. Please try again in a minute.",
  };

  function say(text, ok) {
    var box = $("result");
    box.textContent = text;
    box.className = "notice " + (ok ? "ok" : "err");
    box.hidden = false;
  }

  $("form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (busy) return;
    if (!api.configured()) { say("This site isn't connected yet.", false); return; }
    busy = true;
    $("submit").disabled = true;
    api.callFunction("rename", { body: { email: $("email").value, new_name: $("name").value } })
      .then(function (r) {
        var d = r.data || {};
        var code = d.status || d.error;
        if (code === "renamed") say("Done! Your team is now \"" + d.team_name + "\". Look for it on the leaderboard.", true);
        else if (code === "formatting_updated") say("Updated! Your team's name now reads \"" + d.team_name + "\". (That didn't use up your rename.)", true);
        else if (code === "unchanged") say("That's already your team's name.", true);
        else say(MESSAGES[code] || MESSAGES.server_error, false);
      })
      .catch(function () { say("We couldn't reach the server. Check your connection and try again.", false); })
      .then(function () { busy = false; $("submit").disabled = false; });
  });
})();
