#!/usr/bin/env python3
"""Build the Soul Link base ROM patch and the pool of runs used by the web app.

  vanilla.nds --base.bps--> Soul Link base ROM (the code) + pool/runN.slpk (data)

A run pack (runpack.py) only holds the randomized data files of a run, so it
stays valid when the game code changes: after a code change, only the base
has to be rebuilt (--base-only). The script checks every run against the new
base and rebuilds the few whose source data files changed (--fix).

usage:
  build_pool.py <vanilla.nds> --count 20 [--start 1]   build runs start..start+count-1
  build_pool.py <vanilla.nds> --base-only [--fix]      new base; check (and fix) the runs
"""
import argparse
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_bps  # noqa: E402
import runpack  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
GAME = REPO / "pokeheartgold"
PATCHES = REPO / "docs" / "patches"
POOL = PATCHES / "pool"
ROM = GAME / "build/heartgold.us/pokeheartgold.us.nds"
RUN_BIN = GAME / "files/soullink/run.bin"


def run(cmd, **kw):
    print("+", " ".join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], check=True, **kw)


def build(rand_args):
    run([sys.executable, REPO / "soullink/randomizer/randomize.py"] + rand_args)
    run(["make", "-j8"], cwd=GAME, stdout=subprocess.DEVNULL)
    return ROM.read_bytes()


def run_args(pool_cfg, k):
    variant = next((v for v in pool_cfg.get("variants", []) if k % v["every"] == 0), None)
    args = ["--seed", f"{pool_cfg['seedPrefix']}-{k}"] + pool_cfg.get("args", []) + (variant["args"] if variant else [])
    return args, variant


def build_run(pool_cfg, base, k, players):
    """One pack per player: same trainers/gifts (run seed), own wild Pokémon and starters."""
    args, variant = run_args(pool_cfg, k)
    packs, starters = {}, {}
    for who in players:
        rom = build(args + ["--player-seed", f"{args[1]}-{who.lower()}"])
        pack = runpack.make(base, rom)
        name = f"pool/run{k}-{who.lower()}.slpk"
        (PATCHES / name).write_bytes(pack)
        packs[who] = name
        summary = (GAME / "soullink_seed.txt").read_text()
        line = next((l.split(":", 1)[1].strip() for l in summary.splitlines() if l.startswith("starters:")), "")
        starters[who] = [s.strip().capitalize() for s in line.split(",") if s.strip()]
        print(f"pool run {k} {who}: {len(pack)} bytes", flush=True)
    return {"id": k, "pack": packs[players[0]], "packs": packs, "seed": args[1], "label": variant["label"] if variant else "", "starters": starters}


def write_manifest(vanilla_sha, config, base_info, entries):
    manifest = {
        "version": str(int(time.time())),
        "vanillaSha1": vanilla_sha,
        "romSize": 134217728,
        "players": config["players"],
        "base": base_info,
        "pool": [entries[k] for k in sorted(entries)],
        "eventChance": config.get("eventChance", {}),
    }
    (PATCHES / "manifest.json").write_text(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("vanilla")
    ap.add_argument("--count", type=int, default=0)
    ap.add_argument("--start", type=int, default=0, help="first run id (default: after the existing ones)")
    ap.add_argument("--base-only", action="store_true")
    ap.add_argument("--fix", action="store_true", help="rebuild the runs made obsolete by the new base")
    args = ap.parse_args()

    config = json.loads((REPO / "soullink/runs.json").read_text())
    pool_cfg = config["pool"]
    old = json.loads((PATCHES / "manifest.json").read_text()) if (PATCHES / "manifest.json").exists() else {}
    vanilla = Path(args.vanilla).read_bytes()
    vanilla_sha = hashlib.sha1(vanilla).hexdigest()
    POOL.mkdir(parents=True, exist_ok=True)

    # 1. base ROM: the code, vanilla data
    base = build(["--restore"])
    files = runpack.rom_files(base)
    run_bin = RUN_BIN.read_bytes()
    run_bin_id = next(i for i, (a, b) in enumerate(files) if base[a:b] == run_bin)
    version = hashlib.sha1(base).hexdigest()[:12]
    if old.get("base", {}).get("version") != version or not (PATCHES / "base.bps").exists():
        (PATCHES / "base.bps").write_bytes(make_bps.make(vanilla, base))
        print(f"new base {version}: {(PATCHES / 'base.bps').stat().st_size} bytes", flush=True)
    base_info = {"patch": "base.bps", "version": version, "runBinId": run_bin_id}

    # 2. existing runs still valid with this base?
    entries, obsolete = {}, []
    for e in old.get("pool", []):
        paths = [PATCHES / p for p in (e.get("packs") or {}).values()]
        if paths and all(p.exists() and runpack.still_valid(p.read_bytes(), base) for p in paths):
            entries[e["id"]] = e
        else:
            obsolete.append(e["id"])
    if obsolete:
        print(f"runs made obsolete by the new base: {obsolete}" + ("" if args.fix else " (use --fix to rebuild them)"))
    write_manifest(vanilla_sha, config, base_info, entries)

    todo = obsolete if args.fix else []
    if not args.base_only:
        start = args.start or max(list(entries) + obsolete + [0]) + 1
        todo += list(range(start, start + args.count))
    for k in todo:
        entries[k] = build_run(pool_cfg, base, k, config["players"])
        write_manifest(vanilla_sha, config, base_info, entries)  # usable after every run
    if todo:
        run([sys.executable, REPO / "soullink/randomizer/randomize.py", "--restore"])
    print(f"{len(entries)} runs in the pool")


if __name__ == "__main__":
    main()
