#!/usr/bin/env python3
"""Build the open datasets under data/ from the pages that publish them, plus the JSON twin of the
search index that api/mcp.js reads. Run before every push, AFTER build-search-index.py:

    python3 tools/build-datasets.py

Datasets (CC BY 4.0, credit "Orlandu's Arcade"; the photos they link to stay © Orlandu's Arcade):
  data/sony-monitor-specs.{json,csv}     — monitors.html#specs, the fleet spec table
  data/playchoice-10-library.{json,csv}  — playchoice-10.html#carts, the 52 boards on the wall
  data/console-video-out.{json,csv}      — consoles.html#mods, how each console reaches the glass
  data/bkm-cards.{json,csv}              — bkm-cards.html, every Sony BKM option card and what it fits
  data/search-index.json                 — assets/search-index.js as JSON (not a dataset; for the MCP server)
The page that owns each table carries a schema.org Dataset node pointing at these files.
"""
import csv, html, io, json, pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
SITE = "https://www.orlandu.com/"
LICENSE = "https://creativecommons.org/licenses/by/4.0/"
CREDIT = "Orlandu's Arcade (https://www.orlandu.com)"
(root / "data").mkdir(exist_ok=True)

def text(h):
    return html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", h))).strip()

def table_rows(src, table_id):
    t = re.search(r'<table[^>]*id="%s"[^>]*>.*?</table>' % table_id, src, re.S).group(0)
    head = [text(c) for c in re.findall(r"<th[^>]*>(.*?)</th>", re.search(r"<thead>.*?</thead>", t, re.S).group(0), re.S)]
    rows = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", re.search(r"<tbody>.*?</tbody>", t, re.S).group(0), re.S):
        cells = re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S)
        rows.append(cells)
    return head, rows

def write(name, meta, rows, fields):
    (root / f"data/{name}.json").write_text(json.dumps({**meta, "license": LICENSE, "credit": CREDIT, "rows": rows}, ensure_ascii=False, indent=1), encoding="utf-8")
    buf = io.StringIO(); w = csv.DictWriter(buf, fieldnames=fields, lineterminator="\n"); w.writeheader()
    for r in rows: w.writerow({k: " ".join(v) if isinstance(v := r.get(k, ""), list) else v for k in fields})
    (root / f"data/{name}.csv").write_text(buf.getvalue(), encoding="utf-8")
    print(f"data/{name}: {len(rows)} rows")

# ── Sony monitor specs ──
src = (root / "monitors.html").read_text(encoding="utf-8")
head, rows = table_rows(src, "fleettable")
keys = ["model", "family", "display", "size", "resolution", "formats", "hd", "rgb_component", "sd_sdi", "hd_sdi_3g", "option_slots", "weight", "dimensions", "era", "units", "profile_url"]
assert len(head) == 14, head
out = []
for cells in rows:
    first = cells[0]
    model = text(re.search(r"<a[^>]*>(.*?)</a>", first, re.S).group(1))
    fam = text(re.search(r'<span class="fam">(.*?)</span>', first, re.S).group(1))
    href = re.search(r'href="([^"]+)"', first).group(1)
    vals = [model, fam] + [text(c) for c in cells[1:]] + [SITE + href]
    out.append(dict(zip(keys, vals)))
write("sony-monitor-specs", {
    "dataset": "Sony professional monitors at Orlandu's Arcade — specifications",
    "description": "Display type, size, resolution, formats, inputs, option slots, weight, dimensions and era for every Sony PVM, BVM and LMD model in the collection, as published on the fleet page.",
    "source": SITE + "monitors.html#specs", "columns": {k: h for k, h in zip(keys[2:15], head[1:])}}, out, keys)

# ── PlayChoice-10 library (the 52 original boards on the wall) ──
src = (root / "playchoice-10.html").read_text(encoding="utf-8")
sec = re.search(r'<section id="carts">.*?</section>', src, re.S).group(0)
lib = []
for fig in re.findall(r"<figure[^>]*>.*?</figure>", sec, re.S):
    title = text(re.search(r"<figcaption>(.*?)</figcaption>", fig, re.S).group(1))
    full = re.search(r'data-full="([^"?]+)', fig); thumb = re.search(r'src="([^"?]+)', fig)
    lib.append({"title": title, "board_photo": SITE + full.group(1) if full else "", "thumbnail": SITE + thumb.group(1) if thumb else ""})
assert len(lib) == 52, len(lib)
write("playchoice-10-library", {
    "dataset": "The PlayChoice-10 library — every original game board, photographed",
    "description": "The 52 games Nintendo released for the PlayChoice-10 arcade system, each with a photograph of its original game board from the cart wall at Orlandu's Arcade. Conversions and custom builds are not included.",
    "source": SITE + "playchoice-10.html#carts"}, lib, ["title", "board_photo", "thumbnail"])

# ── Console video out ──
src = (root / "consoles.html").read_text(encoding="utf-8")
head, rows = table_rows(src, "modtable")
ckeys = ["console", "work_done", "video_out", "into_the_chain"]
crows = [dict(zip(ckeys, [text(c) for c in cells])) for cells in rows]
write("console-video-out", {
    "dataset": "How each console at Orlandu's Arcade reaches a Sony professional monitor",
    "description": "For each console whose signal path the site states: the modification (if any), the video output it uses, and the chain from console to monitor.",
    "source": SITE + "consoles.html#mods", "columns": dict(zip(ckeys, head))}, crows, ckeys)

# ── BKM option cards (bkm-cards.html, the five tables) ──
src = (root / "bkm-cards.html").read_text(encoding="utf-8")
FAM = {"fam1": "BVM-E/F/G and 20–32-inch BVM-D", "fam2": "9/14-inch BVM-D, PVM-L5, PVM-L2", "fam3": "BVM-A", "fam4": "LCD/OLED era", "ctrl": "Controllers and accessories"}
SRC = [text(li) for li in re.findall(r'<li id="src-\d+">(.*?)</li>', src, re.S)]
brows = []
for tid, fam in FAM.items():
    head, rows = table_rows(src, tid)
    for cells in rows:
        srcs = [SRC[int(n) - 1].replace(" — source", "") for n in re.findall(r"#src-(\d+)", cells[3])]
        name = re.search(r"<small>(.*?)</small>", cells[0], re.S)
        brows.append({"model": text(re.sub(r"<small>.*?</small>", "", cells[0], flags=re.S)), "family": fam, "sony_name": text(name.group(1)) if name else "", "function": text(re.sub(r"<sup>.*?</sup>", "", cells[1])), "fits": text(cells[2]), "sources": "; ".join(srcs)})
assert len(brows) >= 30, len(brows)
# fits_chassis: the Fits column spelled out as registry chassis slugs (data/registry-models.json), so "which cards fit a
# BVM-D20F1U?" is a lookup instead of a text match ("Same family" and "D20F1" never matched it; 2026-12-22). Only what the
# Fits text states: anything it calls undocumented, vague or unsourced is left out. Keyed by the exact text, so an edit to
# the page's Fits cell stops the build until this table is read again.
EFG = "bvm-20e1u bvm-14e1u bvm-14e5u bvm-20f1u bvm-14f1u bvm-14f5u bvm-20g1u bvm-14g1u bvm-14g5u".split()
EF, DBIG = EFG[:6], "bvm-d20f1u bvm-d24e1wu bvm-d32e1wu".split()
DSML, L5, L2 = "bvm-d14h1u bvm-d14h5u bvm-d9h1u bvm-d9h5u".split(), "pvm-20l5 pvm-14l5".split(), "pvm-20l2 pvm-14l2 pvm-9l2".split()
BVMA = "bvm-a14f5u bvm-a20f1u bvm-a24e1wu bvm-a32e1wu".split()
FITS = {
    "BVM-E, F and G; BVM-D20F1, D24E1W, D32E1W": EFG + DBIG,
    "BVM-20E1/14E1/14E5, 20F1/14F1/14F5, 20G1/14G1/14G5, D32E1W, D24E1W, D20F1": EFG + DBIG,
    "Same family": EFG + DBIG,
    "BVM-D32E1W, D24E1W, D20F1 per Sony; an E/F fit is not documented": DBIG,
    "BVM-D32E1W, D24E1W, D20F1 per Sony; ConsoleMods lists it for the 20E1U without a source": DBIG,
    "BVM-D14H1/D14H5/D9H1/D9H5; PVM-20L5/14L5; PVM-20L2/14L2/9L2": DSML + L5 + L2,
    "BVM-D14/D9 per Sony; not listed in the L5 or L2 brochures": DSML,
    "BVM-D14/D9 (supplied as standard); PVM-20L5/14L5; PVM-20L2/14L2/9L2 (the 9L2 needs it for any component input)": DSML + L5 + L2,
    "BVM-D14/D9; PVM-20L5/14L5": DSML + L5,
    "PVM-20L5/14L5; PVM-20L2/14L2/9L2": L5 + L2,
    "PVM-L5; PVM-L2": L5 + L2,
    "PVM-L2 per Sony; an L5 or D fit is not documented": L2,
    "All four BVM-A models": BVMA,
    "BVM-E/F and BVM-D; not BVM-A": EF + DBIG + DSML,
    "BVM-D and earlier": DBIG + DSML,
    "BVM-A": BVMA,
    "LMD-51 series per Sony": [], "LMD-51 series; the later OLED and LCD BVMs and LMDs": [],
    "LMD-51 series per Sony; dealers list it for BVM-L and PVM-L": [], "LMD-30 and LMD-10 series per Sony": [],
}
ONLY = {"BKM-30E14 / 30E20": ["bvm-a14f5u", "bvm-a20f1u"]}  # rack rails: the 14- and 20-inch BVM-A only
slugs = {m["slug"] for m in json.loads((root / "data/registry-models.json").read_text(encoding="utf-8"))["models"]}
for r in brows:
    assert r["fits"] in FITS, f'{r["model"]}: new Fits text, add it to FITS in build-datasets.py: {r["fits"]!r}'
    r["fits_chassis"] = ONLY.get(r["model"], FITS[r["fits"]])
    assert set(r["fits_chassis"]) <= slugs, r["model"]
write("bkm-cards", {
    "dataset": "Sony BKM option cards — model, function, compatible monitors",
    "description": "Every Sony BKM option card documented for the CRT-era BVM-D, BVM-E/F/G, BVM-A, PVM-L5 and PVM-L2 monitors, plus the LCD-era boards and the controllers: Sony's name for the card, what it does, which chassis it fits, and the Sony document each row rests on.",
    "source": SITE + "bkm-cards.html"}, brows, ["model", "family", "sony_name", "function", "fits", "fits_chassis", "sources"])

# ── Search index as JSON (for api/mcp.js) ──
js = (root / "assets/search-index.js").read_text(encoding="utf-8")
m = re.search(r"const SEARCH_INDEX = (\[.*\]);?\s*$", js, re.S)
idx = json.loads(m.group(1))
(root / "data/search-index.json").write_text(json.dumps(idx, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"data/search-index.json: {len(idx)} entries")
