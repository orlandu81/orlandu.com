// Connector call counter (2026-12-24): how many times each MCP tool was called, per Pacific day, for 35 days.
// Read by the Tidbyt "AI asked" screen through /api/connector-stats; written by api/mcp.js after it has answered.
//
// What is kept: a day, a tool name from the server's own list, the name the calling program gives for itself
// (clientInfo.name), and a number. Never the question, the arguments, an address or anything about a person:
// mcp.html#privacy says so, and that text changes in the same commit as this file if this ever changes.
//
// Rules this file holds:
//   - record() never throws and is never awaited by the answer. A dead database costs a count, not a tool call.
//   - Reads are served from Vercel's CDN (tag "connector-stats") and record() deletes that tag after it writes, so
//     a screen that polls every few minutes does not keep the database awake (Neon bills awake time; the registry
//     shares this database).
//   - The table is created on first use (nobody runs SQL by hand on this site).
const crypto = require("crypto");

const TZ = "America/Los_Angeles";
const KEEP_DAYS = 35;      // today and the 34 days before it
const MAX_CLIENTS = 20;    // distinct client names kept per day; the rest are counted as "other"
const TAG = "connector-stats";
// A browser or the Tidbyt app may reuse an answer for 5 minutes; the CDN keeps its copy for an hour unless a counted call deletes it first.
const CACHE = "public, max-age=300, s-maxage=3600";
const TABLE = `CREATE TABLE IF NOT EXISTS connector_calls (
  day DATE NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, name))`; // kind: 't' a tool, 'c' a client

const dayParts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
function dayOf(d) { // the Pacific calendar day as YYYY-MM-DD
  const p = {};
  for (const x of dayParts.formatToParts(d || new Date())) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day}`;
}

// The name a client gives for itself is free text from a stranger and ends up on a public page and a screen:
// plain characters only, 40 at most. Anything unusable is "unknown".
function clientName(v) {
  if (typeof v !== "string") return "unknown";
  const s = v.replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim();
  return s || "unknown";
}

// Older protocol versions name the client once, at initialize, and this server keeps no sessions. So the session id
// it hands back carries the name, and the client returns it with every later request. Nothing is stored or looked up.
function sessionFor(name) {
  const n = clientName(name);
  return n === "unknown" ? null : crypto.randomUUID() + "." + Buffer.from(n, "utf8").toString("base64url");
}
function clientFromSession(id) {
  const m = typeof id === "string" && id.match(/^[0-9a-f-]{36}\.([A-Za-z0-9_-]{1,80})$/);
  if (!m) return "unknown";
  try { return clientName(Buffer.from(m[1], "base64url").toString("utf8")); } catch (e) { return "unknown"; }
}

function db() {
  if (!process.env.DATABASE_URL) throw Object.assign(new Error("not-configured"), { code: "not-configured" });
  return require("@neondatabase/serverless").neon(process.env.DATABASE_URL);
}
const missingTable = e => !!e && (e.code === "42P01" || /relation "connector_calls" does not exist/.test(String(e.message)));

// Vercel's per-request context: waitUntil keeps the function alive for work that finishes after the answer is sent,
// purge deletes CDN copies by tag. This is what @vercel/functions reads; used directly so api/ keeps no extra dependency.
function ctx() { try { const c = globalThis[Symbol.for("@vercel/request-context")]; return (c && c.get && c.get()) || {}; } catch (e) { return {}; } }
function background(promise) { try { const c = ctx(); if (c.waitUntil) c.waitUntil(promise); } catch (e) { /* the count is best effort */ } }

const WRITE = `
WITH gone AS (DELETE FROM connector_calls WHERE day < $1::date - ${KEEP_DAYS - 1}),
inp AS (SELECT * FROM unnest($2::text[], $3::text[], $4::int[]) AS t(kind, name, n)),
seen AS (SELECT name FROM connector_calls WHERE day = $1::date AND kind = 'c'),
put AS (
  SELECT kind, CASE WHEN kind <> 'c' OR name IN (SELECT name FROM seen) OR (SELECT count(*) FROM seen) < ${MAX_CLIENTS} THEN name ELSE 'other' END AS name, n
  FROM inp)
INSERT INTO connector_calls (day, kind, name, n)
SELECT $1::date, kind, name, sum(n)::int FROM put GROUP BY kind, name
ON CONFLICT (day, kind, name) DO UPDATE SET n = connector_calls.n + EXCLUDED.n`;

// calls: [{ tool, client }], already limited to this server's own tool names by the caller.
async function record(calls, opts) {
  try {
    if (!Array.isArray(calls) || !calls.length) return false;
    const o = opts || {}, c = ctx(), agg = new Map();
    for (const x of calls) for (const [kind, name] of [["t", String(x.tool).slice(0, 64)], ["c", clientName(x.client)]]) agg.set(kind + "\n" + name, (agg.get(kind + "\n" + name) || 0) + 1);
    const keys = [...agg.keys()].map(k => k.split("\n"));
    const args = [dayOf(o.now), keys.map(k => k[0]), keys.map(k => k[1]), [...agg.values()]];
    const q = o.q || db();
    const run = async () => {
      try { await q.query(WRITE, args); }
      catch (e) { if (!missingTable(e)) throw e; await q.query(TABLE); await q.query(WRITE, args); }
      if (c.purge && c.purge.dangerouslyDeleteByTag) await c.purge.dangerouslyDeleteByTag(TAG); // the next read is fresh
    };
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error("timeout"), { code: "timeout" })), o.timeoutMs || 5000); });
    const work = run();
    work.catch(() => {}); // if the timer wins, a later failure of the write has nowhere else to go
    try { await Promise.race([work, late]); } finally { clearTimeout(timer); }
    return true;
  } catch (e) {
    try { console.error("connector-stats", String((e && (e.code || e.name)) || "error").slice(0, 40)); } catch (e2) { /* nothing to do */ }
    return false;
  }
}

// → { generated_at, timezone, days: [{ date, total, tools: {name: n}, clients: {name: n} }] }, newest day first,
// only days that had calls. Throws when the database cannot be reached; an empty table or no table is an empty list.
async function read(opts) {
  const o = opts || {}, now = o.now || new Date(), q = o.q || db();
  let rows;
  try { rows = await q.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, kind, name, n FROM connector_calls WHERE day > $1::date - ${KEEP_DAYS} AND day <= $1::date ORDER BY day DESC, n DESC, name ASC`, [dayOf(now)]); }
  catch (e) { if (!missingTable(e)) throw e; rows = []; }
  const days = new Map();
  for (const r of rows) {
    if (!days.has(r.day)) days.set(r.day, { date: r.day, total: 0, tools: {}, clients: {} });
    const d = days.get(r.day), n = Number(r.n) || 0;
    if (r.kind === "t") { d.tools[r.name] = n; d.total += n; } else if (r.kind === "c") d.clients[r.name] = n;
  }
  return { generated_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"), timezone: TZ, days: [...days.values()].filter(d => d.total > 0) };
}

module.exports = { TZ, KEEP_DAYS, MAX_CLIENTS, TAG, CACHE, dayOf, clientName, sessionFor, clientFromSession, background, record, read };
