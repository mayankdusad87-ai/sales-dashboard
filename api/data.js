// GET /api/data — reads the Google Sheet with a service account, drops personal columns
// (phone, email and remarks never; customer names only for Site Head rights, see lib/scope.js),
// returns the cleaned dataset. Cached in memory for CACHE_SECONDS (default 300).
const { JWT } = require("google-auth-library");
const XLSX = require("xlsx");
const { cleanAll, TABS } = require("../lib/clean");
const { scope } = require("../lib/scope");
const { hideProjects, hideInRights } = require("../lib/hide");

// Sign-in (Supabase). The URL and anon key are public by design; they can be overridden in Vercel.
const SB_URL = process.env.SUPABASE_URL || "https://iqazttfvyaihzktfvuzq.supabase.co";
const SB_ANON = process.env.SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlxYXp0dGZ2eWFpaHprdGZ2dXpxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUyMzM2MTQsImV4cCI6MjExMDgwOTYxNH0.iGGgHGRH-kE1_QibRoiy3sz8_6M0rE_f0KnPi94zmx4";
// Signing in is always required: no setting can switch it off, so a lost setting can never open the data up.

// who is calling, and what they may see (checked against Supabase with the caller's own token)
const who = new Map();
async function whoIs(token) {
  const hit = who.get(token);
  if (hit && Date.now() - hit.at < 20000) return hit.me;
  const h = { apikey: SB_ANON, Authorization: "Bearer " + token };
  const u = await fetch(SB_URL + "/auth/v1/user", { headers: h });
  if (!u.ok) return null;
  const user = await u.json();
  const email = String(user.email || "").toLowerCase();
  const ask = (cols) => fetch(SB_URL + "/rest/v1/members?select=email,full_name,is_admin,active,access(" + cols + ")&email=eq." + encodeURIComponent(email), { headers: h });
  let m = await ask("project,management,site_head,control_tower");
  if (!m.ok) m = await ask("project,management,site_head");   // supabase/control-tower.sql not run yet
  const rows = m.ok ? await m.json() : [];
  const r = rows[0];
  const me = !r || !r.active ? { email: email, none: true } : { email: email, name: r.full_name, admin: r.is_admin, access: r.access || [] };
  if (who.size > 500) who.clear();
  who.set(token, { at: Date.now(), me: me });
  return me;
}

// simple per-person and per-network limits (each running copy of the server counts on its own)
const hits = new Map();
function tooMany(key, max, ms) {
  const now = Date.now(); let h = hits.get(key);
  if (!h || now - h.at > ms) { if (hits.size > 2000) hits.clear(); h = { at: now, n: 0 }; hits.set(key, h); }
  return ++h.n > max;
}
const ipOf = (req) => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";

// access log (supabase/access-log.sql): a visit is recorded here, where the data is handed out. Never blocks the dashboard.
async function logOpen(token, ua) {
  const device = /iPad|Tablet/i.test(ua) ? "Tablet" : /Mobi|Android|iPhone/i.test(ua) ? "Phone" : "Laptop";
  try {
    await fetch(SB_URL + "/rest/v1/rpc/log_access", {
      method: "POST", headers: { apikey: SB_ANON, Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ p_event: "open", p_device: device }), signal: AbortSignal.timeout(2500)
    });
  } catch (e) { console.error("access log", String(e && e.message || e)); }
}

const CACHE_MS = (+process.env.CACHE_SECONDS || 300) * 1000;
let cache = { at: 0, body: null, pending: null };
// the cleaned dataset, from memory when it is fresh enough (shared with api/email.js)
async function getData(fresh) {
  // a forced refresh is honoured at most once a minute for everyone, so it cannot be used to hammer the sheet
  if (!cache.body || (fresh && Date.now() - cache.at > 60000) || Date.now() - cache.at > CACHE_MS) {
    if (!cache.pending) cache.pending = load().then((b) => { cache = { at: Date.now(), body: b, pending: null }; return b; }, (e) => { cache.pending = null; throw e; });
    await cache.pending;
  }
  return cache.body;
}

// projects an admin has hidden (Admin → Projects). h = Supabase headers: the caller's token, or the server key for the
// automatic emails. If the table is missing (supabase/hidden-projects.sql not run yet) nothing is hidden.
async function hiddenProjects(h) {
  try {
    const r = await fetch(SB_URL + "/rest/v1/hidden_projects?select=project", { headers: h });
    return r.ok ? (await r.json()).map((x) => x.project).filter(Boolean).sort() : [];
  } catch (e) { console.error("hidden_projects", String(e && e.message || e)); return []; }
}
// the dataset without hidden projects; the trimmed copy is kept until the data or the hidden list changes
let vis = { key: "", body: null };
const HIDDEN_OF = new WeakMap();   // trimmed dataset -> the hidden list it was trimmed with
async function getVisible(fresh, h) {
  const [data, hidden] = await Promise.all([getData(fresh), hiddenProjects(h)]);
  const key = cache.at + "|" + hidden.join("\u0001");
  if (vis.key !== key) { vis = { key: key, body: hideProjects(data, hidden) }; HIDDEN_OF.set(vis.body, hidden); }
  return vis.body;
}

function client() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not set");
  const key = JSON.parse(raw);
  return new JWT({ email: key.client_email, key: key.private_key, scopes: ["https://www.googleapis.com/auth/drive.readonly"] });
}

// downloads a Drive file (native Google Sheet or .xlsx) as a workbook
async function workbook(auth, id) {
  const base = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id);
  const meta = (await auth.request({ url: base, params: { fields: "name,mimeType,modifiedTime", supportsAllDrives: true } })).data;
  const isNative = meta.mimeType === "application/vnd.google-apps.spreadsheet";
  const file = await auth.request({
    url: isNative ? base + "/export" : base,
    params: isNative
      ? { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }
      : { alt: "media", supportsAllDrives: true },
    responseType: "arraybuffer"
  });
  return { meta, wb: XLSX.read(Buffer.from(file.data), { type: "buffer", cellDates: true, dense: true }) };
}
const rowsOf = (ws) => XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "", blankrows: false });
// Booking details keeps blank rows and starts at A1, so a row index + 1 is the row number seen in Google Sheets
const sheetRows = (ws) => { const r = XLSX.utils.decode_range(ws["!ref"] || "A1"); r.s.r = 0; r.s.c = 0; return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "", blankrows: true, range: r }); };

async function load() {
  const id = process.env.SHEET_FILE_ID;
  if (!id) throw new Error("SHEET_FILE_ID is not set");
  const auth = client();
  const { meta, wb } = await workbook(auth, id);
  const find = (name) => wb.SheetNames.find((n) => n.trim().toLowerCase() === name.toLowerCase());
  const tab = (name) => {
    const n = find(name);
    return n ? rowsOf(wb.Sheets[n]) : [];
  };
  // Booking details: a tab of this same workbook (the one with an "Overall Status" heading, preferring a name with
  // "booking"), or else a separate file in BOOKING_FILE_ID. A problem here never stops the dashboard: bookings then
  // fall back to the Walk-in sheet and the reason is reported.
  let bookings = null, bookingError = "";
  const hasStatus = (rows) => rows.slice(0, 10).some((r) => r.some((c) => String(c).toLowerCase().includes("overall status")));
  const known = Object.values(TABS).map((n) => n.toLowerCase());
  const cands = wb.SheetNames.filter((n) => !known.includes(n.trim().toLowerCase()))
    .sort((a, b) => (/booking/i.test(b) ? 1 : 0) - (/booking/i.test(a) ? 1 : 0));
  for (const n of cands) { const rows = sheetRows(wb.Sheets[n]); if (hasStatus(rows)) { bookings = rows; break; } }
  const bid = bookings ? "" : process.env.BOOKING_FILE_ID;
  if (!bookings && cands.some((n) => /booking/i.test(n))) bookingError = "The “" + cands.find((n) => /booking/i.test(n)) + "” tab has no “Overall Status” heading in its first 10 rows";
  if (bid) {
    try {
      const b = (await workbook(auth, bid)).wb;
      for (const n of b.SheetNames) {
        const rows = sheetRows(b.Sheets[n]);
        if (hasStatus(rows)) { bookings = rows; bookingError = ""; break; }
      }
      if (!bookings) bookingError = "No tab with an “Overall Status” heading in Booking details";
    } catch (e) { bookingError = "Could not open Booking details: " + String(e.message || e).slice(0, 160); }
  }
  const missing = Object.values(TABS).filter((n) => !find(n));
  const data = cleanAll(
    { walkin: tab(TABS.walkin), closing: tab(TABS.closing), sourcing: tab(TABS.sourcing), inventory: tab(TABS.inventory), bookings },
    // customer names are read here but only ever sent to signed-in people with Site Head rights (see lib/scope.js),
    // or to everyone behind the old shared password
    { asOf: new Date().toISOString(), file: meta.name, names: true }
  );
  data.sheetModified = meta.modifiedTime;
  data.missingTabs = missing;
  data.bookingSource = bookings ? "Booking details" : "";
  if (bookingError) data.bookingError = bookingError;
  return data;
}

function send(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

module.exports = async (req, res) => {
  const slow = { error: "slow", message: "Too many requests. Wait a minute and try again." };
  if (tooMany("ip:" + ipOf(req), 300, 60000)) return send(res, 429, slow);
  const auth = String(req.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return send(res, 401, { error: "login" });
  let me = null;
  try {
    me = await whoIs(token);
    if (!me) return send(res, 401, { error: "login" });
    if (me.none) return send(res, 403, { error: "noaccess", email: me.email });
    if (tooMany("data:" + me.email, 40, 60000)) return send(res, 429, slow);
  } catch (e) {
    console.error(e);
    return send(res, 502, { error: "auth", message: "Could not check the sign-in. Try again in a minute." });
  }
  try {
    const fresh = req.query && req.query.fresh === "1";
    const logged = logOpen(token, String(req.headers["user-agent"] || ""));
    const data = await getVisible(fresh, { apikey: SB_ANON, Authorization: "Bearer " + token });
    await logged;
    const out = scope(data, me);
    out.me = hideInRights(out.me, HIDDEN_OF.get(data));
    return send(res, 200, out);
  } catch (e) {
    console.error(e);
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "load", message: "The sheet could not be read. Try again in a minute, or tell the admin." }));
  }
};

// shared with api/email.js
module.exports.getData = getData;
module.exports.getVisible = getVisible;
module.exports.whoIs = whoIs;
module.exports.tooMany = tooMany;
module.exports.ipOf = ipOf;
module.exports.SB = { url: SB_URL, anon: SB_ANON };
