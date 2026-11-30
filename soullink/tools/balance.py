#!/usr/bin/env python3
"""Balance pass: make more Pokémon viable, especially final evolutions.

Always starts from the ORIGINAL personal data (taken from the pokeheartgold
import commit), so running it twice gives the same result.

  * Final evolutions whose base stat total (BST) is low get points added,
    mostly to their best stats so they keep their identity:
      - last stage of a 3-stage line -> at least 500
      - last stage of a 2-stage line -> at least 480
      - Pokémon that do not evolve   -> at least 470
    Legendaries and gimmick Pokémon are left alone.
  * Useless abilities of some final evolutions are replaced (ideas taken
    from later generations' hidden abilities).

Writes pokeheartgold/files/poketool/personal/personal.json and
soullink/BALANCE.md (the list of changes).
"""
import json
import re
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
GAME = REPO / "pokeheartgold"
PERSONAL = "pokeheartgold/files/poketool/personal/personal.json"
ORIGINAL_COMMIT = "57153d0"  # "Import pret/pokeheartgold"

STATS = ["hp", "atk", "def", "spatk", "spdef", "speed"]
STAT_FR = {"hp": "PV", "atk": "Atq", "def": "Déf", "spatk": "AtqS", "spdef": "DéfS", "speed": "Vit"}
STAT_CAP = 150

LEGENDARY = {144, 145, 146, 150, 151, 243, 244, 245, 249, 250, 251,
             377, 378, 379, 380, 381, 382, 383, 384, 385, 386,
             480, 481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493}
SKIP = {132, 201, 202, 235, 292, 351}  # Ditto, Unown, Wobbuffet, Smeargle, Shedinja, Castform

ABILITIES = {
    "BUTTERFREE": ["COMPOUNDEYES", "TINTED_LENS"],
    "BEEDRILL": ["SWARM", "SNIPER"],
    "RATICATE": ["GUTS", "HUSTLE"],
    "FEAROW": ["KEEN_EYE", "SNIPER"],
    "FARFETCHD": ["SUPER_LUCK", "INNER_FOCUS"],
    "DODRIO": ["EARLY_BIRD", "RECKLESS"],
    "SEAKING": ["SWIFT_SWIM", "LIGHTNINGROD"],
    "FURRET": ["TECHNICIAN", "KEEN_EYE"],
    "NOCTOWL": ["INSOMNIA", "TINTED_LENS"],
    "LEDIAN": ["IRON_FIST", "EARLY_BIRD"],
    "ARIADOS": ["SWARM", "SNIPER"],
    "DUNSPARCE": ["SERENE_GRACE", "SERENE_GRACE"],
    "LINOONE": ["QUICK_FEET", "GLUTTONY"],
    "BEAUTIFLY": ["SWARM", "TINTED_LENS"],
    "DUSTOX": ["SHIELD_DUST", "COMPOUNDEYES"],
    "DELCATTY": ["CUTE_CHARM", "SCRAPPY"],
    "VOLBEAT": ["SWARM", "TINTED_LENS"],
    "ILLUMISE": ["TINTED_LENS", "SWARM"],
    "SPINDA": ["TECHNICIAN", "TANGLED_FEET"],
    "LUVDISC": ["SWIFT_SWIM", "HYDRATION"],
    "PLUSLE": ["PLUS", "LIGHTNINGROD"],
    "MINUN": ["MINUS", "VOLT_ABSORB"],
    "KRICKETUNE": ["SWARM", "TECHNICIAN"],
    "PACHIRISU": ["VOLT_ABSORB", "VOLT_ABSORB"],
    "MOTHIM": ["SWARM", "TINTED_LENS"],
    "CHATOT": ["KEEN_EYE", "SERENE_GRACE"],
}


def load_original():
    raw = subprocess.check_output(["git", "show", f"{ORIGINAL_COMMIT}:{PERSONAL}"], cwd=REPO)
    return json.loads(raw)


def species_numbers():
    nums = {}
    for m in re.finditer(r"#define (SPECIES_\w+)\s+(\d+)\b", (GAME / "include/constants/species.h").read_text()):
        n = int(m.group(2))
        if 1 <= n <= 493:
            nums.setdefault(m.group(1), n)
    return nums


def evolution_info(nums):
    evos, prevo = {}, {}
    data = json.loads((GAME / "files/poketool/personal/evo.json").read_text())
    for e in data["evoTable"]:
        base = nums.get(e["baseSpecies"])
        for v in e.get("evos", []):
            t = nums.get(v.get("target"))
            if base and t and t != base:
                evos.setdefault(base, set()).add(t)
                prevo.setdefault(t, base)
    return evos, prevo


def line_length(n, prevo, evos):
    depth = 1
    while n in prevo:
        n = prevo[n]
        depth += 1
    return depth


def main():
    abilities_h = (GAME / "include/constants/abilities.h").read_text()
    data = load_original()
    stats = data["baseStats"]
    nums = species_numbers()
    evos, prevo = evolution_info(nums)

    lines = ["# Équilibrage", "",
             "Changements appliqués par `soullink/tools/balance.py` (par rapport au jeu d'origine).", "",
             "| Pokémon | Total | Stats ajoutées | Talents |", "|---|---|---|---|"]
    changed = 0
    for n in range(1, 494):
        s = stats[n]
        if n in LEGENDARY or n in SKIP or n in evos:
            continue  # only final evolutions / Pokémon that do not evolve
        stages = line_length(n, prevo, evos)
        target = {1: 470, 2: 480}.get(stages, 500)
        bst = sum(s[k] for k in STATS)
        added = {}
        if target - bst >= 10:
            deficit = target - bst
            weights = {k: s[k] ** 1.5 for k in STATS if s[k] < STAT_CAP}
            total_w = sum(weights.values())
            # largest remainder rounding so the total is exactly the target
            raw = {k: deficit * w / total_w for k, w in weights.items()}
            adds = {k: int(v) for k, v in raw.items()}
            for k in sorted(raw, key=lambda k: raw[k] - adds[k], reverse=True)[:deficit - sum(adds.values())]:
                adds[k] += 1
            for k, add in adds.items():
                add = min(add, STAT_CAP - s[k])
                if add:
                    s[k] += add
                    added[k] = add
        new_abilities = None
        if s["species"] in ABILITIES:
            new_abilities = ["ABILITY_" + a for a in ABILITIES[s["species"]]]
            for a in new_abilities:
                if not re.search(rf"#define {a}\b", abilities_h):
                    raise SystemExit(f"unknown ability {a}")
            if new_abilities == s["abilities"]:
                new_abilities = None
            else:
                s["abilities"] = new_abilities
        if added or new_abilities:
            changed += 1
            name = s["species"].capitalize()
            stat_txt = ", ".join(f"+{v} {STAT_FR[k]}" for k, v in added.items()) or "—"
            ab_txt = " / ".join(a[8:].replace("_", " ").title() for a in new_abilities) if new_abilities else "—"
            lines.append(f"| {name} | {bst} → {sum(s[k] for k in STATS)} | {stat_txt} | {ab_txt} |")

    (GAME / "files/poketool/personal/personal.json").write_text(json.dumps(data, indent=2) + "\n")
    (REPO / "soullink/BALANCE.md").write_text("\n".join(lines) + "\n")
    print(f"{changed} Pokémon changed")


if __name__ == "__main__":
    main()
