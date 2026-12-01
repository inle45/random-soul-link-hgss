#!/usr/bin/env python3
"""Audit of the randomizer output (data actually written into the game files).

Randomizes the same run for both players (like the pool builder), then checks
every randomized part. Restores the vanilla data at the end.

usage: audit_randomizer.py [run number]
"""
import hashlib
import json
import re
import struct
import subprocess
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
GAME = REPO / "pokeheartgold"
sys.path.insert(0, str(REPO / "soullink/randomizer"))
sys.argv = sys.argv[:2]
import randomize as R  # noqa: E402

RUN = int(sys.argv[1]) if len(sys.argv) > 1 else 113
CFG = json.loads((REPO / "soullink/runs.json").read_text())
SEED = f"{CFG['pool']['seedPrefix']}-{RUN}"
problems, notes = [], []


def bad(msg):
    problems.append(msg)


def randomize(player):
    args = [sys.executable, str(REPO / "soullink/randomizer/randomize.py"), "--seed", SEED] + CFG["pool"]["args"] \
        + ["--player-seed", f"{SEED}-{player.lower()}"]
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)


def snapshot():
    import gacha
    files = [R.ENCOUNTERS, R.HEADBUTT, R.TRAINERS, R.RUN_BIN, R.SAFARI, R.BUG_CONTEST, R.FIELD_ITEMS, R.LEARNSETS] \
        + [f for f in gacha.MANAGED_FILES if (GAME / f).exists()]
    return {f: (GAME / f).read_bytes() for f in files}


def species_consts():
    h = (GAME / "include/constants/species.h").read_text()
    return {m.group(1): int(m.group(2)) for m in re.finditer(r"#define (SPECIES_\w+)\s+(\d+)", h)}


def item_consts():
    h = (GAME / "include/constants/items.h").read_text()
    return {m.group(1): int(m.group(2)) for m in re.finditer(r"#define (ITEM_\w+)\s+(\d+)", h)}


def move_consts():
    h = (GAME / "include/constants/moves.h").read_text()
    return {m.group(1): int(m.group(2)) for m in re.finditer(r"#define (MOVE_\w+)\s+(\d+)", h)}


SP = species_consts()
IT = item_consts()
MV = move_consts()
LEGEND = set(R.LEGENDARY_DEX)
BANNED = set(R.BANNED_DEX)


def wild_species(enc):
    areas = enc[next(iter(enc))] if isinstance(enc, dict) else enc
    out = {}
    def walk(node, acc):
        if isinstance(node, dict):
            for k, v in node.items():
                if k == "species":
                    for s in (v.values() if isinstance(v, dict) else [v]):
                        if isinstance(s, str):
                            acc.append(s)
                else:
                    walk(v, acc)
        elif isinstance(node, list):
            for v in node:
                walk(v, acc)
    for a in areas:
        acc = []
        walk(a, acc)
        out[a["map"]] = acc
    return out


def check_wild(enc, vanilla, who):
    cur, van = wild_species(enc), wild_species(vanilla)
    total = changed = 0
    for area, lst in cur.items():
        for i, s in enumerate(lst):
            if s not in SP or not (1 <= SP[s] <= 493):
                bad(f"[{who}] sauvage invalide {s} ({area})")
                continue
            if SP[s] in LEGEND:
                bad(f"[{who}] légendaire sauvage {s} ({area})")
            if SP[s] in BANNED:
                bad(f"[{who}] Pokémon interdit en sauvage {s} ({area})")
            total += 1
            if i < len(van.get(area, [])) and van[area][i] != s:
                changed += 1
    if total and changed / total < 0.8:
        bad(f"[{who}] seulement {changed}/{total} emplacements sauvages randomisés")
    notes.append(f"[{who}] sauvages : {changed}/{total} emplacements randomisés, {len(set(s for l in cur.values() for s in l))} espèces différentes")


def check_levels(enc, who):
    areas = enc[next(iter(enc))] if isinstance(enc, dict) else enc
    for a in areas:
        def walk(node):
            if isinstance(node, dict):
                if "level" in node:
                    lv = node["level"]
                    vals = []
                    def flat(v):
                        if isinstance(v, dict):
                            for w in v.values():
                                flat(w)
                        else:
                            vals.append(v)
                    flat(lv)
                    if any(not (1 <= v <= 100) for v in vals):
                        bad(f"[{who}] niveau sauvage hors limites {vals} ({a['map']})")
                    if isinstance(lv, dict) and "min" in lv and "max" in lv and isinstance(lv["min"], int) and lv["min"] > lv["max"]:
                        bad(f"[{who}] niveau min > max ({a['map']})")
                for v in node.values():
                    walk(v)
            elif isinstance(node, list):
                for v in node:
                    walk(v)
        walk(a)


def check_trainers(data, who):
    t = data["trainers"]
    boss_classes = set(R.BOSS_TYPES)
    n_items = n_boss = 0
    for i, tr in enumerate(t):
        party = tr["party"]
        for m in party:
            s = m["species"]
            if s not in SP or not (1 <= SP[s] <= 493):
                bad(f"[{who}] dresseur #{i} espèce invalide {s}")
            if not (1 <= m["level"] <= 100):
                bad(f"[{who}] dresseur #{i} niveau {m['level']}")
            it = m.get("item")
            if it and it != "ITEM_NONE" and it not in IT:
                bad(f"[{who}] dresseur #{i} objet inconnu {it}")
            for mv in m.get("moves", []) or []:
                if mv not in MV or MV[mv] > 467:
                    bad(f"[{who}] dresseur #{i} attaque invalide {mv}")
            mvs = [x for x in (m.get("moves") or []) if x != "MOVE_NONE"]
            if len(mvs) != len(set(mvs)):
                bad(f"[{who}] dresseur #{i} attaque en double {mvs}")
            if "MOVES" in tr["type"] and not mvs:
                bad(f"[{who}] dresseur #{i} sans attaque")
        if any(m.get("item") not in (None, "ITEM_NONE") for m in party):
            n_items += 1
        if tr["class"] in boss_classes and party and not tr.get("double"):
            n_boss += 1
            if len(party) != 6:
                bad(f"[{who}] boss #{i} {tr['name']} a {len(party)} Pokémon")
            if party[-1]["level"] != max(m["level"] for m in party):
                bad(f"[{who}] boss #{i} : l'as n'est pas en dernier")
            if not all(m.get("item") not in (None, "ITEM_NONE") for m in party):
                bad(f"[{who}] boss #{i} {tr['name']} : un Pokémon sans objet")
            ty = R.BOSS_TYPES[tr["class"]]
            if ty:
                dex = R.Dex()
                off = [m["species"] for m in party if ty not in dex.types[SP[m["species"]]]]
                if off:
                    bad(f"[{who}] boss #{i} {tr['name']} hors type {ty} : {off}")
    for idx in [R.MAT454] + sorted(R.FIRST_RIVAL):
        if any(m.get("item") not in (None, "ITEM_NONE") for m in t[idx]["party"]):
            bad(f"[{who}] premier combat #{idx} a un objet")
    notes.append(f"[{who}] dresseurs : {len(t)}, boss vérifiés : {n_boss}, dresseurs avec objets : {n_items}")


def check_learnsets(raw, who):
    from movesets import read_narc  # noqa: F401
    data = raw
    off = struct.unpack_from("<H", data, 12)[0]
    btaf_size, count = struct.unpack_from("<IH", data, off + 4)
    entries = [struct.unpack_from("<II", data, off + 12 + 8 * i) for i in range(count)]
    base = off + btaf_size + struct.unpack_from("<I", data, off + btaf_size + 4)[0] + 8
    md = R.MoveData(GAME)
    no_attack, dupes, invalid = [], 0, 0
    for sp, (a, b) in enumerate(entries):
        if not (1 <= sp <= 493):
            continue
        moves = []
        for i in range((b - a) // 2):
            v = struct.unpack_from("<H", data, base + a + 2 * i)[0]
            if v == 0xFFFF:
                break
            moves.append((v >> 9, v & 0x1FF))
        ids = [m for _, m in moves]
        if any(not (1 <= m <= 467) for m in ids):
            invalid += 1
        if len(ids) != len(set(ids)):
            dupes += 1
        lv1 = [m for lv, m in moves if lv <= 1]
        if not any(md.moves.get(m, {}).get("class") in (0, 1) and md.moves[m]["power"] > 1 for m in lv1):
            no_attack.append(sp)
    if invalid:
        bad(f"[{who}] {invalid} Pokémon avec une attaque invalide")
    if dupes:
        bad(f"[{who}] {dupes} Pokémon avec une attaque apprise deux fois")
    if no_attack:
        bad(f"[{who}] {len(no_attack)} Pokémon sans attaque offensive au niveau 1 : {no_attack[:10]}")
    notes.append(f"[{who}] attaques apprises : 493 Pokémon vérifiés")


def check_run_bin(raw, who):
    if raw[:4] != b"SLR1":
        bad(f"[{who}] run.bin : signature absente")
        return
    vals = struct.unpack_from("<" + "H" * 16, raw, 4)
    starters = [v for v in vals[:3]]
    if len(set(starters)) != 3 or any(not (1 <= s <= 493) for s in starters):
        bad(f"[{who}] starters invalides {starters}")
    if any(s in LEGEND for s in starters):
        bad(f"[{who}] starter légendaire {starters}")
    notes.append(f"[{who}] starters : {[R.Dex().names[s] for s in starters if 1 <= s <= 493]}")
    togepi, fossils = vals[3], vals[4:11]
    if not (1 <= togepi <= 493) or togepi in LEGEND:
        bad(f"[{who}] œuf de Togepi remplacé par {togepi}")
    if any(not (1 <= f <= 493) or f in LEGEND for f in fossils):
        bad(f"[{who}] fossiles invalides {fossils}")
    n_hidden = struct.unpack_from("<H", raw, 0x2E)[0]
    hidden = struct.unpack_from(f"<{n_hidden}H", raw, 0x30)
    names = {v: k for k, v in IT.items()}
    if any(h not in names for h in hidden):
        bad(f"[{who}] objets cachés inconnus")
    if sum(1 for h in hidden if h == IT["ITEM_MASTER_BALL"]) > 1:
        bad(f"[{who}] plus d'une Master Ball cachée")
    dexn = R.Dex().names
    notes.append(f"[{who}] œuf : {dexn[togepi]}, fossiles : {sorted(set(dexn[f] for f in fossils))}, objets cachés : {n_hidden}")
    return starters


def check_field_items(text, van_text, who):
    pat = r"SetVar VAR_SPECIAL_x8008, (\d+)"
    cur, van = [int(x) for x in re.findall(pat, text)], [int(x) for x in re.findall(pat, van_text)]
    names = {v: k for k, v in IT.items()}
    if len(cur) != len(van):
        bad(f"[{who}] objets au sol : {len(cur)} au lieu de {len(van)}")
    unknown = [i for i in cur if i not in names]
    if unknown:
        bad(f"[{who}] objets au sol inconnus {unknown[:5]}")
    for i in cur:
        n = names.get(i, "")
        if n.startswith("ITEM_HM") or "MAIL" in n:
            bad(f"[{who}] objet au sol interdit {n}")
    changed = sum(1 for a, b in zip(cur, van) if a != b)
    notes.append(f"[{who}] objets au sol : {changed}/{len(cur)} randomisés, {len(set(cur))} objets différents")


def check_bug_contest(text, who):
    dex = R.Dex()
    for line in text.splitlines()[1:]:
        c = line.split(",")
        if not c[0]:
            continue
        if c[0] not in SP:
            bad(f"[{who}] concours : espèce inconnue {c[0]}")
        elif "Bug" not in dex.types[SP[c[0]]]:
            bad(f"[{who}] concours : {c[0]} n'est pas de type Insecte")


def check_safari(raw, who):
    data = raw
    off = struct.unpack_from("<H", data, 12)[0]
    btaf_size, count = struct.unpack_from("<IH", data, off + 4)
    if count == 0:
        bad(f"[{who}] safari vide")


def check_headbutt(hb, who):
    for t in hb["tables"]:
        for key in ("CommonMons", "RareMons", "SecretMons"):
            for m in t.get(key, []):
                s = m.get("species") if isinstance(m, dict) else m
                if isinstance(s, str) and s != "SPECIES_NONE" and s not in SP:
                    bad(f"[{who}] arbre à coup d'boule : espèce inconnue {s}")


def check_gacha(s, vanilla, who):
    changed = 0
    for f, b in s.items():
        if not f.endswith(".s") or f == R.FIELD_ITEMS:
            continue
        txt = b.decode()
        for c in re.findall(r"SPECIES_\w+", txt):
            if c not in SP:
                bad(f"[{who}] {f} : espèce inconnue {c}")
            elif SP[c] in BANNED:
                bad(f"[{who}] {f} : Pokémon interdit {c}")
        if b != vanilla.get(f):
            changed += 1
    notes.append(f"[{who}] gacha (statiques, cadeaux, échanges, casino) : {changed} scripts modifiés")


def main():
    subprocess.run([sys.executable, str(REPO / "soullink/randomizer/randomize.py"), "--restore"], check=True, stdout=subprocess.DEVNULL)
    vanilla = snapshot()
    shots = {}
    for who in CFG["players"]:
        randomize(who)
        shots[who] = snapshot()
    # determinism: same seed, same output
    randomize(CFG["players"][0])
    again = snapshot()
    for f, b in again.items():
        if b != shots[CFG["players"][0]][f]:
            bad(f"non déterministe : {f} change avec la même graine")
    starters = {}
    for who, s in shots.items():
        enc = json.loads(s[R.ENCOUNTERS])
        check_wild(enc, json.loads(vanilla[R.ENCOUNTERS]), who)
        check_levels(enc, who)
        check_trainers(json.loads(s[R.TRAINERS]), who)
        check_learnsets(s[R.LEARNSETS], who)
        starters[who] = check_run_bin(s[R.RUN_BIN], who)
        check_field_items(s[R.FIELD_ITEMS].decode(), vanilla[R.FIELD_ITEMS].decode(), who)
        check_bug_contest(s[R.BUG_CONTEST].decode(), who)
        check_safari(s[R.SAFARI], who)
        check_headbutt(json.loads(s[R.HEADBUTT]), who)
        check_gacha(s, vanilla, who)
    a, b = CFG["players"]
    # Soul Link: same trainers, different wild Pokémon and starters
    ta, tb = json.loads(shots[a][R.TRAINERS])["trainers"], json.loads(shots[b][R.TRAINERS])["trainers"]
    diff = [i for i in range(len(ta)) if ta[i] != tb[i]]
    other = [i for i in diff if ta[i]["class"] != "TRAINERCLASS_RIVAL" and i not in R.FIRST_RIVAL]
    if other:
        bad(f"{len(other)} dresseurs (hors rival) diffèrent entre les deux joueurs : {other[:15]}")
    notes.append(f"dresseurs différents entre joueurs : {len(diff)} (le rival, qui prend le starter qui te contre), autres : {len(other)}")
    if shots[a][R.ENCOUNTERS] == shots[b][R.ENCOUNTERS]:
        bad("les Pokémon sauvages sont identiques pour les deux joueurs")
    if starters.get(a) and starters.get(b) and set(starters[a]) & set(starters[b]):
        notes.append(f"starters en commun entre les joueurs : {set(starters[a]) & set(starters[b])} (clause du starter dans le jeu)")
    subprocess.run([sys.executable, str(REPO / "soullink/randomizer/randomize.py"), "--restore"], check=True, stdout=subprocess.DEVNULL)
    restored = snapshot()
    if any(restored[f] != vanilla[f] for f in restored):
        bad("la restauration des données d'origine ne remet pas tout comme avant")
    print("\n".join(notes))
    print(f"\n{len(problems)} problème(s)")
    for p in problems[:80]:
        print(" -", p)


if __name__ == "__main__":
    main()
