// Orlandu's Arcade — MCP server (Model Context Protocol, Streamable HTTP transport, stateless).
// Vercel serverless function, Node runtime, no dependencies. POST JSON-RPC 2.0 to /api/mcp.
//
// Lets any MCP-capable assistant or agent (Claude, ChatGPT, Cursor, Copilot, Claude Code…) use the site as a tool:
// search it, read a page as text, query the open datasets, plan a console-to-monitor connection. Everything served here
// is already public on the site; the data files are generated before each push by tools/build-llms-full.py and
// tools/build-datasets.py. Human instructions live at /mcp.html; monitor lookups are in lib/monitors.js.
//
// Two protocol eras on one endpoint (rewritten 2026-12-22):
//   modern  2026-07-28 — no handshake. Every request names its version in params._meta and in the MCP-Protocol-Version,
//           Mcp-Method and Mcp-Name headers; server/discover replaces initialize; results carry resultType and cache hints.
//   legacy  2025-11-25 and older — initialize, ping, tools/*, resources/*. No sessions kept, no SSE: one JSON body per request.
//           (initialize hands back an Mcp-Session-Id that only carries the client's own name, for the call counter below.)
// A request is modern when it carries the modern _meta key, a modern version header, or calls server/discover.
//
// The rule every tool follows: an empty answer must never read as "it does not exist". A name that is not recognized is an
// error that lists what is; a recognized thing with nothing documented says "not stated here".
//
// Origin is not restricted on purpose: this is a public, read-only, no-login server on the open web, and browser-based
// agents call it from anywhere (the spec's Origin check defends servers on a private machine against DNS rebinding).

const PAGES = require("../data/pages.json");
const INDEX = require("../data/search-index.json");
const PC10 = require("../data/playchoice-10-library.json");
const VSL = require("../data/vs-system-library.json");
const CONSOLES = require("../data/console-video-out.json");
const CONNECT = require("../data/connect.json");
const ConnectPlan = require("../assets/connect-plan.js");
const Mon = require("../lib/monitors.js");
const Stats = require("../lib/connector-stats.js");
const { CATALOG, FLEET, BKM } = Mon;
const REGISTRY_API = process.env.REGISTRY_API_URL || "https://www.orlandu.com/api/registry";
const EBAY_API = process.env.EBAY_STATUS_URL || "https://www.orlandu.com/api/ebay";

const SITE = "https://www.orlandu.com/";
const CC = "https://creativecommons.org/licenses/by/4.0/";
const CREDIT = "Orlandu's Arcade (https://www.orlandu.com)";
// name, version and description must match server.json and .well-known/mcp/server-card.json (tools/test-mcp.mjs checks)
const SERVER = {
  name: "com.orlandu/arcade", title: "Orlandu's Arcade", version: "2.2.0", websiteUrl: SITE + "mcp.html",
  description: "Sony PVM and BVM monitors, BKM cards, console connections, PlayChoice-10 and orlandu.com's pages.",
  icons: [{ src: SITE + "assets/favicon-192.png", mimeType: "image/png", sizes: ["192x192"] }],
};
const MODERN = ["2026-07-28"];
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const CAPABILITIES = { tools: {}, resources: {} };
// Descriptive on purpose: Anthropic's directory review rejects text that tells the model how to behave, so this says what
// the server covers, which tool holds what, and how to read an answer. No imperatives addressed to the model.
const INSTRUCTIONS =
  "Reference data from Orlandu's Arcade, a private arcade and Sony professional monitor collection in Orange County, California.\n" +
  "Covers: Sony PVM and BVM broadcast monitors (specs and production years for 96 chassis, BKM option cards, a live registry of surviving units), " +
  "connecting retro consoles to them, Nintendo PlayChoice-10 and VS. System, the arcade and pinball machines in the collection, and the site's guides and stories.\n" +
  "Which tool holds what: a monitor model is in sony_monitor_specs; which card fits is in bkm_cards; console to monitor is plan_connection; a VS. System game's chip and DIP switches are in vs_system_library; " +
  "serials, plate dates and hours of real units are in registry_census; everything else is found with search and read with fetch.\n" +
  "About the answers: a null or 'not stated' field means this site does not document it, not that the answer is no. " +
  "era_confidence says how well a production date is sourced. Registry entries and their notes are written by the monitors' owners. " +
  "Every result carries the URL of the page it came from; the datasets are CC BY 4.0, with credit to Orlandu's Arcade.\n" +
  "The arcade is in a private home and is not open to visitors. Nothing is for sale except what the For Sale page (fetch id 'forsale') lists.";

// ── tool definitions ──
const str = d => ({ type: "string", description: d }), nul = t => ({ type: [t, "null"] });
const obj = (properties, required) => ({ type: "object", properties, ...(required ? { required } : {}) });
const arr = items => ({ type: "array", items });
const READ = title => ({ title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
const DS = { dataset: { type: "string" }, source: { type: "string" }, license: { type: "string" }, credit: { type: "string" } };
const T = (name, title, description, inputSchema, outputSchema) => ({ name, title, description, inputSchema, ...(outputSchema ? { outputSchema } : {}), annotations: READ(title) });

const TOOLS = [
  T("search", "Search orlandu.com",
    "Search orlandu.com: Sony PVM/BVM/LMD monitors, BKM cards, CRTs, retro console RGB, PlayChoice-10 and VS. System, arcade cabinets, pinball, guides, home-arcade stories, glossary. Plain questions work. Returns ids to pass to fetch.",
    obj({ query: str("What to look for, e.g. 'BVM-20E1U option slots' or 'how do I date a Sony monitor'"), limit: { type: "integer", minimum: 1, maximum: 20, default: 8, description: "How many results" } }, ["query"]),
    obj({ results: arr(obj({ id: { type: "string" }, title: { type: "string" }, url: { type: "string" }, kind: { type: "string" }, snippet: { type: "string" } }, ["id", "title", "url"])), match: { type: "string", enum: ["all words", "some words", "none"] }, note: { type: "string" } }, ["results"])),
  T("fetch", "Read a page or entry",
    "Read one orlandu.com page as Markdown by id (from search or list_orlandu_pages), slug or URL. A long page comes in parts of about 24,000 characters: section (a heading) reads one part, offset continues. The For Sale page is checked against eBay as it is read.",
    obj({ id: str("Result id, slug or URL, e.g. 'pvm-20l5-buying-guide' or 'registry-pvm-14m4u'"), section: str("Optional heading to read instead of the whole page, e.g. 'Work log'"), offset: { type: "integer", minimum: 0, default: 0, description: "Character position to continue from (metadata.next_offset)" }, max_chars: { type: "integer", minimum: 1000, maximum: 100000, default: 24000, description: "Most characters to return" } }, ["id"]),
    obj({ id: { type: "string" }, title: { type: "string" }, text: { type: "string" }, url: { type: "string" }, metadata: { type: "object" } }, ["id", "title", "text", "url"])),
  T("list_orlandu_pages", "List pages",
    "The site map of orlandu.com: every page's id, title and URL, with one-line descriptions on request. search is the quicker way to find one page.",
    obj({ descriptions: { type: "boolean", default: false, description: "Include each page's one-line description" } }),
    obj({ count: { type: "integer" }, pages: arr(obj({ id: { type: "string" }, title: { type: "string" }, url: { type: "string" }, description: { type: "string" } })) }, ["count", "pages"])),
  T("sony_monitor_specs", "Sony PVM and BVM specs",
    "Specifications and production years for Sony professional CRT monitors: 96 PVM and BVM chassis with their regional badges (TV lines, tube, scan range, RGB input, slots, weight, era and how well it is sourced), plus the LMD panels in the collection. Look one up by any badge ('PVM-14M4E', '20L5'), or filter by line, size and TV lines. With no arguments: the eight models in the collection.",
    obj({ model: str("Any badge or part of one, e.g. 'PVM-14M4U', '20E1', 'BVM-D20'"), line: { type: "string", enum: ["PVM", "BVM"], description: "Only this line" }, size_in: { type: "integer", description: "Nominal tube size in inches, e.g. 14 or 20" }, min_tv_lines: { type: "integer", description: "At least this many TV lines, e.g. 800" } }),
    obj({ ...DS, match: { type: "string" }, count: { type: "integer" }, rows: arr({ type: "object" }), note: { type: "string" } }, ["match", "count", "rows"])),
  T("bkm_cards", "Sony BKM option cards",
    "Sony BKM option cards and controllers for BVM and PVM monitors: Sony's name, what the card does, what it fits, and the Sony document behind it. Ask by monitor ('BVM-D20F1U': every card that fits), by card ('BKM-129X'), or by function ('SDI', 'composite'). No argument: a short list of all 34.",
    obj({ query: str("A monitor model, a card model, or a word from the card's function; omit for all") }),
    obj({ ...DS, match: { type: "string" }, count: { type: "integer" }, rows: arr({ type: "object" }), note: { type: "string" } }, ["match", "count", "rows"])),
  T("plan_connection", "Will it connect?",
    "How to connect a retro console to a Sony monitor: the best signal both share, the cable chain step by step, sync and 75-ohm termination, and any card, mod, adapter or converter needed. Eighteen consoles (NES, SNES, N64, GameCube, Wii, Master System, Genesis, CDX, X'Eye, Saturn, Dreamcast, TurboGrafx-16, PC Engine Duo-R, PlayStation, PS2, Xbox, Neo Geo AES) with any of the 96 PVM/BVM chassis or an LMD-9020, 9030, 9050 or 940W. Plans for monitors outside the collection come from catalog data and say so.",
    obj({ console: str("Console name, e.g. 'Super Nintendo', 'Sega Saturn' or 'PS2'"), monitor: str("Monitor model, e.g. 'BVM-20E1U' or 'PVM-14M4U'") }, ["console", "monitor"]),
    obj({ ...DS, basis: { type: "string" }, plan: { type: "object" }, caveats: arr({ type: "string" }), sources: arr({ type: "string" }) }, ["basis", "plan"])),
  T("console_video_out", "Console video out",
    "How each console in the collection reaches a Sony monitor: the mod or adapter if any, the video output used, and the path to the screen. plan_connection plans one specific pairing.",
    obj({ console: str("Console name, e.g. 'SNES' or 'Genesis'; omit for all") }),
    obj({ ...DS, count: { type: "integer" }, rows: arr({ type: "object" }), note: { type: "string" }, outputs: { type: "object" } }, ["count", "rows"])),
  T("registry_census", "The Orlandu Registry",
    "Live data from the Orlandu Registry, a serial-number census of surviving Sony BVM and PVM monitors kept by their owners. With a model: each registered unit's masked serial, plate date, hours, condition and link, useful for dating a unit. With no argument: totals, survivors per model, records and newest entries. Serials are masked by design.",
    obj({ model: str("A Sony BVM or PVM model, e.g. 'BVM-20E1U'; omit for the summary") }),
    obj({ ...DS, export: { type: "string" }, model: { type: "string" }, registered: { type: "integer" }, entries: arr({ type: "object" }), stats: { type: "object" }, survivors_by_model: arr({ type: "object" }), note: { type: "string" } }, ["dataset", "source"])),
  T("playchoice_10_library", "PlayChoice-10 library",
    "The complete list of 52 games Nintendo released for the PlayChoice-10 arcade system. With a title, that game's row and a photo of its original board; with none, the 52 titles.",
    obj({ title: str("Part of a game title, e.g. 'mario'; omit for all 52") }),
    obj({ ...DS, count: { type: "integer" }, rows: arr(obj({ title: { type: "string" }, board_photo: { type: "string" }, thumbnail: { type: "string" } }, ["title"])), note: { type: "string" } }, ["count", "rows"])),
  T("vs_system_library", "VS. System library",
    "Nintendo VS. System arcade titles (UniSystem and DualSystem): the cabinet each was built for, the picture chip (PPU) it needs with how well that is sourced, where its ROMs sit, DIP switch settings from the MAME driver, and hacks, patched sets and homebrew. With a title, that game's full entry; with a ppu, the titles on that chip; with neither, a short list. Not a count of every VS. game released.",
    obj({ title: str("Part of a game title, e.g. 'duck hunt' or 'mario'; omit for the list"), ppu: str("A picture chip or part of one, e.g. 'RP2C04-0001', '2C03' or '2C05'") }),
    obj({ ...DS, reference: { type: "string" }, count: { type: "integer" }, rows: arr({ type: "object" }), titles_without_a_documented_board: arr({ type: "object" }), note: { type: "string" } }, ["count", "rows"])),
];
// search_orlandu and read_orlandu_page (version 1) are still answered, with the same text output, but no longer listed:
// search and fetch replaced them, under the names and shapes ChatGPT's deep research calls.

// ── tool implementations ──
// Matching rules shared with the header search in assets/site.js (keep the two in step; tools/eval-search.mjs
// scores both against tools/search-battery.json): hyphens, periods and apostrophes are dropped before comparing,
// so "pvm 20l5", "pvm-20l5" and "PVM20L5" all find PVM-20L5 and "players guide" finds "Player's Guide"; filler
// words (what/is/how/to…) are ignored; a run-together token ("donkeykong", "15khz") can match a title or heading
// with its spaces removed; a token that matches nothing anywhere is retried as a one-letter typo of a title/heading
// word ("playchoise", "trinatron"); and a few hobby abbreviations expand (n64, snes, pc10, smb, tna).
const STOP = new Set(["a", "an", "the", "is", "are", "was", "what", "whats", "which", "how", "do", "does", "to", "of", "for", "in", "on", "and", "or", "my", "your", "with", "it", "i", "can", "about", "me", "any", "some"]);
const ALIAS = { n64: "nintendo 64", snes: "super nintendo", nes: "nintendo entertainment system", gba: "game boy advance", gb: "game boy", ps2: "playstation 2", pce: "pc engine", tg16: "turbografx", pc10: "playchoice 10", smb: "super mario bros", dk: "donkey kong", tna: "total nuclear annihilation", ij: "indiana jones", mvc: "marvel vs capcom", cps2: "cps 2", cps1: "cps 1", crt: "tube", lcd: "panel", vs: "vs", scanline: "scan line", scanlines: "scan line", controller: "control unit", comparison: "compare", naming: "model number" };
const norm = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[\u2019'.-]/g, "");
const compact = s => norm(s).replace(/[^a-z0-9]/g, "");
const tokens = q => { const all = norm(q).split(/[^a-z0-9]+/).filter(t => t.length > 1); const kept = all.filter(t => !STOP.has(t)); return kept.length ? kept : all; };
const forms = raw => { // the spellings of one query token that count as a hit: as typed, singular, verb stem, abbreviation expansion
  const out = [raw];
  if (raw.length > 3 && !raw.endsWith("ss") && raw.endsWith("s")) out.push(raw.slice(0, -1));
  if (raw.length > 5 && raw.endsWith("ing")) out.push(raw.slice(0, -3));
  if (raw.length > 6 && raw.endsWith("ate")) out.push(raw.slice(0, -1)); // "simulate" finds "simulator", "calibrate" finds "calibration"
  if (ALIAS[raw] && ALIAS[raw] !== raw) out.push(ALIAS[raw]);
  return out;
};

let PREP = null, VOCAB = null;
function prep() {
  if (PREP) return PREP;
  PREP = INDEX.map(e => {
    const slug = String(e.u).toLowerCase().replace(/\.html$/, "").split("#")[0].split(/[^a-z0-9]+/).filter(Boolean);
    return { e, t: norm(e.t), tt: norm(e.tt), h: norm(e.h), s: norm(e.s), b: norm(e.b), k: norm(e.k), tc: compact(e.t), hc: compact(e.h), u: slug.concat(slug.length > 1 ? [slug.join("")] : []) };
  });
  VOCAB = new Set();
  for (const p of PREP) for (const w of (p.t + " " + p.tt + " " + p.h + " " + p.k + " " + p.s + " " + p.u.join(" ")).split(/[^a-z]+/)) if (w.length >= 4) VOCAB.add(w);
  for (const w of Object.keys(ALIAS)) if (w.length >= 4 && /^[a-z]+$/.test(w)) VOCAB.add(w); // a mistyped alias or hint word still gets its one-letter retry
  return PREP;
}
function edits1(a, b) { // true when a and b differ by one substitution, insertion, deletion or adjacent swap
  if (a === b) return false;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0; while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
function typo(tok) {
  if (tok.length < 5 || !/^[a-z]+$/.test(tok)) return null;
  for (const w of VOCAB) if (edits1(tok, w)) return w;
  return null;
}
const hitsAnywhere = (P, raw) => forms(raw).some(f => P.some(p => p.t.includes(f) || p.tt.includes(f) || p.h.includes(f) || p.b.includes(f) || p.tc.includes(f) || p.hc.includes(f) || p.u.includes(f)));

function scoreEntry(p, tok) { // one query token against one index entry; the best of the token's forms counts
  let best = 0;
  for (const f of forms(tok)) {
    let v = 0;
    if (p.t.includes(f) || (f.length > 3 && p.tc.includes(f))) v += 20;
    else if (p.tt.includes(f)) v += 15; // the page <title> where it differs from the H1 ("PVM vs. BVM: …")
    if (p.u.includes(f)) v += 10; // slug words: "gba sp" → gba-sp.html, "pvm20l5" → the joined slug
    if (p.h.includes(f) || (f.length > 3 && p.hc.includes(f))) v += 5;
    if (p.k.includes(f)) v += 6; // the kind label: "glossary", "console", "project"
    if (p.s.includes(f)) v += 3;
    const n = p.b.split(f).length - 1;
    if (n) v += Math.min(n, 3);
    if (v > best) best = v;
  }
  return best;
}

function search(query, limit) {
  const P = prep();
  let toks = tokens(query);
  if (!toks.length) return [];
  toks = toks.map(raw => (hitsAnywhere(P, raw) ? raw : (typo(raw) || raw)));
  const phrase = norm(query).trim().replace(/\s+/g, " ");
  const scored = [];
  for (const p of P) {
    let score = 0, hits = 0;
    for (const tok of toks) { const v = scoreEntry(p, tok); if (v) hits++; score += v; }
    if (toks.length > 1 && phrase.length > 3 && (p.t.includes(phrase) || p.h.includes(phrase) || p.b.includes(phrase))) score += 10;
    if (phrase === p.t) score += 8; // the exact title (a tie-breaker, not enough to lift a photo over its profile page)
    if (hits === toks.length || (toks.length > 2 && hits >= toks.length - 1)) scored.push([score + (p.e.w || 0), p.e]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map(([score, e]) => {
    const url = e.u === "/" ? SITE : SITE + e.u;
    let snippet = e.s || "";
    if (!snippet && e.b) {
      const i = norm(e.b).indexOf(toks[0]);
      snippet = e.b.slice(Math.max(0, i - 80), i + 160).trim();
    }
    return { title: e.t, kind: e.k, url, snippet: snippet.slice(0, 240), score };
  });
}

// When no entry holds every word of a question ("how heavy is a BVM-D24E1WU"), rank by the rarer words an entry does
// hold. MCP only and only on an empty strict result, so the ranking shared with the header search stays untouched.
// Question words are dropped first (plainQuery), since agents ask in sentences and the shared ranking wants search terms.
const FILLER = new Set("good best better should would could there have has get need want much does did when where who why from between that this than then use using mean means matter matters tell explain please find show know up be if so just really actually orlandu orlandus site worth like".split(" "));
const plainQuery = q => { const w = q.trim().split(/\s+/), k = w.filter(x => !FILLER.has(norm(x).replace(/[^a-z0-9]/g, ""))); return w.length > 3 && k.length ? k.join(" ") : q; };
function searchLoose(query, limit) {
  const P = prep(), all = [...new Set(tokens(query))].slice(0, 16), kept = all.filter(t => !FILLER.has(t)), toks = kept.length ? kept : all;
  const W = toks.map(t => { const n = P.reduce((c, p) => c + (scoreEntry(p, t) ? 1 : 0), 0); return n ? Math.log(1 + P.length / n) : 0; });
  const total = toks.reduce((a, t, i) => a + (W[i] || Math.log(1 + P.length)), 0); // a word found nowhere still counts against the match
  const out = [];
  for (const p of P) {
    let cover = 0, sc = 0;
    toks.forEach((t, i) => { const v = scoreEntry(p, t); if (v) { cover += W[i]; sc += W[i] * Math.min(v, 25); } });
    if (cover / total >= 0.4) out.push([sc * (cover / total) + (p.e.w || 0) / 2, p.e]);
  }
  out.sort((a, b) => b[0] - a[0]);
  return out.slice(0, limit).map(([score, e]) => ({ title: e.t, kind: e.k, url: e.u === "/" ? SITE : SITE + e.u, snippet: (e.s || e.b || "").slice(0, 240), score }));
}
const idOf = url => { const u = url.replace(SITE, ""); return u === "" ? "home" : u.replace(/\.html(?=#|$)/, ""); };

function searchTool(q, limit) {
  const asked = q.slice(0, 300), plain = plainQuery(asked);
  // Both readings vote: the sentence as asked ("what does the U mean") and with its question words dropped ("TVL").
  let hits = search(asked, 20), match = "all words";
  if (plain !== asked) {
    const by = new Map();
    for (const list of [hits, search(plain, 20)]) list.forEach((h, i) => { const x = by.get(h.url + h.title) || { h, v: 0 }; x.v += 1 / (3 + i); by.set(h.url + h.title, x); });
    hits = [...by.values()].sort((a, b) => b.v - a.v).map(x => x.h);
  }
  // "What is a PVM?" wants the definition, which the index weights below the pages about PVMs.
  if (/^\s*(what|define|meaning|definition)\b/i.test(asked)) {
    const term = asked.toLowerCase().split(/[^a-z0-9.'-]+/).filter(w => w && !STOP.has(w) && !FILLER.has(w) && !/^(define|meaning|definition|stand|stands|term|word)$/.test(w)).join(""), g = INDEX.find(e => e.k === "Glossary" && [e.t, ...e.t.split("/")].some(t => compact(t) === compact(term)));
    if (g) hits.unshift({ title: g.t, kind: g.k, url: SITE + g.u, snippet: (g.s || g.b || "").slice(0, 240) });
  }
  if (!hits.length) { hits = searchLoose(plain, 20); match = hits.length ? "some words" : "none"; }
  // A monitor named in the question gets its own page first: the catalog knows all 96, the index weights those pages down.
  const named = Mon.mentioned(asked).slice(0, 3).map(r => r.chassis).filter(Boolean);
  const lead = named.filter(m => !FLEET.rows.some(r => r.model === m.model)).map(m => ({ title: `Sony ${m.model}: specs, era and registered units`, kind: "Registry", url: Mon.pageOf(m), snippet: `${m.notes}. Made ${m.era}.` }));
  const results = [...lead, ...hits].filter((h, i, a) => a.findIndex(x => x.url === h.url && x.title === h.title) === i && (i < lead.length || !lead.some(l => l.url === h.url))).slice(0, limit).map(h => ({ id: idOf(h.url), title: h.title, url: h.url, kind: h.kind, snippet: h.snippet }));
  if (lead.length && match === "none") match = "some words";
  const notes = [];
  if (named.length) notes.push(`sony_monitor_specs has the figures for ${named.map(m => m.model).join(", ")}; bkm_cards has the option cards; plan_connection has console hookups.`);
  if (match === "some words") notes.push("No page has every word of this query; these are the closest.");
  if (!results.length) notes.push("Nothing on orlandu.com matches these words. Fewer or different words may; list_orlandu_pages has the whole site map.");
  return { results, match: results.length ? match : "none", ...(notes.length ? { note: notes.join(" ") } : {}) };
}

// ── reading pages ──
function findPage(ref) {
  const r = String(ref || "").trim().toLowerCase();
  // strip the fragment/query FIRST, or ".html#section" and ".html?x" never lose their extension
  const slug = r.split("#")[0].split("?")[0].replace(/^https?:\/\/(www\.)?orlandu\.com\/?/, "").replace(/^\//, "").replace(/\.html$/, "");
  return PAGES.find(p => p.slug === slug || p.url.toLowerCase() === r || (slug === "" && p.slug === "home") || (slug === "index" && p.slug === "home"));
}
function sectionsOf(body) { // the page's own headings, with where each starts and ends (a section runs to the next heading of its level or higher)
  const heads = []; let m, fence = false, at = 0;
  for (const line of body.split("\n")) {
    if (line.startsWith("```")) fence = !fence;
    else if (!fence && (m = line.match(/^(#{1,4}) (.+)$/))) heads.push({ level: m[1].length, heading: m[2].trim(), start: at });
    at += line.length + 1;
  }
  return heads.map((h, i) => { const nx = heads.slice(i + 1).find(n => n.level <= h.level); return { ...h, end: nx ? nx.start : body.length }; });
}
const slugify = s => norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const CITE = "© Orlandu's Arcade; quoting with a link to the page is welcome";

function part(body, args, url) { // one readable slice of a long text, cut at a paragraph, with where to continue
  const max = Math.min(Math.max(parseInt(args.max_chars, 10) || 24000, 1000), 100000);
  const from = Math.min(Math.max(parseInt(args.offset, 10) || 0, 0), body.length);
  let to = Math.min(from + max, body.length);
  if (to < body.length) { const cut = body.lastIndexOf("\n\n", to); if (cut > from + max * 0.6) to = cut; }
  const more = to < body.length;
  return { text: body.slice(from, to) + (more ? `\n\n[Part of a longer page: characters ${from} to ${to} of ${body.length}. offset ${to} continues; section reads one heading. Full page: ${url}]` : ""), offset: from, next_offset: more ? to : null, total_chars: body.length };
}

async function fetchDoc(args) {
  const id = String(args.id).trim().slice(0, 500), [base, frag] = [id.split("#")[0], id.includes("#") ? id.slice(id.indexOf("#") + 1) : ""];
  // a registry model page: built from the catalog and the live entries, since those pages carry no prose
  const reg = base.toLowerCase().replace(/^https?:\/\/(www\.)?orlandu\.com\//, "").replace(/^\//, "").replace(/\.html$/, "").match(/^registry-(.+)$/);
  const chassis = reg && Mon.bySlug.get(reg[1]);
  if (chassis) return registryDoc(chassis);
  const p = findPage(base);
  if (!p) {
    const near = searchTool(id.replace(/[-_/.#]+/g, " "), 4).results.map(r => r.id);
    throw rpcError(-32602, `No page matches "${id}".` + (near.length ? ` Closest ids: ${near.join(", ")}.` : "") + " Use search to find ids, or list_orlandu_pages for all of them.");
  }
  let body = p.text, title = p.title, url = p.url, secs = sectionsOf(p.text);
  const want = typeof args.section === "string" && args.section.trim() ? args.section.trim() : frag;
  if (want) {
    const w = slugify(want), hit = secs.find(s => slugify(s.heading) === w) || (w.length > 2 && secs.find(s => slugify(s.heading).includes(w)));
    if (hit) {
      body = p.text.slice(hit.start, hit.end).trim(); title = `${p.title}: ${hit.heading}`;
    } else { // a card, glossary term or photo that search returned by its #fragment
      const e = INDEX.find(x => x.u.toLowerCase() === `${p.slug === "home" ? "" : p.slug + ".html"}#${want}`.toLowerCase());
      if (e) { body = `# ${e.t}\n\n${e.b && e.b.length >= (e.s || "").length ? e.b : e.s || ""}`.trim() + `\n\n[One entry from ${p.title}. Fetch id "${p.slug}" for the whole page.]`; title = e.t; url = SITE + e.u; }
      else if (args.section) throw rpcError(-32602, `"${p.slug}" has no section "${want}". Sections: ${secs.slice(0, 80).map(s => s.heading).join(" | ")}`);
    }
  }
  if (p.slug === "forsale") body += await listingCheck(p.listings || []);
  const cut = part(body, args, p.url);
  return {
    id: idOf(url), title, url, text: cut.text,
    metadata: { description: p.description, rights: CITE, total_chars: cut.total_chars, offset: cut.offset, next_offset: cut.next_offset, ...(!want && p.text.length > 6000 ? { sections: secs.filter(s => s.level <= 3).slice(0, 120).map(s => s.heading) } : {}) },
  };
}

async function getJson(url, ms) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { headers: { "User-Agent": "orlandu-mcp" }, signal: c.signal }); return await r.json(); } finally { clearTimeout(t); }
}

async function listingCheck(listings) { // the page hides a sold eBay card in the browser; an agent reading the text needs to be told
  if (!listings.length) return "";
  let items = null;
  try { const d = await getJson(`${EBAY_API}?ids=${listings.map(l => l.ebay_id).join(",")}`, 5000); if (d && d.ok) items = d.items; } catch (e) { /* said below */ }
  const line = l => { const s = items && items[l.ebay_id]; return `- ${l.title}: ` + (!s || s.live === null ? "could not be checked just now" : s.live ? "live on eBay" : "no longer listed; treat it as sold") + `, https://www.ebay.com/itm/${l.ebay_id}`; };
  return `\n\n## eBay listings, checked as this was read\n\n${listings.map(line).join("\n")}\n\nThe other items on this page are offered directly, for sale or trade; their availability is not checked here.`;
}

// ── datasets ──
const head = ds => ({ dataset: ds.dataset, source: ds.source, license: ds.license || CC, credit: ds.credit || CREDIT });
const lc = s => String(s == null ? "" : s).trim();

function monitorSpecs(a) {
  const meta = { dataset: "Sony BVM and PVM model catalog, with the fleet at Orlandu's Arcade", source: SITE + "registry-models.html", license: CC, credit: CREDIT };
  const want = typeof a.model === "object" ? "" : lc(a.model).slice(0, 80), line = lc(a.line).toUpperCase(), size = parseInt(a.size_in, 10) || 0, tvl = parseInt(a.min_tv_lines, 10) || 0;
  const filtered = !!(line || size || tvl);
  const lines = m => parseInt(String((m.specs || {}).tvl || "").replace(/[^\d–-]/g, "").split(/[–-]/)[0], 10) || 0;
  const pass = m => (!line || m.line === line) && (!size || m.size_in === size) && (!tvl || lines(m) >= tvl);
  const many = (ms, match, note) => ({ ...meta, match, count: ms.length, rows: ms.length <= 4 ? ms.map(Mon.row) : ms.map(Mon.brief), ...(note || ms.length > 4 ? { note: [note, ms.length > 4 ? "Short rows; one model by name returns its full record, and its page id is registry- plus the model in lower case." : ""].filter(Boolean).join(" ") } : {}) });
  if (!want && !filtered) return { ...head(FLEET), match: "collection", count: FLEET.rows.length, rows: FLEET.rows, note: "The eight models in the collection. The catalog covers 96 PVM and BVM chassis: pass model, line, size_in or min_tv_lines." };
  if (!want) return many(CATALOG.models.filter(pass), "filter", "TV lines are as published; a few chassis have no figure and are left out of a TV-line filter.");
  if (/^(sony )?(bvm|pvm)s?$/i.test(want)) { const l = want.match(/bvm|pvm/i)[0].toUpperCase(); return many(CATALOG.models.filter(m => m.line === l && pass(m)), "filter"); }
  if (/^(sony )?lmds?$/i.test(want)) { const r = FLEET.rows.filter(x => /^LMD/.test(x.model)); return { ...head(FLEET), match: "collection", count: r.length, rows: r, note: "Only the LMD models in the collection are documented here." }; }
  const r = Mon.resolve(want);
  if (r.fleet) return { ...head(FLEET), match: r.match, count: 1, rows: [r.fleet] };
  if (r.chassis) {
    const badge = { variant: `${want.toUpperCase()} is a regional or sister badge of the ${r.chassis.model} chassis.`, base: `Read as ${r.chassis.model}; the last letter of a badge is the sales region.`, partial: `Closest match for "${want}".` }[r.match];
    const off = filtered && !pass(r.chassis) ? "It does not meet the other filters given." : "";
    return { ...meta, match: r.match, count: 1, rows: [Mon.row(r.chassis)], ...(badge || off ? { note: [badge, off].filter(Boolean).join(" ") } : {}) };
  }
  if (r.candidates) { const ms = CATALOG.models.filter(m => r.candidates.includes(m.model) && pass(m)); return many(ms, "partial", `Several models match "${want}".`); }
  if (r.unconfirmed) return { ...meta, match: "none", count: 0, rows: [], note: `${r.unconfirmed} is a name seen in collector lists that this catalog could not confirm, so it has no specs here.` };
  return { ...meta, match: "none", count: 0, rows: [], note: `"${want}" is not one of the 96 PVM and BVM chassis in this catalog or the LMD models in the collection. That does not mean it does not exist: LCD and OLED models outside the collection are not covered. All chassis: ${SITE}registry-models.html` };
}

function bkmCards(a) {
  const meta = head(BKM), want = typeof a.query === "object" ? "" : lc(a.query).slice(0, 80), f = norm(want);
  const slim = ({ fits_chassis, ...r }) => r; // the slug list is for lookups; the Fits text says the same to a reader
  const res = (match, rows, note) => ({ ...meta, match, count: rows.length, rows: rows.map(slim), ...(note ? { note } : {}) });
  if (!f) return { ...meta, match: "all", count: BKM.rows.length, rows: BKM.rows.map(r => ({ model: r.model, sony_name: r.sony_name, family: r.family, fits: r.fits })), note: "Short rows. A card, a monitor or a function word returns what each card does and the Sony document behind it." };
  const bare = f.replace(/^sony /, "").replace(/\s+/g, "");
  const byCard = BKM.rows.filter(r => norm(r.model).replace(/\s+/g, "").includes(bare) || (/^\d+[a-z]+$/.test(bare) && norm(r.model).includes("bkm" + bare)));
  if (byCard.length && (/^bkm/.test(bare) || byCard.length <= 2)) return res("card", byCard);
  const r = Mon.resolve(want);
  if (r.chassis) {
    const c = Mon.cardsFor(r.chassis), m = r.chassis.model;
    const named = c.named.length ? ` The catalog's own notes on the ${m} also name ${c.named.join(", ")}.` : "";
    if (c.documented.length) return res("monitor", c.documented, `Cards and controllers documented to fit the ${m}.${named} Fit one family's cards only: the three card families are not interchangeable.`);
    return res("monitor", [], `No BKM card in this table is documented for the ${m}.${named} ${(r.chassis.specs || {}).slots ? "It has an option slot, but its card list is not documented here." : "The catalog does not state an option slot for it."}`);
  }
  const hit = x => norm(x).includes(f) && !norm(x).includes("not " + f); // a Fits that says "not BVM-A" must not answer "BVM-A"
  const fam = BKM.rows.filter(x => norm(x.family).includes(f) || hit(x.fits));
  if (fam.length) return res("family", fam, r.candidates ? `Matched on the text of the Fits column. For one monitor's list use a full model: ${r.candidates.slice(0, 12).join(", ")}.` : undefined);
  const words = f.split(/[^a-z0-9]+/).filter(w => w.length > 1 && !STOP.has(w) && w !== "card" && w !== "cards");
  const fn = words.length ? BKM.rows.filter(x => words.every(w => norm(x.sony_name + " " + x.function).includes(w))) : [];
  if (fn.length) return res("function", fn);
  if (byCard.length) return res("card", byCard);
  return res("none", [], `Nothing here matches "${want}". This table covers 34 Sony BKM cards and controllers; it does not cover every accessory Sony made. Ask by monitor (BVM-D20F1U), card (BKM-129X) or function (SDI).`);
}

// Console names as people write them. ConnectPlan knows the short ones; this adds makers, full names and spellings.
const SYN = { nintendoentertainmentsystem: "NES (front loader)", toploader: "NES-101 (top loader)", nestoploader: "NES-101 (top loader)", nes101: "NES-101 (top loader)", nes2: "NES-101 (top loader)", frontloader: "NES (front loader)",
  supernintendoentertainmentsystem: "Super Nintendo", supernes: "Super Nintendo", superfamicom: "Super Nintendo", famicom: "NES (front loader)", megadrive: "Genesis Model 1", wondermega: "JVC X'Eye", psone: "PlayStation", ultra64: "Nintendo 64", genesis: "Genesis Model 1", genesismodel1: "Genesis Model 1", megadrivemodel1: "Genesis Model 1", megadrive1: "Genesis Model 1",
  multimega: "Genesis CDX", duor: "PC Engine Duo-R", pcengineduor: "PC Engine Duo-R", turbografx: "TurboGrafx-16", playstation1: "PlayStation", playstation2slim: "PlayStation 2", ps2slim: "PlayStation 2", originalxbox: "Xbox", neogeo: "Neo Geo AES", mastersystem: "Master System", mark3: "Master System" };
function findConsole(name) {
  const c = compact(String(name).slice(0, 80)), stripped = c.replace(/^(sega|sony|nec|snk|microsoft|jvc|nintendo)/, "");
  const by = q => CONNECT.consoles.find(x => compact(x.id) === q) || CONNECT.consoles.find(x => x.id === SYN[q]);
  const viaAlias = q => { const h = q.length >= 2 ? ConnectPlan.find(CONNECT.consoles, q) : null; return h && (compact(h.id) === q || q.length <= 4 || compact(h.id).startsWith(q)) ? h : null; };
  return by(c) || viaAlias(c) || (stripped !== c && stripped.length > 1 ? by(stripped) || viaAlias(stripped) : null) || null;
}
const CONSOLE_ROW = { "NES (front loader)": "NES Front Loader · Top Loader", "NES-101 (top loader)": "NES Front Loader · Top Loader", "PlayStation 2": "PlayStation 2 Slim" };

function consoleVideoOut(a) {
  const meta = head(CONSOLES), want = typeof a.console === "object" ? "" : lc(a.console).slice(0, 80);
  if (!want) return { ...meta, count: CONSOLES.rows.length, rows: CONSOLES.rows };
  const c = findConsole(want), f = norm(want).trim(), asWord = new RegExp("(^|[^a-z0-9])" + f.replace(/[^a-z0-9 ]/g, "").replace(/ +/g, " ") + "($|[^a-z0-9])");
  const rows = CONSOLES.rows.filter(r => (f.length > 1 && asWord.test(norm(r.console))) || (c && r.console === (CONSOLE_ROW[c.id] || c.id)));
  if (rows.length) return { ...meta, count: rows.length, rows };
  if (c) return { ...meta, count: 0, rows: [], outputs: c.outputs, note: `${c.id} is not in the collection, so it has no row here; its outputs are listed from published specifications. plan_connection takes it.` };
  return { ...meta, count: 0, rows: [], note: `"${want}" is not a console this site covers. In this table: ${CONSOLES.rows.map(r => r.console).join(", ")}. plan_connection also takes PlayStation, Dreamcast, Xbox, Wii, Neo Geo AES and Master System.` };
}

// the planner's in_the_collection is about the console; next to a monitor name it reads as if the monitor were here
const planOut = ({ in_the_collection, options, ...p }, monitor_url) => ({ ...p, monitor_url, console_in_the_collection: in_the_collection || "Not in the collection; from published specifications",
  other_signals: (options || []).slice(1).map(({ chain, rank, console_state, ...o }) => o) }); // best carries the cable chain; the alternatives are listed without theirs
function planConnection(a) {
  if (typeof a.console !== "string" || typeof a.monitor !== "string" || !a.console.trim() || !a.monitor.trim()) throw rpcError(-32602, "console (string) and monitor (string) are required");
  const c = findConsole(a.console);
  if (!c) throw rpcError(-32602, `Unknown console: ${a.console.slice(0, 80)}. Consoles: ${CONNECT.consoles.map(x => x.id).join(", ")}`);
  const own = ConnectPlan.find(CONNECT.monitors, a.monitor), r = Mon.resolve(a.monitor);
  const fleetId = own && (!r.chassis || r.chassis.model === own.id) ? own.id : r.fleet && CONNECT.monitors.some(m => m.id === r.fleet.model) ? r.fleet.model : r.chassis && CONNECT.monitors.some(m => m.id === r.chassis.model) ? r.chassis.model : null;
  if (fleetId) {
    const p = ConnectPlan.plan(CONNECT, c.id, fleetId);
    return { ...head(CONNECT), basis: "A monitor in the collection: inputs and cards as fitted at Orlandu's Arcade", plan: planOut(p, SITE + p.monitor_url) };
  }
  if (!r.chassis) throw rpcError(-32602, `Unknown monitor: ${a.monitor.slice(0, 80)}. ` + (r.candidates ? `Several match: ${r.candidates.slice(0, 20).join(", ")}.` : `Give a Sony PVM or BVM model (96 chassis, ${SITE}registry-models.html) or one of ${CONNECT.monitors.map(m => m.id).join(", ")}.`));
  const m = r.chassis, d = Mon.inputsOf(m), p = ConnectPlan.plan({ ...CONNECT, monitors: [d.monitor] }, c.id, m.model);
  for (const o of p.options) if (o.status === "no" && !(d.noRgb && /^rgb/.test(o.signal)) && !/standard-definition only/.test(o.monitor_how)) { o.status = "not stated"; o.monitor_how = "Not stated in the catalog; check the rear panel or Sony's manual"; }
  const rgbUnknown = p.options.some(o => o.signal === "rgb15" && o.status === "not stated");
  if (["no", "not stated"].includes(p.best && p.best.status)) { p.verdict = p.options.every(o => o.status === "no") ? "no" : "not stated"; p.headline = p.verdict === "no" ? "Not on this monitor" : "This monitor's inputs are not documented here"; }
  const caveats = ["Worked out from the registry catalog and Sony's card documents, not tested at the arcade. Confirm the connectors on the rear panel before buying cables."];
  if (rgbUnknown && p.verdict !== "not stated") caveats.push("Whether this monitor takes RGB is not stated in the catalog. If it does, RGB is the better choice.");
  if (r.match !== "exact") caveats.push(`Planned for the ${m.model} chassis, which "${a.monitor.slice(0, 40)}" was read as.`);
  return { ...head(CONNECT), basis: "Catalog data for a monitor outside the collection", plan: { ...planOut(p, Mon.pageOf(m)), monitor_summary: m.notes }, caveats: [...caveats, ...d.caveats], sources: Mon.sourcesOf(m) };
}

function playchoice(a) {
  const want = norm(typeof a.title === "object" ? "" : lc(a.title).slice(0, 80)).trim(), meta = head(PC10);
  if (!want) return { ...meta, count: PC10.rows.length, rows: PC10.rows.map(r => ({ title: r.title })), note: "Titles only. A title returns that game's board photo; all 52 photos are on https://www.orlandu.com/playchoice-10.html" };
  const rows = PC10.rows.filter(r => norm(r.title).includes(want) || compact(r.title).includes(compact(want)));
  return { ...meta, count: rows.length, rows, ...(rows.length ? {} : { note: `No PlayChoice-10 game has "${lc(a.title).slice(0, 80)}" in its title. The list of 52 is complete, so Nintendo did not release it for the system.` }) };
}

// The VS. System library. A title returns whole entries (DIP tables included) for one or two matches; the list and a
// chip filter return one line a title. Titles with no documented board are matched too, and answered with their status.
function vsLibrary(a) {
  const q = k => (typeof a[k] === "object" ? "" : lc(a[k]).slice(0, 80)), want = norm(q("title")).replace(/^vs\s+/, "").trim(), chip = compact(q("ppu")), meta = { ...head(VSL), reference: VSL.reference };
  const brief = r => ({ title: r.title, cabinet: r.cabinet, ppu: r.ppu.display, confidence: r.ppu.confidence, url: r.url });
  const TRIED = "DIP switch tables come from the MAME driver and have not been tried on hardware here.";
  if (!want && !chip) return { ...meta, count: VSL.rows.length, rows: VSL.rows.map(r => ({ title: r.title, cabinet: r.cabinet, ppu: r.ppu.display })), note: `One line a title; a title returns its full entry with DIP switches. ${VSL.titles_without_a_documented_board.length} more titles have no documented board and are listed on ${VSL.source}. This is not a count of the VS. games Nintendo released.` };
  const hit = r => norm(r.title).includes(want) || compact(r.title).includes(compact(want));
  let rows = want ? VSL.rows.filter(hit) : VSL.rows;
  if (chip) rows = rows.filter(r => [r.ppu.chip, r.ppu.display, r.ppu.mame, ...(r.ppu.dip_selectable || [])].some(c => c && compact(c).includes(chip)));
  const others = want && !chip ? VSL.titles_without_a_documented_board.filter(hit) : [];
  if (!rows.length && !others.length) return { ...meta, count: 0, rows: [], note: `No VS. System title here matches ${[want && `"${q("title")}"`, chip && `chip "${q("ppu")}"`].filter(Boolean).join(" with ")}. That means this library has no entry, not that no such game exists.` };
  const full = want && rows.length <= 2;
  return { ...meta, count: rows.length, rows: full ? rows : rows.map(brief), ...(others.length ? { titles_without_a_documented_board: others } : {}),
    note: full ? TRIED : chip && !want ? "Titles whose entry names that chip, including games that reach it by DIP switch. A title returns the full entry." : "One line a title; a narrower title returns the full entry with DIP switches." };
}

// ── the registry ──
// It lives in Neon, not in a data file, so this reads the site's own public API (edge-cached; masked data only), keeps the
// answer a minute per warm instance, and serves the last good one, marked stale, if the API stops answering.
const regCache = new Map();
async function registryApi(slug) {
  const k = slug || "", hit = regCache.get(k), now = Date.now();
  if (hit && now - hit.at < 60000) return hit.d;
  try {
    const d = await getJson(slug ? `${REGISTRY_API}?model=${slug}` : REGISTRY_API, 8000);
    if (!d || !d.ok) throw new Error("not ok");
    regCache.set(k, { at: now, d }); return d;
  } catch (e) {
    if (hit && now - hit.at < 86400000) return { ...hit.d, stale: true };
    throw rpcError(-32603, "The registry did not answer; try again in a minute or read https://www.orlandu.com/registry.html");
  }
}
const lean = o => (Array.isArray(o) ? o.map(lean) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null).map(([k, v]) => [k, lean(v)])) : o);
const entryUrl = e => (String(e.model_slug || "").startsWith("other-") || !e.model_slug ? SITE + "registry.html" : `${SITE}registry-${e.model_slug}.html`) + "#e" + e.id;
const OWNER_NOTE = "Entries and their notes are written by the monitors' owners. Serials are masked by design (last two digits); a plate date is what the owner read off the unit.";

async function registryCensus(model) {
  const want = typeof model === "string" ? model.trim().slice(0, 80) : "";
  const meta = { dataset: "The Orlandu Registry — Sony BVM + PVM serial census", source: SITE + "registry.html", license: "CC BY 4.0", credit: "Orlandu's Arcade and the owners who registered each monitor", export: "https://www.orlandu.com/api/registry?export=json" };
  if (want) {
    const r = Mon.resolve(want);
    if (!r.chassis) throw rpcError(-32602, r.candidates ? `"${want}" matches several models: ${r.candidates.slice(0, 30).join(", ")}. Give one.` : `"${want}" is not a Sony BVM or PVM chassis in the registry catalog (96 models; see https://www.orlandu.com/registry-models.html). Omit the model for the census summary.`);
    const cat = r.chassis, d = await registryApi(cat.slug);
    return lean({ ...meta, model: cat.model, page: Mon.pageOf(cat), line: cat.line, size_in: cat.size_in, series: cat.series, era: cat.era, era_confidence: cat.era_confidence, era_basis: cat.era_basis, variants: cat.variants, sony_serials: cat.sony_serials, registered: d.n, entries: d.entries.map(({ model, model_slug, line, model_as_entered, ...e }) => ({ badge: model_as_entered || model, ...e, entry_url: entryUrl({ ...e, model_slug: cat.slug }) })), stale: d.stale,
      note: (d.n ? "" : `No ${cat.model} has been registered yet; that says nothing about how many survive. `) + OWNER_NOTE });
  }
  const d = await registryApi(null);
  const slim = e => (e && typeof e === "object" && e.serial_masked ? { id: e.id, model: e.model, badge: e.model_as_entered, serial_masked: e.serial_masked, built: e.built, hours: e.hours, cond: e.cond, country: e.country, entry_url: entryUrl(e) } : e);
  const records = Object.fromEntries(Object.entries(d.records || {}).map(([k, v]) => [k, v && typeof v === "object" && !Array.isArray(v) ? (v.serial_masked ? slim(v) : Object.fromEntries(Object.entries(v).map(([a, b]) => [a, slim(b)]))) : v]));
  return lean({ ...meta, stats: d.stats, survivors_by_model: d.counts.map(c => ({ model: c.model, line: c.line, n: c.n, page: c.model_slug.startsWith("other-") ? SITE + "registry.html" : `${SITE}registry-${c.model_slug}.html` })), records, latest: (d.latest || []).map(slim), stale: d.stale, note: "Counts are units registered here, not units in existence. " + OWNER_NOTE });
}

async function registryDoc(m) {
  const s = Mon.row(m), c = Mon.cardsFor(m), L = [], add = (k, v) => { if (v) L.push(`- **${k}:** ${v}`); };
  add("Line", `${s.line}, ${s.series}`); add("Tube size", s.size_in + " in"); add("TV lines", s.tv_lines); add("Tube", s.tube); if (s.color !== "Color") add("Picture", s.color);
  add("Scan", s.scan); add("RGB input", s.rgb_input); add("Option slots", s.option_slots_count); add("Controls", s.controls); add("Phosphor", s.phosphor); add("Grille pitch", s.pitch_mm && s.pitch_mm + " mm"); add("Tube part", s.crt_part);
  add("Weight", s.weight); add("Dimensions", s.dimensions_mm && s.dimensions_mm + " mm"); add("Weight and dimensions from", s.weight_and_dimensions_source);
  add("Made", `${s.era} (${s.era_confidence} confidence: ${s.era_basis})`); add("Badges", s.badges.join(", ")); add("Summary", s.summary);
  if (s.profile_url) add("In the collection", s.profile_url);
  if (c.documented.length || c.named.length) add("Option cards", [...c.documented.map(r => r.model), ...c.named.map(n => n + " (named in the catalog's notes)")].join(", ") + `. Details: ${SITE}bkm-cards.html`);
  let units;
  try {
    const d = await registryApi(m.slug);
    units = d.n ? d.entries.map(e => `- Entry #${e.id}: ${[e.model_as_entered || e.model, "serial " + e.serial_masked, e.built && "plate " + e.built, e.hours != null && e.hours + " hours", e.cond, [e.state, e.country].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}. ${entryUrl({ ...e, model_slug: m.slug })}`).join("\n") : "None registered yet.";
  } catch (e) { units = "The live registry did not answer just now."; }
  const text = `# Sony ${m.model}\n\nFields left out are not documented here.\n\n${L.join("\n")}\n\n## Units in the Orlandu Registry\n\n${units}\n\n## Sources\n\n${s.sources.map(u => "- " + u).join("\n")}`;
  return { id: "registry-" + m.slug, title: `Sony ${m.model}: specs, era and registered units`, url: s.registry_url, text, metadata: { rights: "Catalog and registry data CC BY 4.0, credit Orlandu's Arcade", total_chars: text.length, offset: 0, next_offset: null } };
}

// ── tool dispatch ──
async function callTool(name, args) {
  args = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const lim = d => Math.min(Math.max(parseInt(args.limit, 10) || d, 1), 20);
  switch (name) {
    case "search":
      if (typeof args.query !== "string" || !args.query.trim()) throw rpcError(-32602, "query (string) is required");
      return json(searchTool(args.query, lim(8)));
    case "fetch":
      if (typeof args.id !== "string" || !args.id.trim()) throw rpcError(-32602, "id (string) is required: a result id from search, a slug or a page URL");
      return json(await fetchDoc(args));
    case "list_orlandu_pages":
      return json({ count: PAGES.length, pages: PAGES.map(p => ({ id: p.slug, title: p.title, url: p.url, ...(args.descriptions === true ? { description: p.description } : {}) })), note: `Each of the 96 PVM and BVM chassis also has an id, "registry-" plus the model in lower case (registry-pvm-14m4u).` });
    case "sony_monitor_specs": return json(monitorSpecs(args));
    case "bkm_cards": return json(bkmCards(args));
    case "plan_connection": return json(planConnection(args));
    case "console_video_out": return json(consoleVideoOut(args));
    case "registry_census": return json(await registryCensus(args.model));
    case "playchoice_10_library": return json(playchoice(args));
    case "vs_system_library": return json(vsLibrary(args));
    // version 1 names, unlisted
    case "search_orlandu": {
      if (typeof args.query !== "string" || !args.query.trim()) throw rpcError(-32602, "query (string) is required");
      const hits = search(args.query.slice(0, 300), lim(8));
      if (!hits.length) return text(`No matches on orlandu.com for "${args.query.slice(0, 300)}". Try fewer or different words, or list_orlandu_pages.`);
      return text(hits.map((h, i) => `${i + 1}. ${h.title} (${h.kind})\n   ${h.url}\n   ${h.snippet}`).join("\n\n"));
    }
    case "read_orlandu_page": {
      if (typeof args.page !== "string") throw rpcError(-32602, "page (string) is required — a slug or URL; use list_orlandu_pages for slugs");
      const p = findPage(args.page);
      if (!p) throw rpcError(-32602, `No page matches "${args.page.slice(0, 200)}". Use list_orlandu_pages for slugs.`);
      const max = Math.min(Math.max(parseInt(args.max_chars, 10) || 60000, 1000), 200000);
      let body = p.text;
      if (body.length > max) body = body.slice(0, max) + `\n\n[… truncated at ${max} characters; the full page is at ${p.url}]`;
      return text(`# ${p.title}\n\nURL: ${p.url}\n\n${p.description}\n\n${body}`);
    }
    default: {
      const e = rpcError(-32602, `Unknown tool: ${String(name).slice(0, 80)}. Tools: ${TOOLS.map(t => t.name).join(", ")}`); e.protocol = true; throw e;
    }
  }
}

// ── resources: every page as Markdown and every dataset as JSON, addressed by its own web URL ──
const DATASETS = [
  ["sony-monitor-specs", "Sony monitors in the collection: specifications", FLEET], ["registry-models", "Sony BVM and PVM catalog: 96 chassis", CATALOG], ["bkm-cards", "Sony BKM option cards and what they fit", BKM],
  ["connect", "Console and monitor signal rules", CONNECT], ["console-video-out", "How each console reaches the monitor", CONSOLES], ["playchoice-10-library", "The 52 PlayChoice-10 games", PC10], ["vs-system-library", "Nintendo VS. System titles: PPU, DIP switches, homebrew", VSL],
];
const RESOURCES = [
  ...PAGES.map(p => ({ uri: p.url, name: p.slug, title: p.title, description: p.description, mimeType: "text/markdown" })),
  ...DATASETS.map(([n, t]) => ({ uri: `${SITE}data/${n}.json`, name: n, title: t, mimeType: "application/json" })),
];
const TEMPLATES = [{ uriTemplate: SITE + "registry-{model}.html", name: "registry-model", title: "A Sony BVM or PVM chassis", description: "Specs, production years, option cards and registered units for one chassis, by lower-case model: pvm-14m4u, bvm-d20f1u.", mimeType: "text/markdown" }];
async function readResource(uri) {
  const ds = DATASETS.find(([n]) => uri === `${SITE}data/${n}.json`);
  if (ds) return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(ds[2]) }] };
  const m = uri.match(/^https:\/\/www\.orlandu\.com\/registry-([a-z0-9-]+)\.html$/), chassis = m && Mon.bySlug.get(m[1]);
  if (chassis) return { contents: [{ uri, mimeType: "text/markdown", text: (await registryDoc(chassis)).text }] };
  const p = PAGES.find(x => x.url === uri);
  return p ? { contents: [{ uri, mimeType: "text/markdown", text: `${p.description}\n\n${p.text}` }] } : null;
}

const text = s => ({ content: [{ type: "text", text: s }] });
const json = o => ({ content: [{ type: "text", text: JSON.stringify(o) }], structuredContent: o });
function rpcError(code, message, extra) { const e = new Error(message); e.rpc = { code, message, ...(extra && extra.data ? { data: extra.data } : {}) }; e.http = extra && extra.http; return e; }

// ── JSON-RPC dispatch ──
const K = "io.modelcontextprotocol/";
const isObj = o => !!o && typeof o === "object" && !Array.isArray(o);
const metaOf = m => (isObj(m) && isObj(m.params) && isObj(m.params._meta) ? m.params._meta : {});
const hdr = (h, n) => { const v = h[n]; return typeof v === "string" ? v.trim() : Array.isArray(v) ? String(v[0]).trim() : undefined; };
const unwrap = v => { const m = v.match(/^=\?base64\?([A-Za-z0-9+/=]*)\?=$/); return m ? Buffer.from(m[1], "base64").toString("utf8") : v; }; // the spec's wrapper for names a header can't carry
const isModern = (msg, h) => { const v = hdr(h, "mcp-protocol-version"); return metaOf(msg)[K + "protocolVersion"] !== undefined || (isObj(msg) && msg.method === "server/discover") || (!!v && !LEGACY.includes(v)); };

function checkModern(msg, h) { // the header and _meta rules of 2026-07-28; every failure is a 400
  const bad = (code, message, data) => { throw rpcError(code, message, { http: 400, data }); };
  const meta = metaOf(msg), v = meta[K + "protocolVersion"], hv = hdr(h, "mcp-protocol-version"), method = msg.method;
  if (typeof v !== "string") bad(-32602, `Missing _meta["${K}protocolVersion"]. This server speaks ${MODERN[0]} with per-request metadata, and ${LEGACY.join(", ")} through initialize.`);
  if (!isObj(meta[K + "clientCapabilities"])) bad(-32602, `Missing _meta["${K}clientCapabilities"] (an object; {} is fine)`);
  if (hv === undefined) bad(-32020, "Header mismatch: MCP-Protocol-Version header is missing");
  if (hv !== v) bad(-32020, `Header mismatch: MCP-Protocol-Version header '${hv}' does not match body value '${v}'`);
  if (!MODERN.includes(v)) bad(-32022, "Unsupported protocol version", { supported: [...MODERN, ...LEGACY], requested: v });
  const hm = hdr(h, "mcp-method");
  if (hm !== method) bad(-32020, hm === undefined ? "Header mismatch: Mcp-Method header is missing" : `Header mismatch: Mcp-Method header '${hm}' does not match body value '${method}'`);
  const src = { "tools/call": "name", "prompts/get": "name", "resources/read": "uri" }[method];
  if (src) {
    const hn = hdr(h, "mcp-name"), want = msg.params[src];
    if (hn === undefined) bad(-32020, "Header mismatch: Mcp-Name header is missing");
    if (unwrap(hn) !== want) bad(-32020, `Header mismatch: Mcp-Name header '${unwrap(hn)}' does not match body value '${want}'`);
  }
}

async function dispatch(method, params, modern) {
  const p = isObj(params) ? params : {}, noCursor = () => { if (p.cursor !== undefined) throw rpcError(-32602, "Invalid cursor: every list here is one page"); };
  switch (method) {
    case "initialize":
      if (modern) break;
      return { protocolVersion: LEGACY.includes(p.protocolVersion) ? p.protocolVersion : LEGACY[0], capabilities: CAPABILITIES, serverInfo: SERVER, instructions: INSTRUCTIONS };
    case "ping":
      if (modern) break;
      return {};
    case "server/discover": return { supportedVersions: [...MODERN, ...LEGACY], capabilities: CAPABILITIES, instructions: INSTRUCTIONS };
    case "tools/list": noCursor(); return { tools: TOOLS };
    case "resources/list": noCursor(); return { resources: RESOURCES };
    case "resources/templates/list": noCursor(); return { resourceTemplates: TEMPLATES };
    case "resources/read": {
      if (typeof p.uri !== "string") throw rpcError(-32602, "uri (string) is required");
      const r = await readResource(p.uri);
      if (!r) throw rpcError(modern ? -32602 : -32002, "Resource not found", { data: { uri: p.uri.slice(0, 500) } });
      return r;
    }
    case "prompts/list": // no prompts, so not a declared capability; older clients ask anyway
      if (modern) break;
      return { prompts: [] };
    case "tools/call":
      try { return await callTool(p.name, p.arguments); }
      catch (e) { // a bad argument is the model's to fix, so it goes back as a tool result; an unknown tool is a protocol error in the current spec
        if (!e.rpc || (e.protocol && modern)) throw e;
        return { content: [{ type: "text", text: e.rpc.message }], isError: true };
      }
  }
  throw rpcError(-32601, `Method not found: ${String(method).slice(0, 80)}`, { http: modern ? 404 : undefined });
}
const CACHEABLE = new Set(["server/discover", "tools/list", "resources/list", "resources/templates/list", "resources/read"]);

// The call counter (lib/connector-stats.js): tools/call only, this server's own tool names only, and the name the calling
// program gives for itself. Nothing of what was asked. mcp.html#privacy describes it.
const COUNTED = new Set([...TOOLS.map(t => t.name), "search_orlandu", "read_orlandu_page"]);
const clientOf = (msg, h, modern) => { const ci = metaOf(msg)[K + "clientInfo"]; return modern ? Stats.clientName(isObj(ci) ? ci.name : undefined) : Stats.clientFromSession(hdr(h, "mcp-session-id")); };

// one message in, { status, body } out; body null means nothing to say (a notification). Answered tool calls are noted in `calls`.
async function handle(msg, h, calls) {
  if (!isObj(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return { status: 200, body: { jsonrpc: "2.0", id: isObj(msg) && msg.id !== undefined ? msg.id : null, error: { code: -32600, message: "Invalid Request" } } };
  }
  const { id, method, params } = msg;
  if (id === undefined || id === null) return { status: 202, body: null }; // nothing here acts on a notification
  const modern = isModern(msg, h);
  try {
    if (modern) checkModern(msg, h);
    const out = await dispatch(method, params, modern);
    if (calls && method === "tools/call" && isObj(params) && COUNTED.has(params.name)) { try { calls.push({ tool: params.name, client: clientOf(msg, h, modern) }); } catch (e) { /* a count is never worth an answer */ } }
    let session = null;
    if (!modern && method === "initialize") { try { session = Stats.sessionFor(isObj(params) && isObj(params.clientInfo) ? params.clientInfo.name : undefined); } catch (e) { session = null; } }
    const result = !modern ? out : { resultType: "complete", ...out, ...(CACHEABLE.has(method) ? { ttlMs: /registry-/.test((params && params.uri) || "") ? 60000 : 3600000, cacheScope: "public" } : {}), _meta: { [K + "serverInfo"]: SERVER } };
    return { status: 200, body: { jsonrpc: "2.0", id, result }, session };
  } catch (e) {
    if (!e.rpc) { // mcp.html#privacy promises this line holds which tool failed and where in the code, never what was asked: no message, no arguments
      const tool = method === "tools/call" && params && TOOLS.some(t => t.name === params.name) ? " " + params.name : "";
      console.error("mcp", (/^[a-z]+\/[a-z_]+$/.test(method) ? method : "other") + tool, String(e && e.name).slice(0, 40), (String((e && e.stack) || "").split("\n").find(l => /^\s+at /.test(l)) || "").trim().slice(0, 160));
    }
    return { status: e.http || 200, body: { jsonrpc: "2.0", id, error: e.rpc || { code: -32603, message: "Internal error" } } };
  }
}

module.exports = async (req, res) => {
  const h = req.headers || {};
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Last-Event-ID");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.status(405).json({ ok: false, error: "This is an MCP server. POST JSON-RPC 2.0 here, or read https://www.orlandu.com/mcp.html for how to connect an assistant.", server: SERVER, supportedVersions: [...MODERN, ...LEGACY], server_card: SITE + "api/mcp/server-card", tools: TOOLS.map(t => t.name) });
    return;
  }
  let b;
  try { b = req.body; } catch (e) { b = undefined; } // Vercel parses on access and throws on bad JSON
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = undefined; } }
  if (b === undefined || b === null) { res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
  let status = 200, body, session = null;
  const calls = [];
  if (Array.isArray(b)) { // batches left the protocol in 2025-06-18; still answered for older clients, up to 20
    if (b.length > 20 || b.some(m => isModern(m, h))) { status = 400; body = { jsonrpc: "2.0", id: null, error: { code: -32600, message: b.length > 20 ? "Invalid Request: at most 20 messages in a batch" : "Invalid Request: send one message per POST" } }; }
    else { body = (await Promise.all(b.map(m => handle(m, h, calls)))).map(r => r.body).filter(Boolean); if (!body.length) body = null; }
  } else ({ status, body, session } = await handle(b, h, calls));
  if (body === null) { res.status(202).end(); return; }
  if (session) res.setHeader("Mcp-Session-Id", session);
  res.setHeader("Content-Type", "application/json");
  res.status(status).send(JSON.stringify(body));
  // After the answer is on its way: count the calls. Never awaited, never able to throw into the answer.
  if (calls.length) { try { Stats.background(Stats.record(calls)); } catch (e) { /* the answer already went */ } }
};
module.exports.SERVER = SERVER;
