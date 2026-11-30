"""Smart movesets for trainer Pokémon.

Every trainer Pokémon gets 4 moves picked from what it can learn:
  * damaging moves are scored by power x accuracy, x1.5 with STAB, and
    penalised when they use the Pokémon's weaker attacking stat;
  * the picks favour type coverage (different move types);
  * bosses (leaders, Elite Four, Champion, Rocket) can also use TMs suited to
    their level, get one setup/status move, a held berry and high IVs.
"""
import re
import struct

TYPE_NAMES = ["Normal", "Fighting", "Flying", "Poison", "Ground", "Rock", "Bug", "Ghost", "Steel",
              "???", "Fire", "Water", "Grass", "Electric", "Psychic", "Ice", "Dragon", "Dark"]

# Good non-damaging moves for bosses, best first.
SETUP_MOVES = ["MOVE_DRAGON_DANCE", "MOVE_SWORDS_DANCE", "MOVE_NASTY_PLOT", "MOVE_CALM_MIND", "MOVE_BULK_UP",
               "MOVE_QUIVER_DANCE", "MOVE_ROCK_POLISH", "MOVE_AGILITY"]
STATUS_MOVES = ["MOVE_SPORE", "MOVE_WILL_O_WISP", "MOVE_THUNDER_WAVE", "MOVE_TOXIC", "MOVE_SLEEP_POWDER",
                "MOVE_HYPNOSIS", "MOVE_ROOST", "MOVE_RECOVER", "MOVE_SOFT_BOILED", "MOVE_SLACK_OFF",
                "MOVE_LEECH_SEED", "MOVE_CONFUSE_RAY", "MOVE_STEALTH_ROCK", "MOVE_LIGHT_SCREEN", "MOVE_REFLECT"]
# Damaging moves that are bad in practice (self-KO, two turns, recharge, fixed or random damage).
BAD_MOVES = {"MOVE_SELF_DESTRUCT", "MOVE_EXPLOSION", "MOVE_HYPER_BEAM", "MOVE_GIGA_IMPACT", "MOVE_BLAST_BURN",
             "MOVE_HYDRO_CANNON", "MOVE_FRENZY_PLANT", "MOVE_ROCK_WRECKER", "MOVE_ROAR_OF_TIME",
             "MOVE_SOLAR_BEAM", "MOVE_SKY_ATTACK", "MOVE_SKULL_BASH", "MOVE_RAZOR_WIND", "MOVE_FOCUS_PUNCH",
             "MOVE_DREAM_EATER", "MOVE_SNORE", "MOVE_FUTURE_SIGHT", "MOVE_DOOM_DESIRE", "MOVE_LAST_RESORT",
             "MOVE_BIDE", "MOVE_COUNTER", "MOVE_MIRROR_COAT", "MOVE_METAL_BURST", "MOVE_SONIC_BOOM",
             "MOVE_DRAGON_RAGE", "MOVE_FALSE_SWIPE", "MOVE_FLING", "MOVE_NATURAL_GIFT", "MOVE_SPIT_UP",
             "MOVE_BELCH", "MOVE_SYNCHRONOISE", "MOVE_FEINT", "MOVE_DIG", "MOVE_FLY", "MOVE_DIVE",
             "MOVE_BOUNCE", "MOVE_SHADOW_FORCE", "MOVE_OUTRAGE", "MOVE_THRASH", "MOVE_PETAL_DANCE",
             "MOVE_UPROAR", "MOVE_ROLLOUT", "MOVE_ICE_BALL", "MOVE_FURY_CUTTER", "MOVE_SUPER_FANG",
             "MOVE_PRESENT", "MOVE_MAGNITUDE", "MOVE_ENDEAVOR", "MOVE_FRUSTRATION", "MOVE_RETURN",
             "MOVE_HIDDEN_POWER", "MOVE_TRUMP_CARD", "MOVE_WRING_OUT", "MOVE_CRUSH_GRIP", "MOVE_SNORE"}


def read_narc(path):
    """Return the list of member files of a NARC archive."""
    data = open(path, "rb").read()
    assert data[:4] == b"NARC"
    off = struct.unpack_from("<H", data, 12)[0]
    assert data[off:off + 4] == b"BTAF"
    btaf_size, count = struct.unpack_from("<IH", data, off + 4)
    entries = [struct.unpack_from("<II", data, off + 12 + 8 * i) for i in range(count)]
    btnf = off + btaf_size
    btnf_size = struct.unpack_from("<I", data, btnf + 4)[0]
    gmif = btnf + btnf_size
    assert data[gmif:gmif + 4] == b"GMIF"
    base = gmif + 8
    return [data[base + a:base + b] for a, b in entries]


class MoveData:
    def __init__(self, game):
        self.num_to_const = {}
        self.const_to_num = {}
        for m in re.finditer(r"#define (MOVE_\w+)\s+(\d+)\b", (game / "include/constants/moves.h").read_text()):
            n = int(m.group(2))
            self.num_to_const.setdefault(n, m.group(1))
            self.const_to_num.setdefault(m.group(1), n)
        self.moves = {}
        for n, raw in enumerate(read_narc(game / "files/poketool/waza/waza_tbl.narc")):
            if len(raw) < 8:
                continue
            effect, cls, power, type_, acc, pp = struct.unpack_from("<HBBBBB", raw, 0)
            self.moves[n] = {"class": cls, "power": power, "type": type_, "acc": acc or 100, "effect": effect}
        self.learnsets = []
        for raw in read_narc(game / "files/poketool/personal/wotbl.narc"):
            moves = []
            for (v,) in struct.iter_unpack("<H", raw[: len(raw) // 2 * 2]):
                if v == 0xFFFF:
                    break
                moves.append((v >> 9, v & 0x1FF))
            self.learnsets.append(moves)
        # TM/HM move list from src/item.c
        item_c = (game / "src/item.c").read_text()
        block = item_c[item_c.index("sTMHMMoves"):]
        block = block[: block.index("};")]
        self.tm_moves = [self.const_to_num[m] for m in re.findall(r"(MOVE_\w+)", block) if m in self.const_to_num]


def tm_power_limit(level):
    """Strongest TM a boss may use at this level (no TMs very early)."""
    for lvl, power in ((15, 0), (25, 60), (35, 75), (45, 90)):
        if level < lvl:
            return power
    return 255


class MovesetBuilder:
    def __init__(self, dex, moves, personal):
        self.dex = dex
        self.md = moves
        self.personal = personal

    def candidates(self, species, level, boss):
        learned = {m for lvl, m in self.md.learnsets[species] if lvl <= level}
        if boss:
            p = self.personal[species]
            for tm in p.get("tms", []):
                if 1 <= tm <= len(self.md.tm_moves):
                    m = self.md.tm_moves[tm - 1]
                    info = self.md.moves.get(m, {})
                    limit = tm_power_limit(level)
                    # status TMs (Toxic, Calm Mind...) from level 15, attacks by power
                    if limit and (info.get("class") == 2 or info.get("power", 0) <= limit):
                        learned.add(m)
        return learned

    def score(self, species, move):
        info = self.md.moves.get(move)
        const = self.md.num_to_const.get(move, "")
        if not info or info["class"] == 2 or info["power"] <= 1 or const in BAD_MOVES:
            return 0
        p = self.personal[species]
        types = {t.replace("TYPE_", "").capitalize() for t in p["types"]}
        physical = p["atk"] >= p["spatk"]
        s = info["power"] * info["acc"] / 100
        if TYPE_NAMES[info["type"]] in types:
            s *= 1.5
        if (info["class"] == 0) != physical:
            s *= 0.6
        return s

    def build(self, species, level, boss):
        cands = self.candidates(species, level, boss)
        attacks = sorted((m for m in cands if self.score(species, m) > 0),
                         key=lambda m: self.score(species, m), reverse=True)
        chosen, types = [], set()
        n_attacks = 3 if boss else 4
        # best moves with distinct types first, then fill with the best remaining
        for m in attacks:
            if len(chosen) >= n_attacks:
                break
            t = self.md.moves[m]["type"]
            if t not in types:
                chosen.append(m)
                types.add(t)
        for m in attacks:
            if len(chosen) >= n_attacks:
                break
            if m not in chosen:
                chosen.append(m)
        if boss:
            for name in SETUP_MOVES + STATUS_MOVES:
                num = self.md.const_to_num.get(name)
                if num in cands and num not in chosen:
                    chosen.append(num)
                    break
        if len(chosen) < 4:
            # keep the most recent level-up moves to fill the set
            for lvl, m in reversed(self.md.learnsets[species]):
                if len(chosen) >= 4:
                    break
                if lvl <= level and m not in chosen:
                    chosen.append(m)
        return [self.md.num_to_const[m] for m in chosen[:4]] or ["MOVE_TACKLE"]
