/* Parsing and matching helpers for the admin score import.
   Pure functions only (no DOM), so they can be tested in Node as well as used in the browser. */
(function (root) {
  "use strict";

  // ---------- names (same rules as the server's cleanName) ----------
  var INVISIBLE = /[\u0001-\u001F\u007F-\u009F\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
  var SPACEY = /[\t\n\r\f\v\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g;

  /** Cleans a team name the way the server does (keeps case, emoji, punctuation). May return "" or a too-long string. */
  function cleanName(raw) {
    return String(raw == null ? "" : raw)
      .normalize("NFC").replace(SPACEY, " ").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  }

  // ---------- CSV / pasted-cells parsing ----------
  function detectDelimiter(text) {
    var lines = text.split(/\r\n|\n|\r/).filter(function (l) { return l.trim() !== ""; }).slice(0, 6);
    var best = ",", bestScore = 0;
    [["\t", "\t"], [",", ","], [";", ";"]].forEach(function (pair) {
      var d = pair[1], min = Infinity;
      lines.forEach(function (line) {
        var inQ = false, count = 0;
        for (var i = 0; i < line.length; i++) {
          var ch = line[i];
          if (ch === '"') inQ = !inQ;
          else if (ch === d && !inQ) count++;
        }
        if (count < min) min = count;
      });
      if (lines.length && min !== Infinity && min > bestScore) { best = d; bestScore = min; }
    });
    return best;
  }

  /** Parses CSV or tab-separated text into an array of rows of trimmed strings. Blank rows are dropped. */
  function parseDelimited(text) {
    text = String(text == null ? "" : text).replace(/^\uFEFF/, "");
    var delim = detectDelimiter(text);
    var rows = [], row = [], cell = "", inQ = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
        } else cell += ch;
      } else if (ch === '"' && cell === "") {
        inQ = true;
      } else if (ch === delim) {
        row.push(cell); cell = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows
      .map(function (r) { return r.map(function (c) { return c.trim(); }); })
      .filter(function (r) { return r.some(function (c) { return c !== ""; }); });
  }

  /** "12" -> 12, "1,200" -> 1200, "" or "abc" -> NaN */
  function toNumber(s) {
    s = String(s == null ? "" : s).trim().replace(/^\+/, "");
    if (s === "") return NaN;
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }
  function isNum(s) { return !isNaN(toNumber(s)); }

  // ---------- column detection ----------
  var TEAM_HEADER = /team|squad|name|group|player/i;
  var TOTAL_HEADER = /^(grand\s*total|total(\s*(points|score))?|final(\s*(score|total))?|points?|score|sum|pts)$/i;
  var NOT_POINTS_HEADER = /^(table|tbl|#|no\.?|number|rank|place|position|pos|id|seat|size|players?)\b/i;
  var SUMMARY_ROW = /^(total|totals|grand total|average|avg|mean|sum|max|min)$/i;

  /** Looks at the parsed rows and guesses: header row?, team column, and how points are computed. */
  function guessLayout(rows, opts) {
    if (!rows.length) return null;
    var width = rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    var first = rows[0];
    // A lone row with no numbers in it is a header with nothing under it (e.g. an empty template), not a team.
    var hasHeader = !first.some(isNum) &&
      (rows.length === 1 || rows.slice(1).some(function (r) { return r.some(isNum); }));
    if (opts && typeof opts.hasHeader === "boolean") hasHeader = opts.hasHeader;
    var header = [];
    for (var c = 0; c < width; c++) header.push(hasHeader ? (first[c] || "") : "Column " + (c + 1));
    var body = rows.slice(hasHeader ? 1 : 0);

    var stats = header.map(function (_, c) {
      var nonblank = 0, numeric = 0;
      body.forEach(function (r) { var v = r[c] || ""; if (v !== "") { nonblank++; if (isNum(v)) numeric++; } });
      return { nonblank: nonblank, numeric: numeric,
               isNumeric: nonblank > 0 && numeric / nonblank >= 0.7,
               isText: nonblank > 0 && (nonblank - numeric) / nonblank >= 0.5 };
    });

    var teamCol = -1;
    if (hasHeader) header.forEach(function (h, c) { if (teamCol < 0 && TEAM_HEADER.test(h) && !stats[c].isNumeric) teamCol = c; });
    if (teamCol < 0) stats.forEach(function (s, c) { if (teamCol < 0 && s.isText) teamCol = c; });
    if (teamCol < 0) teamCol = 0;

    var numericCols = [];
    stats.forEach(function (s, c) {
      if (c !== teamCol && s.isNumeric && !(hasHeader && NOT_POINTS_HEADER.test(header[c]))) numericCols.push(c);
    });

    // 1) a column literally called Total / Points / Score ...
    var totalCol = -1;
    if (hasHeader) {
      numericCols.forEach(function (c) { if (totalCol < 0 && /total/i.test(header[c]) && TOTAL_HEADER.test(header[c])) totalCol = c; });
      numericCols.forEach(function (c) { if (totalCol < 0 && TOTAL_HEADER.test(header[c])) totalCol = c; });
    }
    // 2) one numeric column: that's the score
    if (totalCol < 0 && numericCols.length === 1) totalCol = numericCols[0];
    // 3) the last numeric column equals the sum of the others in most rows: it's a total
    if (totalCol < 0 && numericCols.length >= 3) {
      var last = numericCols[numericCols.length - 1], others = numericCols.slice(0, -1), match = 0, tested = 0;
      body.forEach(function (r) {
        var t = toNumber(r[last]); if (isNaN(t)) return;
        var s = others.reduce(function (a, c) { var n = toNumber(r[c]); return a + (isNaN(n) ? 0 : n); }, 0);
        tested++; if (Math.abs(s - t) < 1e-9) match++;
      });
      if (tested > 0 && match / tested >= 0.8) totalCol = last;
    }

    var mode = totalCol >= 0 ? "total" : "sum";
    var sumCols = numericCols.filter(function (c) { return c !== totalCol; });
    if (mode === "sum" && !sumCols.length) sumCols = numericCols;
    return { hasHeader: hasHeader, header: header, body: body, width: width,
             teamCol: teamCol, mode: mode, totalCol: totalCol, sumCols: sumCols, numericCols: numericCols };
  }

  /** Turns the body rows into entries using the chosen mapping: {teamCol, mode, totalCol, sumCols, body}. */
  function buildEntries(layout, map) {
    var entries = [], skipped = [];
    var offset = layout.hasHeader ? 2 : 1;   // so "line" matches the spreadsheet row number
    layout.body.forEach(function (cells, i) {
      var rawName = cells[map.teamCol] || "";
      var pointCells = map.mode === "total" ? [cells[map.totalCol] || ""] : map.sumCols.map(function (c) { return cells[c] || ""; });
      var anyPoints = pointCells.some(function (v) { return v !== ""; });
      if (rawName === "" && !anyPoints) return;
      if (SUMMARY_ROW.test(rawName)) { skipped.push({ line: i + offset, name: rawName }); return; }

      var issues = [];
      var name = cleanName(rawName);
      if (!name) issues.push("Missing team name");
      else if ([].concat(Array.from(name)).length > 50) issues.push("Name is longer than 50 characters");

      var points = NaN;
      if (!anyPoints) {
        issues.push("Missing points");
      } else {
        var sum = 0, bad = false;
        pointCells.forEach(function (v) {
          if (v === "") return;
          var n = toNumber(v);
          if (isNaN(n)) bad = true; else sum += n;
        });
        if (bad) issues.push("Points contain something that isn't a number");
        else {
          points = Math.abs(sum - Math.round(sum)) < 1e-9 ? Math.round(sum) : sum;
          if (points !== Math.round(points)) issues.push("Points must be a whole number (half points aren't supported yet)");
          else if (points < 0) issues.push("Points can't be negative");
        }
      }
      entries.push({ line: i + offset, rawName: rawName, name: name, points: points, issues: issues });
    });
    return { entries: entries, skipped: skipped };
  }

  // ---------- fuzzy suggestions ----------
  function normalizeKey(s) {
    return String(s == null ? "" : s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9\u0080-\uffff]/g, "");
  }

  function levenshtein(a, b, max) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur = [i];
      var rowMin = i;
      for (j = 1; j <= b.length; j++) {
        var cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  /** list: [{team_id, name, current_name}] (every un-purged name). Returns an index for suggest(). */
  function buildIndex(list) {
    return list.map(function (r) { return { team_id: r.team_id, name: r.name, current_name: r.current_name, key: normalizeKey(r.name) }; });
  }

  /** Up to `limit` existing teams that look like `name` (typos, missing words, extra punctuation). */
  function suggest(name, index, limit) {
    var k = normalizeKey(name), best = {};
    if (k.length < 2) return [];
    index.forEach(function (e) {
      if (!e.key) return;
      var len = Math.max(k.length, e.key.length), score = 0;
      var shorter = Math.min(k.length, e.key.length);
      if (shorter >= 4 && (e.key.indexOf(k) !== -1 || k.indexOf(e.key) !== -1)) score = 0.85;
      var maxDist = Math.floor(len * 0.3);
      var d = levenshtein(k, e.key, maxDist);
      if (d <= maxDist) score = Math.max(score, 1 - d / len);
      if (score >= 0.7 && (!best[e.team_id] || best[e.team_id].score < score)) {
        best[e.team_id] = { team_id: e.team_id, team_name: e.current_name, matched_on: e.name, score: score };
      }
    });
    return Object.keys(best).map(function (id) { return best[id]; })
      .sort(function (a, b) { return b.score - a.score || a.team_name.localeCompare(b.team_name); })
      .slice(0, limit || 3);
  }

  var api = {
    cleanName: cleanName, parseDelimited: parseDelimited, toNumber: toNumber,
    guessLayout: guessLayout, buildEntries: buildEntries,
    normalizeKey: normalizeKey, levenshtein: levenshtein, buildIndex: buildIndex, suggest: suggest,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.ScoresLib = api;
})(typeof window !== "undefined" ? window : globalThis);
