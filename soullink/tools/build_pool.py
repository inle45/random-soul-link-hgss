#!/usr/bin/env python3
"""Build the pool of runs used by the web app.

  vanilla.nds --base.bps--> Soul Link base ROM --pool/runN.bps--> run N

The base patch holds the code (built once). Each run only changes data files
(randomized Pokémon, trainers, texts, files/soullink/run.bin), so its patch
against the base ROM is small. A new run in the web app just picks the next
pool entry: no build needed, both players switch instantly.

usage: build_pool.py <vanilla_heartgold_us.nds> [--count 60] [--start 1] [--keep]
  --keep   keep the existing pool entries and base (only add new runs)
"""
import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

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


def make_bps(src, tgt, out):
    run([sys.executable, REPO / "soullink/tools/make_bps.py", src, tgt, out])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("vanilla")
    ap.add_argument("--count", type=int, default=20)
    ap.add_argument("--start", type=int, default=1)
    ap.add_argument("--keep", action="store_true")
    args = ap.parse_args()

    config = json.loads((REPO / "soullink/runs.json").read_text())
    pool_cfg = config["pool"]
    manifest_path = PATCHES / "manifest.json"
    old = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    vanilla_sha = hashlib.sha1(Path(args.vanilla).read_bytes()).hexdigest()
    tmp = Path(tempfile.mkdtemp())
    POOL.mkdir(parents=True, exist_ok=True)

    # 1. base ROM (no randomization)
    base_rom = tmp / "base.nds"
    if args.keep and old.get("base") and (PATCHES / old["base"]["patch"]).exists():
        build(["--restore"])
        shutil.copy(ROM, base_rom)
        base = old["base"]
    else:
        build(["--restore"])
        shutil.copy(ROM, base_rom)
        make_bps(args.vanilla, base_rom, PATCHES / "base.bps")
        base = {"patch": "base.bps", "version": str(int(time.time()))}
    base_bytes = base_rom.read_bytes()

    entries = {e["id"]: e for e in old.get("pool", [])} if args.keep else {}
    for k in range(args.start, args.start + args.count):
        variant = next((v for v in pool_cfg.get("variants", []) if k % v["every"] == 0), None)
        seed = f"{pool_cfg['seedPrefix']}-{k}"
        build(["--seed", seed] + pool_cfg.get("args", []) + (variant["args"] if variant else []))
        rom = ROM.read_bytes()
        offset = rom.find(RUN_BIN.read_bytes())
        assert offset > 0 and rom.find(RUN_BIN.read_bytes(), offset + 1) < 0, "run.bin not found once in the ROM"
        patch = f"pool/run{k}.bps"
        make_bps(base_rom, ROM, PATCHES / patch)
        summary = (GAME / "soullink_seed.txt").read_text()
        starters = next((l.split(":", 1)[1].strip() for l in summary.splitlines() if l.startswith("starters:")), "")
        entries[k] = {
            "id": k, "patch": patch, "seed": seed, "runBin": offset,
            "label": variant["label"] if variant else "",
            "starters": [s.strip().capitalize() for s in starters.split(",") if s.strip()],
        }
        print(f"pool run {k}: {(PATCHES / patch).stat().st_size} bytes", flush=True)
        write_manifest(manifest_path, vanilla_sha, config, base, entries)  # usable after every run
    run([sys.executable, REPO / "soullink/randomizer/randomize.py", "--restore"])
    assert base_bytes == base_rom.read_bytes()

    write_manifest(manifest_path, vanilla_sha, config, base, entries)
    print(f"{len(entries)} runs in the pool")


def write_manifest(path, vanilla_sha, config, base, entries):
    manifest = {
        "version": str(int(time.time())),
        "vanillaSha1": vanilla_sha,
        "romSize": 134217728,
        "players": config["players"],
        "base": base,
        "pool": [entries[k] for k in sorted(entries)],
        "eventChance": config.get("eventChance", {}),
    }
    path.write_text(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n")



if __name__ == "__main__":
    main()
