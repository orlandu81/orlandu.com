#!/usr/bin/env python3
"""Regenerate assets/search-index.js — the client-side site search index.

Run from the repo root before every deploy (Claude does this as part of the push):
    python3 tools/build-search-index.py

What goes in: every page with site chrome (title, kicker, lede, h2/h3 headings, body
text), the glossary terms (deep-linked), gallery captions (linked to their #tag= view
when the entry has tags), For Sale and Wanted cards, and the FAQ questions.
What stays out: the magazine and the monograph BODY text (headings only — they are
enormous), nav/footer chrome, JSON-LD, the two Tesla/eBay callback pages, 404.
The index is built from published pages only, so it cannot say anything the site
does not already say."""
import re, html, json, pathlib

root = pathlib.Path(__file__).resolve().parent.parent
EXCLUDE = {"404.html", "ebay-callback.html", "tesla-callback.html"}
# Body text indexed per page is capped at 6,000 characters. signage.html needs more: its sign write-ups run ~5,000 characters
# and the topper and instruction-card titles come AFTER them, so the default cap cut every wall title out of the index
# (2026-12-09: "contra topper" stopped finding the page). Raise a page here when its walls sit below long copy.
BODY_CAP = {"signage.html": 12000}
HEADINGS_ONLY = {"ams-100-monograph.html", "trinitron-fleet-vol1.html", "orlandu-100.html", "orlandu-50-games.html"}
# Search-only hints (2026-10-30): the words people type for a page that the page itself never uses in a heading.
# Scored like headings, never shown; tools/eval-search.mjs is the check — keep only hints that move a battery query.
HINTS = {
    "lmd-9050-repair.html": "repair fix won't start not starting no picture board swap donor",
    "through-the-mask.html": "simulator scanlines up close aperture grille shadow mask phosphor",
    "sony-model-numbers.html": "stand for meaning suffix decoder model number letters",
    "bkm-10r.html": "bkm-10r bkm-15r remote control unit menu",
    "wanted.html": "looking for hunt list",
    "pvm-20l5-buying-guide.html": "checklist pdf inspection",
    "monitors.html": "sony monitors pvm systems professional video monitor dataset",
    "playchoice-10.html": "playchoice games list",
    "vs-system-library.html": "ppu picture chip dip switches dip switch settings homebrew from below patched roms which ppu need",
    "forsale.html": "buy ebay listings",
    "index.html": "degauss button color bars smpte insert coin press start splash",
    "glossary.html": "degauss color bars smpte bars",
    "mario-before-super.html": "mario history jumpman carpenter plumber luigi donkey kong jr radar scope miyamoto origin arcade",
    "reading-a-sony-plate.html": "serial number build date manufactured year made age how old hours operation time status screen rear label",
    "how-to-read-a-playfield.html": "pinball beginner guide how to play rules inserts lights flippers inlane outlane ramp scoop multiball modes",
    "ocarina-of-time-switch-2.html": "zelda oot ocarina remake switch 2 nintendo review guide n64 differences echo gem",
}
KIND = {
    "index.html": "Home", "games.html": "Coin-Op", "monitors.html": "Monitors", "consoles.html": "Consoles",
    "signage.html": "Signage", "guide-shelf.html": "Guides", "spinning-tops.html": "Tops", "gallery.html": "Gallery", "stories.html": "Stories",
    "projects.html": "Projects", "forsale.html": "For Sale", "wanted.html": "Wanted", "about.html": "About",
    "glossary.html": "Glossary", "trinitron-fleet-vol1.html": "Magazine", "ams-100-monograph.html": "Monograph",
    "orlandu-100.html": "Magazine", "orlandu-50-games.html": "Magazine",
    "registry.html": "Registry", "registry-models.html": "Registry", "registry-submit.html": "Registry",
}

def text(s):
    s = re.sub(r"<(script|style|noscript)[^>]*>.*?</\1>", " ", s, flags=re.S | re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()

def cards(h):
    """Yield the inner HTML of every <a class="card…"> / <div class="card…">, matching nested tags."""
    for m in re.finditer(r'<(a|div) class="card[^"]*"[^>]*>', h):
        tag, i, depth = m.group(1), m.end(), 1
        for t in re.finditer(r"<(/?)" + tag + r"\b[^>]*>", h[i:]):
            depth += -1 if t.group(1) else 1
            if depth == 0:
                yield h[i:i + t.start()]
                break

def strip_small(h):
    return text(re.sub(r"<small>.*?</small>", "", h, flags=re.S))

entries = []
for p in sorted(root.glob("*.html")):
    if p.name in EXCLUDE:
        continue
    src = p.read_text(encoding="utf-8")
    title = text(re.search(r"<title>(.*?)</title>", src, re.S).group(1))
    title = re.sub(r"\s+[—–-]\s+Orlandu.*$", "", title)
    m = re.search(r"<main[^>]*>(.*)</main>", src, re.S)
    body_html = m.group(1) if m else src
    body_html = re.sub(r'<section id="related"[^>]*>.*?</section>', "", body_html, flags=re.S)  # the "While you're here" row is navigation, not the page (2026-10-28)
    kick = re.search(r'class="kicker"[^>]*>(.*?)</', body_html, re.S)
    kicker = text(kick.group(1)) if kick else ""
    dk = re.search(r'class="kicker" data-kind="([^"]+)"', body_html)  # profiles print maker and year; the kind they are lives in data-kind
    if dk: kicker = dk.group(1)
    kind = KIND.get(p.name) or ("Registry" if p.name.startswith("registry-") else "Machine" if kicker == "Machine Profile" else kicker or "Page")
    h1 = re.search(r"<h1[^>]*>(.*?)</h1>", body_html, re.S)
    h1t = text(h1.group(1)) if h1 else title
    lede = re.search(r'<p class="lede"[^>]*>(.*?)</p>', body_html, re.S)
    lede_t = text(lede.group(1)) if lede else ""
    heads = [strip_small(h) for h in re.findall(r"<h[23][^>]*>(.*?)</h[23]>", body_html, re.S)]
    heads = [h for h in heads if h and len(h) < 120]
    if p.name == "vs-system-library.html":  # one h3 per VS. title: as headings they outrank signage.html for "<title> instruction card", so only its h2s count as headings
        heads = [strip_small(h) for h in re.findall(r"<h2[^>]*>(.*?)</h2>", body_html, re.S)]
    if p.name in HEADINGS_ONLY:
        body = " ".join(heads)
    else:
        body = text(body_html)
        body = re.sub(r"\bSkip to content\b", "", body)
    if p.name == "vs-system-library.html":
        # The page is 46,000 characters and the first 6,000 are three games' DIP tables. Index what a search is for instead:
        # every title with its chip (as body text, never as headings), then the sections after the entries.
        ents = re.findall(r'<article class="entry"[^>]*>.*?<h3>(.*?)</h3>.*?<b>Picture chip</b>(.*?)</div>', body_html, re.S)
        assert len(ents) > 30, "vs-system-library entry markup changed"
        tail = body_html[body_html.index("<!-- vs-library:end -->"):]
        body = "DIP switches and PPU for " + "; ".join(text(t) + " " + text(c) for t, c in ents) + ". " + text(tail)
    url = "/" if p.name == "index.html" else p.name
    # Rank weight: profiles, stories and guides (main.profile or a reading time) and the three big hubs sit
    # above plain pages, which sit above glossary terms (5), cards (4) and photos (2) — so a model number finds
    # its profile page before the gallery photo of it, and a hub page before a card on it. The interactive tools
    # (kicker "Tool · …": through-the-mask, will-it-connect, bkm-10r) rank with the guides — they are reference pages.
    profile = bool(re.search(r'<main[^>]*class="[^"]*\bprofile\b', src) or re.search(r'<div class="rt"', body_html))
    # A story ABOUT a machine must not outrank that machine's profile for the bare model number ("bvm 20e1u" has to
    # find bvm-20e1u.html first): such stories are listed here and rank at card weight (4), below the profile (10).
    if p.name in ("bvm-20e1u-service.html", "big-blue-q-sound-mixer.html", "lmd-9050-repair.html", "playchoice-10-story.html", "playchoice-10-ranked.html"): profile = False
    ent = {"u": url, "t": h1t, "k": kind, "s": lede_t[:180], "h": " ".join(heads)[:1200], "b": body[:BODY_CAP.get(p.name, 6000)], "w": 10 if (profile or kind in ("Machine", "Monitors", "Coin-Op") or kind.startswith("Tool")) else -10 if (kind == "Registry" and p.name not in KIND) else 6}  # the 96 generated registry model pages rank below every real page (a model number must find its profile first; they still answer when nothing else has the model), so "pvm-20l5" still finds the profile first
    if p.name in ("bvm-20e1u-service.html", "big-blue-q-sound-mixer.html"): ent["w"] = 4
    if p.name == "lmd-9050-repair.html": ent["w"] = -10  # its <title> leads with the model number, so at card weight it outranked the wall for "lmd 9050"; its own symptom queries still find it
    if p.name.startswith("saved-games-"): ent["w"] = -4  # a story about SOMEONE ELSE'S room names dozens of machines; it must not outrank this collection's own hubs and profiles ("arcade cabinets" has to find games.html)
    if p.name == "playchoice-10-ranked.html": ent["w"] = -16  # same reason as the story below: it names all 52 games, so without this it outranks the cart wall for "<title> playchoice-10"
    if p.name == "vs-system-library.html": ent["w"] = 8  # just under the cabinet profiles (10), so "vs system" still finds the UniSystem first; its titles are body text, not headings (see above)
    if p.name == "playchoice-10-story.html": ent["w"] = -4  # additive: its H1 words ("Arcade", "You") substring-match two-letter query fragments, so it ranks under the cart wall for "<title> playchoice-10"
    if p.name in HINTS:
        ent["h"] = (ent["h"] + " " + HINTS[p.name]).strip()  # scored like a heading, never displayed
    if title.lower() != h1t.lower():
        ent["tt"] = title  # the <title> front-loads the searchable term ("PVM vs. BVM: …") where the H1 is editorial; scored like the title, never displayed
    entries.append(ent)

    # cards with their own heading become their own hits on the hub pages
    CARD_KIND = {"forsale.html": "For Sale", "wanted.html": "Wanted", "projects.html": "Project", "consoles.html": "Console", "signage.html": "Signage"}
    if p.name in CARD_KIND:
        for c in cards(body_html):
            h3 = re.search(r"<h3[^>]*>(.*?)</h3>", c, re.S)
            if not h3:
                continue
            ct = text(h3.group(1))
            if not ct or ct.lower().startswith("more on"):
                continue
            # A Wanted card that names a monitor with its own registry model page ranks UNDER that page (-10), so the
            # model number still finds the reference first and the want second (2026-11-27: the BVM-D20F1U / BVM-A20F1U
            # cards took top-1 from their registry pages and cost the battery two queries).
            cw = -14 if (p.name == "wanted.html" and re.search(r'href="registry-[a-z0-9-]+\.html"', c)) else 4
            entries.append({"u": p.name, "t": ct, "k": CARD_KIND[p.name], "s": text(c)[:180], "h": "", "b": text(c)[:600], "w": cw})

    if p.name == "about.html":
        faq = re.search(r'<section id="faq">(.*?)</section>', src, re.S)
        if faq:
            for q, a in re.findall(r"<h3[^>]*>(.*?)</h3>\s*<p>(.*?)</p>", faq.group(1), re.S):
                entries.append({"u": "about.html#faq", "t": text(q), "k": "FAQ", "s": text(a)[:180], "h": "", "b": text(a)[:600], "w": 3})

# glossary terms
gl = (root / "glossary.html").read_text(encoding="utf-8")
for m in re.finditer(r'<dt id="([^"]+)">(.*?)</dt>\s*<dd>(.*?)</dd>', gl, re.S):
    slug, term, d = m.group(1), text(m.group(2)), text(m.group(3))
    entries.append({"u": "glossary.html#" + slug, "t": term, "k": "Glossary", "s": d[:180], "h": "", "b": d[:600], "w": 5})

# gallery captions
gd = (root / "assets" / "gallery-data.js").read_text(encoding="utf-8")
for m in re.finditer(r"\{[^{}]*?title:\s*\"([^\"]*)\"[^{}]*?\}", gd, re.S):
    blob = m.group(0)
    title = m.group(1)  # decoded below with unesc — gallery-data.js carries \uXXXX escapes (Kay·Bee ×)
    cap = re.search(r"caption:\s*\"([^\"]*)\"", blob)
    cat = re.search(r"cat:\s*\"([^\"]*)\"", blob)
    tags = re.search(r"tags:\s*\[([^\]]*)\]", blob)
    tag = re.findall(r"\"([^\"]+)\"", tags.group(1))[0] if tags and re.findall(r"\"([^\"]+)\"", tags.group(1)) else None
    u = "gallery.html#tag=" + tag if tag else ("gallery.html#" + cat.group(1) if cat else "gallery.html")
    unesc = lambda x: re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), x.replace("\\'", "'"))
    capt = text(unesc(cap.group(1))) if cap else ""
    entries.append({"u": u, "t": text(unesc(title)), "k": "Photo", "s": capt[:180], "h": "", "b": capt, "w": 2})

js = "// Generated by tools/build-search-index.py — do not edit by hand. Rebuild before every deploy.\nconst SEARCH_INDEX = " + json.dumps(entries, ensure_ascii=False, separators=(",", ":")) + ";\n"
(root / "assets" / "search-index.js").write_text(js, encoding="utf-8")
print(f"{len(entries)} entries, {len(js)//1024} KB → assets/search-index.js")
