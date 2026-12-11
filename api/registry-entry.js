// The Orlandu Registry — a share address for one entry (Vercel Node function; added 2026-12-10).
//   GET /registry/e/<model-slug>/<id>   (vercel.json rewrites it to /api/registry-entry?slug=…&id=…)
// Why it exists: an entry's real address is the model page plus "#e<id>", and the part after the # never reaches
// Facebook, a forum or a chat app, so every pasted entry link previewed with the same generic picture. This address
// carries the entry in the path instead.
//   • A person's browser gets a plain 302 to the model page at the card. No database call, and because it is an
//     HTTP redirect the visit keeps its original referrer (Facebook, KLOV …) in Vercel Analytics.
//   • A link-preview fetcher gets a small page whose title, description and picture are that entry's own: the
//     owner's photo when there is one, the registry card otherwise. `?preview=1` shows that page to anyone.
// Only the public columns are read. Nothing here is indexable (noindex + X-Robots-Tag) and none of it is in the sitemap.
const R = require("../lib/registry");

const SITE = "https://www.orlandu.com/";
const GENERIC = SITE + "media/og/og-registry-v3.jpg";
// The arcade's own entries use WebP site photos; preview fetchers are safest with JPEG, so each has a 1200×630 copy
// (the whole photo on its own dark backdrop, never cropped). Add a line here when one of his entries gets a new photo.
const OWN = {
  "monitors-pvm-20l5-dk.webp": "og-registry-entry-pvm-20l5.jpg",
  "monitors-pvm-2950q-dk.webp": "og-registry-entry-pvm-2950q.jpg",
  "monitors-bvm-20e1u-dk.webp": "og-registry-entry-bvm-20e1u.jpg",
  "monitors-bvm-a14f5u-dk.webp": "og-registry-entry-bvm-a14f5u.jpg",
};
const BOT = /facebookexternalhit|facebot|meta-external|twitterbot|slackbot|slack-imgproxy|discordbot|whatsapp|telegrambot|linkedinbot|pinterest|redditbot|skypeuripreview|iframely|embedly|mastodon|bluesky|bsky|vkshare|snapchat|xenforo|googlebot|bingbot|applebot|duckduckbot|yandex|\bbot\b|crawler|spider|preview|unfurl/i;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const CONDS = { serviced: "Recently serviced", working: "Working", attention: "Working, needs attention", dead: "Not working", parts: "Parts / donor" };

const pageOf = slug => (slug && R.bySlug.has(slug) ? "registry-" + slug + ".html" : "registry.html");
function builtText(b) { const m = String(b || "").match(/^(\d{4})(?:-(\d{2}))?$/); return m ? (m[2] && MONTHS[+m[2] - 1] ? MONTHS[+m[2] - 1] + " " : "") + m[1] : null; }
function placeOf(e) {
  if (e.state) return e.state;
  if (!e.country) return null;
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(String(e.country).toUpperCase()) || e.country; } catch (err) { return e.country; }
}
function imageOf(e) {
  const u = String(e.photo_url || "");
  let m = u.match(/^https:\/\/(?:www\.)?orlandu\.com\/media\/2026\/([^/?#]+)/);
  if (m) return OWN[m[1]] ? SITE + "media/og/" + OWN[m[1]] : (/\.jpe?g$/i.test(m[1]) ? SITE + "media/2026/" + m[1] : GENERIC);
  if (/^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/registry\/[^?#"<>\s]+\.(?:jpe?g|png)$/i.test(u)) return u;
  return GENERIC;
}
// Exported for the test: everything a preview shows, from one public row.
function describe(e) {
  const badge = e.model_as_entered && String(e.model_as_entered).toUpperCase() !== e.model ? String(e.model_as_entered).toUpperCase() : e.model;
  const built = builtText(e.built), place = placeOf(e);
  const bits = [built ? "Plate " + built : null, e.hours != null ? Number(e.hours).toLocaleString("en-US") + " hours" : null, CONDS[e.cond] || null,
    e.handle ? "Registered by " + e.handle + (place ? ", " + place : "") : (place ? "Registered from " + place : null)].filter(Boolean);
  return {
    title: "Sony " + badge + " · " + e.serial_masked + " — entry #" + e.id + " in the Orlandu Registry",
    description: bits.join(" · ") + (bits.length ? ". " : "") + "A serial-number census of surviving Sony BVM and PVM monitors.",
    image: imageOf(e),
    alt: "Sony " + badge + ", serial " + e.serial_masked + (e.handle ? ", registered by " + e.handle : ""),
    target: SITE + pageOf(e.model_slug) + "#e" + e.id,
    share: SITE + "registry/e/" + e.model_slug + "/" + e.id,
  };
}
function html(d) {
  const x = R.esc;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,follow">
<title>${x(d.title)}</title>
<meta name="description" content="${x(d.description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Orlandu's Arcade">
<meta property="og:url" content="${x(d.share)}">
<meta property="og:title" content="${x(d.title)}">
<meta property="og:description" content="${x(d.description)}">
<meta property="og:image" content="${x(d.image)}">
<meta property="og:image:alt" content="${x(d.alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${x(d.title)}">
<meta name="twitter:description" content="${x(d.description)}">
<meta name="twitter:image" content="${x(d.image)}">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a14;color:#e8e8f2;font:18px/1.5 system-ui,sans-serif;text-align:center;padding:1.5rem;box-sizing:border-box}a{color:#00e5ff}</style>
</head><body><p>${x(d.title)}<br><a id="go" href="${x(d.target)}">Open the entry →</a></p>
<script>location.replace(document.getElementById("go").href)</script>
</body></html>`;
}

module.exports = async (req, res) => {
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Cache-Control", "no-store"); // the answer depends on who is asking, so the edge must not keep it
  const p = req.query || {};
  const slug = String(p.slug || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 60);
  const id = /^\d{1,9}$/.test(String(p.id || "")) ? parseInt(p.id, 10) : 0;
  const fallback = SITE + pageOf(slug) + (id ? "#e" + id : "");
  const go = to => { res.statusCode = 302; res.setHeader("Location", to); res.end(); };
  if (req.method !== "GET" && req.method !== "HEAD") { res.statusCode = 405; res.end("GET only"); return; }
  if (!id) { go(SITE + "registry.html"); return; }
  const ua = String((req.headers && req.headers["user-agent"]) || "");
  if (!p.preview && !BOT.test(ua)) { go(fallback); return; }
  try {
    const q = R.sql();
    const rows = await q.query(`SELECT ${R.PUBLIC} FROM registry_entries WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!rows.length) { go(SITE + "registry.html"); return; }
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html(describe(R.pub(rows[0]))));
  } catch (e) {
    console.error("registry-entry", e && e.message);
    go(fallback);
  }
};
module.exports.describe = describe;
module.exports.html = html;
