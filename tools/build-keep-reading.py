#!/usr/bin/env python3
"""Write the "Keep reading" row at the end of every story: three photo cards, copied from the Stories hub.

The card's photo, badge, reading time and title all come from that story's own card on stories.html, so a new title
or thumb there carries through. NEXT below holds the picks. A Saved Games story points at the other Saved Games
stories first, newest first, and NEXT only fills what is left. Run after any Stories edit, before build-search-index:
    python3 tools/build-keep-reading.py
The row is <section id="related" class="kr">, which the search index, llms-full.txt, the contents rail and the
sitemap dates all skip: it is navigation, not the page.
"""
import pathlib, re, sys
root = pathlib.Path(__file__).resolve().parent.parent
S, E = "<!-- keep-reading:start -->", "<!-- keep-reading:end -->"
# On the search pass's leave-alone list until the January 2027 pass; add their rows then.
WAIT = {"pvm-vs-bvm.html", "mini-cute.html"}
NO_ROW = {"timeline.html", "trinitron-fleet-vol1.html"}  # a tool and a magazine with its own frame
NEXT = {
 "saved-games": ["mini-cute", "red-tent", "mario-before-super"],
 "why-old-games-look-wrong": ["pvm-vs-bvm", "connect-console-to-pvm", "crt-field-guide"],
 "reading-a-sony-plate": ["bvm-20e1u-service", "crt-field-guide", "pvm-20l5-buying-guide"],
 "bvm-20e1u-service": ["reading-a-sony-plate", "pvm-vs-bvm", "jvc-xeye"],
 "lmd-9050-repair": ["bvm-20e1u-service", "reading-a-sony-plate", "jvc-xeye"],
 "connect-console-to-pvm": ["why-old-games-look-wrong", "pvm-vs-bvm", "pvm-20l5-buying-guide"],
 "crt-field-guide": ["pvm-20l5-buying-guide", "reading-a-sony-plate", "pvm-vs-bvm"],
 "pvm-20l5-buying-guide": ["crt-field-guide", "reading-a-sony-plate", "connect-console-to-pvm"],
 "ams-100-monograph": ["ams-3-vs-ams-100", "bvm-20e1u-service", "trinitron-fleet-vol1"],
 "ams-3-vs-ams-100": ["ams-100-monograph", "trinitron-fleet-vol1", "bvm-20e1u-service"],
 "big-blue-q-sound-mixer": ["mini-cute", "red-tent", "playchoice-10-story"],
 "playchoice-10-ranked": ["playchoice-10-story", "orlandu-50-games", "mario-before-super"],
 "playchoice-10-story": ["playchoice-10-ranked", "vs-smb", "red-tent"],
 "mario-before-super": ["vs-smb", "playchoice-10-story", "saved-games-pinge"],
 "how-to-read-a-playfield": ["big-blue-q-sound-mixer", "saved-games-drop-in-quarters", "crt-field-guide"],
 "vs-smb": ["mario-before-super", "red-tent", "playchoice-10-story"],
 "red-tent": ["vs-smb", "mini-cute", "playchoice-10-story"],
 "ocarina-of-time-switch-2": ["orlandu-50-games", "why-old-games-look-wrong", "jvc-xeye"],
 "jvc-xeye": ["bvm-20e1u-service", "connect-console-to-pvm", "ocarina-of-time-switch-2"],
 "orlandu-50-games": ["orlandu-100", "ocarina-of-time-switch-2", "playchoice-10-ranked"],
 "orlandu-100": ["orlandu-50-games", "saved-games-pinge", "trinitron-fleet-vol1"],
}
hub = (root / "stories.html").read_text(encoding="utf-8")
cards, order = {}, []
for m in re.finditer(r'<a class="card linked[^"]*" href="([^"]+)">(.*?)</a>', hub, re.S):
    href, c = m.groups()
    badge = re.search(r'<span class="badge (?!new)([^"]*)">(.*?)</span>', c)
    rt = re.search(r'<span class="rt">(.*?)</span>', c)
    img = re.search(r'src="(media/story-thumbs/[^"?]+)\.webp(\?v=\w+)?"', c)
    b, v = img.group(1), img.group(2) or ""
    if not (root / f"{b}-800.webp").exists(): sys.exit(f"missing {b}-800.webp")
    cards[href[:-5]] = (f'      <a class="card linked" href="{href}">\n'
        f'        <img class="cthumb" src="{b}-800.webp{v}" alt="" loading="lazy" decoding="async" width="800" height="343">\n'
        f'        <span class="badge {badge.group(1)}">{badge.group(2)}</span>'
        + (f'\n        <span class="rt">{rt.group(1)}</span>' if rt else "")
        + f'<h3>{re.search(r"<h3>(.*?)</h3>", c, re.S).group(1)}</h3>\n      </a>')
    order.append(href[:-5])
sg = [k for k in order if k.startswith("saved-games-")]
n = 0
for slug in order:
    page = f"{slug}.html"
    if page in WAIT | NO_ROW: continue
    base = sg if slug in sg else []
    picks = [x for x in base + NEXT["saved-games" if slug in sg else slug] if x != slug][:3]
    if len(set(picks)) != 3 or any(x not in cards for x in picks): sys.exit(f"{page}: bad picks {picks}")
    block = (f'{S}\n  <section id="related" class="kr">\n    <h2 class="sec">Keep reading</h2>\n    <div class="grid krgrid">\n'
             + "\n".join(cards[x] for x in picks) + f'\n    </div>\n  </section>\n  {E}')
    p = root / page; s = p.read_text(encoding="utf-8")
    if S in s: new = re.sub(re.escape(S) + ".*?" + re.escape(E), lambda m: block, s, flags=re.S)
    else:
        # The old seven-story loop goes; a machine profile keeps its machine-to-machine row, below this one.
        s2 = re.sub(r'\s*<nav class="machnav" aria-label="More stories">.*?</nav>', "", s, flags=re.S)
        at = s2.find('<nav class="machnav"')
        if at < 0: at = s2.rfind("</main>")
        new = s2[:at].rstrip() + "\n\n  " + block + "\n\n" + ("  " if s2[at:at+4] == "<nav" else "") + s2[at:]
    if new != s: p.write_text(new, encoding="utf-8"); n += 1
print(f"keep reading: {n} of {len(order) - len(NO_ROW | WAIT)} stories updated")
