#!/usr/bin/env bash
# Rebuild the two Soul Link ROMs and the web patches in docs/patches/.
# usage: soullink/tools/build_web_patches.sh /path/to/vanilla_heartgold_us.nds
set -euo pipefail
VANILLA="$1"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mktemp -d)"
cd "$REPO"
SEED_SUFFIX="${SEED_SUFFIX:-1}"
for who in Inle Louis; do
  python3 soullink/randomizer/randomize.py --seed "soullink-${who,,}-$SEED_SUFFIX" --name "$who"
  (cd pokeheartgold && make)
  cp pokeheartgold/build/heartgold.us/pokeheartgold.us.nds "$OUT/${who,,}.nds"
  cp pokeheartgold/soullink_seed.txt "$OUT/${who,,}.txt"
  python3 soullink/tools/make_bps.py "$VANILLA" "$OUT/${who,,}.nds" "docs/patches/${who,,}.bps"
done
python3 soullink/randomizer/randomize.py --restore
cat "$OUT"/*.txt
echo "Patches updated. Bump \"version\" in docs/patches/manifest.json so phones re-patch."
