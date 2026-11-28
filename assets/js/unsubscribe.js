(function () {
  "use strict";
  var api = window.TriviaAPI;
  var $ = function (id) { return document.getElementById(id); };
  var busy = false;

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
    api.callFunction("unsubscribe", { body: { email: $("email").value } })
      .then(function (r) {
        var code = (r.data || {}).status || (r.data || {}).error;
        if (code === "ok") say("Done. If that email was signed up, we won't contact it again.", true);
        else if (code === "bad_email") say("That email address doesn't look right.", false);
        else if (code === "rate_limited") say("Too many tries! Wait a little while and try again.", false);
        else say("Something went wrong on our end. Please try again in a minute.", false);
      })
      .catch(function () { say("We couldn't reach the server. Check your connection and try again.", false); })
      .then(function () { busy = false; $("submit").disabled = false; });
  });
})();
