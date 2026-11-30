#!/usr/bin/env python3
"""Export names used by the bridge/dashboard from the decompilation.

Writes soullink/data/gamedata.json:
  species:  national dex number -> name
  mapsecs:  map section (the "met location" of a Pokémon) -> name
  maps:     map id -> map section
"""
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
GAME = REPO / "pokeheartgold"
OUT = REPO / "soullink" / "data" / "gamedata.json"


def defines(path, prefix):
    out = {}
    for m in re.finditer(rf"#define ({prefix}\w+)\s+(\d+)\b", (GAME / path).read_text()):
        out.setdefault(m.group(1), int(m.group(2)))
    return out


def messages(bank):
    data = json.loads((GAME / f"files/msgdata/msg/{bank}.json").read_text(encoding="utf-8"))
    return [m.get("en_US", "") for m in data["messages"]]


def title(name):
    # "PIDGEY" -> "Pidgey", keep things like "MR. MIME" readable
    return " ".join(w.capitalize() for w in name.split(" ")) if name.isupper() else name


def map_positions(headers, mapsecs):
    """map section -> [x, y] on the Pokégear town map (live map of the spectator page)."""
    pos = {}
    for m in re.finditer(r"\[(MAP_\w+)\]\s*=\s*\{(.*?)\n\s*\},", headers, re.S):
        sec = re.search(r"\.mapsec\s*=\s*(MAPSEC_\w+)", m.group(2))
        x = re.search(r"\.worldMapX\s*=\s*(\d+)", m.group(2))
        y = re.search(r"\.worldMapY\s*=\s*(\d+)", m.group(2))
        if sec and x and y and sec.group(1) in mapsecs and (int(x.group(1)) or int(y.group(1))):
            pos.setdefault(mapsecs[sec.group(1)], [int(x.group(1)), int(y.group(1))])
    return pos


def main():
    species_names = messages("msg_0237")
    mapsec_names = messages("msg_0279")

    maps = defines("include/constants/maps.h", "MAP_")
    mapsecs = defines("include/constants/map_sections.h", "MAPSEC_")

    headers = (GAME / "src/data/map_headers.h").read_text()
    map_to_mapsec = {}
    for m in re.finditer(r"\[(MAP_\w+)\]\s*=\s*\{(.*?)\n\s*\},", headers, re.S):
        sec = re.search(r"\.mapsec\s*=\s*(MAPSEC_\w+)", m.group(2))
        if m.group(1) in maps and sec and sec.group(1) in mapsecs:
            map_to_mapsec[maps[m.group(1)]] = mapsecs[sec.group(1)]

    data = {
        "moves": {i: n for i, n in enumerate(messages("msg_0750")) if n},
        "abilities": {i: n for i, n in enumerate(messages("msg_0720")) if n},
        "items": {i: n for i, n in enumerate(messages("msg_0222")) if n},
        "natures": [n for n in messages("msg_0034")][:25],
        "species": {i: title(species_names[i]) for i in range(1, 494)},
        "mapsecs": {i: n for i, n in enumerate(mapsec_names)},
        "maps": map_to_mapsec,
        "mapPos": map_positions(headers, mapsecs),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1, sort_keys=False) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({len(data['species'])} species, {len(data['mapsecs'])} map sections, {len(map_to_mapsec)} maps)")


if __name__ == "__main__":
    main()
