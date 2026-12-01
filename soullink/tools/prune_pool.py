#!/usr/bin/env python3
"""One run at a time: drop from the site every pool run older than the current one.

usage: prune_pool.py <current run id>
"""
import json
import sys
from pathlib import Path

PATCHES = Path(__file__).resolve().parents[2] / "docs" / "patches"


def main():
    current = int(sys.argv[1])
    path = PATCHES / "manifest.json"
    manifest = json.loads(path.read_text())
    keep, drop = [], []
    for e in manifest["pool"]:
        (keep if e["id"] >= current else drop).append(e)
    for e in drop:
        for pack in set((e.get("packs") or {}).values()) | ({e["pack"]} if e.get("pack") else set()):
            (PATCHES / pack).unlink(missing_ok=True)
    manifest["pool"] = keep
    path.write_text(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n")
    print(f"kept {[e['id'] for e in keep]}, removed {[e['id'] for e in drop]}")


if __name__ == "__main__":
    main()
