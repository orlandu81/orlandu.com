// Connector call counts — public read API (Vercel Node function), for the Tidbyt "AI asked" screen and anyone curious.
//   GET /api/connector-stats?export=json
//   → { generated_at, timezone: "America/Los_Angeles",
//       days: [{ date: "2026-12-24", total: 14, tools: { sony_monitor_specs: 8, … }, clients: { "claude-ai": 12, … } }] }
// Newest day first, one entry per Pacific day that had calls, 35 days at most. Counts only: lib/connector-stats.js
// says what is kept. The CDN holds the answer under the tag "connector-stats" and api/mcp.js deletes that tag after
// each counted call, so this function (and the database behind it) runs only when a number has changed or once an hour.
const Stats = require("../lib/connector-stats.js");

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "GET" && req.method !== "HEAD") { res.setHeader("Allow", "GET"); res.status(405).json({ ok: false, error: "GET only" }); return; }
  try {
    const out = await Stats.read();
    res.setHeader("Cache-Control", Stats.CACHE);
    res.setHeader("Vercel-Cache-Tag", Stats.TAG);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(200).send(JSON.stringify(out));
  } catch (e) {
    console.error("connector-stats read", String((e && (e.code || e.name)) || "error").slice(0, 40));
    res.setHeader("Cache-Control", "no-store");
    res.status(503).json({ ok: false, error: e && e.code === "not-configured" ? "not-configured" : "unavailable" });
  }
};
