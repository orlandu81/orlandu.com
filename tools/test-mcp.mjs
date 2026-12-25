#!/usr/bin/env node
// Smoke/contract tests for api/mcp.js — run from the repo root before every push:
//     node tools/test-mcp.mjs
// Loads the function with mock req/res (no network), exercises every JSON-RPC method and every
// tool with normal, empty, nonsense, oversized, missing and wrong-type input, and checks the
// transport rules (GET → 405 JSON, OPTIONS → 204, notifications → 202, malformed body → 400,
// CORS headers, batch requests). Exits 1 on the first failed assertion group so a broken data
// file or a thrown tool cannot ship. Takes ~1 s.

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readFileSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const handler = require(path.join(here, "..", "api", "mcp.js"));
// The call counter writes to the database after an answer. Here it is replaced by a list, so the suite needs no database
// and stays quiet; the "call counter" section at the end puts the real one back to prove a dead database costs nothing.
const Stats = require(path.join(here, "..", "lib", "connector-stats.js"));
const realRecord = Stats.record, realBackground = Stats.background;
let counted = [];
Stats.record = calls => { counted.push(...calls); return Promise.resolve(true); };

let failures = 0, checks = 0;
function ok(cond, msg) { checks++; if (!cond) { failures++; console.log("  FAIL  " + msg); } }

function mockRes() {
  const r = { headers: {}, code: 200, body: undefined, ended: false };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = c => { r.code = c; return r; };
  r.json = o => { r.body = JSON.stringify(o); r.ended = true; return r; };
  r.send = s => { r.body = s; r.ended = true; return r; };
  r.end = () => { r.ended = true; return r; };
  return r;
}
async function call(method, body, extra = {}) {
  const res = mockRes();
  await handler({ method, body, headers: {}, ...extra }, res);
  let parsed = null;
  if (typeof res.body === "string") { try { parsed = JSON.parse(res.body); } catch (e) { parsed = undefined; } }
  return { res, parsed };
}
let nextId = 1;
const rpc = (method, params) => ({ jsonrpc: "2.0", id: nextId++, method, ...(params !== undefined ? { params } : {}) });
async function tool(name, args) {
  const { res, parsed } = await call("POST", rpc("tools/call", { name, arguments: args }));
  return { res, parsed, result: parsed && parsed.result, error: parsed && parsed.error };
}
const section = name => console.log("\n" + name);

// ── transport ──
section("transport");
{
  const { res, parsed } = await call("GET", undefined);
  ok(res.code === 405, "GET → 405 (got " + res.code + ")");
  ok(parsed && parsed.ok === false && Array.isArray(parsed.tools) && parsed.tools.length === 10, "GET body is JSON with 10 tool names");
  ok(res.headers["allow"] === "POST, OPTIONS", "GET sets Allow");
  ok(res.headers["access-control-allow-origin"] === "*", "CORS origin * on GET");
}
{
  const { res } = await call("OPTIONS", undefined);
  ok(res.code === 204 && res.ended, "OPTIONS → 204");
  ok(/POST/.test(res.headers["access-control-allow-methods"] || ""), "CORS methods header");
  ok(/Mcp-Session-Id/i.test(res.headers["access-control-allow-headers"] || ""), "CORS allows Mcp-Session-Id");
  ok(res.headers["cache-control"] === "no-store", "Cache-Control no-store");
}
{
  const { res, parsed } = await call("POST", "{not json");
  ok(res.code === 400 && parsed && parsed.error && parsed.error.code === -32700, "malformed JSON string body → 400 / -32700");
}
{
  const { res } = await call("POST", undefined);
  ok(res.code === 400, "missing body → 400");
}
{
  const { res } = await call("POST", { jsonrpc: "2.0", method: "notifications/initialized" });
  ok(res.code === 202 && res.body === undefined, "notification → 202 with no body");
}
{
  const { res, parsed } = await call("POST", { jsonrpc: "2.0", id: 7, method: "no/such/method" });
  ok(res.code === 200 && parsed.error && parsed.error.code === -32601 && parsed.id === 7, "unknown method → -32601 with id echoed");
}
{
  const { parsed } = await call("POST", { foo: "bar" });
  ok(parsed && parsed.error && parsed.error.code === -32600 && parsed.id === null, "non-JSON-RPC object → -32600 Invalid Request");
}
{
  const { parsed } = await call("POST", [1, "two", null]);
  ok(Array.isArray(parsed) && parsed.length === 3 && parsed.every(r => r.error && r.error.code === -32600), "batch of junk → three -32600 errors");
}
{
  const { res } = await call("POST", []);
  ok(res.code === 202, "empty batch → 202 (treated as all-notifications)");
}
{
  const { parsed } = await call("POST", [rpc("ping"), { jsonrpc: "2.0", method: "notifications/x" }, rpc("tools/list")]);
  ok(Array.isArray(parsed) && parsed.length === 2, "batch drops the notification, answers the two requests");
  ok(parsed[1].result && parsed[1].result.tools.length === 10, "batch tools/list answered");
}
{
  const { res, parsed } = await call("POST", JSON.stringify(rpc("ping")));
  ok(res.code === 200 && parsed.result && Object.keys(parsed.result).length === 0, "string JSON body is parsed; ping → {}");
  ok(res.headers["content-type"] === "application/json", "Content-Type application/json on success");
}

// ── initialize / list ──
section("initialize, tools/list");
{
  const { parsed } = await call("POST", rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } }));
  ok(parsed.result.protocolVersion === "2025-06-18", "initialize echoes a supported protocolVersion");
  ok(parsed.result.serverInfo && parsed.result.serverInfo.name === "com.orlandu/arcade", "serverInfo.name");
  ok(parsed.result.capabilities && parsed.result.capabilities.tools, "capabilities.tools present");
  ok(typeof parsed.result.instructions === "string" && !/san clemente/i.test(parsed.result.instructions), "instructions present, no city name");
}
{
  const { parsed } = await call("POST", rpc("initialize", { protocolVersion: "1999-01-01" }));
  ok(parsed.result.protocolVersion === "2025-11-25", "unknown protocolVersion → the newest version that has a handshake");
  const { parsed: p2 } = await call("POST", rpc("initialize"));
  ok(p2.result && p2.result.protocolVersion, "initialize with no params does not throw");
}
let TOOLS;
{
  const { parsed } = await call("POST", rpc("tools/list"));
  TOOLS = parsed.result.tools;
  ok(TOOLS.length === 10, "tools/list has 10 tools (got " + TOOLS.length + ")");
  const names = TOOLS.map(t => t.name).sort().join(",");
  ok(names === "bkm_cards,console_video_out,fetch,list_orlandu_pages,plan_connection,playchoice_10_library,registry_census,search,sony_monitor_specs,vs_system_library", "tool names: " + names);
  for (const t of TOOLS) {
    ok(/^[a-z0-9_]+$/.test(t.name), t.name + " name is snake_case");
    ok(typeof t.description === "string" && t.description.length > 40, t.name + " has a description");
    const s = t.inputSchema;
    ok(s && s.type === "object" && typeof s.properties === "object", t.name + " inputSchema is an object schema");
    for (const r of s.required || []) ok(r in s.properties, t.name + " required '" + r + "' is defined");
    for (const [k, v] of Object.entries(s.properties)) ok(["string", "integer", "number", "boolean"].includes(v.type), t.name + "." + k + " has a scalar type");
  }
  ok(parsed.result.tools.length === new Set(TOOLS.map(t => t.name)).size, "no duplicate tool names");
}
{
  const { parsed } = await call("POST", rpc("resources/list"));
  ok(parsed.result && parsed.result.resources.length >= 70 && parsed.result.resources.every(r => r.uri && r.name && r.mimeType), "resources/list → every page and dataset");
  const { parsed: p } = await call("POST", rpc("prompts/list"));
  ok(p.result && Array.isArray(p.result.prompts), "prompts/list → empty list");
}

// ── tools/call plumbing ──
section("tools/call plumbing");
{
  const { parsed } = await call("POST", rpc("tools/call", {}));
  ok(parsed.result && parsed.result.isError === true, "tools/call without name → isError result, not a crash");
  const { parsed: p2 } = await call("POST", rpc("tools/call", { name: "nope" }));
  ok(p2.result && p2.result.isError && /Unknown tool/.test(p2.result.content[0].text), "unknown tool → isError 'Unknown tool'");
  const { parsed: p3 } = await call("POST", rpc("tools/call"));
  ok(p3.result && p3.result.isError, "tools/call with no params → isError");
  const { parsed: p4 } = await call("POST", rpc("tools/call", { name: "search_orlandu", arguments: "not an object" }));
  ok(p4.result && p4.result.isError, "arguments of wrong type → isError");
  const { parsed: p5 } = await call("POST", rpc("tools/call", { name: "search_orlandu", arguments: null }));
  ok(p5.result && p5.result.isError, "arguments null → isError");
}

// ── search_orlandu ──
section("search_orlandu");
{
  const r = await tool("search_orlandu", { query: "PVM-20L5" });
  ok(r.result && !r.result.isError && /pvm-20l5/i.test(r.result.content[0].text), "normal query returns PVM-20L5 pages");
  ok(/^1\. /.test(r.result.content[0].text), "results are numbered");
  for (const bad of [{}, { query: "" }, { query: "   " }, { query: 42 }, { query: null }, { query: ["a"] }]) {
    const x = await tool("search_orlandu", bad);
    ok(x.result && x.result.isError === true && /query/.test(x.result.content[0].text), "bad query " + JSON.stringify(bad) + " → isError");
  }
  const no = await tool("search_orlandu", { query: "zqxjkvwpf" });
  ok(no.result && !no.result.isError && /No matches/.test(no.result.content[0].text), "nonsense → 'No matches' text, not an error");
  const punct = await tool("search_orlandu", { query: "!!! ??? ... ---" });
  ok(punct.result && /No matches/.test(punct.result.content[0].text), "punctuation-only → No matches (tokens empty)");
  const huge = await tool("search_orlandu", { query: "pvm ".repeat(20000) });
  ok(huge.result && !huge.error, "80k-char query does not throw");
  const uni = await tool("search_orlandu", { query: "Kay·Bee × World of Nintendo ñ 東京" });
  ok(uni.result && !uni.error, "unicode query does not throw");
  const regexy = await tool("search_orlandu", { query: "(pvm|bvm)+$^\\d" });
  ok(regexy.result && !regexy.error, "regex metacharacters are literal, no throw");
  for (const lim of [0, -5, 999, "7", "abc", 2.9, null]) {
    const x = await tool("search_orlandu", { query: "sony", limit: lim });
    const n = (x.result.content[0].text.match(/^\d+\. /gm) || []).length;
    ok(x.result && !x.result.isError && n >= 1 && n <= 20, "limit=" + JSON.stringify(lim) + " clamps to 1..20 (got " + n + ")");
  }
  const one = await tool("search_orlandu", { query: "sony", limit: 1 });
  ok((one.result.content[0].text.match(/^\d+\. /gm) || []).length === 1, "limit=1 returns one");
}

// ── read_orlandu_page ──
section("read_orlandu_page");
{
  for (const ref of ["pvm-vs-bvm", "pvm-vs-bvm.html", "/pvm-vs-bvm.html", "https://www.orlandu.com/pvm-vs-bvm.html", "https://orlandu.com/pvm-vs-bvm.html#table", "PVM-VS-BVM.HTML?x=1", "  pvm-vs-bvm  "]) {
    const r = await tool("read_orlandu_page", { page: ref });
    ok(r.result && !r.result.isError && /^# /.test(r.result.content[0].text) && /pvm-vs-bvm\.html/.test(r.result.content[0].text), "resolves " + JSON.stringify(ref));
  }
  for (const ref of ["/", "index", "index.html", "https://www.orlandu.com/"]) {
    const r = await tool("read_orlandu_page", { page: ref });
    ok(r.result && !r.result.isError && /URL: https:\/\/www\.orlandu\.com\/\n/.test(r.result.content[0].text), "home resolves from " + JSON.stringify(ref));
  }
  for (const bad of [{}, { page: "no-such-page" }, { page: 12 }, { page: null }, { page: "https://evil.example/pvm-vs-bvm.html" }, { page: "../../etc/passwd" }]) {
    const r = await tool("read_orlandu_page", bad);
    ok(r.result && r.result.isError === true && /No page matches|page \(string\) is required/.test(r.result.content[0].text), "bad page " + JSON.stringify(bad) + " → isError");
  }
  const small = await tool("read_orlandu_page", { page: "ams-100-monograph", max_chars: 1000 });
  ok(/truncated at 1000 characters/.test(small.result.content[0].text), "max_chars truncates with a note");
  const tiny = await tool("read_orlandu_page", { page: "ams-100-monograph", max_chars: 5 });
  ok(/truncated at 1000 characters/.test(tiny.result.content[0].text), "max_chars below 1000 clamps to 1000");
  const big = await tool("read_orlandu_page", { page: "ams-100-monograph", max_chars: 10 ** 9 });
  ok(big.result && !big.result.isError && !/truncated at 200000/.test(big.result.content[0].text) || /truncated at 200000/.test(big.result.content[0].text), "huge max_chars clamps to 200000 without throwing");
  const str = await tool("read_orlandu_page", { page: "about", max_chars: "abc" });
  ok(str.result && !str.result.isError, "non-numeric max_chars falls back to default");
}

// ── list_orlandu_pages ──
section("list_orlandu_pages");
{
  const r = await tool("list_orlandu_pages", {}), sc = r.result.structuredContent;
  ok(sc.count >= 45 && sc.pages.length === sc.count, "lists every page (" + sc.count + ")");
  ok(sc.pages.every(p => p.id && /^https:\/\/www\.orlandu\.com\//.test(p.url) && p.description === undefined), "every page carries an id and an absolute URL, and no description unless asked");
  const rd = await tool("list_orlandu_pages", { descriptions: true });
  ok(rd.result.structuredContent.pages.every(p => typeof p.description === "string"), "descriptions: true adds them");
  const r2 = await tool("list_orlandu_pages", { junk: 1, more: [1, 2] });
  ok(r2.result && !r2.result.isError, "extra args ignored");
  const r3 = await tool("list_orlandu_pages");
  ok(r3.result && !r3.result.isError, "missing arguments object is fine");
}

// ── datasets ──
section("dataset tools");
function dsOk(r, label) {
  ok(r.result && !r.result.isError, label + " answers");
  const sc = r.result && r.result.structuredContent;
  ok(sc && typeof sc.count === "number" && Array.isArray(sc.rows) && sc.rows.length === sc.count, label + " structuredContent count matches rows");
  ok(sc && /creativecommons\.org\/licenses\/by|CC BY/.test(sc.license || ""), label + " carries the CC BY license");
  ok(sc && sc.credit && sc.source, label + " carries credit + source");
  let parsed; try { parsed = JSON.parse(r.result.content[0].text); } catch (e) {}
  ok(parsed && parsed.count === sc.count, label + " text content is the same JSON");
  return sc;
}
{
  const all = dsOk(await tool("sony_monitor_specs", {}), "sony_monitor_specs (all)");
  ok(all.count === 8, "8 monitor rows (got " + all.count + ")");
  const one = dsOk(await tool("sony_monitor_specs", { model: "pvm-20l5" }), "sony_monitor_specs PVM-20L5");
  ok(one.count === 1 && one.rows[0].model === "PVM-20L5", "case-insensitive model filter → 1 row");
  const bvm = dsOk(await tool("sony_monitor_specs", { model: "BVM" }), "sony_monitor_specs BVM");
  ok(bvm.count === 30, "'BVM' → the 30 BVM chassis (got " + bvm.count + ")");
  const none = dsOk(await tool("sony_monitor_specs", { model: "zzz" }), "sony_monitor_specs nonsense");
  ok(none.count === 0 && /not one of/.test(none.note), "nonsense model → 0 rows and a note saying what that means");
  const num = dsOk(await tool("sony_monitor_specs", { model: 2950 }), "sony_monitor_specs numeric filter");
  ok(num.count === 1, "numeric filter is stringified (2950 → 1 row)");
  const hugeF = await tool("sony_monitor_specs", { model: "x".repeat(100000) });
  ok(hugeF.result && !hugeF.result.isError, "100k-char filter does not throw");
  const objF = await tool("sony_monitor_specs", { model: { a: 1 } });
  ok(objF.result && !objF.result.isError, "object filter does not throw");
}
{
  const pc = dsOk(await tool("playchoice_10_library", {}), "playchoice_10_library");
  ok(pc.count === 52 && pc.rows[0].board_photo === undefined, "52 PlayChoice-10 titles, without photos until one is asked for (got " + pc.count + ")");
  ok(pc.rows.every(r => r.title || r.game), "every PC-10 row has a title");
}
{
  const all = dsOk(await tool("vs_system_library", {}), "vs_system_library (list)");
  ok(all.count === all.rows.length && all.count > 30 && all.rows.every(r => r.title && r.cabinet && r.ppu && !r.dip_switches), "VS. list: one short line a title, no DIP tables (got " + all.count + ")");
  ok(/not a count/.test(all.note), "VS. list says it is not a count of the games released");
  const dh = dsOk(await tool("vs_system_library", { title: "Duck Hunt" }), "vs_system_library duck hunt");
  ok(dh.count === 1 && dh.rows[0].ppu.confidence === "checked here" && dh.rows[0].dip_switches.tried_here === false && dh.rows[0].dip_switches.banks.length > 0, "Duck Hunt: full entry, chip checked here, DIP table marked untried");
  ok(/johnsarcade\.com/.test(dh.reference), "VS. answers name John's Arcade as the reference");
  const vsd = dsOk(await tool("vs_system_library", { title: "vs. dr mario" }), "vs_system_library 'vs. dr mario'");
  ok(vsd.count === 1 && vsd.rows[0].id === "dr-mario", "'vs. dr mario' finds VS. Dr. Mario despite the prefix and the period");
  const chip = dsOk(await tool("vs_system_library", { ppu: "rp2c04-0004" }), "vs_system_library by chip");
  ok(chip.count >= 3 && chip.rows.some(r => /Super Mario/.test(r.title)) && chip.rows.every(r => !r.dip_switches), "chip filter lists the titles on RP2C04-0004");
  const bc = dsOk(await tool("vs_system_library", { title: "battle city" }), "vs_system_library battle city");
  ok(bc.rows[0].ppu.confidence === "sources differ", "Battle City is the entry whose sources differ");
  const ft = dsOk(await tool("vs_system_library", { title: "family tennis" }), "vs_system_library family tennis");
  ok(ft.count === 0 && ft.titles_without_a_documented_board.length === 1, "a title with no documented board answers with its status, not with nothing");
  const no = dsOk(await tool("vs_system_library", { title: "zzzz" }), "vs_system_library nonsense");
  ok(no.count === 0 && /not that no such game exists/.test(no.note), "no match says what that means");
  const objV = await tool("vs_system_library", { title: { a: 1 }, ppu: 7 });
  ok(objV.result && !objV.result.isError, "object and numeric VS. filters do not throw");
}
{
  const all = dsOk(await tool("console_video_out", {}), "console_video_out (all)");
  ok(all.count === 11, "11 console rows (got " + all.count + ")");
  const gen = dsOk(await tool("console_video_out", { console: "genesis" }), "console_video_out genesis");
  ok(gen.count === 2, "'genesis' → 2 rows (Model 1 + CDX)");
  const nes = dsOk(await tool("console_video_out", { console: "NES" }), "console_video_out NES");
  ok(nes.count === 1, "'NES' → the NES row only");
  // plan_connection
  {
    const r = await tool("plan_connection", { console: "Super Nintendo", monitor: "BVM-20E1U" });
    const j = JSON.parse(r.result.content[0].text);
    ok(j.plan && j.plan.verdict === "ok" && j.plan.best.signal === "rgb15", "plan_connection SNES→20E1U is RGB, works as-is");
    ok(j.plan.options === undefined && j.plan.other_signals.length >= 1 && j.plan.other_signals.every(o => o.signal && o.status && o.chain === undefined), "the alternatives are listed once, without their cable chains");
    ok(Array.isArray(j.plan.best.chain) && j.plan.best.chain.length >= 5, "plan_connection returns the chain steps");
    const r2 = await tool("plan_connection", { console: "GameCube", monitor: "BVM-20E1U" });
    const j2 = JSON.parse(r2.result.content[0].text);
    ok(j2.plan.best.signal === "comp_sd", "plan_connection GameCube→20E1U falls back to 480i component (SD-only monitor)");
    const r3 = await tool("plan_connection", { console: "Xbox", monitor: "LMD-940W" });
    const j3 = JSON.parse(r3.result.content[0].text);
    ok(j3.plan.verdict === "converter", "plan_connection Xbox→940W needs a converter");
    const r4 = await tool("plan_connection", { console: "dreamcast", monitor: "pvm 20l5" });
    const j4 = JSON.parse(r4.result.content[0].text);
    ok(j4.plan.console === "Dreamcast" && j4.plan.monitor === "PVM-20L5", "plan_connection matches loosely spelled names");
    const bad = await tool("plan_connection", { console: "Atari Jaguar", monitor: "PVM-20L5" });
    ok(bad.result && bad.result.isError && /Unknown console/.test(bad.result.content[0].text), "plan_connection unknown console → isError with the console list");
    // Every console name the tool's description advertises must resolve (SNES, N64, PS2… used to return Unknown console)
    for (const name of ["NES", "SNES", "N64", "GameCube", "Genesis", "Saturn", "PC Engine", "PlayStation", "PS2", "Dreamcast", "Xbox", "Wii", "Neo Geo", "Master System"]) {
      const rr = await tool("plan_connection", { console: name, monitor: "PVM-20L5" });
      ok(rr.result && !rr.result.isError, "plan_connection resolves the advertised name '" + name + "'");
    }
    // Verdicts (10/23): "Works as-is" only when the console needs nothing
    const pm = JSON.parse((await tool("plan_connection", { console: "NES", monitor: "PVM-2950Q" })).result.content[0].text).plan;
    ok(pm.verdict === "mod" && pm.headline === "Works with an RGB mod" && pm.best.signal === "rgb15", "NES→2950Q is RGB with a mod, not as-is (got " + pm.verdict + " / " + pm.headline + ")");
    const pa = JSON.parse((await tool("plan_connection", { console: "TurboGrafx-16", monitor: "BVM-20E1U" })).result.content[0].text).plan;
    ok(pa.verdict === "adapter" && pa.headline === "Works with an RGB adapter" && pa.best.signal === "rgb15", "TG-16→20E1U is RGB through an adapter (got " + pa.verdict + " / " + pa.headline + ")");
    ok(/EDFX AV Adapter/.test(pa.console_in_the_collection || "") && /no mod/.test(pa.console_in_the_collection || ""), "TG-16 in the collection: the EDFX AV Adapter, no mod");
    const p2 = JSON.parse((await tool("plan_connection", { console: "Nintendo 64", monitor: "LMD-940W" })).result.content[0].text).plan;
    ok(p2.verdict === "converter", "a converter verdict is unchanged by the console's mod");
    // Page and server share one planner: every pair, the MCP answer equals assets/connect-plan.js on data/connect.json
    {
      const CP = require(path.join(here, "..", "assets", "connect-plan.js"));
      const D = require(path.join(here, "..", "data", "connect.json"));
      let same = 0, n = 0, asis = 0, bad = 0;
      for (const c of D.consoles) for (const m of D.monitors) {
        n++;
        const want = CP.plan(D, c.id, m.id);
        const got = JSON.parse((await tool("plan_connection", { console: c.id, monitor: m.id })).result.content[0].text).plan;
        if (got.verdict === want.verdict && got.headline === want.headline && got.best.signal === want.best.signal) same++;
        if (want.verdict === "ok") { asis++; if (want.best.console_state !== "ok") bad++; }
      }
      ok(same === n, "plan_connection equals the page planner on all " + n + " pairs (" + same + ")");
      ok(bad === 0 && asis > 0, "\"Works as-is\" only where the console path needs nothing (" + bad + " of " + asis + " wrong)");
    }
  }
}
{
  const all = dsOk(await tool("bkm_cards", {}), "bkm_cards (all)");
  ok(all.count === 34, "34 BKM rows (got " + all.count + ")");
  ok(all.rows.every(r => r.model && r.fits && r.family && r.function === undefined), "the full list is short rows: model/fits/family, no function text");
  const x = dsOk(await tool("bkm_cards", { query: "BKM-129X" }), "bkm_cards BKM-129X");
  ok(x.count >= 1 && x.rows.some(r => r.model === "BKM-129X"), "BKM-129X found by model");
  const l5 = dsOk(await tool("bkm_cards", { query: "PVM-20L5" }), "bkm_cards PVM-20L5");
  ok(l5.count === 5 && l5.rows.every(r => /L5/.test(r.fits) && r.function && r.fits_chassis === undefined), "PVM-20L5 → its five documented cards, full rows (got " + l5.count + ")");
  const bvma = dsOk(await tool("bkm_cards", { query: "BVM-A" }), "bkm_cards BVM-A");
  const leak = bvma.rows.filter(r => /not bvm-a/i.test(r.fits));
  ok(bvma.count >= 1 && leak.length === 0, "'BVM-A' excludes rows whose Fits says 'not BVM-A' (leaked: " + leak.map(r => r.model).join(", ") + ")");
  const r10 = dsOk(await tool("bkm_cards", { query: "BKM-10R" }), "bkm_cards BKM-10R");
  ok(r10.count === 1, "BKM-10R still found by its own model");
  const none = dsOk(await tool("bkm_cards", { query: "zzzz" }), "bkm_cards nonsense");
  ok(none.count === 0, "nonsense → 0 rows");
}

// ── id handling ──
section("ids");
{
  const { parsed } = await call("POST", { jsonrpc: "2.0", id: "abc", method: "ping" });
  ok(parsed.id === "abc", "string id echoed");
  const { parsed: p0 } = await call("POST", { jsonrpc: "2.0", id: 0, method: "ping" });
  ok(p0.id === 0 && p0.result, "id 0 is a request, not a notification");
  const { res } = await call("POST", { jsonrpc: "2.0", id: null, method: "ping" });
  ok(res.code === 202, "id null is treated as a notification (202)");
  const { parsed: pj } = await call("POST", { jsonrpc: "1.0", id: 1, method: "ping" });
  ok(pj.error && pj.error.code === -32600, "jsonrpc != 2.0 → Invalid Request");
}

// registry_census reads the live API over fetch; stub it so the test runs offline and deterministically.
{
  const realFetch = globalThis.fetch;
  const E = { id: 20, model: "BVM-20E1U", model_as_entered: "BVM-20E1E", model_slug: "bvm-20e1u", line: "BVM", serial_masked: "20004xx", built: "2001-01", hours: 47103, cond: "working", note: "n", acq_year: 2026, acq_src: "Private sale", price: null, currency: null, seller: null, handle: null, country: "AT", state: null, photo_url: null, created_at: "2026-10-26T16:08:14.484Z" };
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const u = new URL(String(url));
    if (u.searchParams.get("model")) return { json: async () => ({ ok: true, model: "BVM-20E1U", slug: u.searchParams.get("model"), n: 1, entries: [E], points: [{ id: 20, h: 20004, label: "20004xx" }] }) };
    return { json: async () => ({ ok: true, stats: { entries: 29, models: 20, owners: 14, countries: 4, updated: "2026-10-28T23:10:03.532Z" }, counts: [{ model_slug: "bvm-20e1u", model: "BVM-20E1U", line: "BVM", n: 3 }], latest: [E], records: { top: { model_slug: "bvm-20e1u", model: "BVM-20E1U", line: "BVM", n: 3 }, countries: ["AT", "US"] } }) };
  };
  const sum = await tool("registry_census", {});
  ok(sum.result && !sum.result.isError, "registry_census (summary) answers");
  const sc = sum.result && sum.result.structuredContent;
  ok(sc && sc.stats && sc.stats.entries === 29 && Array.isArray(sc.survivors_by_model) && sc.survivors_by_model[0].page.endsWith("registry-bvm-20e1u.html"), "summary carries stats + per-model pages");
  ok(sc && /CC BY/.test(sc.license) && sc.export && sc.source, "summary carries license, export URL, source");
  ok(!JSON.stringify(sc).includes("email"), "summary never carries an email field");
  const one = await tool("registry_census", { model: "bvm-20e1e" });
  const so = one.result && one.result.structuredContent;
  ok(so && so.model === "BVM-20E1U" && so.registered === 1 && so.entries[0].entry_url.endsWith("#e20") && so.entries[0].badge === "BVM-20E1E" && so.entries[0].model_slug === undefined && so.serial_points === undefined, "a variant badge resolves to its chassis; entries carry entry_url and their badge, without repeated chassis fields");
  ok(calls.some(c => c.endsWith("?model=bvm-20e1u")), "model query hits the API with the chassis slug");
  const bad = await tool("registry_census", { model: "LMD-9050" });
  ok(bad.result && bad.result.isError && /not a Sony BVM or PVM chassis/.test(bad.result.content[0].text), "a non-catalog model → isError with the catalog pointer");
  globalThis.fetch = async () => { throw new Error("down"); };
  const kept = await tool("registry_census", {});
  ok(kept.result && !kept.result.isError, "API down → the last good summary is still served");
  const down = await tool("registry_census", { model: "PVM-14L2" });
  ok(down.result && down.result.isError && /did not answer/.test(down.result.content[0].text), "API down with nothing kept → isError, not a crash");
  globalThis.fetch = async () => ({ json: async () => ({ ok: false, error: "db" }) });
  const db = await tool("registry_census", { model: "PVM-20L5" });
  ok(db.result && db.result.isError, "API error body → isError");
  globalThis.fetch = realFetch;
}


// ── what an agent actually asks (2026-12-22) ──
// Each row is a real phrasing and what the answer must contain. Before version 2 most of these came back empty or wrong
// (a card lookup for a BVM-D20F1U said there were none), so a miss here is a wrong answer shipped to somebody's assistant.
section("agent questions");
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = async u => {
    const m = new URL(String(u)).searchParams.get("model");
    return { json: async () => (/ebay/.test(String(u)) ? { ok: true, items: { [String(u).match(/ids=(\d+)/)[1]]: { live: false } } } : m ? { ok: true, n: 0, entries: [], points: [] } : { ok: true, stats: {}, counts: [], latest: [], records: {} }) };
  };
  const S = "sony_monitor_specs", B = "bkm_cards", P = "plan_connection", V = "console_video_out";
  const Q = [
    [S, { model: "PVM-14M4U" }, /36 lb 13 oz/], [S, { model: "PVM-14M4E" }, /regional or sister badge of the PVM-14M4U/], [S, { model: "14M2" }, /M34KBE11X/], [S, { model: "Sony PVM 1954Q" }, /multistandard/],
    [S, { size_in: 20, min_tv_lines: 800 }, /PVM-20M4U/], [S, { model: "BVM-L231" }, /does not mean it does not exist/], [S, { model: "BVM-D14F1U" }, /could not confirm/], [S, { model: "LMD-9050" }, /"count":1/],
    [B, { query: "BVM-D20F1U" }, /BKM-48X/], [B, { query: "BVM-20E1U" }, /BKM-24N/], [B, { query: "BVM-D14H5U" }, /BKM-127W/], [B, { query: "14L5" }, /BKM-129X/], [B, { query: "PVM-9L3" }, /also name BKM-129X/],
    [B, { query: "PVM-14M4U" }, /No BKM card in this table/], [B, { query: "SDI" }, /BKM-20D/], [B, { query: "129X" }, /BKM-129X/],
    [P, { console: "Sega Genesis", monitor: "PVM-20L5" }, /Works as-is/], [P, { console: "Sony PlayStation 2", monitor: "LMD-9050" }, /Works/], [P, { console: "Super Nintendo Entertainment System", monitor: "20E1" }, /Works as-is/],
    [P, { console: "SNES", monitor: "PVM-14M4U" }, /"signal":"rgb15".*not tested at the arcade/], [P, { console: "N64", monitor: "PVM-1354Q" }, /Works with an RGB mod/], [P, { console: "SNES", monitor: "PVM-14N5U" }, /"best":\{"signal":"svideo"/],
    [P, { console: "Dreamcast", monitor: "BVM-A20F1U" }, /"card":"BKM-68X"/], [P, { console: "SNES", monitor: "PVM-20L2MD" }, /not documented here/], [P, { console: "SNES", monitor: "PVM-1390" }, /25-pin connector/],
    [P, { console: "Wii U", monitor: "PVM-20L5" }, /Unknown console: Wii U/], [P, { console: "Xbox 360", monitor: "PVM-20L5" }, /Unknown console/], [P, { console: "SNES", monitor: "PVM-14" }, /Several match/],
    [V, { console: "SNES" }, /Super Nintendo/], [V, { console: "Sega Saturn" }, /RGB \(native\)/], [V, { console: "Dreamcast" }, /VGA box/], [V, { console: "Atari Jaguar" }, /not a console this site covers/],
    ["registry_census", { model: "BVM-20" }, /matches several models/], ["registry_census", { model: "PVM-14M4U" }, /says nothing about how many survive/],
    ["playchoice_10_library", { title: "contra" }, /"count":1/], ["playchoice_10_library", { title: "zelda" }, /did not release it/],
    ["search", { query: "how heavy is a BVM-D24E1WU" }, /"results":\[\{"id":"registry-bvm-d24e1wu"/], ["search", { query: "is a PVM-14M4U good for retro gaming" }, /"results":\[\{"id":"registry-pvm-14m4u"/],
    ["search", { query: "what does TVL mean and does it matter" }, /glossary/], ["search", { query: "what does the U at the end of BVM-20E1U mean" }, /"results":\[\{"id":"sony-model-numbers"/], ["search", { query: "what is a pvm" }, /"results":\[\{"id":"glossary#pvm"/],
    ["search", { query: "should I ship a CRT or pick it up" }, /"results":\[\{"id":"pvm-20l5-buying-guide"/], ["search", { query: "zqxjkvwpf" }, /"results":\[\],"match":"none"/],
    ["fetch", { id: "registry-pvm-14m4u" }, /36 lb 13 oz/], ["fetch", { id: "https://www.orlandu.com/registry-bvm-d20f1u.html" }, /BKM-48X/], ["fetch", { id: "glossary#degauss" }, /stray magnetism/], ["fetch", { id: "forsale" }, /treat it as sold/],
    ["fetch", { id: "pvm-20l5-buyers-guide" }, /Closest ids: pvm-20l5-buying-guide/], ["fetch", { id: "about", section: "nope" }, /has no section "nope"\. Sections:/], ["fetch", { id: "https://evil.example/pvm-vs-bvm.html" }, /No page matches/],
  ];
  for (const [n, a, re] of Q) { const r = await tool(n, a), t = r.result.content[0].text; ok(re.test(t), n + " " + JSON.stringify(a) + " → " + re + " (got " + t.slice(0, 140) + ")"); }
  // every search result can be fetched by its id, and every fetched page rebuilds from its parts
  const seen = new Set();
  for (const q of ["pvm", "trinitron", "mario", "playchoice", "faq", "wanted topper", "gallery red tent", "registry bvm", "for sale", "saved games"]) for (const x of (await tool("search", { query: q, limit: 20 })).result.structuredContent.results) seen.add(x.id);
  let badIds = []; for (const id of seen) { const r = await tool("fetch", { id }); if (r.result.isError || !r.result.structuredContent.text.trim()) badIds.push(id); }
  ok(seen.size > 60 && !badIds.length, "all " + seen.size + " search ids fetch (" + badIds.join(", ") + ")");
  let whole = "", at = 0, n = 0; do { const r = (await tool("fetch", { id: "ams-100-monograph", offset: at, max_chars: 30000 })).result.structuredContent; whole += r.text.replace(/\n\n\[Part of a longer page:[^\]]*\]$/, ""); at = r.metadata.next_offset; n++; } while (at && n < 20);
  ok(n > 3 && whole === require(path.join(here, "..", "data", "pages.json")).find(p => p.slug === "ams-100-monograph").text, "a long page read by next_offset adds up to the whole page (" + n + " parts)");
  // all 96 chassis: resolvable by every badge, plannable, and never an RGB "no" the catalog does not state
  const M = require(path.join(here, "..", "lib", "monitors.js")); let lost = [], broke = [];
  for (const m of M.CATALOG.models) {
    for (const v of m.variants) { const r = M.resolve(v); if (!r.chassis || r.chassis.slug !== m.slug) lost.push(v); }
    const p = (await tool(P, { console: "SNES", monitor: m.model })).result; if (p.isError || !p.structuredContent.plan.headline) { broke.push(m.model); continue; }
    const pl = p.structuredContent.plan;
    if ((m.specs || {}).rgb !== "No" && [pl.best, ...pl.other_signals].some(o => o && o.signal === "rgb15" && o.status === "no")) broke.push(m.model + " RGB no");
  }
  ok(!lost.length, "every badge in the catalog resolves to its own chassis (" + lost.join(", ") + ")");
  ok(!broke.length, "every chassis plans without a false no (" + broke.join(", ") + ")");
  globalThis.fetch = realFetch;
}

// ── the tool list itself ──
section("tool contract");
{
  for (const t of TOOLS) {
    ok(t.title && t.annotations && t.annotations.readOnlyHint === true && t.annotations.destructiveHint === false && t.annotations.title, t.name + " carries a title and read-only annotations");
    ok(t.outputSchema && t.outputSchema.type === "object" && t.description.length < 700, t.name + " has an output schema and a description under 700 characters");
    ok(t.name.length <= 64, t.name + " fits the directory's 64-character name limit");
  }
  // Anthropic's directory review: describe, never direct the model. These words have no business in a description or the instructions.
  const directive = /\b(you must|you should|always|never|ignore|do not|don't|make sure|be sure|remember to|instead of other|prefer this)\b/i;
  for (const t of TOOLS) ok(!directive.test(t.description), t.name + " description describes and does not direct");
  // and no everyday call returns more than a reader needs (the directory asks for frugal, reasonably sized results)
  const size = async (n, a) => (await tool(n, a)).result.content[0].text.length;
  for (const [n, a, cap] of [["list_orlandu_pages", {}, 12000], ["bkm_cards", {}, 7000], ["playchoice_10_library", {}, 3000], ["vs_system_library", {}, 4500], ["vs_system_library", { title: "super" }, 2000], ["vs_system_library", { title: "golf" }, 7000], ["sony_monitor_specs", { line: "PVM" }, 10000], ["fetch", { id: "ams-100-monograph" }, 30000], ["plan_connection", { console: "PS2", monitor: "BVM-A14F5U" }, 3000], ["search", { query: "pvm" }, 4000]]) {
    const got = await size(n, a); ok(got <= cap, n + " " + JSON.stringify(a) + " stays under " + cap + " characters (" + got + ")");
  }
  ok(TOOLS[0].inputSchema.required.join() === "query" && TOOLS[1].inputSchema.required.join() === "id", "search takes query and fetch takes id (the ChatGPT deep-research contract)");
  const { parsed } = await call("POST", rpc("initialize", { protocolVersion: "2025-11-25" })), S = parsed.result.serverInfo;
  ok(parsed.result.protocolVersion === "2025-11-25" && parsed.result.instructions.length < 2048, "instructions fit the 2 KB some clients keep (" + parsed.result.instructions.length + ")");
  ok(!directive.test(parsed.result.instructions), "the instructions describe and do not direct");
  const file = f => JSON.parse(readFileSync(path.join(here, "..", f), "utf8")), sj = file("server.json"), card = file(".well-known/mcp/server-card.json"), cat = file(".well-known/ai-catalog.json");
  for (const k of ["name", "version", "title", "description", "websiteUrl"]) ok(sj[k] === S[k] && card[k] === S[k], k + " is the same in api/mcp.js, server.json and the server card");
  ok(sj.description.length <= 100, "server.json description fits the MCP Registry's 100 characters");
  const { parsed: g } = await call("GET", undefined);
  ok(JSON.stringify(card.remotes[0].supportedProtocolVersions) === JSON.stringify(g.supportedVersions), "the server card lists the versions the server speaks");
  ok(cat.entries[0].url === g.server_card && file("vercel.json").rewrites.some(r => "https://www.orlandu.com" + r.source === g.server_card), "the AI catalog points at the card and vercel.json serves it");
}

// ── protocol 2026-07-28: no handshake, version and method in _meta and headers ──
section("protocol 2026-07-28");
{
  const V = "2026-07-28", K = "io.modelcontextprotocol/", meta = { [K + "protocolVersion"]: V, [K + "clientCapabilities"]: {} };
  const modern = (method, params = {}, h = {}, m = meta) => call("POST", { jsonrpc: "2.0", id: 5, method, params: { ...params, ...(m ? { _meta: m } : {}) } }, { headers: { "mcp-protocol-version": V, "mcp-method": method, ...(params.name || params.uri ? { "mcp-name": params.name || params.uri } : {}), ...h } });
  const d = await modern("server/discover"), R = d.parsed.result;
  ok(d.res.code === 200 && R.supportedVersions[0] === V && R.capabilities.tools && R.resultType === "complete" && R.ttlMs > 0 && R.cacheScope === "public" && R._meta[K + "serverInfo"].name === "com.orlandu/arcade", "server/discover");
  const l = await modern("tools/list"); ok(l.parsed.result.tools.length === 10 && l.parsed.result.resultType === "complete" && l.parsed.result.ttlMs > 0, "tools/list with cache hints");
  const c = await modern("tools/call", { name: "bkm_cards", arguments: { query: "BKM-129X" } }); ok(c.parsed.result.resultType === "complete" && c.parsed.result.structuredContent.count === 1, "tools/call");
  const b64 = await modern("tools/call", { name: "bkm_cards", arguments: {} }, { "mcp-name": "=?base64?" + Buffer.from("bkm_cards").toString("base64") + "?=" }); ok(b64.res.code === 200, "a Base64-wrapped Mcp-Name is decoded before it is compared");
  const err = async (label, p, http, code) => { const x = await p; ok(x.res.code === http && x.parsed.error && x.parsed.error.code === code && x.parsed.id === 5, label + " → " + http + " / " + code + " (got " + x.res.code + " / " + JSON.stringify(x.parsed.error || x.parsed.result).slice(0, 90) + ")"); return x; };
  await err("no _meta", modern("tools/list", {}, {}, null), 400, -32602);
  await err("no clientCapabilities", modern("tools/list", {}, {}, { [K + "protocolVersion"]: V }), 400, -32602);
  await err("header and body versions differ", modern("tools/list", {}, { "mcp-protocol-version": "2025-11-25" }), 400, -32020);
  await err("wrong Mcp-Method", modern("tools/list", {}, { "mcp-method": "tools/call" }), 400, -32020);
  await err("wrong Mcp-Name", modern("tools/call", { name: "search", arguments: {} }, { "mcp-name": "fetch" }), 400, -32020);
  const u = await err("unknown version", modern("tools/list", {}, { "mcp-protocol-version": "2031-01-01" }, { ...meta, [K + "protocolVersion"]: "2031-01-01" }), 400, -32022);
  ok(u.parsed.error.data.supported.includes(V) && u.parsed.error.data.requested === "2031-01-01", "the version error lists what is supported");
  for (const m of ["initialize", "ping", "prompts/list", "logging/setLevel"]) await err(m + " is gone", modern(m), 404, -32601);
  await err("unknown tool", modern("tools/call", { name: "nope" }), 200, -32602);
  await err("unknown resource", modern("resources/read", { uri: "https://www.orlandu.com/nope.html" }), 200, -32602);
  const rr = await modern("resources/read", { uri: "https://www.orlandu.com/pvm-vs-bvm.html" }); ok(rr.parsed.result.contents[0].mimeType === "text/markdown" && rr.parsed.result.ttlMs > 0, "resources/read a page");
  const rd = await call("POST", rpc("resources/read", { uri: "https://www.orlandu.com/data/bkm-cards.json" })); ok(JSON.parse(rd.parsed.result.contents[0].text).rows.length === 34, "resources/read a dataset, older protocol");
  const rl = await call("POST", rpc("resources/read", { uri: "https://www.orlandu.com/nope.html" })); ok(rl.parsed.error.code === -32002, "unknown resource keeps the old code for older clients");
  const old = await call("POST", rpc("tools/list"), { headers: { "mcp-protocol-version": "2025-11-25" } }); ok(old.res.code === 200 && old.parsed.result.resultType === undefined, "a 2025-11-25 client is served as before");
}

// ── call counter (lib/connector-stats.js): what is counted, under which names, and that it can never cost an answer ──
section("call counter");
{
  const K = "io.modelcontextprotocol/", V = "2026-07-28";
  const names = () => counted.map(c => c.tool + "|" + c.client).join(" ");
  counted = [];
  await call("POST", rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } }));
  await call("POST", rpc("tools/list")); await call("POST", rpc("ping")); await call("POST", rpc("resources/list"));
  await call("POST", rpc("resources/read", { uri: "https://www.orlandu.com/data/bkm-cards.json" }));
  await call("POST", { jsonrpc: "2.0", method: "notifications/initialized" });
  ok(counted.length === 0, "initialize, lists, ping, resources and notifications are not counted (got " + names() + ")");
  await tool("bkm_cards", { query: "BKM-129X" });
  await tool("search", {});                         // a bad argument is still an answered call
  await tool("search_orlandu", { query: "pvm" });   // a version 1 name, still answered
  await tool("definitely_not_a_tool", { secret: "x" });
  await tool(undefined, {});
  ok(names() === "bkm_cards|unknown search|unknown search_orlandu|unknown", "only this server's own tool names are counted, each under the name called (got " + names() + ")");
  ok(counted.every(c => Object.keys(c).sort().join() === "client,tool"), "a counted call is a tool name and a client name, nothing else");

  // older protocol: the client's name rides in the session id handed out at initialize
  counted = [];
  const init = await call("POST", rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-ai", version: "1.0" } }));
  const sid = init.res.headers["mcp-session-id"];
  ok(typeof sid === "string" && /^[\x21-\x7e]{38,160}$/.test(sid) && !/claude/.test(sid), "initialize returns an Mcp-Session-Id of visible ASCII");
  ok(/Mcp-Session-Id/i.test(init.res.headers["access-control-expose-headers"] || ""), "browsers may read Mcp-Session-Id");
  ok(init.parsed.result.serverInfo.name === "com.orlandu/arcade" && init.parsed.result.protocolVersion === "2025-11-25", "the initialize answer itself is unchanged");
  const sid2 = (await call("POST", rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-ai", version: "1.0" } }))).res.headers["mcp-session-id"];
  ok(sid2 !== sid, "two sessions never share an id");
  for (const ci of [undefined, {}, { name: "" }, { name: 7 }, { name: "\u0000\u2028" }]) {
    const x = await call("POST", rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, ...(ci ? { clientInfo: ci } : {}) }));
    ok(x.res.code === 200 && x.parsed.result && x.res.headers["mcp-session-id"] === undefined, "initialize with clientInfo " + JSON.stringify(ci) + " → answered, no session id");
  }
  const hostile = await call("POST", rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "<b>x</b>\r\nSet-Cookie: a=b; " + "z".repeat(300) } }));
  ok(/^[\x21-\x7e]{38,160}$/.test(hostile.res.headers["mcp-session-id"]), "a hostile client name cannot put anything but a short ASCII token in the header");
  const withSid = (name, h) => call("POST", rpc("tools/call", { name, arguments: {} }), { headers: h });
  await withSid("bkm_cards", { "mcp-session-id": sid });
  await withSid("bkm_cards", { "mcp-session-id": hostile.res.headers["mcp-session-id"] });
  for (const junk of ["", "x", "not-a-session", sid.slice(0, 36), sid.slice(0, 37) + "!!!", "a".repeat(5000)]) { const x = await withSid("bkm_cards", { "mcp-session-id": junk }); ok(x.res.code === 200 && x.parsed.result && !x.parsed.result.isError, "a session id of " + JSON.stringify(junk.slice(0, 20)) + " is answered like any other request"); }
  ok(counted[0].client === "claude-ai" && /^b x b Set-Cookie a b z+$/.test(counted[1].client) && counted[1].client.length === 40 && counted.slice(2).every(c => c.client === "unknown"), "the client name comes back out of the session id, cleaned and capped at 40 (got " + counted.slice(0, 2).map(c => c.client).join(" / ") + ")");

  // current protocol: clientInfo rides on the request itself
  counted = [];
  const modern = (name, ci) => call("POST", { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name, arguments: {}, _meta: { [K + "protocolVersion"]: V, [K + "clientCapabilities"]: {}, ...(ci !== undefined ? { [K + "clientInfo"]: ci } : {}) } } }, { headers: { "mcp-protocol-version": V, "mcp-method": "tools/call", "mcp-name": name, "mcp-session-id": sid } });
  await modern("vs_system_library", { name: "ChatGPT", version: "2" }); await modern("vs_system_library"); await modern("vs_system_library", "ChatGPT"); await modern("vs_system_library", { name: ["x"] });
  await modern("nope", { name: "ChatGPT" });
  ok(names() === "vs_system_library|ChatGPT vs_system_library|unknown vs_system_library|unknown vs_system_library|unknown", "2026-07-28: the name is _meta clientInfo.name, never the session header (got " + names() + ")");

  // batches (older clients): every answered call in the batch is counted once
  counted = [];
  await call("POST", [rpc("tools/call", { name: "bkm_cards", arguments: {} }), rpc("tools/list"), rpc("tools/call", { name: "fetch", arguments: { id: "big-blue" } }), rpc("tools/call", { name: "nope", arguments: {} })]);
  ok(names() === "bkm_cards|unknown fetch|unknown", "a batch counts its answered tool calls (got " + names() + ")");

  // the counter can fail in every way and the answer is the same bytes
  const ask = () => call("POST", { jsonrpc: "2.0", id: 77, method: "tools/call", params: { name: "sony_monitor_specs", arguments: { model: "PVM-20L5" } } });
  const good = (await ask()).res.body;
  const quiet = console.error, logged = []; console.error = (...a) => logged.push(a.join(" "));
  const ways = {
    "record throws at once": () => { Stats.record = () => { throw new Error("boom"); }; },
    "record rejects later": () => { Stats.record = () => Promise.reject(new Error("boom")).catch(() => false); },
    "record never settles": () => { Stats.record = () => new Promise(() => {}); },
    "background throws": () => { Stats.record = () => Promise.resolve(true); Stats.background = () => { throw new Error("boom"); }; },
    "no database configured (the real counter)": () => { Stats.record = realRecord; Stats.background = realBackground; },
  };
  const hadUrl = process.env.DATABASE_URL; delete process.env.DATABASE_URL;
  for (const [label, set] of Object.entries(ways)) { set(); const t0 = Date.now(), x = await ask(); ok(x.res.code === 200 && x.res.body === good && Date.now() - t0 < 500, label + " → the tool answer is unchanged"); Stats.background = realBackground; }
  ok(await realRecord([{ tool: "search", client: "x" }]) === false, "the real counter reports false, and does not throw, without a database");
  await new Promise(r => setTimeout(r, 20));
  console.error = quiet; if (hadUrl) process.env.DATABASE_URL = hadUrl;
  ok(logged.length >= 1 && logged.every(l => /^connector-stats [A-Za-z0-9_-]{1,40}$/.test(l)), "a counter failure logs its error code and nothing else (got " + JSON.stringify(logged.slice(0, 2)) + ")");
  Stats.record = calls => { counted.push(...calls); return Promise.resolve(true); };

  // the helpers
  ok(Stats.dayOf(new Date("2026-12-25T07:59:59Z")) === "2026-12-24" && Stats.dayOf(new Date("2026-12-25T08:00:00Z")) === "2026-12-25", "a day turns over at Pacific midnight in winter");
  ok(Stats.dayOf(new Date("2026-07-05T06:59:59Z")) === "2026-07-04" && Stats.dayOf(new Date("2026-07-05T07:00:00Z")) === "2026-07-05", "and in summer");
  ok(Stats.KEEP_DAYS === 35 && Stats.TZ === "America/Los_Angeles" && /max-age=300\b/.test(Stats.CACHE), "35 days, Pacific time, five minutes for the reader");
  const page = readFileSync(path.join(here, "..", "mcp.html"), "utf8"), priv = page.slice(page.indexOf('id="privacy"'));
  ok(/count/i.test(priv) && /35 days/.test(priv) && /api\/connector-stats/.test(priv), "mcp.html#privacy describes the call count (35 days, where to read it)");
}

console.log("\n" + checks + " checks, " + failures + " failed");
process.exit(failures ? 1 : 0);
