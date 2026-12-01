#!/usr/bin/env python3
"""Randomizer for the Random Soul Link HeartGold build.

It edits the decompilation's data files (JSON / C) *before* the ROM is built,
so it never conflicts with the Soul Link code changes (unlike external ROM
randomizers, which patch the ARM9 at hard-coded offsets).

What gets randomized:
  * wild Pokémon: grass (morning/day/night), surf, fishing, rock smash,
    swarms, radio (Hoenn/Sinnoh sounds), headbutt trees. Each area gets its
    own species mapping, so an area keeps the same variety as the original.
  * the three starters (+ the rival's team stays consistent with them)
  * every trainer's Pokémon (similar strength), their custom moves are
    removed so the game picks level-up moves for the new species.

  * "gacha": static encounters, gift Pokémon / Eggs and in-game trades
    (the NPCs accept any Pokémon), see gacha.py.

Not randomized: fossils, Safari Zone, Bug-Catching Contest.

The original files are saved to soullink/randomizer/.vanilla/ the first time
and every run starts again from them, so re-running with another seed is safe.

usage (from the repository root or anywhere):
    python3 soullink/randomizer/randomize.py --seed louis-et-moi
    python3 soullink/randomizer/randomize.py --restore
"""
import argparse
import json
import random
import re
import shutil
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from movesets import MoveData, MovesetBuilder  # noqa: E402
import gacha  # noqa: E402
import learnsets  # noqa: E402
import levels  # noqa: E402

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
GAME = REPO / "pokeheartgold"
VANILLA = HERE / ".vanilla"

ENCOUNTERS = "files/fielddata/encountdata/gs_enc_data.json"
HEADBUTT = "files/arc/headbutt.json"
TRAINERS = "files/poketool/trainer/trainers.json"
PERSONAL = "files/poketool/personal/personal.json"
EVOS = "files/poketool/personal/evo.json"
STARTER_TEXT = "files/msgdata/msg/msg_0190.json"
SPECIES_H = "include/constants/species.h"
SPECIES_NAMES = "files/msgdata/msg/msg_0237.json"

HIDDEN_ITEMS = "src/data/fieldmap/hidden_items.h"   # read only: the items go to run.bin
RUN_BIN = "files/soullink/run.bin"                   # per-run settings read by the game
SAFARI = "files/arc/safari_enc.narc"
FIELD_ITEMS = "files/fielddata/script/scr_seq/scr_seq_0141.s"  # item balls on the ground
LEARNSETS = "files/poketool/personal/wotbl.narc"  # level-up moves
BUG_CONTEST = "files/data/mushi/mushi_encount.csv"

# Only data files: a new run never changes the code, so run patches stay small.
MANAGED = [ENCOUNTERS, HEADBUTT, TRAINERS, STARTER_TEXT, RUN_BIN, SAFARI, BUG_CONTEST, FIELD_ITEMS, LEARNSETS] + gacha.MANAGED_FILES

# Hidden items: rare balls and useful stuff (no revives: dead is dead).
HIDDEN_ITEM_POOL = [
    ("ITEM_ULTRA_BALL", 16), ("ITEM_GREAT_BALL", 14), ("ITEM_QUICK_BALL", 10), ("ITEM_DUSK_BALL", 8),
    ("ITEM_TIMER_BALL", 5), ("ITEM_NET_BALL", 5), ("ITEM_HEAL_BALL", 4), ("ITEM_NEST_BALL", 4),
    ("ITEM_RARE_CANDY", 6), ("ITEM_HYPER_POTION", 8), ("ITEM_MAX_POTION", 4), ("ITEM_FULL_RESTORE", 3),
    ("ITEM_FULL_HEAL", 4), ("ITEM_PP_UP", 3), ("ITEM_MAX_REPEL", 4), ("ITEM_NUGGET", 3),
    ("ITEM_LEFTOVERS", 2), ("ITEM_LIFE_ORB", 2), ("ITEM_EXPERT_BELT", 2), ("ITEM_FOCUS_SASH", 2),
    ("ITEM_CHOICE_BAND", 1), ("ITEM_CHOICE_SPECS", 1), ("ITEM_CHOICE_SCARF", 1), ("ITEM_MUSCLE_BAND", 2),
    ("ITEM_WISE_GLASSES", 2), ("ITEM_SITRUS_BERRY", 4), ("ITEM_LUM_BERRY", 3), ("ITEM_EVIOLITE", 0),
]

VANILLA_STARTERS = ["SPECIES_CHIKORITA", "SPECIES_CYNDAQUIL", "SPECIES_TOTODILE"]
VANILLA_STARTER_TYPES = ["Grass", "Fire", "Water"]
VANILLA_FOSSILS = ["SPECIES_AERODACTYL", "SPECIES_OMANYTE", "SPECIES_KABUTO", "SPECIES_LILEEP",
                   "SPECIES_ANORITH", "SPECIES_SHIELDON", "SPECIES_CRANIDOS"]  # scrcmd_fossils.c order

LEGENDARY_DEX = {
    144, 145, 146, 150, 151,
    243, 244, 245, 249, 250, 251,
    377, 378, 379, 380, 381, 382, 383, 384, 385, 386,
    480, 481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493,
}
# Pokémon that make the run silly or break things.
BANNED_DEX = {
    132,  # Ditto (only Transform)
    201,  # Unown (only Hidden Power, 28 forms)
    235,  # Smeargle (only Sketch at low levels)
    292,  # Shedinja (1 HP)
}


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------

def backup_and_restore():
    """Make sure .vanilla/ holds the originals and the game dir is reset."""
    for rel in MANAGED:
        src = GAME / rel
        bak = VANILLA / rel
        if not bak.exists():
            bak.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, bak)
        # Write (fresh mtime) only when the content differs: copying the old
        # mtime back would make ninja think the build is already up to date.
        if not src.exists() or src.read_bytes() != bak.read_bytes():
            src.write_bytes(bak.read_bytes())


def load_json(rel):
    with open(GAME / rel, encoding="utf-8") as f:
        return json.load(f)


def save_json(rel, data):
    with open(GAME / rel, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")


# ---------------------------------------------------------------------------
# Species data
# ---------------------------------------------------------------------------

class Dex:
    def __init__(self):
        self.const_to_num = {}
        self.num_to_const = {}
        for m in re.finditer(r"#define (SPECIES_\w+)\s+(\d+)\b", (GAME / SPECIES_H).read_text()):
            name, num = m.group(1), int(m.group(2))
            if 1 <= num <= 493 and name not in ("MAX_SPECIES",):
                self.const_to_num.setdefault(name, num)
                self.num_to_const.setdefault(num, name)

        stats = load_json(PERSONAL)["baseStats"]
        self.bst = {}
        self.types = {}
        for num in range(1, 494):
            s = stats[num]
            self.bst[num] = s["hp"] + s["atk"] + s["def"] + s["speed"] + s["spatk"] + s["spdef"]
            self.types[num] = [t.replace("TYPE_", "").capitalize() for t in s["types"]]

        names = load_json(SPECIES_NAMES)["messages"]
        self.names = {num: names[num]["en_US"] for num in range(1, 494)}

        self.evos = {}   # num -> [target nums]
        self.prevo = {}  # num -> num
        for entry in load_json(EVOS)["evoTable"]:
            base = self.const_to_num.get(entry["baseSpecies"])
            if base is None:
                continue
            for evo in entry.get("evos", []):
                target = self.const_to_num.get(evo.get("target"))
                if target is None or target == base:
                    continue
                self.evos.setdefault(base, [])
                if target not in self.evos[base]:
                    self.evos[base].append(target)
                self.prevo.setdefault(target, base)

    def num(self, const):
        return self.const_to_num.get(const)

    def const(self, num):
        return self.num_to_const[num]


class Picker:
    def __init__(self, dex, rng, allow_legendaries):
        self.dex = dex
        self.rng = rng
        self.pool = [n for n in range(1, 494)
                     if n not in BANNED_DEX and (allow_legendaries or n not in LEGENDARY_DEX)]

    def similar(self, orig_num, tolerance, exclude=(), type_=None, scale=1.0):
        """Random species whose base stat total is close to orig_num's (x scale)."""
        target = self.dex.bst[orig_num] * scale
        tol = tolerance
        pool = [n for n in self.pool if type_ is None or type_ in self.dex.types[n]] or self.pool
        while True:
            cands = [n for n in pool
                     if abs(self.dex.bst[n] - target) <= target * tol and n not in exclude]
            if len(cands) >= 5 or tol > 2:
                break
            tol += 0.05
        if not cands:
            cands = [n for n in pool if n not in exclude] or pool
        return self.rng.choice(cands)

    def any(self, exclude=()):
        cands = [n for n in self.pool if n not in exclude]
        return self.rng.choice(cands)


# ---------------------------------------------------------------------------
# Randomization passes
# ---------------------------------------------------------------------------

def remap_species_strings(obj, mapping_fn):
    """Replace every "SPECIES_*" string in a JSON tree."""
    if isinstance(obj, dict):
        return {k: remap_species_strings(v, mapping_fn) for k, v in obj.items()}
    if isinstance(obj, list):
        return [remap_species_strings(v, mapping_fn) for v in obj]
    if isinstance(obj, str) and obj.startswith("SPECIES_") and obj != "SPECIES_NONE":
        return mapping_fn(obj)
    return obj


def area_mapper(dex, picker, args):
    """One mapping per area: each original species -> one new species."""
    mapping = {}
    used = set()

    def fn(const):
        num = dex.num(const)
        if num is None:
            return const
        if True:  # every encounter slot gets its own species (more variety per area)
            if args.wild_legendaries:
                choices = [n for n in LEGENDARY_DEX if n not in used] or list(LEGENDARY_DEX)
                new = picker.rng.choice(sorted(choices))
            elif args.wild_similar:
                new = picker.similar(num, 0.20, exclude=used)
            else:
                new = picker.any(exclude=used)
            used.add(new)
            return dex.const(new)
    return fn


def randomize_wild(dex, picker, args):
    data = load_json(ENCOUNTERS)
    data["encounters"] = [
        {**{k: remap_species_strings(v, area_mapper(dex, picker, args)) for k, v in area.items() if k != "map"},
         "map": area["map"]}
        for area in data["encounters"]
    ]
    # keep the original key order (map first)
    data["encounters"] = [{"map": a["map"], **{k: v for k, v in a.items() if k != "map"}} for a in data["encounters"]]
    save_json(ENCOUNTERS, data)

    head = load_json(HEADBUTT)
    head["tables"] = [remap_species_strings(t, area_mapper(dex, picker, args)) for t in head["tables"]]
    save_json(HEADBUTT, head)


def pick_starters(dex, picker, rng):
    """Three unevolved Pokémon that evolve, ideally 3-stage, with different types."""
    def stages(n):
        depth = 1
        while n in dex.evos:
            n = dex.evos[n][0]
            depth += 1
        return depth

    cands = list(picker.pool)  # fully random: any Pokémon (no "weak first stage" rule)
    for _ in range(200):
        chosen = rng.sample(cands, 3)
        if len({dex.types[n][0] for n in chosen}) == 3:
            return chosen
    return rng.sample(cands, 3)


def starter_line_mapping(dex, new_starters):
    """Vanilla starter lines -> new starter lines, stage by stage."""
    mapping = {}
    for old_const, new in zip(VANILLA_STARTERS, new_starters):
        old = dex.num(old_const)
        old_line, new_line = [old], [new]
        while old_line[-1] in dex.evos:
            old_line.append(dex.evos[old_line[-1]][0])
        while new_line[-1] in dex.evos:
            new_line.append(dex.evos[new_line[-1]][0])
        for i, o in enumerate(old_line):
            mapping[o] = new_line[min(i, len(new_line) - 1)]
    return mapping


def randomize_starters(dex, picker, rng):
    starters = pick_starters(dex, picker, rng)
    consts = [dex.const(n) for n in starters]

    del consts  # the game reads them from run.bin

    # "So, you like CHIKORITA,\n the Grass-type Pokémon?" etc.
    msgs = load_json(STARTER_TEXT)
    for msg in msgs["messages"]:
        lines = msg.get("en_US")
        if not isinstance(lines, list):
            continue
        for old_const, old_type, new in zip(VANILLA_STARTERS, VANILLA_STARTER_TYPES, starters):
            old_name = old_const.replace("SPECIES_", "")
            if any(old_name in line for line in lines):
                lines = [line.replace(old_name, dex.names[new])
                             .replace(f"the {old_type}-type", f"the {dex.types[new][0]}-type")
                         for line in lines]
                break
        msg["en_US"] = lines
    save_json(STARTER_TEXT, msgs)
    return starters


def randomize_trainers(dex, picker, starter_map):
    data = load_json(TRAINERS)
    for trainer in data["trainers"]:
        for mon in trainer["party"]:
            num = dex.num(mon["species"])
            if num is None:
                continue
            if num in starter_map:
                new = starter_map[num]
            else:
                new = picker.any()  # fully random (bosses keep their themed teams)
            mon["species"] = dex.const(new)
            mon.pop("form", None)
            mon.pop("moves", None)
        trainer["type"] = {
            "TRTYPE_MON_MOVES": "TRTYPE_MON",
            "TRTYPE_MON_ITEM_MOVES": "TRTYPE_MON_ITEM",
        }.get(trainer["type"], trainer["type"])
    save_json(TRAINERS, data)


# Friends turned into trainers (names are 7 characters max in battle).
# index in trainers.json -> (name, {message type: text})
EASTER_EGG_TRAINERS = {
    8: ("Mat454", {  # Youngster Joey, Route 30
        "TRMSG_INTRO": "Hé, c’est Mat454 !\\nMon Pokémon est dans le top\\ndu classement... enfin presque.\\r",
        "TRMSG_LOSE": "Ah... j’ai lag.\\n",
        "TRMSG_AFTER": "GG, mais c’était pas\\nmon vrai compte.\\n",
        "TRMSG_PHONE_REMATCH_INTRO": "Revanche ! Cette fois sans lag !\\r"}),
    27: ("Noa", {  # Picnicker Liz, Route 32
        "TRMSG_INTRO": "Coucou, c’est Noa !\\nOn pique-nique ou on se bat ?\\r",
        "TRMSG_LOSE": "Mon sandwich est tombé...\\n",
        "TRMSG_AFTER": "La prochaine fois j’apporte\\ndes Pokémon plus costauds.\\n",
        "TRMSG_PHONE_REMATCH_INTRO": "Noa est de retour !\\r"}),
    25: ("Valentin", {  # Hiker Russel, Union Cave
        "TRMSG_INTRO": "Valentin ne recule devant\\naucune montagne !\\r",
        "TRMSG_LOSE": "Bon... je redescends.\\n",
        "TRMSG_AFTER": "La grotte, c’est chez moi.\\n"}),
    50: ("Jarod", {  # Bird Keeper Abe, Violet Gym
        "TRMSG_INTRO": "Jarod, bras droit du champion.\\nIci on vole haut !\\r",
        "TRMSG_LOSE": "Atterrissage forcé...\\n",
        "TRMSG_AFTER": "Le champion va te plumer.\\n"}),
    49: ("Amaury", {  # Youngster Albert
        "TRMSG_INTRO": "Amaury te bloque le chemin.\\nPas de péage, juste un combat !\\r",
        "TRMSG_LOSE": "OK, OK... passe.\\n",
        "TRMSG_AFTER": "Je m’entraîne encore un peu.\\n"}),
    37: ("Laurent", {  # Gentleman Preston
        "TRMSG_INTRO": "Laurent, gentleman distingué.\\nUn petit combat, cher ami ?\\r",
        "TRMSG_LOSE": "Quelle classe. Bravo.\\n",
        "TRMSG_AFTER": "Le thé est servi\\nquand tu veux.\\n"}),
    108: ("Maxence", {  # Ace Trainer Ryan
        "TRMSG_INTRO": "Maxence. Ace Trainer.\\nTu vas transpirer.\\r",
        "TRMSG_LOSE": "Respect, t’es chaud.\\n",
        "TRMSG_AFTER": "On se refait ça un jour.\\n"}),
    158: ("Noé", {  # Black Belt Kiyo, Mt. Mortar
        "TRMSG_LOSE": "OSS ! Ceinture... rétrogradée...\\n"}),
    17: ("Noé", {  # Black Belt Kenji, Route 45
        "TRMSG_INTRO": "OSS ! Noé, karatéka !\\nMes poings vont parler !\\r",
        "TRMSG_LOSE": "Encore 1000 pompes...\\n",
        "TRMSG_AFTER": "Le karaté, c’est la vie.\\n",
        "TRMSG_PHONE_REMATCH_INTRO": "OSS ! Revanche !\\r"}),
    485: ("MaxNoir", {  # Executive Archer, Radio Tower
        "TRMSG_LAST_POKE": "Maxence Le Noir ne perd jamais !\\r",
        "TRMSG_LAST_POKE_HALF": "Impossible...\\r",
        "TRMSG_LOSE": "Maxence Le Noir... vaincu ?!\\n"}),
    14: ("Noël", {  # Burglar Duncan
        "TRMSG_INTRO": "Noël, chômeur professionnel.\\nTon argent m’intéresse !\\r",
        "TRMSG_LOSE": "Retour à l’agence pour l’emploi...\\n",
        "TRMSG_AFTER": "Je cherche du boulot.\\nOu pas.\\n"}),
}


EASTER_EGG_TYPES = {17: "Fighting", 158: "Fighting", 485: "Dark", 50: "Flying"}


def apply_easter_eggs(dex, picker, data):
    """Rename some trainers after friends and give them a stronger team."""
    for idx, (name, messages) in EASTER_EGG_TRAINERS.items():
        trainer = data["trainers"][idx]
        trainer["name"] = "{TRNAME}" + name
        for msg in trainer["messages"]:
            if msg["type"] in messages:
                msg["message"] = messages[msg["type"]]
        trainer["ai_flags"] = max(trainer["ai_flags"], 7)
        party = trainer["party"]
        for mon in party:
            num = dex.num(mon["species"])
            if num is not None:
                # ~15% stronger than the original, in the trainer's theme if any
                mon["species"] = dex.const(picker.similar(num, 0.12, type_=EASTER_EGG_TYPES.get(idx), scale=1.15))
            mon["level"] = mon["level"] + 2
            mon.pop("moves", None)
        used = {dex.num(m["species"]) for m in party}
        while 0 < len(party) < 3:
            extra = dict(party[-1])
            new = picker.similar(dex.num(party[-1]["species"]), 0.15, exclude=used, type_=EASTER_EGG_TYPES.get(idx))
            used.add(new)
            extra["species"] = dex.const(new)
            party.append(extra)
        trainer["type"] = {
            "TRTYPE_MON_MOVES": "TRTYPE_MON",
            "TRTYPE_MON_ITEM_MOVES": "TRTYPE_MON_ITEM",
        }.get(trainer["type"], trainer["type"])


# Important trainers: gym leaders, Elite Four, Champion, Team Rocket bosses.
# They always get 6 Pokémon, and leaders / Elite Four keep their type.
BOSS_TYPES = {
    "TRAINERCLASS_LEADER_FALKNER": "Flying", "TRAINERCLASS_LEADER_BUGSY": "Bug",
    "TRAINERCLASS_LEADER_WHITNEY": "Normal", "TRAINERCLASS_LEADER_MORTY": "Ghost",
    "TRAINERCLASS_LEADER_CHUCK": "Fighting", "TRAINERCLASS_LEADER_JASMINE": "Steel",
    "TRAINERCLASS_LEADER_PRYCE": "Ice", "TRAINERCLASS_LEADER_CLAIR": "Dragon",
    "TRAINERCLASS_LEADER_BROCK": "Rock", "TRAINERCLASS_LEADER_MISTY": "Water",
    "TRAINERCLASS_LEADER_LT_SURGE": "Electric", "TRAINERCLASS_LEADER_ERIKA": "Grass",
    "TRAINERCLASS_LEADER_JANINE": "Poison", "TRAINERCLASS_LEADER_SABRINA": "Psychic",
    "TRAINERCLASS_LEADER_BLAINE": "Fire", "TRAINERCLASS_LEADER_BLUE": None,
    "TRAINERCLASS_ELITE_FOUR_WILL": "Psychic", "TRAINERCLASS_ELITE_FOUR_KOGA": "Poison",
    "TRAINERCLASS_ELITE_FOUR_BRUNO": "Fighting", "TRAINERCLASS_ELITE_FOUR_KAREN": "Dark",
    "TRAINERCLASS_CHAMPION": "Dragon",
    "TRAINERCLASS_EXECUTIVE_ARCHER": None, "TRAINERCLASS_EXECUTIVE_ARIANA": None,
    "TRAINERCLASS_EXECUTIVE_PETREL": None, "TRAINERCLASS_EXECUTIVE_PROTON": None,
    "TRAINERCLASS_ROCKET_BOSS": None, "TRAINERCLASS_PKMN_TRAINER_RED": None,
}


def boss_floor(level):
    """Minimum base stat total for a boss Pokémon of this level."""
    for lvl, bst in ((15, 300), (22, 360), (30, 420), (40, 460), (50, 490)):
        if level < lvl:
            return bst
    return 520


# End-game levels (ace level, max gap to the ace). Johto Elite Four close to the
# level cap 50; Kanto leaders at a reference ace of 60, the game shifts them to
# the current Kanto level cap (they can be fought in any order); Red less grindy.
END_GAME = {245: (47, 5), 247: (48, 5), 418: (48, 5), 246: (49, 5), 244: (50, 5),
            253: (60, 5), 254: (60, 5), 255: (60, 5), 256: (60, 5), 257: (60, 5), 258: (60, 5), 259: (60, 5),
            261: (62, 5), 260: (80, 7),
            # rival (Burned Tower, Goldenrod Tunnel, Victory Road) and Team Rocket executives,
            # a few levels under the level cap of the moment
            263: (23, 4), 267: (23, 4), 270: (23, 4), 271: (38, 4), 288: (38, 4), 289: (38, 4),
            264: (46, 4), 268: (46, 4), 272: (46, 4), 486: (15, 4), 488: (32, 3), 479: (33, 3),
            487: (37, 3), 478: (38, 3), 485: (39, 3), 706: (37, 3),
            # gym leader rematches (Saffron Fighting Dojo, after the League): reference ace 70,
            # the game moves them to the level cap + 3 of the moment
            **{i: (70, 5) for i in list(range(712, 728)) + [734]}}


def tune_end_game(data):
    for idx, (ace_level, gap) in END_GAME.items():
        party = data["trainers"][idx]["party"]
        if not party:
            continue
        top = max(m["level"] for m in party)
        for m in party:
            m["level"] = ace_level - min(gap, max(1, top - m["level"]) if m["level"] < top else 0)


def fill_boss_teams(dex, picker, data, themed):
    """Give every important trainer 6 strong Pokémon (themed when possible)."""
    for trainer in data["trainers"]:
        cls = trainer["class"]
        if cls not in BOSS_TYPES or trainer.get("double") or not trainer["party"]:
            continue  # tag / double battles keep their size
        type_ = BOSS_TYPES[cls] if themed else None
        party = trainer["party"]
        ace = max(party, key=lambda m: m["level"])
        ace_bst = max(dex.bst[dex.num(ace["species"])], boss_floor(ace["level"]))
        used = set()

        def pick(num, level, is_ace, new_member=False):
            target = boss_floor(level) if is_ace else max(boss_floor(level), int(ace_bst * 0.85))
            if not type_ and not new_member and dex.bst[num] >= target:
                return num  # untyped boss: keep strong enough randomized members
            target = max(target, dex.bst[num] if not type_ and not new_member else 0)
            return picker.similar(num, 0.08, exclude=used, type_=type_, scale=target / dex.bst[num])

        for mon in party:
            num = dex.num(mon["species"])
            if num is None:
                continue
            new = pick(num, mon["level"], mon is ace)
            if new != num:
                mon["species"] = dex.const(new)
                mon.pop("form", None)
                mon.pop("moves", None)
            used.add(new)
        # new members: level of the rest of the team, the ace stays last
        others = sorted(m["level"] for m in party if m is not ace) or [ace["level"] - 2]
        filler_level = others[len(others) // 2]
        while len(party) < 6:
            ref = dict(party[0])
            new = pick(dex.num(ace["species"]), filler_level, False, new_member=True)
            used.add(new)
            mon = {k: v for k, v in ref.items() if k not in ("moves", "form")}
            mon["species"] = dex.const(new)
            mon["level"] = filler_level
            party.insert(party.index(ace), mon)
        party.remove(ace)
        party.append(ace)
        trainer["type"] = {
            "TRTYPE_MON_MOVES": "TRTYPE_MON",
            "TRTYPE_MON_ITEM_MOVES": "TRTYPE_MON_ITEM",
        }.get(trainer["type"], trainer["type"])


def hidden_item_entries():
    return re.findall(r"\{ (ITEM_\w+),", (GAME / HIDDEN_ITEMS).read_text())


def randomize_hidden_items(rng):
    """Item number for each hidden item, in hidden_items.h order."""
    items_h = (GAME / "include/constants/items.h").read_text()
    item_num = {m.group(1): int(m.group(2)) for m in re.finditer(r"#define (ITEM_\w+)\s+(\d+)\b", items_h)}
    pool = [(i, w) for i, w in HIDDEN_ITEM_POOL if w and i in item_num]
    names, weights = zip(*pool)
    entries = hidden_item_entries()
    master = rng.randrange(len(entries))  # exactly one Master Ball somewhere
    return [item_num["ITEM_MASTER_BALL"] if k == master else item_num[rng.choices(names, weights)[0]]
            for k in range(len(entries))]


def write_run_bin(dex, starters=None, togepi=None, fossils=None, hidden=None, name=None, gender=0):
    """files/soullink/run.bin, layout = SoulLinkRunConfig (include/soul_link.h)."""
    starters = starters or [dex.num(c) for c in VANILLA_STARTERS]
    togepi = togepi or dex.num("SPECIES_TOGEPI")
    fossils = fossils or [dex.num(c) for c in VANILLA_FOSSILS]
    hidden = (hidden or [])[:256]
    name_codes = (encode_name(name) if name else [0xFFFF])[:8]
    data = struct.pack("<I3HH7HH8HBBH", 0x31524C53, *starters, togepi, *fossils,
                       1 if name else 0, *(name_codes + [0] * (8 - len(name_codes))),
                       gender, 0, len(hidden))
    data += struct.pack(f"<{len(hidden)}H", *hidden) + b"\0" * (2 * (256 - len(hidden)))
    assert len(data) == 0x230
    (GAME / RUN_BIN).write_bytes(data)


def randomize_field_items(rng):
    """Item balls on the ground: random item (medicine, balls, held items, TMs...), key items kept."""
    items_h = (GAME / "include/constants/items.h").read_text()
    num = {m.group(1): int(m.group(2)) for m in re.finditer(r"#define (ITEM_\w+)\s+(\d+)\b", items_h)}
    rows = (GAME / "files/itemtool/itemdata/item_data.csv").read_text().splitlines()
    head = rows[0].split(",")
    col = {h: i for i, h in enumerate(head)}
    pocket, ok = {}, []
    for line in rows[1:]:
        c = line.split(",")
        name = c[0]
        if name not in num:
            continue
        pocket[num[name]] = c[col["fieldPocket"]]
        good = (c[col["fieldPocket"]] in ("POCKET_ITEMS", "POCKET_MEDICINE", "POCKET_BALLS", "POCKET_BERRIES", "POCKET_TMHM")
                and int(c[col["price"]] or 0) > 0 and c[col["revive"]] != "true" and c[col["revive_all"]] != "true"
                and not name.startswith("ITEM_HM") and "MAIL" not in name)
        if good:
            ok.append(num[name])
    path = GAME / FIELD_ITEMS
    text = path.read_text()

    def swap(m):
        old = int(m.group(2))
        if pocket.get(old) in (None, "POCKET_KEY_ITEMS") or old == 0:
            return m.group(0)
        return m.group(1) + str(rng.choice(ok))
    path.write_text(re.sub(r"(SetVar VAR_SPECIAL_x8008, )(\d+)", swap, text))


def randomize_safari(dex, picker):
    """Safari Zone: one species mapping per area (similar strength), edited in place."""
    path = GAME / SAFARI
    data = bytearray(path.read_bytes())
    off = struct.unpack_from("<H", data, 12)[0]
    btaf_size, count = struct.unpack_from("<IH", data, off + 4)
    entries = [struct.unpack_from("<II", data, off + 12 + 8 * i) for i in range(count)]
    btnf = off + btaf_size
    base = btnf + struct.unpack_from("<I", data, btnf + 4)[0] + 8
    for a, b in entries:
        m = base + a
        mapping, used = {}, set()
        slots = []
        pos = 8
        for t in range(5):
            nb = data[m + t]
            slots += [pos + 4 * k for k in range(30)]
            pos += 120
            slots += [pos + 4 * k for k in range(3 * nb)]
            pos += 12 * nb + 4 * nb
        for sl in slots:
            sp = struct.unpack_from("<H", data, m + sl)[0]
            if 1 <= sp <= 493:
                if sp not in mapping:
                    mapping[sp] = picker.any(exclude=used)
                    used.add(mapping[sp])
                struct.pack_into("<H", data, m + sl, mapping[sp])
    path.write_bytes(bytes(data))


def randomize_bug_contest(dex, picker):
    """Bug-Catching Contest: Bug-type Pokémon of similar strength."""
    path = GAME / BUG_CONTEST
    lines = path.read_text().split("\n")
    mapping, out = {}, []
    for line in lines:
        cells = line.split(",")
        num = dex.num(cells[0]) if cells and cells[0].startswith("SPECIES_") else None
        if num:
            if num not in mapping:
                bugs = [n for n in picker.pool if "Bug" in dex.types[n] and n not in mapping.values()]
                mapping[num] = picker.rng.choice(bugs)
            cells[0] = dex.const(mapping[num])
        out.append(",".join(cells))
    path.write_text("\n".join(out))


MAT454 = 8  # first trainer (Route 30): kept simple
FIRST_RIVAL = {495, 496, 497}  # the rival at home (TRAINER_PASSERBY_BOY*): first battle, no item
MINOR_ITEMS = ["ITEM_ORAN_BERRY", "ITEM_ORAN_BERRY", "ITEM_SITRUS_BERRY", "ITEM_CHERI_BERRY", "ITEM_PECHA_BERRY",
               "ITEM_QUICK_CLAW", "ITEM_SILK_SCARF", "ITEM_BRIGHTPOWDER", "ITEM_LEFTOVERS"]
TYPE_ITEMS = {"Normal": "ITEM_SILK_SCARF", "Fighting": "ITEM_BLACK_BELT", "Flying": "ITEM_SHARP_BEAK",
              "Poison": "ITEM_POISON_BARB", "Ground": "ITEM_SOFT_SAND", "Rock": "ITEM_HARD_STONE",
              "Bug": "ITEM_SILVERPOWDER", "Ghost": "ITEM_SPELL_TAG", "Steel": "ITEM_METAL_COAT",
              "Fire": "ITEM_CHARCOAL", "Water": "ITEM_MYSTIC_WATER", "Grass": "ITEM_MIRACLE_SEED",
              "Electric": "ITEM_MAGNET", "Psychic": "ITEM_TWISTEDSPOON", "Ice": "ITEM_NEVERMELTICE",
              "Dragon": "ITEM_DRAGON_FANG", "Dark": "ITEM_BLACKGLASSES"}


def boss_item(rng, dex, personal, num, level):
    """A random but sensible held item for a boss Pokémon."""
    p = personal[num]
    physical = p["atk"] >= p["spatk"]
    bulky = (p["hp"] + p["def"] + p["spdef"]) >= (p["atk"] + p["spatk"] + p["speed"])
    pool = ["ITEM_SITRUS_BERRY", "ITEM_LUM_BERRY", "ITEM_QUICK_CLAW", "ITEM_SCOPE_LENS", "ITEM_KINGS_ROCK",
            TYPE_ITEMS.get(dex.types[num][0], "ITEM_SILK_SCARF"), TYPE_ITEMS.get(dex.types[num][0], "ITEM_SILK_SCARF"),
            "ITEM_MUSCLE_BAND" if physical else "ITEM_WISE_GLASSES"]
    if bulky:
        pool += ["ITEM_LEFTOVERS", "ITEM_LEFTOVERS"]
    if "Poison" in dex.types[num]:
        pool.append("ITEM_BLACK_SLUDGE")
    if level >= 20:
        pool += ["ITEM_LIFE_ORB", "ITEM_EXPERT_BELT", "ITEM_FOCUS_SASH", "ITEM_SHELL_BELL",
                 "ITEM_CHOICE_BAND" if physical else "ITEM_CHOICE_SPECS", "ITEM_CHOICE_SCARF"]
    return rng.choice(pool)


def apply_movesets(dex, data, seed="0"):
    """Smart movesets for every trainer; bosses also get items, IVs and better AI.
    Each trainer has its own random stream: the rival (whose team follows the
    player's starter) never shifts the items of the other trainers, so both
    players fight exactly the same trainers."""
    personal = load_json(PERSONAL)["baseStats"]
    builder = MovesetBuilder(dex, MoveData(GAME), personal)
    for idx, trainer in enumerate(data["trainers"]):
        rng = random.Random(f"{seed}/{idx}")
        boss = trainer["class"] in BOSS_TYPES or trainer["class"] == "TRAINERCLASS_RIVAL" or idx in EASTER_EGG_TRAINERS
        party = trainer["party"]
        for mon in party:
            num = dex.num(mon["species"])
            if num is None:
                continue
            mon["moves"] = builder.build(num, mon["level"], boss)
            if boss:
                mon["difficulty"] = max(mon.get("difficulty", 0), 200)  # ~24 IVs
            if idx == MAT454 or idx in FIRST_RIVAL:
                mon.pop("item", None)  # the first battles: no items at all
            elif boss:
                mon["item"] = boss_item(rng, dex, personal, num, mon["level"])
            elif rng.random() < 0.2:
                mon["item"] = rng.choice(MINOR_ITEMS)
        has_items = any("item" in m for m in party)
        if has_items:
            for m in party:
                m.setdefault("item", "ITEM_NONE")
        if party:
            trainer["type"] = "TRTYPE_MON_ITEM_MOVES" if has_items else "TRTYPE_MON_MOVES"
        if boss:
            trainer["ai_flags"] = max(trainer["ai_flags"], 7)


def encode_name(name):
    """Player name in the game charset (A=0x12B, a=0x145, 0-9=0x121)."""
    codes = []
    for ch in name[:7]:
        if "A" <= ch <= "Z":
            codes.append(0x12B + ord(ch) - ord("A"))
        elif "a" <= ch <= "z":
            codes.append(0x145 + ord(ch) - ord("a"))
        elif "0" <= ch <= "9":
            codes.append(0x121 + ord(ch) - ord("0"))
    if not codes:
        raise SystemExit(f"name {name!r} has no usable letters")
    return codes + [0xFFFF]


# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", help="any text; the same seed always gives the same game")
    ap.add_argument("--restore", action="store_true", help="put the original (non-random) data back")
    ap.add_argument("--player-seed", help="seed of the per-player parts (wild Pokémon, starters, Safari, contest); default: --seed")
    ap.add_argument("--no-wild", action="store_true", help="keep vanilla wild Pokémon")
    ap.add_argument("--no-trainers", action="store_true", help="keep vanilla trainer teams")
    ap.add_argument("--no-starters", action="store_true", help="keep Chikorita/Cyndaquil/Totodile")
    ap.add_argument("--wild-fully-random", dest="wild_similar", action="store_false",
                    help="wild Pokémon ignore strength (default: similar base stat total)")
    ap.add_argument("--legendaries", action="store_true", help="allow legendaries in the pools")
    ap.add_argument("--wild-legendaries", action="store_true", help="easter egg: only legendaries in the wild")
    ap.add_argument("--no-hidden-items", action="store_true", help="keep the original hidden items")
    ap.add_argument("--no-movesets", action="store_true", help="keep default level-up moves for trainers")
    ap.add_argument("--no-learnsets", action="store_true", help="keep the original level-up moves of every Pokémon")
    ap.add_argument("--no-level-curve", action="store_true", help="keep vanilla trainer and wild levels")
    ap.add_argument("--no-full-teams", action="store_true", help="keep the original team size of bosses")
    ap.add_argument("--no-easter-eggs", action="store_true", help="keep the original trainer names")
    ap.add_argument("--no-statics", action="store_true", help="keep vanilla static encounters")
    ap.add_argument("--no-gifts", action="store_true", help="keep vanilla gift Pokémon and Eggs")
    ap.add_argument("--no-trades", action="store_true", help="keep vanilla in-game trades")
    ap.add_argument("--no-safari", action="store_true", help="keep the vanilla Safari Zone")
    ap.add_argument("--no-bug-contest", action="store_true", help="keep the vanilla Bug-Catching Contest")
    ap.add_argument("--name", help="player name baked in run.bin (default: set by the web page, else Ethan)")
    ap.add_argument("--girl", action="store_true", help="play as Lyra instead of Ethan")
    args = ap.parse_args()

    if not (GAME / SPECIES_H).exists():
        sys.exit(f"pokeheartgold not found at {GAME}")

    backup_and_restore()
    if args.restore:
        write_run_bin(Dex())
        (GAME / "soullink_seed.txt").unlink(missing_ok=True)
        print("Original data restored.")
        return
    if not args.seed:
        ap.error("--seed is required (or --restore)")

    dex = Dex()
    summary = [f"seed: {args.seed}"]
    pseed = args.player_seed or args.seed
    run = {"name": args.name, "gender": 1 if args.girl else 0}

    starter_map = {}
    if not args.no_starters:
        rng = random.Random(f"{pseed}/starters")
        starters = randomize_starters(dex, Picker(dex, rng, args.legendaries), rng)
        starter_map = starter_line_mapping(dex, starters)
        run["starters"] = starters
        summary.append("starters: " + ", ".join(dex.names[n] for n in starters))
    if not args.no_wild:
        rng = random.Random(f"{pseed}/wild")
        randomize_wild(dex, Picker(dex, rng, args.legendaries), args)
        summary.append("wild: " + ("legendaries only!" if args.wild_legendaries else "randomized" + (" (similar strength)" if args.wild_similar else "")))
    if not args.no_trainers:
        rng = random.Random(f"{args.seed}/trainers")
        randomize_trainers(dex, Picker(dex, rng, args.legendaries), starter_map)
        summary.append("trainers: randomized (similar strength)")
    if not args.no_full_teams:
        rng = random.Random(f"{args.seed}/bosses")
        data = load_json(TRAINERS)
        fill_boss_teams(dex, Picker(dex, rng, args.legendaries), data, themed=not args.no_trainers)
        tune_end_game(data)
        save_json(TRAINERS, data)
    if not args.no_level_curve:
        data = load_json(TRAINERS)
        n_tr = levels.scale_trainers(GAME, data)
        save_json(TRAINERS, data)
        enc = load_json(ENCOUNTERS)
        n_wild = levels.scale_wild(GAME, enc)
        save_json(ENCOUNTERS, enc)
        summary.append(f"level curve: {n_tr} trainers and {n_wild} wild areas raised toward the level cap")
        summary.append("bosses: 6 Pokémon each" + ("" if args.no_trainers else ", leaders and Elite Four themed by type"))
    if not args.no_easter_eggs:
        rng = random.Random(f"{args.seed}/eggs")
        data = load_json(TRAINERS)
        apply_easter_eggs(dex, Picker(dex, rng, args.legendaries), data)
        save_json(TRAINERS, data)
        summary.append("easter egg trainers: " + ", ".join(n for n, _ in EASTER_EGG_TRAINERS.values()))
    if not args.no_hidden_items:
        run["hidden"] = randomize_hidden_items(random.Random(f"{args.seed}/items"))
        summary.append("hidden items: rare balls, held items and one Master Ball")
    if not args.no_learnsets:
        learnsets.randomize_learnsets(GAME, dex, MoveData(GAME), load_json(PERSONAL)["baseStats"],
                                      random.Random(f"{args.seed}/learnsets"), LEARNSETS)
        summary.append("level-up moves: random (STAB, coverage, split, setup and recovery when it fits)")
    if not args.no_movesets:
        data = load_json(TRAINERS)
        apply_movesets(dex, data, f"{args.seed}/items")
        save_json(TRAINERS, data)
        summary.append("trainer movesets: smart (bosses: TMs, setup move, berries, high IVs)")

    if not (args.no_statics and args.no_gifts and args.no_trades):
        g = gacha.Gacha(dex, random.Random(f"{args.seed}/gacha"), LEGENDARY_DEX, BANNED_DEX)
        details = gacha.randomize_gacha(GAME, dex, g, not args.no_statics, not args.no_gifts, not args.no_trades, run)
        summary.append("gacha: statics/gifts/trades randomized, trades accept any Pokémon")
        summary.extend("  " + d for d in details)

    if not args.no_hidden_items:
        randomize_field_items(random.Random(f"{args.seed}/fielditems"))
        summary.append("field items: random")
    if not args.no_safari:
        randomize_safari(dex, Picker(dex, random.Random(f"{pseed}/safari"), args.legendaries))
        summary.append("safari zone: randomized (similar strength)")
    if not args.no_bug_contest:
        randomize_bug_contest(dex, Picker(dex, random.Random(f"{pseed}/contest"), args.legendaries))
        summary.append("bug contest: Bug-type Pokémon randomized")

    write_run_bin(dex, run.get("starters"), run.get("togepi"), run.get("fossils"), run.get("hidden"),
                  run["name"], run["gender"])
    (GAME / "soullink_seed.txt").write_text("\n".join(summary) + "\n")
    print("\n".join(summary))
    print("Now build the ROM: cd pokeheartgold && make")


if __name__ == "__main__":
    main()
