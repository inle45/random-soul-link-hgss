""""Gacha" pass: static encounters, gift Pokémon and in-game trades.

* static encounters (legendaries, Snorlax, Sudowoodo, red Gyarados, the
  Electrode traps, Ho-Oh/Lugia, Latios/Latias...): legendaries stay
  legendary-tier (a random legendary or a big Pokémon), the others are a
  gacha roll.
* gift Pokémon (Kanto/Hoenn starters, Eevee, Tyrogue, Dratini, Tentacool,
  Sinjoh legendaries, Game Corner prizes, Primo's and Mr. Pokémon's Eggs):
  gacha roll (Eggs only give first-stage Pokémon).
* in-game trades: the NPC gives a gacha Pokémon and accepts ANY Pokémon of
  the party (not an Egg). The dialogue is rewritten to match.

Gacha roll: 4% legendary (jackpot), 16% strong (base stats >= 500), 35%
good (>= 420), 45% anything.
"""
import json
import re
import struct

SCR = "files/fielddata/script/scr_seq/"
MSG = "files/msgdata/msg/"
TRADE_NARC = "files/a/1/1/2"
TOGEPI_SRC = "src/field/scrcmd_pokemon_misc.c"

# script file -> message bank whose text is rewritten (None: shared bank, left alone)
SCRIPTS = {
    "scr_seq_0005_D01R0101.s": "msg_0047_D01R0101",
    "scr_seq_0011_D03R0103.s": None,
    "scr_seq_0014_D11R0105.s": None,
    "scr_seq_0021_D17R0110.s": "msg_0058_D17R0110",
    "scr_seq_0024_D18R0102.s": "msg_0061_D18R0102",
    "scr_seq_0058_D25R0103.s": "msg_0089_D25R0103",
    "scr_seq_0090_D35R0103.s": "msg_0113_D35R0103",
    "scr_seq_0098_D38R0104.s": "msg_0121_D38R0104",
    "scr_seq_0104_D40R0107.s": "msg_0125_D40R0107",
    "scr_seq_0106_D41R0105.s": None,
    "scr_seq_0112_D44R0103.s": "msg_0130_D44R0103",
    "scr_seq_0131_D51R0201.s": "msg_0146_D51R0201",
    "scr_seq_0133_D52R0101.s": "msg_0148_D52R0101",
    "scr_seq_0134_D52R0102.s": "msg_0149_D52R0102",
    "scr_seq_0135_D52R0103.s": "msg_0150_D52R0103",
    "scr_seq_0191_R10.s": "msg_0341_R10",
    "scr_seq_0195_R10R0201.s": "msg_0344_R10R0201",
    "scr_seq_0196_R10R0202.s": "msg_0345_R10R0202",
    "scr_seq_0197_R11.s": "msg_0346_R11",
    "scr_seq_0199_R12.s": "msg_0348_R12",
    "scr_seq_0216_R25.s": "msg_0363_R25",
    "scr_seq_0230_R31.s": "msg_0378_R31",
    "scr_seq_0241_R35R0101.s": "msg_0388_R35R0101",
    "scr_seq_0243_R36.s": "msg_0390_R36",
    "scr_seq_0740_T01R0301.s": "msg_0451_T01R0301",
    "scr_seq_0750_T03.s": "msg_0460_T03",
    "scr_seq_0753_T03PC0101.s": "msg_0463_T03PC0101",
    "scr_seq_0804_T07R0501.s": "msg_0509_T07R0501",
    "scr_seq_0834_T11R0601.s": "msg_0535_T11R0601",
    "scr_seq_0837_T11R0701.s": "msg_0537_T11R0701",
    "scr_seq_0860_T22PC0101.s": "msg_0559_T22PC0101",
    "scr_seq_0864_T22R0601.s": "msg_0562_T22R0601",
    "scr_seq_0878_T24PC0101.s": "msg_0575_T24PC0101",
    "scr_seq_0880_T24R0201.s": "msg_0576_T24R0201",
    "scr_seq_0892_T25R0401.s": "msg_0586_T25R0401",
    "scr_seq_0903_T25R1005.s": "msg_0596_T25R1005",
    "scr_seq_0906_T25R1101.s": "msg_0599_T25R1101",
    "scr_seq_0910_T25SP0101.s": "msg_0603_T25SP0101",
    "scr_seq_0913_T26GYM0101.s": "msg_0606_T26GYM0101",
    "scr_seq_0916_T26R0301.s": "msg_0608_T26R0301",
    "scr_seq_0938_T29.s": "msg_0626_T29",
    "scr_seq_0947_T30R0301.s": "msg_0634_T30R0301",
}

# Species given as plain numbers in scripts: (file, command prefix, species numbers, kind)
NUMERIC = [
    ("scr_seq_0021_D17R0110.s", ["SetVar VAR_TEMP_x400A"], [250], "static"),          # Ho-Oh
    ("scr_seq_0104_D40R0107.s", ["SetVar VAR_TEMP_x400A"], [249], "static"),          # Lugia
    ("scr_seq_0740_T01R0301.s", ["SetVar VAR_SPECIAL_x8004"], [1, 4, 7], "gift"),     # Kanto starters
    ("scr_seq_0837_T11R0701.s", ["SetVar VAR_SPECIAL_x8004"], [252, 255, 258], "gift"),  # Hoenn starters
    ("scr_seq_0804_T07R0501.s", ["SetOrCopyVar VAR_TEMP_x4002", "Compare VAR_TEMP_x4002"], [122, 133, 137], "gift"),
    ("scr_seq_0906_T25R1101.s", ["SetOrCopyVar VAR_TEMP_x4002", "Compare VAR_TEMP_x4002"], [63, 23, 147, 27], "gift"),
    ("scr_seq_0910_T25SP0101.s", ["SetOrCopyVar VAR_TEMP_x4002", "Compare VAR_TEMP_x4002"], [63, 23, 147, 27], "gift"),
]

# trade number -> script files whose message bank talks about it
TRADE_SCRIPTS = {
    0: ["scr_seq_0864_T22R0601.s"], 1: ["scr_seq_0903_T25R1005.s"], 2: ["scr_seq_0916_T26R0301.s"],
    3: ["scr_seq_0947_T30R0301.s"], 5: ["scr_seq_0913_T26GYM0101.s"],
    6: ["scr_seq_0880_T24R0201.s"], 7: ["scr_seq_0241_R35R0101.s", "scr_seq_0230_R31.s"],
    8: ["scr_seq_0195_R10R0201.s", "scr_seq_0196_R10R0202.s"], 9: ["scr_seq_0753_T03PC0101.s"],
    10: ["scr_seq_0834_T11R0601.s"], 11: ["scr_seq_0005_D01R0101.s"], 12: ["scr_seq_0837_T11R0701.s"],
}
LOAN_TRADES = {6, 7}  # lent and given back: the NPC asks for its own Pokémon

# Game Corner prize counters: free mystery Pokémon, one per counter.
# script -> (message bank, zone flag (SOULLINK_ZONE_FLAG_BASE + mapsec), menu labels, confirm message)
ZONE_FLAG_BASE = 0x850
CASINOS = {
    "scr_seq_0910_T25SP0101.s": ("msg_0603_T25SP0101", ZONE_FLAG_BASE + 102,  # MAPSEC_GAME_CORNER
                                 {24: "A", 25: "B", 27: "B", 26: "C"}, 7),
    "scr_seq_0804_T07R0501.s": ("msg_0509_T07R0501", ZONE_FLAG_BASE + 99,     # MAPSEC_FOREIGN_BUILDING
                                {33: "A", 34: "B", 35: "C"}, 16),
}
MYSTERY = "MYSTERY"       # casino prizes, replaced word for word
TRADE_MYSTERY = "surprise"  # "Want to trade it for my surprise?" (fits the text box)

MANAGED_FILES = [SCR + f for f in SCRIPTS] + [MSG + m + ".json" for m in SCRIPTS.values() if m] \
    + [TRADE_NARC, TOGEPI_SRC]

def _set_msg(entries, idx, text):
    entries[idx]["en_US"] = text


def mystery_casinos(game):
    """Prize Pokémon cost 0 coins, their species is hidden, only one per counter."""
    for script, (bank, flag, labels, confirm) in CASINOS.items():
        path = game / MSG / (bank + ".json")
        data = json.loads(path.read_text(encoding="utf-8"))
        msgs = data["messages"]
        for idx, letter in labels.items():
            _set_msg(msgs, idx, f"MYSTERY BALL {letter}{{CURSOR_X 103}}0 Coins")
        _set_msg(msgs, confirm, ["Take this mystery Pokémon?\n", "You can only pick one! {YESNO 0}"])
        for e in msgs:  # Celadon: "I wanted PORYGON, but I was short by 100 Coins..."
            t = e.get("en_US")
            t = "".join(t) if isinstance(t, list) else (t or "")
            if t.startswith("I wanted MYSTERY"):
                e["en_US"] = "I already took my mystery Pokémon...\nI want another one!"
        new_id = len(msgs)
        msgs.append({"id": f"{bank}_{new_id:05d}",
                     "en_US": ["You already got your mystery\n", "Pokémon here. One per trainer!"]})
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

        spath = game / SCR / script
        lines = spath.read_text().split("\n")
        start = next(i for i, l in enumerate(lines) if "SetOrCopyVar VAR_TEMP_x4002" in l)
        give = next(i for i, l in enumerate(lines) if "GiveMon VAR_TEMP_x4002" in l)
        end = next(i for i in range(give, len(lines)) if "ScrCmd_118" in lines[i])
        for i in range(start, end):
            lines[i] = re.sub(r"(Compare VAR_SPECIAL_x8006, )\d+", r"\g<1>0", lines[i])
            lines[i] = re.sub(r"(TakeCoins )\d+", r"\g<1>0", lines[i])
        lines.insert(give + 1, f"\tSetFlag {flag}")
        party = next(i for i in range(start, give) if "GetPartyCount VAR_SPECIAL_x8005" in lines[i])
        back = next(re.search(r"GoTo (_\w+)", lines[i]).group(1) for i in range(party, give)
                    if re.match(r"\s*GoTo _", lines[i]))
        lines.insert(party, "\tGoToIfSet {}, _SL_mystery_taken".format(flag))
        lines += ["", "_SL_mystery_taken:", f"\tNPCMsg {bank}_{new_id:05d}", "\tWaitButton",
                  "\tCloseMsg", f"\tGoTo {back}", "\t.balign 4, 0", ""]
        spath.write_text("\n".join(lines))


GIFT_CMD = re.compile(r"^(\s*)(GiveMon|GiveEgg|WildBattle\w*) (SPECIES_\w+)(.*)$")


class Gacha:
    def __init__(self, dex, rng, legendary_dex, banned_dex):
        self.dex, self.rng = dex, rng
        self.legend = sorted(n for n in legendary_dex if n not in banned_dex)
        self.pool = [n for n in range(1, 494) if n not in banned_dex and n not in legendary_dex]
        self.basic = [n for n in self.pool if n not in dex.prevo]
        self.used = set()

    def final_bst(self, n):
        best, todo = self.dex.bst[n], [n]
        while todo:
            for t in self.dex.evos.get(todo.pop(), []):
                best = max(best, self.dex.bst[t])
                todo.append(t)
        return best

    def _pick(self, cands):
        fresh = [n for n in cands if n not in self.used] or cands
        n = self.rng.choice(fresh)
        self.used.add(n)
        return n

    def roll(self, basic=False):
        r = self.rng.random()
        pool = self.basic if basic else self.pool
        power = self.final_bst if basic else (lambda n: self.dex.bst[n])
        if r < 0.04 and not basic:
            return self._pick(self.legend)
        if r < 0.20:
            return self._pick([n for n in pool if power(n) >= 500])
        if r < 0.55:
            return self._pick([n for n in pool if power(n) >= 420])
        return self._pick(pool)

    def static(self, orig):
        if orig in self.legend:
            if self.rng.random() < 0.75:
                return self._pick(self.legend)
            return self._pick([n for n in self.pool if self.dex.bst[n] >= 520])
        return self.roll()


def _msg_text(entry):
    t = entry.get("en_US")
    return t


def rewrite_bank(game, bank, replacements, ask_names=()):
    """Replace species names in one message bank. replacements: OLD NAME -> NEW NAME."""
    path = game / MSG / (bank + ".json")
    data = json.loads(path.read_text(encoding="utf-8"))

    def fix(s):
        for old in ask_names:
            s = re.sub(r"\b([Yy]our|[Mm]y|[Tt]hat|[Tt]he) " + re.escape(old) + r"(?![A-Za-z])[㊛㊚]?", r"\1 Pokémon", s)
            s = re.sub(r"(^|[\n\r\f] ?)" + re.escape(old) + r"(?![A-Za-z])[㊛㊚]?", r"\1A Pokémon", s)
            s = re.sub(r"\b(a|an) " + re.escape(old) + r"(?![A-Za-z])[㊛㊚]?", "a Pokémon", s)
            s = re.sub(r"\b" + re.escape(old) + r"(?![A-Za-z])[㊛㊚]?", "a Pokémon", s)
        for old, new in replacements.items():
            s = re.sub(r"\b(a|an) " + re.escape(old) + r"(?![A-Za-z])",
                       lambda m: ("an " if new[0] in "AEIOU" else "a ") + new, s)
            s = re.sub(r"\b" + re.escape(old) + r"(?![A-Za-z])", new, s)
        return s.replace("seen a Pokémon called a Pokémon?", "seen any rare Pokémon?")

    for entry in data["messages"]:
        t = entry.get("en_US")
        if isinstance(t, str):
            entry["en_US"] = fix(t)
        elif isinstance(t, list):
            entry["en_US"] = [fix(x) for x in t]
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def randomize_gacha(game, dex, gacha, do_statics=True, do_gifts=True, do_trades=True):
    lines_out = []
    static_map, gift_map = {}, {}
    per_bank = {}  # bank -> {old name: new name}

    def mapped(kind, orig, egg=False):
        table = static_map if kind == "static" else gift_map
        key = (orig, egg)
        if key not in table:
            new = orig
            for _ in range(20):  # never "Latios -> Latios"
                new = gacha.static(orig) if kind == "static" else gacha.roll(basic=egg)
                if new != orig:
                    break
            table[key] = new
        return table[key]

    def note(script, old, new):
        bank = SCRIPTS.get(script)
        if bank:
            per_bank.setdefault(bank, {})[dex.names[old]] = dex.names[new]

    # 1. commands with a SPECIES_ constant
    for script in SCRIPTS:
        path = game / SCR / script
        src = path.read_text().split("\n")
        local = {}  # SPECIES_X -> SPECIES_Y for the other commands of this file
        changed = False
        for i, line in enumerate(src):
            m = GIFT_CMD.match(line)
            if not m:
                continue
            cmd, const = m.group(2), m.group(3)
            orig = dex.num(const)
            if orig is None:
                continue
            kind = "static" if cmd.startswith("WildBattle") else "gift"
            if (kind == "static" and not do_statics) or (kind == "gift" and not do_gifts):
                continue
            new = mapped(kind, orig, egg=(cmd == "GiveEgg"))
            rest = m.group(4)
            if cmd == "GiveMon":  # level, item, form, ability, result: drop forms/abilities (Giratina-O)
                args = [a.strip() for a in rest.lstrip(",").split(",")]
                if len(args) == 5:
                    args[2], args[3] = "0", "0"
                    rest = ", " + ", ".join(args)
            src[i] = f"{m.group(1)}{cmd} {dex.const(new)}{rest}"
            local[const] = dex.const(new)
            note(script, orig, new)
            lines_out.append(f"{kind}: {dex.names[orig]} -> {dex.names[new]} ({script})")
            changed = True
        if local:  # cries, pictures, species checks of the same event (one pass: no chains)
            pat = re.compile(r"\b(" + "|".join(map(re.escape, local)) + r")\b")
            for i, line in enumerate(src):
                if not GIFT_CMD.match(line):
                    src[i] = pat.sub(lambda m: local[m.group(1)], line)
        if changed:
            path.write_text("\n".join(src))

    # 2. species given as numbers (starters, Game Corner prizes, Ho-Oh/Lugia)
    for script, prefixes, nums, kind in NUMERIC:
        if (kind == "static" and not do_statics) or (kind == "gift" and not do_gifts):
            continue
        path = game / SCR / script
        text = path.read_text()
        nmap = {num: mapped(kind, num) for num in nums}
        for p in prefixes:
            text = re.sub(r"(^[ \t]*" + re.escape(p) + r", )(\d+)([ \t]*)$",
                          lambda m: m.group(1) + str(nmap.get(int(m.group(2)), m.group(2))) + m.group(3),
                          text, flags=re.M)
        cmap = {dex.const(o): dex.const(n) for o, n in nmap.items()}
        text = re.sub(r"\b(" + "|".join(cmap) + r")\b", lambda m: cmap[m.group(1)], text)
        for num, new in nmap.items():
            if script in CASINOS:  # the prize stays a secret
                per_bank.setdefault(SCRIPTS[script], {})[dex.names[num]] = MYSTERY
            else:
                note(script, num, new)
            lines_out.append(f"{kind}: {dex.names[num]} -> {dex.names[new]} ({script})")
        path.write_text(text)

    # Latios / Latias (SetVar with a constant)
    if do_statics:
        path = game / SCR / "scr_seq_0750_T03.s"
        text = path.read_text()
        for const in ("SPECIES_LATIOS", "SPECIES_LATIAS"):
            num = dex.num(const)
            new = mapped("static", num)
            text = re.sub(r"(SetVar VAR_TEMP_x400A, )" + const + r"\b", r"\g<1>" + dex.const(new), text)
            note("scr_seq_0750_T03.s", num, new)
            lines_out.append(f"static: {dex.names[num]} -> {dex.names[new]} (scr_seq_0750_T03.s)")
        path.write_text(text)

    # Mr. Pokémon's Egg (Togepi)
    if do_gifts:
        path = game / TOGEPI_SRC
        text = path.read_text()
        new = mapped("gift", dex.num("SPECIES_TOGEPI"), egg=True)
        text = text.replace("SetEggStats(mon, SPECIES_TOGEPI,", f"SetEggStats(mon, {dex.const(new)},")
        path.write_text(text)
        lines_out.append(f"gift: Togepi Egg -> {dex.names[new]} Egg")

    # 3. in-game trades
    if do_trades:
        narc_path = game / TRADE_NARC
        data = bytearray(narc_path.read_bytes())
        off = struct.unpack_from("<H", data, 12)[0]
        btaf_size, count = struct.unpack_from("<IH", data, off + 4)
        entries = [struct.unpack_from("<II", data, off + 12 + 8 * i) for i in range(count)]
        btnf = off + btaf_size
        gmif = btnf + struct.unpack_from("<I", data, btnf + 4)[0]
        base = gmif + 8
        for n, (a, b) in enumerate(entries):
            give_old = struct.unpack_from("<i", data, base + a)[0]
            ask_old = struct.unpack_from("<i", data, base + a + 0x4C)[0]
            new = gacha.roll()
            struct.pack_into("<i", data, base + a, new)
            if n in LOAN_TRADES:
                struct.pack_into("<i", data, base + a + 0x4C, new)
            for script in TRADE_SCRIPTS.get(n, []):
                bank = SCRIPTS[script]
                repl = per_bank.setdefault(bank, {})
                repl[dex.names[give_old]] = dex.names[new] if n in LOAN_TRADES else TRADE_MYSTERY
                if n not in LOAN_TRADES and ask_old != give_old:
                    per_bank.setdefault("__ask__" + bank, {})[dex.names[ask_old]] = True
            lines_out.append(f"trade {n}: gives {dex.names[new]} (was {dex.names[give_old]}), accepts any Pokémon")
        narc_path.write_bytes(bytes(data))

        # accept any (non-Egg) Pokémon
        for script in {s for v in TRADE_SCRIPTS.values() for s in v}:
            path = game / SCR / script
            text = path.read_text()
            text = re.sub(
                r"NPCTradeGetReqSpecies VAR_SPECIAL_RESULT\n(\s*)Compare VAR_SPECIAL_x8005, VAR_SPECIAL_RESULT\n(\s*)GoToIfNe (\w+)",
                r"CopyVar VAR_SPECIAL_RESULT, VAR_SPECIAL_x8005\n\1Compare VAR_SPECIAL_x8005, 0\n\2GoToIfEq \3",
                text)
            # Dodrio trade wanted a female Dragonair
            text = text.replace("MonGetGender VAR_SPECIAL_x8004, VAR_SPECIAL_x8006",
                                "SetVar VAR_SPECIAL_x8006, 1")
            path.write_text(text)

    # 4. dialogue
    for bank, repl in list(per_bank.items()):
        if bank.startswith("__ask__"):
            continue
        asks = [n for n in per_bank.get("__ask__" + bank, {}) if n not in repl]
        rewrite_bank(game, bank, repl, asks)
    for bank in [b for b in per_bank if b.startswith("__ask__")]:
        real = bank[len("__ask__"):]
        if real not in per_bank:
            rewrite_bank(game, real, {}, list(per_bank[bank]))
    if do_gifts:
        mystery_casinos(game)
        lines_out.append("game corners: free mystery Pokémon, one per counter (own zone)")
    return lines_out
