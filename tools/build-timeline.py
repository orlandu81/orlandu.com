#!/usr/bin/env python3
"""Generate timeline.html — the collection plotted by RELEASE year, three lanes.
Years are the ones already printed on the cards (games.html "Maker · YYYY", consoles.html
sub line, the monitor spec table's production-era start). Never acquisition dates.
Run from the repo root after a card's year or thumbnail changes:  python3 tools/build-timeline.py
"""
import re, html, pathlib
root = pathlib.Path(__file__).resolve().parent.parent

# (name, year, thumb, href)
COINOP = [
    ("Donkey Kong", 1981, "media/thumbs/dk-portrait.webp?v=2", "donkey-kong.html"),
    ("Mario Bros.", 1983, "media/thumbs/mariobros-portrait.webp?v=2", "mario-bros.html"),
    ("VS. UniSystem", 1984, "media/thumbs/unisystem-portrait.webp?v=2", "vs-unisystem.html"),
    ("VS. Red Tent", 1984, "media/thumbs/redtent-excitebike.webp", "red-tent.html"),
    ("Mini Cute", 1991, "media/thumbs/minicute-portrait-v4.webp", "mini-cute.html"),
    ("Big Blue", 1992, "media/thumbs/big-blue-portrait.webp?v=2", "big-blue.html"),
    ("Indiana Jones", 1993, "media/thumbs/ij-portrait.webp?v=2", "indiana-jones.html"),
    ("Ghostbusters", 2016, "media/thumbs/ghostbusters-portrait.webp", "ghostbusters.html"),
    ("Total Nuclear Annihilation", 2017, "media/thumbs/tna-portrait.webp?v=2", "tna.html"),
    ("Rick and Morty", 2020, "media/thumbs/rickmorty-portrait.webp?v=2", "rick-and-morty.html"),
]
CONSOLES = [
    # thumb None = no photograph yet; the card shows a lettered tile instead (tph)
    ("NES Front Loader", 1985, "media/thumbs/consoles-nes-frontloader-dk.webp", "consoles.html"),
    ("Game Boy", 1989, "media/thumbs/consoles-gameboy-dmg-v2-dk.webp", "consoles.html"),
    ("Genesis Model 1", 1989, "media/thumbs/consoles-genesis-model1-v2-dk.webp", "consoles.html"),
    ("TurboGrafx-16", 1989, "media/thumbs/consoles-tg16-dk.webp", "consoles.html"),
    ("Turbo Express", 1990, "media/thumbs/consoles-turbo-express-v2-dk.webp", "consoles.html"),
    ("Super Nintendo", 1991, "media/thumbs/consoles-snes-dk.webp", "consoles.html"),
    ("NES Top Loader", 1993, "media/thumbs/consoles-nes-toploader-v2-dk.webp", "nes-top-loader.html"),
    ("PC Engine Duo-R", 1993, "media/thumbs/consoles-duo-r-v2-dk.webp", "pc-engine-duo-r.html"),
    ("Genesis CDX", 1994, "media/thumbs/consoles-genesis-cdx-v2-dk.webp", "genesis-cdx.html"),
    ("JVC X'Eye", 1994, "media/thumbs/consoles-xeye-v2-dk.webp", "jvc-xeye.html"),
    ("Nomad", 1995, "media/thumbs/consoles-nomad-v2-dk.webp", "consoles.html"),
    ("Saturn", 1995, "media/thumbs/consoles-saturn-v2-dk.webp", "consoles.html"),
    ("Nintendo 64", 1996, "media/thumbs/consoles-n64-dk.webp", "nintendo-64.html"),
    ("Dreamcast", 1999, "media/thumbs/consoles-dreamcast-dk.webp", "consoles.html"),
    ("GameCube", 2001, "media/thumbs/consoles-gamecube-v2-dk.webp", "consoles.html"),
    ("Game Boy Advance SP", 2003, "media/thumbs/consoles-gba-sp-v2-dk.webp", "gba-sp.html"),
    ("PlayStation 2", 2004, "media/thumbs/consoles-ps2-dk.webp", "ps2-slim.html"),
    ("New 3DS XL", 2015, "media/thumbs/consoles-3ds-black-v2-dk.webp", "consoles.html"),
    ("New 3DS XL — SNES Edition", 2017, "media/thumbs/consoles-3ds-snes-dk.webp", "consoles.html"),
]
MONITORS = [
    ("PVM-2950Q", 1994, "media/thumbs/monitors-pvm-2950q-dk.webp", "pvm-2950q.html"),
    ("BVM-20E1U", 1996, "media/thumbs/monitors-bvm-20e1u-dk.webp", "bvm-20e1u.html"),
    ("PVM-20L5", 2002, "media/thumbs/monitors-pvm-20l5-dk.webp", "pvm-20l5.html"),
    ("BVM-A14F5U", 2006, "media/thumbs/monitors-bvm-a14f5u-dk.webp", "bvm-a14f5u.html"),
    ("LMD wall", 2005, "media/thumbs/monitors-lmd-wall-dk.webp", "lmd-wall.html"),
]
# Console on-sale dates: (month, day [0 = month only], label on the tile, date as written in the table, source).
# North American dates unless the entry says otherwise. They order the consoles inside a year, label the tiles and fill
# the sources table under the timeline. A console with no entry sorts last in its year and shows no date.
# Add or change a date only with its source in hand; findings are in the Project doc claude/console-launch-dates-prices-2026-11-26.md.
P = "period"      # a document from the time: the maker's press release, a newspaper, a magazine of that month
R = "reference"   # a reference work written later; no period document found yet
RELEASED = {
    "NES Front Loader": (10, 18, "Oct 18", "October 18, 1985, in a New York test market", R, "Wikipedia, citing Wired (2010)"),
    "Game Boy": (7, 31, "Jul 31", "July 31, 1989", R, "Wikipedia. Nintendo Power Vol. 7 (July/August 1989) expected it in stores in early September"),
    "Genesis Model 1": (8, 14, "Aug 14", "August 14, 1989, in New York and Los Angeles", R, "Sega Retro"),
    "TurboGrafx-16": (8, 29, "Aug 29", "August 29, 1989, in New York and Los Angeles", R, "Wikipedia, citing Kent, The Ultimate History of Video Games (2001)"),
    "Turbo Express": (12, 0, "Dec", "December 1990", R, "Wikipedia"),
    "Super Nintendo": (8, 23, "Aug 23", "August 23, 1991; nationwide September 9", P, "Electronic Gaming Monthly, November 1991, and The New York Times, September 10, 1991, as quoted by SNES Central"),
    "PC Engine Duo-R": (3, 25, "Mar 25", "March 25, 1993, in Japan", R, "NEC Retro; the tg-16.com archive of Gekkan PC Engine, May 1993"),
    "NES Top Loader": (10, 0, "Oct", "October 1993", P, "Nintendo Power Vol. 53 (October 1993)"),
    "Genesis CDX": (4, 0, "Apr", "April 1994", R, "Sega Retro, citing GamePro, April 1994"),
    "Saturn": (5, 11, "May 11", "May 11, 1995", P, "Sega of America press release, May 11, 1995"),
    "Nomad": (10, 0, "Oct", "October 1995", P, "Sega of America press release, August 22, 1995"),
    "Nintendo 64": (9, 29, "Sep 29", "September 29, 1996", P, "Nintendo Power Vols. 88 and 89; UPI, October 24, 1996"),
    "Dreamcast": (9, 9, "Sep 9", "September 9, 1999", R, "Wikipedia, citing Kent (2001) and IGN"),
    "GameCube": (11, 18, "Nov 18", "November 18, 2001", P, "Nintendo Power Vol. 149 (October 2001)"),
    "Game Boy Advance SP": (3, 23, "Mar 23", "March 23, 2003", P, "Nintendo of America press release, January 7, 2003; Nintendo Power Vol. 166"),
    "PlayStation 2": (11, 1, "Nov 1", "November 1, 2004 (the slim model)", P, "Sony Computer Entertainment press release, September 21, 2004"),
    "New 3DS XL": (2, 13, "Feb 13", "February 13, 2015", R, "Wikipedia (Nintendo announced the date on January 14, 2015)"),
    "New 3DS XL — SNES Edition": (11, 27, "Nov 27", "November 27, 2017 (the U.S. Super NES Edition, sold through Amazon)", P, "GameSpot and Nintendo World Report, October 23, 2017"),
}
LANES = [("Coin-op", "coinop", COINOP, "#ff8a00"), ("Consoles", "consoles", CONSOLES, "#5ee9ff"), ("Monitors", "monitors", MONITORS, "#9effa0")]


from collections import defaultdict
LANE_OF = {}
for title, key, items, color in LANES:
    for it in items: LANE_OF[it] = (title, key, color)
byyear = defaultdict(list)
for it in LANE_OF: byyear[it[1]].append(it)
years = sorted(byyear)

def small(thumb):
    """Phones show 84x84, the centered desktop line 150x112 (both object-fit:cover). One 450 px wide copy serves
    both: 4:3 for a landscape source, square for a portrait one. It keeps the source's ?v. media/timeline is cached
    for a year, so a change of size or crop needs a new suffix (now -w)."""
    from PIL import Image
    path, _, q = thumb.partition("?")
    out = "media/timeline/" + path.rsplit("/", 1)[1].replace(".webp", "-w.webp")
    im = Image.open(root / path).convert("RGB")
    w, h = im.size
    cw, ch = (min(w, h * 4 // 3), min(h, w * 3 // 4)) if w > h else (min(w, h),) * 2
    im = im.crop(((w - cw) // 2, (h - ch) // 2, (w - cw) // 2 + cw, (h - ch) // 2 + ch)).resize((450, round(450 * ch / cw)), Image.LANCZOS)
    (root / "media/timeline").mkdir(exist_ok=True)
    im.save(root / out, "WEBP", quality=82, method=6)
    return out + ("?" + q if q else "")

def card(it):
    name, year, thumb, href = it[:4]
    title, key, color = LANE_OF[it]
    pic = (f'<img src="{small(thumb)}" alt="" loading="lazy" decoding="async" width="84" height="84">' if thumb
           else f'<span class="tph" aria-hidden="true">{html.escape(it[4])}</span>')
    return (f'<a class="tc {key}" href="{href}" style="--acc:{color}">'
            f'{pic}'
            f'<span class="tn">{html.escape(name)}</span><span class="tk">{title}{(" &middot; " + RELEASED[name][2]) if (key == "consoles" and name in RELEASED) else ""}</span></a>')

spine = ""
prev = None
for k, y in enumerate(years):
    if prev is not None and y - prev >= 3:
        n = y - prev - 1
        spine += f'<div class="gap" aria-hidden="true"><span>{n} quiet years</span></div>'
    items = sorted(byyear[y], key=lambda x: (["coinop", "consoles", "monitors"].index(LANE_OF[x][1]), RELEASED.get(x[0], (99, 0))[:2], x[0]))
    spine += (f'<section class="yr {"rt-side" if k % 2 else "lf-side"}" id="y{y}"><div class="ymark"><b>{y}</b></div>'
              f'<div class="ycards">{"".join(card(i) for i in items)}</div></section>')
    prev = y

def srcrow(it):
    name, year = it[0], it[1]
    if name in RELEASED:
        m, d, lab, when, grade, src = RELEASED[name]
        tail = "" if grade == P else ' <span class="ref">Reference work, not a period document.</span>'
        return f'          <tr><td>{html.escape(name)}</td><td>{html.escape(when)}</td><td>{html.escape(src)}.{tail}</td></tr>'
    return f'          <tr><td>{html.escape(name)}</td><td>{year}</td><td><span class="ref">Year only; no dated source yet.</span></td></tr>'
srcrows = "\n".join(srcrow(it) for it in sorted(CONSOLES, key=lambda x: (x[1], RELEASED.get(x[0], (99, 0))[:2], x[0])))
counts = {key: len(items) for title, key, items, color in LANES}
desc = "Every machine, console and monitor in the collection, in the order the world first saw them, from the 1981 Donkey Kong to the 2020 Rick and Morty."
page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>Forty Years on One Line &mdash; Orlandu&rsquo;s Arcade</title>
<meta name="description" content="{desc}">
<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1">
<link rel="icon" type="image/png" sizes="32x32" href="assets/favicon-32.png">
<link rel="icon" type="image/png" sizes="192x192" href="assets/favicon-192.png">
<link rel="preload" href="assets/fonts/orbitron-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="assets/fonts/rajdhani-latin-500-normal.woff2" as="font" type="font/woff2" crossorigin>
<meta name="theme-color" content="#0a0a12">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Orlandu's Arcade">
<meta property="og:title" content="Forty Years on One Line &mdash; Orlandu&rsquo;s Arcade">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="https://www.orlandu.com/timeline.html">
<meta property="og:image" content="https://www.orlandu.com/media/og/og-games-v3.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Forty Years on One Line &mdash; Orlandu&rsquo;s Arcade">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="https://www.orlandu.com/media/og/og-games-v3.jpg">
<link rel="canonical" href="https://www.orlandu.com/timeline.html">
<link rel="stylesheet" href="assets/style.css">
<link rel="preload" as="image" href="assets/logo-wordmark-nav-v3.webp">
<style>main.hub{{--acc:#ffd400}}</style>
<script src="assets/site.js" defer></script>
<style>
  .spine{{position:relative;margin:.4rem 0 0;padding-left:5.6rem}}
  .spine::before{{content:"";position:absolute;left:2.2rem;top:0;bottom:0;width:2px;background:linear-gradient(180deg,var(--fire2),var(--cyan-dim) 60%,var(--line));opacity:.55}}
  .yr{{position:relative;padding:.3rem 0 1rem}}
  .ymark{{position:absolute;left:-5.6rem;top:.55rem;width:4.4rem;text-align:center}}
  .ymark b{{display:inline-block;font-family:var(--disp);font-weight:800;font-size:.95rem;letter-spacing:.04em;color:var(--fire3);background:var(--bg);border:1px solid var(--line);border-radius:999px;padding:.35rem .55rem;min-width:4.2rem;box-shadow:0 0 0 4px var(--bg)}}
  .ycards{{display:flex;flex-wrap:wrap;gap:.7rem}}
  .tc{{display:grid;grid-template-columns:84px 1fr;grid-template-rows:auto auto;column-gap:.85rem;align-items:center;align-content:center;width:min(100%,300px);background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--acc);border-radius:10px;padding:.55rem .8rem .55rem .55rem;color:var(--ink);text-decoration:none;transition:transform .18s ease,border-color .18s ease}}
  .tc img{{grid-row:1/3;width:84px;height:84px;object-fit:cover;border-radius:8px}}
  .tc .tph{{grid-row:1/3;width:84px;height:84px;border-radius:8px;border:1px dashed var(--line);display:flex;align-items:center;justify-content:center;font-family:var(--disp);font-weight:800;font-size:.8rem;letter-spacing:.06em;color:var(--acc);background:var(--bg)}}
  .tc .tn{{font-weight:600;font-size:1.05rem;line-height:1.2;text-wrap:balance}}
  .tc .tk{{font-family:var(--cond);font-size:.72rem;letter-spacing:.12em;text-transform:uppercase;color:var(--acc);margin-top:.25rem}}
  .tc:hover,.tc:focus-visible{{transform:translateY(-2px);border-color:var(--acc);text-decoration:none}}
  .gap{{position:relative;margin:-.4rem 0 1.4rem;font-family:var(--cond);font-size:.78rem;letter-spacing:.14em;text-transform:uppercase;color:var(--dim)}}
  .gap span{{display:inline-block;background:var(--bg);padding:.1rem .4rem;margin-left:-.4rem}}
  .gap::before{{content:"";position:absolute;left:-3.4rem;top:.55rem;width:2px;height:1.2rem;border-left:2px dashed var(--line)}}
  .filters .cnt{{opacity:.8;margin-left:.3rem;font-size:.85em}}
  table.tsrc td:nth-child(2){{white-space:nowrap}}
  table.tsrc .ref{{color:var(--dim)}}
  @media(max-width:700px){{table.tsrc td:nth-child(2){{white-space:normal}}}}
  .spine[data-show="coinop"] .tc:not(.coinop),.spine[data-show="consoles"] .tc:not(.consoles),.spine[data-show="monitors"] .tc:not(.monitors){{display:none}}
  .spine[data-show] .yr:not(:has(.tc:not([style*="display: none"]))){{}}
  .yr.empty,.gap.hidden{{display:none}}
  @media(max-width:560px){{.spine{{padding-left:4.4rem}}.spine::before{{left:1.5rem}}.ymark{{left:-4.4rem;width:3.4rem}}.ymark b{{min-width:0;font-size:.8rem;padding:.3rem .4rem}}.gap::before{{left:-2.7rem}}.tc{{width:100%}}}}
  @media(prefers-reduced-motion:reduce){{.tc{{transition:none}}}}
  /* Desktop (12-22): the line runs down the middle and the years take turns on either side of it. The filter script re-deals the sides. */
  @media(min-width:1000px){{
    .spine{{padding:0 0 2.6rem}}
    .spine::before{{left:calc(50% - 1px)}}
    .yr{{padding:0;margin:0 0 -2.4rem;min-height:8.4rem}}
    .ymark{{left:50%;width:5rem;margin-left:-2.5rem;top:2.4rem;z-index:1}}
    .ycards{{flex-direction:column;width:calc(50% - 3.6rem)}}
    .yr.rt-side .ycards{{margin-left:auto}}
    .tc{{width:100%;grid-template-columns:150px 1fr;column-gap:1.2rem;padding:.6rem}}
    .tc img,.tc .tph{{width:150px;height:112px}}
    .tc .tn{{font-size:1.3rem;align-self:end}}
    .tc .tk{{font-size:.82rem;align-self:start}}
    .gap{{text-align:center;margin:3.6rem 0 1.2rem;z-index:1}}
    .gap span{{margin:0;padding:.2rem .8rem}}
    .gap::before{{display:none}}
  }}
</style>
<script type="application/ld+json">
{{
 "@context": "https://schema.org",
 "@type": "WebPage",
 "@id": "https://www.orlandu.com/timeline.html#webpage",
 "url": "https://www.orlandu.com/timeline.html",
 "name": "Forty Years on One Line — Orlandu's Arcade",
 "description": "{desc}",
 "isPartOf": {{ "@id": "https://www.orlandu.com/#website" }},
 "inLanguage": "en-US"
}}
</script>
</head>
<body>

<header class="site" data-page="timeline"></header>

<main class="hub">
  <div class="pagehead">
    <div class="kicker">The Long View</div>
    <h1 class="page">Forty Years on One Line</h1>
    <p class="lede">Everything in the collection in the order the world first saw it &mdash; the cabinets and pins, the consoles, and the Sony monitors on one line, oldest at the top. Years are release years, not the year each one arrived here. Click anything to open its page.</p>
  </div>

  <section>
    <div class="filters" id="tlf">
      <button data-show="all" class="on">All</button>
      <button data-show="coinop">Coin-op<span class="cnt">{counts["coinop"]}</span></button>
      <button data-show="consoles">Consoles<span class="cnt">{counts["consoles"]}</span></button>
      <button data-show="monitors">Monitors<span class="cnt">{counts["monitors"]}</span></button>
    </div>
    <div class="spine" id="spine">
      {spine}
    </div>
  </section>
  <section id="dates">
    <h2 class="sec">Where the console dates come from</h2>
    <p>The date on a console tile is the day it went on sale in North America, unless the table says otherwise. Where a document from the time gives the date, that is the source. Where none has turned up yet, the date comes from a reference work and the table says so.</p>
    <div class="tablewrap" tabindex="0">
      <table class="spec tsrc">
        <thead><tr><th>Console</th><th>On sale</th><th>Source</th></tr></thead>
        <tbody>
{srcrows}
        </tbody>
      </table>
    </div>
  </section>
</main>

<footer class="site"></footer>
<script>
(function(){{
  var f = document.getElementById('tlf'), sp = document.getElementById('spine');
  f.addEventListener('click', function(e){{
    var b = e.target.closest('button'); if (!b) return;
    var k = b.dataset.show;
    f.querySelectorAll('button').forEach(function(x){{ x.classList.toggle('on', x === b); }});
    if (k === 'all') sp.removeAttribute('data-show'); else sp.setAttribute('data-show', k);
    // hide years with nothing left in them, and gaps that now sit between two hidden years
    var yrs = Array.prototype.slice.call(sp.querySelectorAll('.yr'));
    var n = 0;
    yrs.forEach(function(y){{
      var off = k !== 'all' && !y.querySelector('.tc.' + k);
      y.classList.toggle('empty', off);
      if (!off){{ y.classList.toggle('rt-side', n % 2 === 1); y.classList.toggle('lf-side', n % 2 === 0); n++; }}
    }});
    Array.prototype.forEach.call(sp.querySelectorAll('.gap'), function(g){{
      var n = g.nextElementSibling, p = g.previousElementSibling;
      g.classList.toggle('hidden', (n && n.classList.contains('empty')) || (p && p.classList.contains('empty')));
    }});
  }});
}})();
</script>

</body>
</html>
"""
(root / "timeline.html").write_text(page, encoding="utf-8")
print("timeline.html written:", len(years), "years")
