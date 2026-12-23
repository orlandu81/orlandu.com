// Sony monitor lookup for the MCP server (api/mcp.js). Two sources, joined on the chassis:
//   data/registry-models.json    — the registry catalog, 96 BVM and PVM chassis with era, specs and sources
//   data/sony-monitor-specs.json — the fleet table, the eight models standing in the arcade (four of them LMDs)
// It answers three questions: which chassis is this badge (resolve), what is known about it (row), and what does it take
// at its inputs (inputsOf, for the connection planner). Rule for all three: say only what the catalog or the BKM card page
// states. Anything missing is reported as "not stated", never guessed and never turned into a "no".
const CATALOG = require("../data/registry-models.json");
const FLEET = require("../data/sony-monitor-specs.json");
const BKM = require("../data/bkm-cards.json");

const SITE = "https://www.orlandu.com/";
const key = s => String(s == null ? "" : s).toUpperCase().replace(/\bSONY\b/g, "").replace(/[^A-Z0-9]/g, "");
const bySlug = new Map(CATALOG.models.map(m => [m.slug, m]));
const fleetByKey = new Map(FLEET.rows.map(r => [key(r.model), r]));

// badge → chassis. EXACT holds every printed badge; BASE holds the same badges without the region letter ("PVM-14M4").
// Both are also filed without the BVM/PVM prefix, since people write "20L5" and "14M4U".
const EXACT = new Map(), BASE = new Map();
const put = (map, k, m) => { if (!k) return; if (!map.has(k)) map.set(k, new Set()); map.get(k).add(m); };
for (const m of CATALOG.models) for (const v of new Set([m.model, ...(m.variants || [])])) {
  const k = key(v), base = k.replace(/(MD)?[UEJAM]$/, (x, md) => (md ? "MD" : ""));
  put(EXACT, k, m); put(EXACT, k.replace(/^[BP]VM/, ""), m);
  if (base !== k && /\d/.test(base)) { put(BASE, base, m); put(BASE, base.replace(/^[BP]VM/, ""), m); }
}
const one = set => (set && set.size === 1 ? [...set][0] : null);

// { chassis | fleet, match: "exact" | "variant" | "base" | "partial" } or { candidates } or { unconfirmed } or {}
function resolve(input) {
  const k = key(input);
  if (k.length < 2 || !/\d/.test(k)) return {};
  const lmd = FLEET.rows.find(r => /^LMD/.test(r.model) && (key(r.model) === k || key(r.model).slice(3) === k));
  if (lmd) return { fleet: lmd, match: "exact" };
  const ex = one(EXACT.get(k)); if (ex) return { chassis: ex, match: key(ex.model) === k ? "exact" : "variant" };
  const ba = one(BASE.get(k)); if (ba) return { chassis: ba, match: "base" };
  const un = CATALOG.unconfirmed.find(u => u.split(" / ").some(x => key(x) === k));
  if (un) return { unconfirmed: un };
  if (k.length < 3) return {};
  const bare = k.replace(/^(BVM|PVM|LMD)/, ""), pre = (k.match(/^(BVM|PVM|LMD)/) || [])[0];
  if (bare.length < 2 && pre !== "LMD") return {};
  const hits = CATALOG.models.filter(m => (!pre || m.line === pre) && [m.model, ...(m.variants || [])].some(v => key(v).replace(/^[BP]VM/, "").startsWith(bare)));
  const lm = FLEET.rows.filter(r => /^LMD/.test(r.model) && (!pre || pre === "LMD") && key(r.model).slice(3).startsWith(bare));
  if (hits.length + lm.length === 1) return hits.length ? { chassis: hits[0], match: "partial" } : { fleet: lm[0], match: "partial" };
  return hits.length + lm.length ? { candidates: [...hits.map(m => m.model), ...lm.map(r => r.model)] } : {};
}

// Model numbers inside a sentence ("is a PVM-14M4U any good?"). Whole badges only, so an ordinary number never matches.
function mentioned(text) {
  const out = [], seen = new Set();
  for (const w of String(text || "").slice(0, 600).match(/\b(?:(?:BVM|PVM|LMD)[- ]?)?[A-Z]?\d{1,4}[A-Z0-9]*\b/gi) || []) {
    const k = key(w); if (k.length < 4 || (/^\d+$/.test(k))) continue; // "1954" alone could be a year
    const r = resolve(w);
    const id = r.chassis ? r.chassis.model : r.fleet ? r.fleet.model : null;
    if (id && (r.match !== "partial" || /^(BVM|PVM|LMD)\d{4}/.test(k)) && !seen.has(id)) { seen.add(id); out.push(r); }
  }
  return out;
}

const sourcesOf = m => m.sources.map(u => u.replace(/^https:\/\/lr\.[a-z.]+\/r\//, "https://www.reddit.com/r/")); // the catalog was compiled through a Reddit mirror; cite the wiki itself
const pageOf = m => SITE + "registry-" + m.slug + ".html";
function row(m) { // one catalog chassis, plus the fleet table's figures when the arcade has one
  const s = m.specs || {}, f = fleetByKey.get(key(m.model)) || null;
  return {
    model: m.model, line: m.line, series: m.series, size_in: m.size_in,
    tv_lines: s.tvl || null, tube: s.tube || null, color: s.color || "Color", scan: s.scan || null, rgb_input: s.rgb || null,
    option_slots_count: s.slots || null, controls: s.control || null, phosphor: s.phosphor || null, pitch_mm: s.pitch_mm || null, crt_part: s.crt_part || null,
    weight: s.weight || null, dimensions_mm: s.dims_mm || null, weight_and_dimensions_source: s.phys_source || null,
    era: m.era, era_confidence: m.era_confidence, era_basis: m.era_basis,
    summary: m.notes, badges: m.variants, sources: sourcesOf(m),
    in_the_collection: !!f, ...(f ? { collection_unit: f, profile_url: f.profile_url } : {}), registry_url: pageOf(m),
  };
}
function brief(m) {
  const s = m.specs || {};
  return { model: m.model, size_in: m.size_in, tv_lines: s.tvl || null, scan: s.scan || null, rgb_input: s.rgb || null, era: m.era, in_the_collection: fleetByKey.has(key(m.model)), registry_url: pageOf(m) };
}

// Option cards the BKM page documents for a chassis, and any the catalog's own notes name besides.
function cardsFor(m) {
  const documented = BKM.rows.filter(r => (r.fits_chassis || []).includes(m.slug));
  const have = new Set(documented.flatMap(r => r.model.match(/\d+[A-Z]*/g) || []));
  const named = [...new Set([...String(m.notes || "").matchAll(/BKM-(\d{2,}[A-Z]*(?:\/\d+[A-Z]*)*)(?!x)/g)].flatMap(x => x[1].split("/")))]
    .filter(n => !have.has(n)).map(n => "BKM-" + n);
  return { documented, named };
}

// A planner monitor (the shape data/connect.json uses) for a chassis the arcade does not own.
function inputsOf(m) {
  const n = String(m.notes || "").replace(/\([^)]*variant exists\)/gi, ""), s = m.specs || {}, slug = m.slug;
  const multi = /multiformat/i.test((s.scan || "") + " " + n), ypbpr = /YPbPr/.test(n);
  const inputs = {}, ok = how => ({ how, state: "ok" }), card = (c, how) => ({ how, state: "card", card: c }), caveats = [];
  if (/^bvm-a/.test(slug)) {
    const h = "Via a BKM-68X analog component/RGB card in an option slot";
    inputs.rgb15 = card("BKM-68X", h); inputs.comp_sd = card("BKM-68X", h); inputs.comp_hd = card("BKM-68X", h);
    inputs.composite = card("BKM-61D", "Via a BKM-61D multi-input card"); inputs.svideo = card("BKM-61D", "Via a BKM-61D multi-input card");
  } else if (/^bvm-d(14|9)h/.test(slug)) {
    const h = "Via the BKM-129X analog component/RGB card, which Sony supplied as standard; check that it is still in the slot";
    inputs.rgb15 = card("BKM-129X", h); inputs.comp_sd = card("BKM-129X", h); inputs.comp_hd = card("BKM-129X", h);
    inputs.composite = card("BKM-127W", "Via a BKM-127W NTSC/PAL input card"); inputs.svideo = card("BKM-127W", "Via a BKM-127W NTSC/PAL input card");
  } else if (/^bvm-(d(20|24|32)|(20|14)[efg])/.test(slug)) {
    const big = /^bvm-d/.test(slug), g14 = /^bvm-14g/.test(slug);
    if (!g14) { // the BKM page: the D20/24/32 carry analog component (Y/PB/PR and GBR) in; the E and F carry a fixed RGB/component block. The 20G1's is in the catalog; the 14G's is stated nowhere.
      const h = big ? "Analog component input (Y/PB/PR or GBR), built in" : "Fixed RGB/component input block, built in";
      inputs.rgb15 = ok(h); inputs.comp_sd = ok(h); if (big) inputs.comp_hd = ok(h);
    }
    inputs.composite = card("BKM-24N", "Via a decoder card: BKM-24N for NTSC, 25P for PAL, 27T for all three standards"); inputs.svideo = inputs.composite;
  } else {
    if (s.rgb === "Built in") {
      const pin = /\((DB25|25-pin)\)/.test(n);
      inputs.rgb15 = ok(pin ? "RGB input built in, on a 25-pin connector rather than BNC" : ypbpr ? "RGB/component input built in" : "RGB input built in");
      if (pin) caveats.push("RGB is on a 25-pin connector on this monitor, so the BNC breakout in the chain does not apply; it needs a cable wired for that connector.");
    } else if (s.rgb === "With an option card") inputs.rgb15 = card("BKM-129X", "Via a BKM-129X analog component/RGB card");
    if (ypbpr && inputs.rgb15) { inputs.comp_sd = inputs.rgb15; if (multi) inputs.comp_hd = inputs.rgb15; }
    if (/S-Video|Y\/C/.test(n)) inputs.svideo = ok("S-Video (Y/C) input");
    if (/composite/i.test(n)) inputs.composite = ok("Composite input");
  }
  if (s.color === "Monochrome" || /\bmono\b/i.test(n)) caveats.push("This is a monochrome monitor: any picture on it is black and white.");
  if (/100 Hz/.test(n)) caveats.push("This model doubles the picture to 100 Hz digitally, which adds lag on 240p and 480i.");
  return { monitor: { id: m.model, url: "registry-" + slug + ".html", hd: multi, inputs }, noRgb: s.rgb === "No", caveats };
}

module.exports = { CATALOG, FLEET, BKM, SITE, key, bySlug, resolve, mentioned, row, brief, cardsFor, inputsOf, pageOf, sourcesOf };
