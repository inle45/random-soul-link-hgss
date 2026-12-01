"""Smooth level curve for the level caps of Soul Link.

Each area gets the progression stage (number of Johto badges) at which it is
normally reached. Regular trainers and wild Pokémon that are far below the
level cap of their stage are raised (never lowered), keeping their spread:
  * trainers: best Pokémon at least cap - 7;
  * wild Pokémon: at least cap - 12.
Kanto (after the League) uses the first Kanto cap.
"""
import glob
import json
import re

CAPS = [13, 17, 19, 25, 31, 35, 35, 41, 50, 52]
STAGES = [
    (0, "ROUTE_29 ROUTE_30 ROUTE_31 ROUTE_46 SPROUT_TOWER VIOLET CHERRYGROVE NEW_BARK RUINS_OF_ALPH"),
    (1, "ROUTE_32 UNION_CAVE_1F UNION_CAVE_B1F ROUTE_33 SLOWPOKE_WELL AZALEA"),
    (2, "ILEX ROUTE_34 GOLDENROD_GYM GOLDENROD_CITY"),
    (3, "ROUTE_35 ROUTE_36 NATIONAL_PARK ROUTE_37 BURNED_TOWER ECRUTEAK"),
    (4, "ROUTE_38 ROUTE_39 ROUTE_40 ROUTE_41 CIANWOOD OLIVINE WHIRL"),
    (6, "ROUTE_42 MOUNT_MORTAR ROUTE_43 LAKE_OF_RAGE TEAM_ROCKET MAHOGANY"),
    (7, "ROUTE_44 ICE_PATH RADIO_TOWER GOLDENROD_TUNNEL BLACKTHORN DRAGONS_DEN ROUTE_45 UNION_CAVE_B2F DARK_CAVE BELL_TOWER"),
    (8, "ROUTE_26 ROUTE_27 VICTORY_ROAD TOHJO ROUTE_47 ROUTE_48 CLIFF SS_AQUA"),
]
TRAINER_GAP, WILD_GAP = 7, 12
SKIP_CLASSES = ("LEADER", "ELITE_FOUR", "CHAMPION", "RIVAL", "EXECUTIVE", "ROCKET_BOSS", "PKMN_TRAINER_RED")


def stage(name):
    for s, keys in STAGES:
        if any(k in name for k in keys.split()):
            return s
    return 9


def map_names(game):
    h = (game / "include/constants/maps.h").read_text()
    return {m.group(2): m.group(1) for m in re.finditer(r"#define MAP_(\w+)\s+\d+\s*//\s*MAP_(\w+)", h)}


def scale_trainers(game, data):
    names = map_names(game)
    ids = {m.group(1): int(m.group(2)) for m in
           re.finditer(r"#define (TRAINER_\w+)\s+(\d+)", (game / "include/constants/trainers.h").read_text())}
    where = {}
    for f in glob.glob(str(game / "files/fielddata/eventdata/zone_event/*.json")):
        code = f.rsplit("/", 1)[-1][4:-5]
        for o in json.load(open(f)).get("objects", []):
            s = str(o.get("scriptId", ""))
            if s.startswith("std_trainer(") and s[12:-1] in ids:
                i = ids[s[12:-1]]
                where[i] = min(where.get(i, 9), stage(names.get(code, code)))
    raised = 0
    for i, s in where.items():
        t = data["trainers"][i]
        if not t["party"] or any(k in t["class"] for k in SKIP_CLASSES):
            continue
        top = max(m["level"] for m in t["party"])
        shift = CAPS[s] - TRAINER_GAP - top
        if shift > 0:
            for m in t["party"]:
                m["level"] += shift
            raised += 1
    return raised


def _slots(node):
    if isinstance(node, dict):
        if "level" in node and "species" in node:
            yield node
        for v in node.values():
            yield from _slots(v)
    elif isinstance(node, list):
        for v in node:
            yield from _slots(v)


def _levels(slot):
    def flat(v):
        return [x for w in v.values() for x in flat(w)] if isinstance(v, dict) else [v]
    return flat(slot["level"])


def _shift(v, d):
    return {k: _shift(w, d) for k, w in v.items()} if isinstance(v, dict) else min(100, v + d)


def scale_wild(game, enc):
    names = map_names(game)
    areas = enc[next(iter(enc))] if isinstance(enc, dict) else enc
    raised = 0
    for area in areas:
        floor = CAPS[stage(names.get(area["map"], area["map"]))] - WILD_GAP
        groups = []
        for key, node in area.items():
            if key == "fishing" and isinstance(node, dict):
                groups += list(node.values())  # each rod on its own
            elif isinstance(node, (dict, list)):
                groups.append(node)
        for node in groups:
            slots = list(_slots(node))
            if not slots:
                continue
            shift = floor - max(max(_levels(x)) for x in slots)
            if shift <= 0:
                continue
            for x in slots:
                x["level"] = _shift(x["level"], shift)
            raised += 1
    return raised
