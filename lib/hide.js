/* Removes the projects an admin has hidden (Admin → Projects, table public.hidden_projects) from the cleaned dataset,
   before anything else sees it: the dashboard (every tab), the Command Centre, filters, alerts and both emails.
   A hidden project is gone completely, its past bookings and targets included; showing it again brings it all back.
   Walk-ins with no project or "All" are kept. */
"use strict";
const { untagged } = require("./clean");

function hideProjects(data, hidden) {
  // "All" (company-wide) and blank are never a project to hide, whatever the list says
  const H = new Set((hidden || []).map((p) => String(p || "").trim()).filter((p) => p && p !== "All"));
  if (!H.size || !data || !data.W) return data;
  const gone = (p) => !!p && H.has(String(p).trim());
  const pi = data.fields.indexOf("proj"), D = data.dict.proj;
  const out = Object.assign({}, data), keep = [], map = {};
  data.W.forEach((r, i) => { if (!gone(D[r[pi]])) { map[i] = keep.length; keep.push(i); } });
  out.W = keep.map((i) => data.W[i]);
  if (data.ID) out.ID = keep.map((i) => data.ID[i]);
  if (data.NM) out.NM = keep.map((i) => data.NM[i]);
  // the project's name is taken out of the lookup list too, so it cannot show up in any picker
  out.dict = Object.assign({}, data.dict, { proj: D.map((p) => (gone(p) ? "" : p)) });
  if (data.BK) {
    out.BK = Object.assign({}, data.BK, {
      rows: data.BK.rows.filter((b) => !gone(b[1])).map((b) => {
        const c = b.slice(); c[0] = b[0] >= 0 && map[b[0]] !== undefined ? map[b[0]] : -1;
        if (Array.isArray(b[15])) c[15] = b[15].map((i) => map[i]).filter((i) => i !== undefined);
        return c;
      })
    });
  }
  out.DISC = (data.DISC || []).filter((x) => !gone(x.p));
  out.CT = (data.CT || []).filter((t) => !gone(t[4]));
  out.ST = (data.ST || []).filter((t) => !gone(t[5]));
  out.INV = (data.INV || []).filter((u) => !gone(u[0]));
  out.UNT = untagged(out.W, out.dict);
  return out;
}

// the person's own rights list (scope().me) without hidden projects, so a hidden name is not sent at all;
// someone whose only projects are hidden is then treated like someone with no projects yet
function hideInRights(me, hidden) {
  const H = new Set((hidden || []).map((p) => String(p || "").trim()));
  if (!H.size || !me) return me;
  const f = (v) => (Array.isArray(v) ? v.filter((p) => !H.has(String(p).trim())) : v);
  return Object.assign({}, me, { mg: f(me.mg), st: f(me.st), ct: f(me.ct) });
}

module.exports = { hideProjects, hideInRights };
