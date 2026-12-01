#!/usr/bin/env python3
"""HeartGold Extended: writes soullink/extended/content.json into the decomp.

Idempotent: every file is first brought back to its vanilla size / content
(the vanilla part is never modified), then the extended content is appended.

What it writes (pokeheartgold/):
  files/poketool/trainer/trainers.json   new boss trainers (ids 738+)
  include/constants/trainers.h           their TRAINER_EXT_* ids, LAST_TRAINER_INDEX
  files/fielddata/script/scr_seq/scr_seq_0953.s  generic trainer scripts for them
  files/poketool/trmsg/trtbl.narc, trtblofs.narc, files/msgdata/msg/msg_0728.json
                                         their battle texts
  files/fielddata/eventdata/zone_event/*.json    their overworld objects
  include/soul_link_ext_data.h           the engine's table (conditions, actions)
  docs/data/extended.json                the texts shown by the web page

usage: build_extended.py [--check]   (--check: verify the vanilla round trip only)
"""
import json
import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GAME = ROOT / "pokeheartgold"
CONTENT = ROOT / "soullink/extended/content.json"

VANILLA_TRAINERS = 738          # entries in trainers.json (ids 0..737)
LAST_TRAINER_INDEX = 768        # approach script = std_trainer(LAST_TRAINER_INDEX)
VANILLA_LAST_TRAINER_INDEX = 740
VANILLA_TRTBL = 1717            # trainer text entries (= msg_0728 messages)
VANILLA_TROFS = 735             # trtblofs entries (trainers 0..734)
EXT_FLAG_DONE = 0xA60           # 32 save flags: content done
EXT_FLAG_HIDE = 0xA80           # 32 save flags: boss object hidden
MAX_ENTRIES = 32
BEGIN, END = "// --- HeartGold Extended (build_extended.py) ---", "// --- end HeartGold Extended ---"


# ---- NARC (one member) ------------------------------------------------------

def narc_read(path):
    b = path.read_bytes()
    j = b.find(b"BTAF")
    n = struct.unpack_from("<H", b, j + 8)[0]
    se = [struct.unpack_from("<II", b, j + 12 + 8 * k) for k in range(n)]
    g = b.find(b"GMIF")
    return [b[g + 8 + s:g + 8 + e] for s, e in se]


def narc_write(member):
    data = member + b"\xff" * (-len(member) % 4)
    btaf = b"BTAF" + struct.pack("<IHHII", 12 + 8, 1, 0, 0, len(member))
    btnf = b"BTNF" + struct.pack("<IIHH", 16, 4, 0, 1)
    gmif = b"GMIF" + struct.pack("<I", 8 + len(data)) + data
    body = btaf + btnf + gmif
    return b"NARC" + struct.pack("<HHIHH", 0xFFFE, 0x0100, 16 + len(body), 16, 3) + body


# ---- helpers ----------------------------------------------------------------

def defines(path, prefix):
    return {m.group(1): int(m.group(2), 0) for m in
            re.finditer(r"#define (%s\w*)\s+(0x[0-9A-Fa-f]+|\d+)" % prefix, path.read_text())}


def game_text(s):
    s = s.replace("'", "’").replace("\\n", "\n").replace("\\r", "\r").replace("\\f", "\f")
    lines, cur = [], ""
    for ch in s:
        cur += ch
        if ch in "\n\r\f":
            lines.append(cur)
            cur = ""
    if cur:
        lines.append(cur)
    return lines


def replace_block(text, block, anchor):
    """Put `block` between the BEGIN/END markers (inserted before `anchor`)."""
    pat = re.compile(re.escape(BEGIN) + r".*?" + re.escape(END) + r"\n", re.S)
    text = pat.sub("", text)
    i = text.index(anchor)
    return text[:i] + BEGIN + "\n" + block + END + "\n" + text[i:]


# ---- main -------------------------------------------------------------------

def main():
    check = "--check" in sys.argv
    content = json.loads(CONTENT.read_text())
    entries = content["entries"]
    assert len(entries) <= MAX_ENTRIES
    ids = [e["id"] for e in entries]
    assert len(set(ids)) == len(ids), "duplicate ids"

    trtbl_path = GAME / "files/poketool/trmsg/trtbl.narc"
    trofs_path = GAME / "files/poketool/trmsg/trtblofs.narc"
    msg_path = GAME / "files/msgdata/msg/msg_0728.json"
    (tbl,), (ofs,) = narc_read(trtbl_path), narc_read(trofs_path)
    tbl, ofs = tbl[:VANILLA_TRTBL * 4], ofs[:VANILLA_TROFS * 2]
    msgs = json.loads(msg_path.read_text())
    msgs["messages"] = msgs["messages"][:VANILLA_TRTBL]
    if check:
        # writing back the vanilla part must give the vanilla files
        import subprocess
        for p, m in ((trtbl_path, tbl), (trofs_path, ofs)):
            orig = subprocess.run(["git", "-C", str(GAME), "show", "4c96cca:pokeheartgold/" + str(p.relative_to(GAME))],
                                  capture_output=True).stdout
            print(p.name, "round trip ok" if narc_write(m) == orig else "MISMATCH")
        return

    trainers_h = GAME / "include/constants/trainers.h"
    msg_types = defines(trainers_h, "TRMSG_")
    tjson_path = GAME / "files/poketool/trainer/trainers.json"
    tjson = json.loads(tjson_path.read_text())
    tjson["trainers"] = tjson["trainers"][:VANILLA_TRAINERS]

    bosses = [e for e in entries if e["kind"] == "boss"]
    assert VANILLA_TRAINERS + len(bosses) < LAST_TRAINER_INDEX
    trainer_defs, ofs_extra = [], [0] * (VANILLA_TRAINERS - VANILLA_TROFS)
    for k, e in enumerate(bosses):
        t = e["trainer"]
        tid = VANILLA_TRAINERS + k
        e["_trainer_id"] = tid
        trainer_defs.append(f"#define {t['define']:<36}{tid}")
        tjson["trainers"].append({
            "type": "TRTYPE_MON", "class": t["class"], "name": "{TRNAME}" + t["name"],
            "items": [], "ai_flags": 7, "double": 0,
            "party": [{"difficulty": 200, "genderOverride": "TRPOKE_GENDER_OVERRIDE_OFF",
                       "abilityOverride": "TRPOKE_ABILITY_OVERRIDE_OFF", "level": m["level"],
                       "species": m["species"], "capsule": 0} for m in t["party"]],
            "messages": [{"type": k2, "message": v} for k2, v in t["messages"].items()],
        })
        ofs_extra.append(len(tbl))
        for mtype, text in t["messages"].items():
            msgs["messages"].append({"id": "msg_0728_%05d" % (len(tbl) // 4), "en_US": game_text(text)})
            tbl += struct.pack("<HH", tid, msg_types[mtype])
    ofs += b"".join(struct.pack("<H", v) for v in ofs_extra)
    trtbl_path.write_bytes(narc_write(tbl))
    trofs_path.write_bytes(narc_write(ofs))
    msg_path.write_text(json.dumps(msgs, indent=4, ensure_ascii=False) + "\n")
    tjson_path.write_text(json.dumps(tjson, indent=4, ensure_ascii=False) + "\n")

    h = trainers_h.read_text()
    h = re.sub(r"#define LAST_TRAINER_INDEX \d+", f"#define LAST_TRAINER_INDEX {LAST_TRAINER_INDEX}", h)
    h = replace_block(h, "".join(d + "\n" for d in trainer_defs), "\n#define LAST_TRAINER_INDEX")
    trainers_h.write_text(h)

    # generic trainer scripts: one label per trainer id, the approach script last
    scr = GAME / "files/fielddata/script/scr_seq/scr_seq_0953.s"
    s = scr.read_text()
    s = re.sub(r"\tScrDef scr_seq_0953_(\d+)\n", lambda m: m.group(0) if int(m.group(1)) < VANILLA_TRAINERS else "", s)
    s = s.replace("\tScrDefEnd", "".join(f"\tScrDef scr_seq_0953_{i:03d}\n" for i in range(VANILLA_TRAINERS, LAST_TRAINER_INDEX)) + "\tScrDefEnd", 1)
    s = re.sub(r"^scr_seq_0953_(\d+):\n", lambda m: m.group(0) if int(m.group(1)) < VANILLA_TRAINERS else "", s, flags=re.M)
    # vanilla: labels 000..738 share the talk body, 739 is the approach script
    s = s.replace("scr_seq_0953_737:\n", "scr_seq_0953_737:\n" + "".join(
        f"scr_seq_0953_{i:03d}:\n" for i in range(VANILLA_TRAINERS, LAST_TRAINER_INDEX - 1)), 1)
    approach = s.index("\tWaitFollowingPokemonMovement\n\tLockAll\n\tScrCmd_729")
    s = s[:approach] + f"scr_seq_0953_{LAST_TRAINER_INDEX - 1}:\n" + s[approach:]
    scr.write_text(s)

    # flags for the objects
    flags_h = GAME / "include/constants/flags.h"
    fl = "".join(f"#define FLAG_EXT_HIDE_{e['id'].upper():<32}0x{EXT_FLAG_HIDE + i:X}\n"
                 for i, e in enumerate(entries) if e["kind"] == "boss")
    flags_h.write_text(replace_block(flags_h.read_text(), fl, "\n#define NUM_FLAGS"))

    # overworld objects
    for f in (GAME / "files/fielddata/eventdata/zone_event").glob("*.json"):
        d = json.loads(f.read_text())
        objs = [o for o in d.get("objects", []) if not o["id"].startswith("obj_ext_")]
        code = f.stem[4:]
        for e in bosses:
            if e["zone"] != code:
                continue
            o = e["object"]
            objs.append({"id": "obj_ext_" + e["id"], "spriteId": o["sprite"], "movement": o["movement"], "type": 1,
                         "eventFlag": "FLAG_EXT_HIDE_" + e["id"].upper(),
                         "scriptId": f"std_trainer({e['trainer']['define']})", "facingDirection": o["facing"],
                         "param0": o["sight"], "param1": 0, "param2": 0, "xRange": 0, "yRange": 0,
                         "x": o["x"], "z": o["z"], "y": 0})
        if objs != d.get("objects", []):
            d["objects"] = objs
            f.write_text(json.dumps(d, indent=4, ensure_ascii=False) + "\n")
        # object ids live in the map's script header
        hdr = GAME / "files" / d.get("header", "")
        if d.get("header") and hdr.is_file():
            ext = [(k, o) for k, o in enumerate(objs) if o["id"].startswith("obj_ext_")]
            text = re.sub(re.escape(BEGIN) + r".*?" + re.escape(END) + r"\n", "", hdr.read_text(), flags=re.S)
            if ext:
                text = replace_block(text, "".join(f"#define {o['id']} {k}\n" for k, o in ext), "\n#endif")
            if text != hdr.read_text():
                hdr.write_text(text)

    # engine table
    kinds = {"boss": 1, "wild": 2, "gift": 3}
    rows = []
    for i, e in enumerate(entries):
        w = e.get("when", {})
        b = e.get("battle", {})
        r = e.get("reward", {})
        after = ids.index(w["after"]) + 1 if "after" in w else 0
        sp = (b.get("species", []) + ["SPECIES_NONE"] * 3)[:3]
        rows.append("    { %d, %s, %d, %d, %d, %d, %d, %d, { %s }, %d, %s, %d, %s }, // %s" % (
            kinds[e["kind"]], e.get("map", "0"), w.get("minBadges", 0), w.get("maxBadges", 99),
            1 if w.get("night") else 0, w.get("minCaught", 0), w.get("minDeaths", 0), after,
            ", ".join(sp), b.get("levelFromCap", 0), r.get("item", "ITEM_NONE"), r.get("count", 0),
            e["trainer"]["define"] if e["kind"] == "boss" else "0", e["id"]))
    (GAME / "include/soul_link_ext_data.h").write_text(
        "// Generated by soullink/extended/build_extended.py from content.json. Do not edit.\n"
        "#ifndef SOUL_LINK_EXT_DATA_H\n#define SOUL_LINK_EXT_DATA_H\n\n"
        f"#define SOULLINK_EXT_FLAG_DONE 0x{EXT_FLAG_DONE:X}\n#define SOULLINK_EXT_FLAG_HIDE 0x{EXT_FLAG_HIDE:X}\n"
        f"#define SOULLINK_EXT_COUNT {len(entries)}\n\n"
        "static const SoulLinkExtEntry sSoulLinkExt[SOULLINK_EXT_COUNT] = {\n" + "\n".join(rows) + "\n};\n\n#endif\n")

    # texts for the web page
    web = {"modes": content["modes"], "entries": [
        {"id": e["id"], "kind": e["kind"], "title": e["title"], "text": e["text"]} for e in entries]}
    (ROOT / "docs/data/extended.json").write_text(json.dumps(web, indent=1, ensure_ascii=False) + "\n")
    print(f"{len(entries)} entries, {len(bosses)} boss trainers (ids {VANILLA_TRAINERS}..{VANILLA_TRAINERS + len(bosses) - 1})")


if __name__ == "__main__":
    main()
