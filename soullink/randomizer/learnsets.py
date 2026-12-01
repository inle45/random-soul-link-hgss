"""Random level-up learnsets that still make sense.

For every Pokémon, each level-up slot keeps its level but gets a new move:
  * mostly STAB attacks, then coverage, sometimes setup/status, a bit of pure chance;
  * the attack split follows the Pokémon (physical vs special attacker, ~80 %);
  * power grows with the level, with a rare strong move early as a surprise;
  * setup only when it fits (Swords Dance for physical, Nasty Plot for special...);
  * recovery moves mostly for bulky Pokémon.
"""
import struct

from movesets import BAD_MOVES, TYPE_NAMES, read_narc

SETUP_PHYS = ["MOVE_SWORDS_DANCE", "MOVE_BULK_UP", "MOVE_DRAGON_DANCE", "MOVE_HONE_CLAWS", "MOVE_CURSE", "MOVE_HOWL"]
SETUP_SPEC = ["MOVE_NASTY_PLOT", "MOVE_CALM_MIND", "MOVE_QUIVER_DANCE", "MOVE_GROWTH", "MOVE_CHARGE"]
SETUP_ANY = ["MOVE_AGILITY", "MOVE_ROCK_POLISH", "MOVE_DOUBLE_TEAM", "MOVE_MINIMIZE"]
RECOVERY = ["MOVE_RECOVER", "MOVE_ROOST", "MOVE_SOFT_BOILED", "MOVE_SLACK_OFF", "MOVE_REST", "MOVE_MILK_DRINK",
            "MOVE_MOONLIGHT", "MOVE_MORNING_SUN", "MOVE_SYNTHESIS", "MOVE_WISH", "MOVE_AQUA_RING", "MOVE_INGRAIN",
            "MOVE_LEECH_SEED"]
STATUS = ["MOVE_THUNDER_WAVE", "MOVE_TOXIC", "MOVE_WILL_O_WISP", "MOVE_SLEEP_POWDER", "MOVE_HYPNOSIS",
          "MOVE_CONFUSE_RAY", "MOVE_STUN_SPORE", "MOVE_POISON_POWDER", "MOVE_YAWN", "MOVE_GLARE", "MOVE_SING",
          "MOVE_REFLECT", "MOVE_LIGHT_SCREEN", "MOVE_PROTECT", "MOVE_SUBSTITUTE", "MOVE_SAFEGUARD",
          "MOVE_GROWL", "MOVE_LEER", "MOVE_TAIL_WHIP", "MOVE_SCREECH", "MOVE_SAND_ATTACK", "MOVE_SMOKESCREEN",
          "MOVE_STRING_SHOT", "MOVE_SWEET_SCENT", "MOVE_CHARM", "MOVE_SCARY_FACE", "MOVE_TAUNT", "MOVE_ENCORE"]
NEVER = {"MOVE_STRUGGLE", "MOVE_SKETCH", "MOVE_CHATTER", "MOVE_NONE"}
MAX_MOVE = 467  # last Gen 4 move


def randomize_learnsets(game, dex, md, personal, rng, path):
    narc = game / path
    data = bytearray(narc.read_bytes())
    off = struct.unpack_from("<H", data, 12)[0]
    btaf_size, count = struct.unpack_from("<IH", data, off + 4)
    entries = [struct.unpack_from("<II", data, off + 12 + 8 * i) for i in range(count)]
    btnf = off + btaf_size
    base = btnf + struct.unpack_from("<I", data, btnf + 4)[0] + 8

    attacks, status = [], []
    for num, info in md.moves.items():
        const = md.num_to_const.get(num, "")
        if not (1 <= num <= MAX_MOVE) or const in NEVER:
            continue
        if info["class"] == 2:
            status.append(num)
        elif info["power"] > 1 and const not in BAD_MOVES:
            attacks.append(num)
    n = {name: md.const_to_num.get(name) for name in SETUP_PHYS + SETUP_SPEC + SETUP_ANY + RECOVERY + STATUS}
    pick = lambda names: [n[x] for x in names if n.get(x)]

    for species, (a, b) in enumerate(entries):
        if not (1 <= species <= 493):
            continue
        p = personal[species]
        types = {t.replace("TYPE_", "").capitalize() for t in p["types"]}
        physical = p["atk"] >= p["spatk"]
        clear_split = abs(p["atk"] - p["spatk"]) >= 15
        bulky = (p["hp"] + p["def"] + p["spdef"]) / 3 >= (p["atk"] + p["spatk"] + p["speed"]) / 3 * 1.05
        m = base + a
        slots = []
        for i in range((b - a) // 2):
            v = struct.unpack_from("<H", data, m + 2 * i)[0]
            if v == 0xFFFF:
                break
            slots.append((i, v >> 9))
        used, has_attack_lv1 = set(), False
        for i, level in slots:
            cap = min(120, max(40, 35 + level * 1.5))
            if rng.random() < 0.08:
                cap += 40  # surprise: a strong move early
            r = rng.random()
            if level <= 1 and not has_attack_lv1:
                r = 0  # the first move is always an attack

            def attack(stab):
                want_cls = 0 if physical else 1
                cands = [x for x in attacks if x not in used
                         and md.moves[x]["power"] <= cap and md.moves[x]["power"] >= cap * 0.45
                         and ((TYPE_NAMES[md.moves[x]["type"]] in types) == stab)]
                if level <= 1:
                    cands = [x for x in cands if md.moves[x]["power"] <= 50] or cands
                same = [x for x in cands if md.moves[x]["class"] == want_cls]
                if same and (rng.random() < (0.85 if clear_split else 0.6)):
                    cands = same
                return rng.choice(cands) if cands else None

            move = None
            if r < 0.55:
                move = attack(True) or attack(False)
            elif r < 0.77:
                move = attack(False) or attack(True)
            elif r < 0.90:
                pool = pick(SETUP_ANY) + pick(SETUP_PHYS if physical else SETUP_SPEC) * 2 + pick(STATUS)
                if bulky:
                    pool += pick(RECOVERY) * 2
                pool = [x for x in pool if x not in used]
                move = rng.choice(pool) if pool else None
            else:  # pure chance
                cands = [x for x in attacks + status if x not in used and md.moves[x]["power"] <= cap + 20]
                move = rng.choice(cands) if cands else None
            if move is None:
                move = attack(True) or attack(False)
            if move is None:
                continue
            used.add(move)
            if md.moves[move]["class"] != 2 and level <= 1:
                has_attack_lv1 = True
            struct.pack_into("<H", data, m + 2 * i, (level << 9) | move)
    narc.write_bytes(bytes(data))
