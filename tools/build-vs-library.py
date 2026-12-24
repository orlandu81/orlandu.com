#!/usr/bin/env python3
"""Build the VS. System Library: data/vs-system-library.{json,csv} and the generated blocks of vs-system-library.html.

    python3 tools/build-vs-library.py          # run before build-llms-full / build-search-index / build-datasets

Three inputs, each kept apart so a claim can be traced:
  1. tools/vs-mame-extract.json  — MAME's driver (sets, palettes, DIP definitions); refresh with tools/parse-vs-mame.py.
  2. JOHN below                  — which PPU John's Arcade lists each title under (johnsarcade.com/nintendo_vs_ppu_info.php,
                                   read 12/23/2026). Used ONLY to say whether two references agree. None of his text, tables,
                                   ratings, DIP sheets or files are used; every entry links to his page instead.
  3. HERE below                  — chip markings read off the boards in this collection (Vault photos, 12/23/2026).
DIP tables come from MAME's definitions. No DIP table has been tried on hardware here yet (page legend says so).
The page never states how many VS. games exist: each entry carries a status instead.
"""
import csv, html, io, json, pathlib, re
from PIL import Image

root = pathlib.Path(__file__).resolve().parent.parent
SITE = "https://www.orlandu.com/"
PAGE = "vs-system-library.html"
JA = "https://www.johnsarcade.com/nintendo_vs_ppu_info.php"
MAME = {g["set"]: g for g in json.loads((root / "tools/vs-mame-extract.json").read_text(encoding="utf-8"))["games"]}

# ── chips read off boards here. on: where the game's ROMs sit on that board. ──
MAIN = "Six EPROMs in the main-board sockets"
HERE = {
    "baseball":      ("RP2C04-0001", "Twelve EPROMs in the main-board sockets, six per side", "one on each side"),
    "castlevania":   ("RP2C04-0002", "On a Konami MDS-EXP2-01 daughter card", None),
    "dr-mario":      ("RP2C04-0003", "On a Nintendo MDS-VS1-01 daughter card", None),
    "duck-hunt":     ("RP2C03C", "EPROMs in the main-board sockets", None),
    "excitebike":    ("RP2C04-0003", MAIN, None),
    "freedom-force": ("RP2C04-0001", "On a Namco/Nintendo 8605194200 daughter card", None),
    "golf":          ("RP2C04-0002", MAIN, None),
    "goonies":       ("RP2C04-0003", "On a Konami MDS-EXP1-01 daughter card", None),
    "gradius":       ("RP2C04-0001", "On a Konami MDS-EXP1-01 daughter card", None),
    "gumshoe":       ("RC2C05-03", MAIN, None),
    "hogans-alley":  ("RP2C04-0001", MAIN, None),
    "ice-climber":   ("RP2C04-0004", MAIN, None),
    "ladies-golf":   ("RP2C04-0002", "EPROMs in the main-board sockets", None),
    "mach-rider":    ("RP2C04-0002", MAIN, None),
    "pinball":       ("RP2C04-0001", "EPROMs in the main-board sockets", None),
    "platoon":       ("RP2C04-0001", "On a Sunsoft 2UNI-E01 daughter card", None),
    "rbi-baseball":  ("RP2C04-0001", "On a daughter card", None),
    "slalom":        ("RP2C04-0002", MAIN, None),
    "soccer":        ("RP2C04-0003", MAIN, None),
    "super-sky-kid": ("RP2C04-0001", "On a Namco/Nintendo 8605194200 daughter card", None),
    "super-xevious": ("RP2C04-0001", "On a Namco/Nintendo 8605194200 daughter card", None),
    "tennis":        ("RC2C03B", "Twelve EPROMs in the main-board sockets, six per side", "one on each side"),
    "tko-boxing":    ("RP2C04-0003", "On a daughter card", None),
    "top-gun":       ("RC2C05-04", "On a Konami 351071 daughter card", None),
}
# ── the PPU heading(s) John's Arcade files each title under ──
JOHN = {
    "balloon-fight": ["RP2C04-0003"], "baseball": ["RP2C04-0001"], "battle-city": ["RC2C03B"], "castlevania": ["RP2C04-0002"],
    "clu-clu-land": ["RP2C04-0004"], "dr-mario": ["RP2C04-0003"], "duck-hunt": ["RC2C03B", "RC2C03C"], "excitebike": ["RP2C04-0003", "RP2C04-0004"],
    "freedom-force": ["RP2C04-0001"], "golf": ["RP2C04-0002", "RC2C03B"], "goonies": ["RP2C04-0003"], "gradius": ["RP2C04-0001"],
    "gumshoe": ["RC2C05-03"], "hogans-alley": ["RP2C04-0001"], "ice-climber": ["RP2C04-0004"], "ice-climber-dual": ["RP2C04-0004"],
    "ladies-golf": ["RP2C04-0002"], "mach-rider": ["RP2C04-0002", "RP2C04-0001"], "mahjong": ["RC2C03B"], "mighty-bomb-jack": ["RC2C05-02"],
    "ninja-jajamaru-kun": ["RC2C05-01"], "pinball": ["RP2C04-0001", "RC2C03B"], "platoon": ["RP2C04-0001"], "raid-on-bungeling-bay": ["RP2C04-0002"],
    "rbi-baseball": ["RP2C04-0001"], "skate-kids": ["RP2C04-0004"], "slalom": ["RP2C04-0002"], "soccer": ["RP2C04-0003"], "star-luster": ["RC2C03B"],
    "super-mario-bros": ["RP2C04-0004"], "super-sky-kid": ["RP2C04-0001"], "super-xevious": ["RP2C04-0001"], "tennis": ["RC2C03B"],
    "tetris": ["RC2C03B"], "tko-boxing": ["RP2C04-0003"], "top-gun": ["RC2C05-04"], "wrecking-crew": ["RP2C04-0002"],
}
CARDS = {"baseball", "castlevania", "excitebike", "golf", "goonies", "gumshoe", "hogans-alley", "ice-climber", "mach-rider", "pinball",
         "rbi-baseball", "super-sky-kid", "soccer", "super-mario-bros", "tennis", "tko-boxing", "top-gun"}          # on signage.html#cards
# David, 12/24: the instruction card sits beside every entry that has one (thumbs are the signage.html#cards cut-outs).
CARD_IMG = {c: "vscard-" + {"ice-climber": "ice-climber-v2", "super-sky-kid": "sky-kid"}.get(c, c) + "-cut" for c in CARDS}
PATCHED = {"balloon-fight", "gumshoe", "super-mario-bros", "pinball", "tennis", "wrecking-crew", "excitebike", "mighty-bomb-jack",
           "ninja-jajamaru-kun", "hogans-alley", "duck-hunt", "gradius", "dr-mario", "goonies", "castlevania"}     # 2600's list on KLOV, 05/01/2016
CONV = {"freedom-force", "gradius", "super-xevious", "rbi-baseball", "super-sky-kid", "castlevania", "goonies", "tko-boxing", "top-gun"}
W = "Wikipedia"
# id, title, main MAME set, maker, extra (region / kind / gun / notes)
E = [
 ("balloon-fight", "VS. Balloon Fight", "balonfgt", "Nintendo", {}),
 ("baseball", "VS. Baseball", "vsbball", "Nintendo", {"note": "MAME holds a US set and three Japan sets."}),
 ("battle-city", "VS. Battle City", "btlecity", "Namco", {"region": "Japan",
   "sure": ("differ", "John’s Arcade files it under the RC2C03B. MAME’s driver has two switches choose among the four RP2C04 chips, with no 2C03 setting. No board here to settle it.")}),
 ("castlevania", "VS. Castlevania", "cstlevna", "Konami", {}),
 ("clu-clu-land", "VS. Clu Clu Land", "cluclu", "Nintendo", {"region": "Japan"}),
 ("dr-mario", "VS. Dr. Mario", "drmario", "Nintendo", {}),
 ("duck-hunt", "VS. Duck Hunt", "duckhunt", "Nintendo", {"gun": True, "cab": "vs-unisystem.html",
   "note": "The set photographed here has a hand-labeled high-score-save and free-play EPROM in the 1D/6D socket.",
   "sure": ("here", "Read off a board here: RP2C03C. MAME’s driver names the RP2C03B or RC2C03B, and John’s Arcade lists the RC2C03B and the RC2C03C. All are 2C03-family chips.")}),
 ("excitebike", "VS. Excitebike", "excitebk", "Nintendo", {"cab": "red-tent.html",
   "note": "MAME also holds a set labeled EB4-4 A that loads the RP2C04-0004 palette; John’s Arcade lists a Japan version under the same chip."}),
 ("freedom-force", "VS. Freedom Force", "vsfdf", "Sunsoft", {"gun": True}),
 ("golf", "VS. Golf", "smgolf", "Nintendo", {"aka": "VS. Stroke & Match Golf",
   "note": "MAME’s Japan set (GF3 B) loads the 2C03 palette, and John’s Arcade lists a Japan version under the RC2C03B."}),
 ("goonies", "VS. The Goonies", "goonies", "Konami", {}),
 ("gradius", "VS. Gradius", "vsgradus", "Konami", {}),
 ("gumshoe", "VS. Gumshoe", "vsgshoe", "Nintendo", {"gun": True}),
 ("hogans-alley", "VS. Hogan’s Alley", "hogalley", "Nintendo", {"gun": True, "note": "MAME also lists an Italian bootleg on a Nintendo main board; it does not run in MAME."}),
 ("ice-climber", "VS. Ice Climber", "iceclimb", "Nintendo", {}),
 ("ice-climber-dual", "VS. Ice Climber Dual", "iceclmrd", "Nintendo", {"region": "Japan"}),
 ("ladies-golf", "VS. Ladies Golf", "ladygolfe", "Nintendo", {"aka": "VS. Stroke & Match Golf, Ladies Version"}),
 ("mach-rider", "VS. Mach Rider", "nvs_machrider", "Nintendo", {
   "note": "This is the Endurance Course version. MAME’s Fighting Course set (MR4-1 A) loads the RP2C04-0001 palette; John’s Arcade lists a Japan version under the same chip."}),
 ("mahjong", "VS. Mahjong", "vsmahjng", "Nintendo", {"region": "Japan"}),
 ("mighty-bomb-jack", "VS. Mighty Bomb Jack", "nvs_mightybj", "Tecmo", {"region": "Japan", "status": "Dumped; release not confirmed", "note": "Dumped and in MAME; " + W + " lists it as canceled before release."}),
 ("ninja-jajamaru-kun", "VS. Ninja JaJaMaru-kun", "jajamaru", "Jaleco", {"region": "Japan"}),
 ("pinball", "VS. Pinball", "vspinbal", "Nintendo", {"note": "MAME’s Japan set (PN3 B) loads the 2C03 palette, and John’s Arcade lists a Japan version under the RC2C03B."}),
 ("platoon", "VS. Platoon", "nvs_platoon", "Sunsoft", {"note": "MAME credits Ocean Software; the daughter card here is Sunsoft’s."}),
 ("raid-on-bungeling-bay", "VS. Raid on Bungeling Bay", "bnglngby", "Nintendo / Broderbund", {"region": "Japan"}),
 ("rbi-baseball", "VS. R.B.I. Baseball", "rbibb", "Namco / Atari Games", {"aka": "VS. Atari R.B.I. Baseball"}),
 ("slalom", "VS. Slalom", "vsslalom", "Rare", {}),
 ("soccer", "VS. Soccer", "vssoccera", "Nintendo", {
   "sure": ("here", "Read off the board here: RP2C04-0003, with EPROMs labeled MDS-SC4. MAME holds two sets: SC4-3 loads the same palette and SC4-2 A loads the RP2C04-0002. John’s Arcade lists the RP2C04-0003.")}),
 ("star-luster", "VS. Star Luster", "starlstr", "Namco", {"region": "Japan"}),
 ("super-mario-bros", "VS. Super Mario Bros.", "suprmrio", "Nintendo", {"cab": "vs-unisystem.html",
   "note": "MAME also holds a harder set and two bootlegs built on Z80 boards. The board in the UniSystem here runs a high-score-save version.",
   "sure": ("agree", "MAME’s driver and John’s Arcade name the same chip. The board in the UniSystem here is on record with it too, but has not been photographed.")}),
 ("super-sky-kid", "VS. Super Sky Kid", "vsskykid", "Namco", {}),
 ("super-xevious", "VS. Super Xevious", "supxevs", "Namco", {"region": "Japan"}),
 ("tennis", "VS. Tennis", "vstennis", "Nintendo", {}),
 ("tetris", "VS. Tetris", "vstetris", "Atari Games", {"status": "Dumped; release not confirmed", "note": "MAME credits Academysoft-Elorg; John’s Arcade credits Tengen. " + W + " lists it as canceled before release.",
   "sure": ("agree", "Both references have more than one chip working. MAME’s driver picks the palette with three switches and starts on the RP2C04-0001. John’s Arcade files it under the RC2C03B and notes the RP2C04-0001 too.")}),
 ("tko-boxing", "VS. T.K.O. Boxing", "tkoboxng", "Namco / Data East USA", {
   "sure": ("here", "Read off the board here: RP2C04-0003. MAME’s driver notes that Nintendo’s manual names the RP2C04-0004, and loads the 0003 palette because the colors disagree with the manual. John’s Arcade lists the RP2C04-0003.")}),
 ("top-gun", "VS. Top Gun", "topgun", "Konami", {}),
 ("wrecking-crew", "VS. Wrecking Crew", "wrecking", "Nintendo", {}),
 ("skate-kids", "VS. Skate Kids", "skatekds", "Two-Bit Score", {"kind": "hack", "note": "A graphics hack of VS. Super Mario Bros."}),
]
FROM_BELOW = {"id": "from-below", "title": "VS. From Below", "maker": "Matt Hughson", "year": 2020, "kind": "homebrew", "status": "Homebrew",
  "cabinet": "UniSystem or DualSystem", "ppu": {"chip": None, "display": "RP2C04-0001 to -0004, 2C03 or 2C05", "confidence": "one source",
  "note": "Everything here is the author’s own description.", "sources": ["The author"]}, "roms": "On the main board",
  "notes": ["A new game written for the VS. System, with coin play, an attract mode and a high-score table. Its author lists support for six chips and for both cabinets, and gives the EPROM files away. A first VS. beta appeared in December 2020; the build offered is Beta 0.10.0, from January 2021."],
  "links": [["The author’s page", "https://mhughson.itch.io/from-below"]]}
# ── titles with no documented board. source: M = MAME's list of ROMs it still wants, W = Wikipedia's list ──
OTHER = [
 ("VS. Babel no Tou", "Namco", "1986", "Not dumped", "M", "Listed by " + W + " as VS. Tower of Babel."),
 ("VS. Family Boxing", "Namco / Wood Place", "1987", "Not dumped", "M", "The Japan version of T.K.O. Boxing."),
 ("VS. Family Stadium ’87", "Namco", "1987", "Not dumped", "M", ""),
 ("VS. Family Stadium ’88", "Namco", "1988", "Not dumped", "M", ""),
 ("VS. Family Tennis", "Namco", "1987", "Not dumped", "M", "Hamster reissued it in Arcade Archives on January 9, 2025."),
 ("VS. Football", "Nintendo", "", "Canceled", "W", ""),
 ("VS. Great Tennis", "Jaleco", "", "Canceled", "W", ""),
 ("VS. Head to Head Baseball", "Nintendo", "1986", "Canceled", "M", "MAME asks whether it was ever finished."),
 ("VS. Helifighter", "Nintendo", "", "Canceled", "W", ""),
 ("VS. Lionex", "Sunsoft", "1986", "Prototype", "M", "MAME notes that an unreleased dump exists."),
 ("VS. Motocross", "Nintendo", "", "Canceled", "W", ""),
 ("VS. Nintendo 500", "Nintendo", "", "Canceled", "W", ""),
 ("VS. Pro Yakyuu Family Stadium", "Namco", "1986", "Not dumped", "M", "The Japan version of R.B.I. Baseball."),
 ("VS. The Quest of Ki", "Namco", "1988", "Not dumped", "M", ""),
 ("VS. Super Chinese", "Namco / Culture Brain", "1988", "Not dumped", "M", ""),
 ("VS. Toukaidou 53tsugi", "Sunsoft", "1985", "Prototype", "M", ""),
 ("VS. Trojan", "Capcom", "1987", "Not dumped", "M", ""),
 ("VS. Urban Champion", "Nintendo", "1984", "Not dumped", "M", ""),
 ("VS. Volleyball", "Nintendo", "1986", "Not dumped", "M", ""),
 ("VS. Walkure no Bouken", "Namco", "1986", "Not dumped", "M", "Hamster has reissued it in Arcade Archives."),
 ("VS. Wild Gunman", "Nintendo", "1984", "Not dumped", "M", "A light gun game."),
 ("VS. The Wing of Madoola", "Sunsoft", "1987", "Prototype", "M", "MAME notes that an unreleased dump exists."),
]

def fam(c):
    return "2C03" if c and re.search(r"2C03", c) else c
def chip_words(c):
    return "RP2C03B or RC2C03B" if c == "2C03" else c
def switches(d):
    """[(switch number, inverted?)] low bit first. MAME's "!" = bit set means ON."""
    if d["loc"]:
        return [(int(re.sub(r"\D", "", p)), p.strip().startswith("!")) for p in d["loc"].split(":")[1].split(",") if p.strip()]   # MAME has one trailing comma (Wrecking Crew)
    return [(i + 1, True) for i in range(8) if d["mask"] >> i & 1]
def dip_table(g):
    banks = {}
    for d in g["dips"]:
        sw = switches(d); bits = [i for i in range(8) if d["mask"] >> i & 1]
        if len(sw) != len(bits): raise SystemExit(f'{g["set"]}: switch count mismatch on {d["name"]}')
        opts = []
        for s in d["settings"]:
            pos = ["on" if bool(s["value"] >> b & 1) == inv else "off" for b, (_, inv) in zip(bits, sw)]
            opts.append({"positions": pos, "value": s["label"], **({"default": True} if s["value"] == d["default"] else {})})
        opts.sort(key=lambda o: [p == "on" for p in o["positions"]])
        name = d["name"]
        row = {"switches": [n for n, _ in sw], "sets": "Not documented" if name in ("Unknown", "Unused") else name, "options": opts}
        banks.setdefault("SW2" if d["bank"] == "DSW1" else "SW1", []).append(row)
    return [{"bank": b, "rows": sorted(r, key=lambda x: x["switches"][0])} for b, r in sorted(banks.items())]

rows = []
for eid, title, mset, maker, x in E:
    g = MAME[mset]; here = HERE.get(eid); john = JOHN.get(eid)
    sel = next((d for d in g["dips"] if d["name"] == "PPU Type"), None)
    mame_chip = g["ppu"]
    if sel:
        choices = [s["label"] for s in sel["settings"]]
        display = "Set by DIP switch"
    else:
        display = chip_words(mame_chip)
    # confidence
    if "sure" in x:
        conf, note = x["sure"]
    elif here:
        same_m = fam(here[0]) == fam(mame_chip); same_j = bool(john) and fam(here[0]) in [fam(j) for j in john]
        tail = ("MAME’s driver and John’s Arcade name the same chip." if same_m and same_j else
                "MAME’s driver names the same chip." if same_m else "John’s Arcade names the same chip." if same_j else "")
        if sel: tail = f"That is the chip MAME’s driver expects with the selector switches off{', and the one John’s Arcade lists' if same_j else ''}."
        if not tail: raise SystemExit(f"{eid}: board here matches neither reference; write a 'sure' line")
        conf, note = "here", f"Read off the board here: {here[0]}{', ' + here[2] if here[2] else ''}. {tail}"
    elif john and fam(mame_chip) in [fam(j) for j in john]:
        conf, note = "agree", ("MAME’s driver and John’s Arcade name the same chip." if not sel else "MAME’s driver and John’s Arcade agree on the chip it starts on.")
    elif john:
        raise SystemExit(f"{eid}: references differ; write a 'sure' line")
    else:
        conf, note = "one", "MAME’s driver is the only reference used."
    if here: display = here[0]
    roms = here[1] if here else ("In the main-board sockets" if any(re.search(r"\.(1|2|6|8)[a-d]\b|[1268][a-d] or [1268][a-d]", f) for f in g["rom_files"]) else "Not stated")
    notes = []
    if sel: notes.append(f"MAME’s driver has DIP switches choose the chip: {', '.join(c.replace('RP2C03', '2C03') for c in choices[:-1])} or {choices[-1]}. It starts on the {chip_words(mame_chip)}.")
    if x.get("note"): notes.append(x["note"])
    if eid in CONV: notes.append("John’s notes cover converting this board to another title.")
    if eid in PATCHED: notes.append("KLOV member 2600 has made a set patched to run on other chips.")
    dipset = g
    links = []
    if john: links.append(["This title at John’s Arcade", JA])
    if x.get("cab"): links.append(["The cabinet it runs in", x["cab"]])
    if eid in CARDS: links.append(["Instruction card", "signage.html#cards"])
    row = {"id": eid, "title": title, **({"also_known_as": x["aka"]} if x.get("aka") else {}), "maker": maker, "year": g["year"],
           "kind": x.get("kind", "game"), "status": x.get("status") or {"hack": "Hack"}.get(x.get("kind"), "Released"), **({"region": x["region"]} if x.get("region") else {}),
           **({"light_gun": True} if x.get("gun") else {}),
           "cabinet": "DualSystem" if g["dual"] else "UniSystem",
           "ppu": {"chip": here[0] if here else (None if sel else chip_words(mame_chip)), "display": display, **({"dip_selectable": choices} if sel else {}),
                   "confidence": {"here": "checked here", "agree": "two sources agree", "differ": "sources differ", "one": "one source"}[conf], "note": note,
                   "mame": chip_words(mame_chip), **({"johns_arcade": john} if john else {}), **({"board_here": here[0]} if here else {})},
           "roms": roms, "dip_switches": {"source": "MAME driver, set " + re.sub(r"^Vs\. ", "", dipset["name"]), "tried_here": False, "banks": dip_table(dipset)},
           "mame_sets": [re.sub(r"^Vs\. ", "VS. ", s["name"]) for s in MAME.values() if (s["parent"] or s["set"]) == (g["parent"] or mset) and ("Ladies" in s["name"]) == ("Ladies" in g["name"])],
           **({"patched_for_other_ppus": True} if eid in PATCHED else {}),
           "notes": notes, "links": links}
    rows.append(row)
rows.append({**FROM_BELOW, "dip_switches": None, "mame_sets": []})
rows.sort(key=lambda r: re.sub(r"^VS\. (The )?", "", r["title"]).lower())
others = [{"title": t, "maker": m, **({"year": int(y)} if y else {}), "status": s, "source": {"M": "MAME’s list of ROMs it still wants", "W": W}[src], **({"note": n} if n else {})}
          for t, m, y, s, src, n in sorted(OTHER, key=lambda o: re.sub(r"^VS\. (The )?", "", o[0]).lower())]

# ── data files ──
meta = {"dataset": "The VS. System Library — Nintendo VS. UniSystem and DualSystem titles, with the chip each needs",
        "description": "One entry per Nintendo VS. System title: the cabinet it was built for, the picture chip (PPU) it needs, where its ROMs sit, its DIP switch settings and what has been made for it since. Each chip carries a confidence note: read off a board at Orlandu's Arcade, two references agreeing, references differing, or a single reference. DIP tables are from the MAME driver and have not been tried on hardware here. This is not a count of the games Nintendo released; titles with no documented board are listed apart with a status.",
        "source": SITE + PAGE, "reference": "John's Arcade, " + JA + " — manuals, artwork, DIP sheets and conversion notes for the VS. System; none of it is reproduced here.",
        "credits": ["MAME, src/mame/nintendo/vsnes.cpp (BSD-3-Clause; Pierpaolo Prazzoli, Brad Oliver, Fabio Priuli): sets, palettes and DIP definitions",
                    "John's Arcade: the reference each chip is compared against", "KLOV forums: the patched sets by member 2600"],
        "license": "https://creativecommons.org/licenses/by/4.0/", "credit": "Orlandu's Arcade (https://www.orlandu.com)"}
def plain(o):                                    # data files use straight apostrophes
    return json.loads(json.dumps(o, ensure_ascii=False).replace("’", "'"))
data_rows = [{**r, "url": SITE + PAGE + "#vs-" + r["id"], "links": [[t, h if h.startswith("http") else SITE + h] for t, h in r["links"]]} for r in rows]
(root / "data/vs-system-library.json").write_text(json.dumps(plain({**meta, "rows": data_rows, "titles_without_a_documented_board": others}), ensure_ascii=False, indent=1), encoding="utf-8")
buf = io.StringIO(); F = ["title", "maker", "year", "status", "region", "cabinet", "ppu", "ppu_confidence", "ppu_note", "roms", "url"]
w = csv.DictWriter(buf, fieldnames=F, lineterminator="\n"); w.writeheader()
for r in data_rows: w.writerow(plain({"title": r["title"], "maker": r["maker"], "year": r["year"], "status": r["status"], "region": r.get("region", ""), "cabinet": r["cabinet"],
                                      "ppu": r["ppu"]["display"], "ppu_confidence": r["ppu"]["confidence"], "ppu_note": r["ppu"]["note"], "roms": r["roms"], "url": r["url"]}))
for o in others: w.writerow(plain({"title": o["title"], "maker": o["maker"], "year": o.get("year", ""), "status": o["status"], "ppu": "", "ppu_note": o.get("note", "")}))
(root / "data/vs-system-library.csv").write_text(buf.getvalue(), encoding="utf-8")

# ── the page's generated blocks ──
esc = lambda s: html.escape(str(s), quote=False)
MARK = {"checked here": ("here", "Checked here"), "two sources agree": ("agree", "Two sources agree"), "sources differ": ("differ", "Sources differ"), "one source": ("one", "One source")}
def rng(ns):
    return str(ns[0]) if len(ns) == 1 else (f"{ns[0]}–{ns[-1]}" if ns == list(range(ns[0], ns[-1] + 1)) else ", ".join(map(str, ns)))
def dip_html(r):
    d = r["dip_switches"]
    if not d: return ""
    out = []
    for b in d["banks"]:
        trs = []
        for row in b["rows"]:
            if not row["options"]: cell = "Not documented"
            elif len(row["switches"]) == 1:
                o = {x["positions"][0]: x["value"] for x in row["options"]}
                cell = f'Off: {esc(o.get("off", "—"))}. On: {esc(o.get("on", "—"))}.'
            else:
                cell = "<br>".join(f'<span class="pos">{" ".join(o["positions"])}</span> {esc(o["value"])}' for o in row["options"])
            trs.append(f'<tr><th scope="row">{rng(row["switches"])}</th><td>{esc(row["sets"])}</td><td>{cell}</td></tr>')
        cap = f'<caption>Bank {b["bank"][-1]}</caption>' if len(d["banks"]) > 1 else ""
        out.append(f'<div class="tablewrap" tabindex="0"><table class="spec stack">{cap}<thead><tr><th scope="col">Switch</th><th scope="col">Sets</th><th scope="col">Positions</th></tr></thead><tbody>{"".join(trs)}</tbody></table></div>')
    return f'<details class="dip"><summary>DIP switches<small>{esc(d["source"])} · not tried here</small></summary>{"".join(out)}</details>'
def entry(r):
    cls, label = MARK[r["ppu"]["confidence"]]
    sub = " · ".join([esc(r["maker"]), str(r["year"])] + ([r["region"]] if r.get("region") else []) + (["light gun"] if r.get("light_gun") else []) + ([r["kind"]] if r["kind"] != "game" else []))
    tags = " ".join(filter(None, ["dual" if r["cabinet"] == "DualSystem" else "uni" if r["cabinet"] == "UniSystem" else "uni dual", cls,
                                    "made" if (r.get("patched_for_other_ppus") or r["kind"] != "game") else ""]))
    facts = f'<div class="facts"><div><b>Built for</b>{esc(r["cabinet"])}</div><div><b>Picture chip</b>{esc(r["ppu"]["display"])}</div><div><b>ROMs</b>{esc(r["roms"])}</div></div>'
    aka = f'<p class="aka">Also listed as {esc(r["also_known_as"])}.</p>' if r.get("also_known_as") else ""
    notes = "".join(f"<p>{esc(n)}</p>" for n in r["notes"])
    links = "".join(f'<a href="{h}">{esc(t)}&nbsp;→</a>' for t, h in r["links"])
    card = ""
    if r["id"] in CARD_IMG:
        f = "media/thumbs/" + CARD_IMG[r["id"]]
        w, h = Image.open(root / (f + "-400.webp")).size
        card = (f'<a class="cardpic" href="signage.html#cards"><img src="{f}-400.webp" srcset="{f}-400.webp 400w, {f}-600.webp 600w" sizes="(max-width:560px) 104px, 168px" '
                f'alt="{esc(r["title"])} instruction card" width="{w}" height="{h}" loading="lazy" decoding="async"></a>')
    return (f'<article class="entry" id="vs-{r["id"]}" data-tags="{tags}">{card}<h3>{esc(r["title"])}</h3><div class="sub">{sub}</div>{aka}{facts}{notes}{dip_html(r)}'
            f'<div class="sure"><i class="{cls}">{label}</i><span>{esc(r["ppu"]["note"])}</span></div>' + (f'<p class="links">{links}</p>' if links else "") + "</article>")
lib = "\n".join(entry(r) for r in rows)
oth = "\n".join(f'<tr><th scope="row">{esc(o["title"])}</th><td>{esc(o["maker"])}{" · " + str(o["year"]) if o.get("year") else ""}</td><td>{esc(o["status"])}</td><td>{esc(o["source"])}{". " + esc(o["note"]) if o.get("note") else ""}</td></tr>' for o in others)
p = root / PAGE; src = p.read_text(encoding="utf-8")
for name, block in (("library", lib), ("others", oth)):
    a, b = f"<!-- vs-{name}:start -->", f"<!-- vs-{name}:end -->"
    if a not in src or b not in src: raise SystemExit(f"{PAGE}: markers for {name} missing")
    src = src[:src.index(a) + len(a)] + "\n" + block + "\n" + src[src.index(b):]
p.write_text(src, encoding="utf-8")
print(f"vs-system-library: {len(rows)} entries, {len(others)} titles without a documented board; "
      f"{sum(r['ppu']['confidence'] == 'checked here' for r in rows)} checked here, {sum(r['ppu']['confidence'] == 'sources differ' for r in rows)} differ")
