#!/usr/bin/env python3
"""Extract the facts the VS. System Library uses from MAME's Nintendo VS. driver.

    python3 tools/parse-vs-mame.py path/to/vsnes.cpp      # writes tools/vs-mame-extract.json

Source: MAME, src/mame/nintendo/vsnes.cpp (BSD-3-Clause; copyright Pierpaolo Prazzoli, Brad Oliver, Fabio Priuli).
Only facts are taken: set names, years, makers, one-screen or two-screen hardware, the palette (PPU) each set
loads, ROM file labels and the DIP switch definitions. Run it again when MAME's driver changes, then
tools/build-vs-library.py. A DIP location written "SW1:!3" means bit set = switch ON (MAME's "!" marker);
without the "!" it is the reverse. The build tool applies that reading.
"""
import json, pathlib, re, sys
src = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
DEF = {"Coinage": "Coins per credit", "Free_Play": "Free play", "Lives": "Lives", "Difficulty": "Difficulty", "Bonus_Life": "Bonus life",
       "Demo_Sounds": "Demo sounds", "On": "On", "Off": "Off", "Easy": "Easy", "Normal": "Normal", "Medium": "Medium", "Hard": "Hard",
       "Hardest": "Hardest", "Very_Hard": "Very hard", "Harder": "Harder", "Easier": "Easier", "None": "None", "Yes": "Yes", "No": "No",
       "Unknown": "Unknown", "USA": "USA", "Japan": "Japan", "Low": "Low", "High": "High", "Allow_Continue": "Allow continue", "Unused": "Unused"}
def lab(s):
    s = s.strip()
    m = re.match(r'DEF_STR\(\s*(\w+)\s*\)', s)
    if m:
        k = m.group(1); c = re.match(r'(\d)C_(\d)C$', k)
        if c: return f"{c.group(1)} coin{'s' if c.group(1) != '1' else ''}, {c.group(2)} credit{'s' if c.group(2) != '1' else ''}"
        return DEF.get(k, k.replace("_", " "))
    q = re.match(r'"([^"]*)"', s)
    return q.group(1) if q else s
ports = {}
for m in re.finditer(r'static INPUT_PORTS_START\(\s*(\w+)\s*\)(.*?)INPUT_PORTS_END', src, re.S):
    name, body = m.group(1), m.group(2)
    inc = re.findall(r'PORT_INCLUDE\(\s*(\w+)\s*\)', body)
    dips, bank, cur = [], None, None
    for line in body.splitlines():
        code, _, comment = line.partition("//")
        s = re.search(r'PORT_(?:START|MODIFY)\("(\w+)"\)', code)
        if s: bank, cur = s.group(1), None; continue
        s = re.search(r'PORT_DIPNAME\(\s*(0x[0-9a-fA-F]+)\s*,\s*(0x[0-9a-fA-F]+)\s*,\s*(DEF_STR\(\s*\w+\s*\)|"[^"]*")\s*\)(?:\s*PORT_DIPLOCATION\("([^"]+)"\))?', code)
        if s:
            cur = {"bank": bank, "mask": int(s.group(1), 16), "default": int(s.group(2), 16), "name": lab(s.group(3)), "loc": s.group(4), "settings": [], "comment": comment.strip()}
            dips.append(cur); continue
        s = re.search(r'PORT_DIP(UNKNOWN|UNUSED)_DIPLOC\(\s*(0x[0-9a-fA-F]+)\s*,\s*(0x[0-9a-fA-F]+)\s*,\s*"([^"]+)"', code)
        if s:
            dips.append({"bank": bank, "mask": int(s.group(2), 16), "default": int(s.group(3), 16), "name": "Unknown" if s.group(1) == "UNKNOWN" else "Unused", "loc": s.group(4), "settings": [], "comment": comment.strip()}); cur = None; continue
        s = re.search(r'PORT_DIPSETTING\(\s*(0x[0-9a-fA-F]+)\s*,\s*(DEF_STR\(\s*\w+\s*\)|"[^"]*")\s*\)', code)
        if s and cur is not None: cur["settings"].append({"value": int(s.group(1), 16), "label": lab(s.group(2))})
    ports[name] = {"include": inc, "dips": dips}
def dips_for(p, seen=None):
    seen = seen or set()
    if p in seen or p not in ports: return []
    seen.add(p); out = []
    for i in ports[p]["include"]: out += dips_for(i, seen)
    for d in ports[p]["dips"]:                       # a PORT_MODIFY entry replaces the included switch on the same bits
        out = [o for o in out if not (o["bank"] == d["bank"] and o["mask"] & d["mask"])] + [d]
    return sorted(out, key=lambda d: (d["bank"] or "", d["mask"] & -d["mask"]))
roms = {}
for m in re.finditer(r'^ROM_START\(\s*(\w+)\s*\)([^\n]*)\n(.*?)^ROM_END', src, re.S | re.M):
    body = m.group(3)
    files = [f for f in re.findall(r'ROM_LOAD\(\s*"([^"]+)"', body) if not f.endswith(".pal")]
    notes = [c.strip() for c in re.findall(r'//\s*(.+)', m.group(2) + "\n" + body) if re.search(r'compatible|Manual', c)]
    roms[m.group(1)] = {"palette": (re.findall(r'PALETTE_(\w+?)\("ppu1', body) or [None])[0], "files": files, "notes": notes}
P05 = {"jajamaru": "RC2C05-01", "mightybj": "RC2C05-02", "vsgshoe": "RC2C05-03", "topgun": "RC2C05-04"}
for mach, chip in P05.items():                       # the four 2C05 machines, as the driver configures them
    assert re.search(r'void vs_uni_state::%s\(machine_config &config\)\s*\{[^}]*PPU_2C05_0%s\(' % (mach, chip[-1]), src), mach
games = []
for m in re.finditer(r'^GAME\(\s*(\d+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*\w+\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"', src, re.M):
    y, name, parent, machine, inp, cls, init, comp, full = m.groups()
    r = roms.get(name, {})
    pal = r.get("palette")
    ppu = P05.get(machine) or ({"STANDARD": "2C03"}.get(pal) or (("RP2C04-" + pal[-4:]) if pal else None))
    games.append({"set": name, "parent": None if parent == "0" else parent, "year": int(y), "dual": cls == "vs_dual_state",
                  "maker": comp, "name": full, "ppu": ppu, "rom_files": r.get("files", []), "notes": r.get("notes", []), "dips": dips_for(inp)})
out = {"source": "MAME, src/mame/nintendo/vsnes.cpp", "read": "2026-12-23", "license": "BSD-3-Clause",
       "copyright": "Pierpaolo Prazzoli, Brad Oliver, Fabio Priuli", "games": games}
pathlib.Path(__file__).with_name("vs-mame-extract.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print(len(games), "sets")
