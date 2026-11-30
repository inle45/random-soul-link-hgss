#!/usr/bin/env python3
"""Build every run listed in soullink/runs.json for every player.

For each run and player: randomize (seed "<prefix>-<player>-<run>"), build the
ROM, make a BPS patch against the vanilla ROM, then write
docs/patches/manifest.json for the web app.

usage: build_runs.py <vanilla_heartgold_us.nds> [--runs 1,2]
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


def run(cmd, **kw):
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True, **kw)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("vanilla")
    ap.add_argument("--runs", help="only rebuild these run ids (comma separated)")
    args = ap.parse_args()

    config = json.loads((REPO / "soullink/runs.json").read_text())
    wanted = {int(x) for x in args.runs.split(",")} if args.runs else None
    manifest_path = PATCHES / "manifest.json"
    old = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    old_runs = {r["id"]: r for r in old.get("runs", [])}
    vanilla_sha = hashlib.sha1(Path(args.vanilla).read_bytes()).hexdigest()

    runs_out = []
    tmp = Path(tempfile.mkdtemp())
    for r in config["runs"]:
        if wanted is not None and r["id"] not in wanted and r["id"] in old_runs:
            runs_out.append(old_runs[r["id"]])
            continue
        entry = {"id": r["id"], "label": r["label"], "players": {}}
        for who in config["players"]:
            seed = f"{config['seedPrefix']}-{who.lower()}-{r['id']}"
            run([sys.executable, str(REPO / "soullink/randomizer/randomize.py"), "--seed", seed, "--name", who] + r["args"])
            run(["make", "-j4"], cwd=GAME, stdout=subprocess.DEVNULL)
            rom = tmp / f"{who}.nds"
            shutil.copy(GAME / "build/heartgold.us/pokeheartgold.us.nds", rom)
            summary = (GAME / "soullink_seed.txt").read_text()
            starters = next((l.split(":", 1)[1].strip() for l in summary.splitlines() if l.startswith("starters:")), "")
            patch = f"run{r['id']}-{who.lower()}.bps"
            run([sys.executable, str(REPO / "soullink/tools/make_bps.py"), args.vanilla, str(rom), str(PATCHES / patch)])
            entry["players"][who] = {
                "patch": patch, "seed": seed,
                "starters": [s.strip().capitalize() for s in starters.split(",") if s.strip()],
            }
        runs_out.append(entry)
    run([sys.executable, str(REPO / "soullink/randomizer/randomize.py"), "--restore"])

    manifest = {
        "version": str(int(time.time())),
        "vanillaSha1": vanilla_sha,
        "romSize": 134217728,
        "players": config["players"],
        "runs": runs_out,
        "eventChance": config.get("eventChance", {}),
    }
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps(manifest, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
