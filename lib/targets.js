/* The "targets are set" email: sent by an admin from Admin → Emails → Target email once the month's targets are in
   the sheet. To = Management, Cc = Site Heads, Bcc = admins (same people as the monthly report).
   buildTargets(data, { ym: "2026-12", url }) -> { subject, html, preheader, period, stats }
   Project-wise only: booking targets from Closing Targets (column G), walk-in targets from Sourcing Targets (column I),
   added up by project (column C). Rows that still say "All" are shown as one "Not yet tagged" line.
   Beside each project: last month's booking target and what was achieved (net bookings = bookings minus
   cancellations dated in that month), so the new number can be read against it.
   Hidden projects never reach here: the server removes them first. Works in Node and in the browser. */
(function (root) {
  "use strict";
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var MONL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function dayOf(y, m, d) { return Math.floor(Date.UTC(y, m, d) / 864e5); }
  function range(ym) { var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1; return { from: dayOf(y, m, 1), to: dayOf(y, m + 1, 0), y: y, m: m }; }
  function ymAdd(ym, n) { var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + n; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return y + "-" + (m < 9 ? "0" : "") + (m + 1); }
  function thisMonth(nowMs) { var d = new Date((nowMs || Date.now()) + 5.5 * 36e5); return d.getUTCFullYear() + "-" + (d.getUTCMonth() < 9 ? "0" : "") + (d.getUTCMonth() + 1); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function fmt(n) { return Math.round(n).toLocaleString("en-IN"); }
  function sgn(n) { return n < 0 ? "−" + fmt(-n) : fmt(n); }
  var real = function (p) { return !!p && p !== "All"; };

  // booking and walk-in targets for a month, by project; "All" rows counted apart
  function targetsOf(data, ym) {
    var P = {}, un = { b: 0, w: 0, n: 0 }, tot = { b: 0, w: 0 };
    var add = function (p, k, v) { v = +v || 0; if (!(v > 0)) return; tot[k] += v; if (real(p)) { var o = P[p] = P[p] || { b: 0, w: 0, hb: false, hw: false }; o[k] += v; o["h" + k] = true; } else { un[k] += v; un.n++; } };
    (data.CT || []).forEach(function (t) { if (t[1] === ym) add(t[4], "b", t[2]); });
    (data.ST || []).forEach(function (t) { if (t[1] === ym) add(t[5], "w", t[3]); });
    return { P: P, un: un, tot: tot };
  }

  // net bookings and fresh walk-ins in a month, by project and in total (same rules as the monthly report)
  function achievedOf(data, ym) {
    var R = range(ym), ix = {}, P = {}, T = { net: 0, fresh: 0 };
    data.fields.forEach(function (k, i) { ix[k] = i; });
    var proj = function (r) { return data.dict.proj[r[ix.proj]] || ""; };
    var g = function (p) { return P[p] = P[p] || { net: 0, fresh: 0 }; };
    data.W.forEach(function (r) { var v = r[ix.vday]; if (r[ix.kind] !== 0 || v < R.from || v > R.to) return; T.fresh++; var p = proj(r); if (real(p)) g(p).fresh++; });
    var bk = function (p, bday, cx, cday) {
      if (bday >= R.from && bday <= R.to) { T.net++; if (real(p)) g(p).net++; }
      if (cx && cday >= R.from && cday <= R.to) { T.net--; if (real(p)) g(p).net--; }
    };
    if (data.BK && data.BK.rows && data.BK.rows.length) data.BK.rows.forEach(function (b) { bk(b[1], b[2], b[3], b[4]); });
    else data.W.forEach(function (r) { if (r[ix.bk]) bk(proj(r), r[ix.bday], r[ix.cx], r[ix.cday]); });
    return { P: P, T: T };
  }

  function buildTargets(data, opt) {
    opt = opt || {};
    var ym = opt.ym || thisMonth(opt.now), pm = ymAdd(ym, -1), R = range(ym), PR = range(pm);
    var M = MONL[R.m] + " " + R.y, Ms = MON[R.m], PMs = MON[PR.m], PML = MONL[PR.m];
    var now = targetsOf(data, ym), prev = targetsOf(data, pm), got = achievedOf(data, pm);
    var names = Object.keys(now.P).sort(function (a, b) { return (now.P[b].b - now.P[a].b) || (now.P[b].w - now.P[a].w) || a.localeCompare(b); });
    // projects that had a target or bookings last month but have none this month: named under the table
    var missing = Object.keys(prev.P).concat(Object.keys(got.P).filter(function (p) { return got.P[p].net > 0; }))
      .filter(function (p, i, a) { return a.indexOf(p) === i && !now.P[p]; }).sort();
    // with "All" rows in the sheet a project may be inside them, so nobody is named as missing until every row has a project
    if (now.un.n) missing = [];
    var hasT = now.tot.b > 0 || now.tot.w > 0;

    var FN = "font-family:'Segoe UI',Arial,sans-serif;", C = { mute: "#64605F", line: "#E5E3E2", ink: "#1C1A1B", warn: "#B45309", good: "#15803D", bad: "#B91C1C" };
    var txt = function (s, size, lh, color, weight, top) { return '<p style="margin:' + (top || 0) + 'px 0 0;font-size:' + size + 'px;line-height:' + lh + 'px;mso-line-height-rule:exactly;color:' + color + ';font-weight:' + (weight || 400) + ';' + FN + '">' + s + '</p>'; };
    var wp = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">';
    var card = function (inner) { return wp + '<tr><td class="cd" bgcolor="#FFFFFF" style="background:#FFFFFF;border:1px solid ' + C.line + ';padding:16px 20px;">' + inner + '</td></tr></table>'; };
    var gap = wp + '<tr><td height="8" style="font-size:0;line-height:8px;mso-line-height-rule:exactly;">&nbsp;</td></tr></table>';
    var sec = function (inner, pad) { return '<tr><td class="px" style="padding:' + (pad || "16px 32px 0") + ';">' + inner + '</td></tr>'; };
    var dash = '<span style="color:' + C.mute + ';">–</span>';
    var was = function (t, a) { return (t > 0 ? fmt(t) : dash) + ' <span style="color:' + C.mute + ';">/</span> ' + (a == null ? dash : sgn(a)); };

    // ① the two company numbers, each beside last month's target and result
    var tile = function (lab, big, l1) {
      return '<td class="k" width="50%" valign="top" bgcolor="#FFFFFF" style="background:#FFFFFF;padding:14px 16px;border:1px solid ' + C.line + ';">' +
        txt(lab, 13, 18, C.mute) + txt(big > 0 ? fmt(big) : "Not given", 28, 34, big > 0 ? C.ink : C.bad, 600, 2) + txt(l1, 13, 18, C.mute, 400, 4) + '</td>';
    };
    var tiles = wp + '<tr>' +
      tile("Net bookings target", now.tot.b, PML + ": target " + (prev.tot.b > 0 ? fmt(prev.tot.b) : "–") + ", achieved " + sgn(got.T.net)) +
      tile("Fresh walk-ins target", now.tot.w, PML + ": target " + (prev.tot.w > 0 ? fmt(prev.tot.w) : "–") + ", achieved " + fmt(got.T.fresh)) +
      '</tr></table>';

    // ② project-wise table
    var th = function (s, al) { return '<td align="' + (al || "right") + '" style="padding:6px;border-bottom:2px solid ' + C.line + ';">' + txt(s, 12, 16, C.mute, 600) + '</td>'; };
    var td = function (s, al, strong) { var bg = strong ? "#F4F3F3" : "#FFFFFF"; return '<td align="' + (al || "right") + '" bgcolor="' + bg + '" style="background:' + bg + ';padding:8px 6px;' + (strong ? "" : "border-bottom:1px solid " + C.line + ";") + '">' + txt('<span style="white-space:nowrap;">' + s + '</span>', 14, 20, C.ink, strong ? 600 : 400) + '</td>'; };
    var rows = names.map(function (p) {
      var t = now.P[p], pt = prev.P[p], g = got.P[p];
      return '<tr>' + td(esc(p), "left") + td(t.hb ? "<b>" + fmt(t.b) + "</b>" : dash) + td(t.hw ? "<b>" + fmt(t.w) + "</b>" : dash) + td(was(pt && pt.b, g ? g.net : (pt ? 0 : null))) + '</tr>';
    }).join("");
    if (now.un.n) rows += '<tr>' + td('Not yet tagged <span style="color:' + C.mute + ';">(“All”)</span>', "left") + td(now.un.b > 0 ? fmt(now.un.b) : dash) + td(now.un.w > 0 ? fmt(now.un.w) : dash) + td(dash) + '</tr>';
    var table = '<table class="pt" role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>' +
      th("Project", "left") + th("Booking target") + th("Walk-in target") + th(PMs + " bookings<br>target / achieved") + '</tr>' + rows +
      '<tr>' + td("Total", "left", 1) + td(fmt(now.tot.b), "", 1) + td(fmt(now.tot.w), "", 1) + td(was(prev.tot.b, got.T.net), "", 1) + '</tr></table>';
    var notes = [];
    if (now.un.n) notes.push(now.un.n + " target row" + (now.un.n > 1 ? "s still say" : " still says") + " “All” instead of a project name, so " + (now.un.n > 1 ? "they are" : "it is") + " shown on one line.");
    if (missing.length) notes.push("No " + MONL[R.m] + " target given for " + missing.join(", ") + ".");
    var noteH = notes.map(function (n) { return txt(esc(n), 13, 19, C.warn, 600, 8); }).join("");

    var subject = M + " targets · " + (now.tot.b > 0 ? fmt(now.tot.b) + " booking" + (now.tot.b === 1 ? "" : "s") : "no booking target") + ", " + (now.tot.w > 0 ? fmt(now.tot.w) + " walk-ins" : "no walk-in target");
    var pre = fmt(now.tot.b) + " net bookings and " + fmt(now.tot.w) + " fresh walk-ins across " + names.length + " project" + (names.length === 1 ? "" : "s") + ".";
    var url = opt.url || "https://sales-dashboard-pi-one.vercel.app";
    var html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(subject) + '</title><style>table{border-collapse:collapse}@media (max-width:640px){.px{padding-left:12px!important;padding-right:12px!important}.pt td{padding-left:3px!important;padding-right:3px!important}.pt td p{font-size:13px!important}.cd{padding-left:12px!important;padding-right:12px!important}.hd{font-size:21px!important;line-height:28px!important}}</style></head>' +
      '<body style="margin:0;padding:0;background:#F6F6F6;"><span style="display:none;max-height:0;overflow:hidden;opacity:0;">' + esc(pre) + '</span><table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#F6F6F6" style="background:#F6F6F6;border-collapse:collapse;' + FN + '">' +
      '<tr><td class="px" bgcolor="#1C1A1B" style="background:#1C1A1B;padding:20px 32px;border-bottom:4px solid #B3261E;">' + txt("Raghav Realty · All projects", 13, 18, "#CFCBCA", 600) +
      '<p class="hd" style="margin:4px 0 0;font-size:25px;line-height:32px;mso-line-height-rule:exactly;color:#FFFFFF;font-weight:600;' + FN + '">' + esc(M) + ' targets are set</p>' + txt(esc(pre), 15, 22, "#E5E3E2", 400, 4) + '</td></tr>' +
      sec(tiles) +
      sec(card(txt("Project-wise targets", 17, 22, C.ink, 600) + gap + table + noteH)) +
      sec(txt("Progress against these targets is in the Command Centre, updated every day.", 14, 21, "#3A3737"), "16px 32px 0") +
      '<tr><td class="px" align="center" style="padding:16px 32px 8px;"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#B3261E" style="background:#B3261E;border-radius:8px;"><a href="' + esc(url) + '" style="display:inline-block;padding:12px 28px;color:#FFFFFF;text-decoration:none;font-size:15px;line-height:20px;font-weight:600;' + FN + '">Open the Control Tower</a></td></tr></table></td></tr>' +
      sec(txt("Source: Closing Targets (bookings, column G) and Sourcing Targets (walk-ins, column I) in All Data.xlsx, added up by project (column C). " + PML + " achieved = net bookings (bookings minus cancellations in " + PML + ").", 12, 18, "#716D6C"), "4px 32px 20px") +
      '</table></body></html>';
    return { subject: subject, html: html, preheader: pre, period: ym, stats: { bookings: now.tot.b, walkins: now.tot.w, projects: names.length, untagged: now.un.n, missing: missing, hasTargets: hasT } };
  }

  var api = { buildTargets: buildTargets, thisMonth: thisMonth };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.SalesTargets = api;
})(typeof self !== "undefined" ? self : this);
