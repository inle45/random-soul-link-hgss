#!/usr/bin/env python3
"""Run packs: the randomized data files of a run, as small per-file patches.

A run pack only depends on the data files it changes, not on the game code:
the web app applies it on top of whatever Soul Link base ROM is current, so
code changes don't make the runs obsolete. Each entry stores the CRC32 of the
base file it was made from; if that file changed, the run must be rebuilt.

Format (little endian):
  "SLPK" u32 version=1, u32 count, then per file:
  u32 fileId, u32 srcCrc32, u32 srcLen, u32 patchLen, patchLen bytes (BPS)
"""
import struct
import sys
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_bps  # noqa: E402

MAGIC = b"SLPK"


def rom_files(rom):
    fat, size = struct.unpack_from("<II", rom, 0x48)
    return [struct.unpack_from("<II", rom, fat + 8 * i) for i in range(size // 8)]


def num_overlays(rom):
    return struct.unpack_from("<I", rom, 0x54)[0] // 32 + struct.unpack_from("<I", rom, 0x5C)[0] // 32


def arm9(rom):
    off, _, _, size = struct.unpack_from("<IIII", rom, 0x20)
    return rom[off:off + size]


def make(base, run):
    """Pack of the files that differ between two builds of the same code."""
    assert arm9(base) == arm9(run), "the run changes the code (ARM9): not a data-only run"
    fb, fr = rom_files(base), rom_files(run)
    assert len(fb) == len(fr)
    entries = []
    for i, ((a, b), (c, d)) in enumerate(zip(fb, fr)):
        src, tgt = base[a:b], run[c:d]
        if src == tgt:
            continue
        assert i >= num_overlays(base), f"overlay {i} differs: not a data-only run"
        patch = make_bps.make(src, tgt)
        assert make_bps.apply(src, patch) == tgt
        entries.append((i, zlib.crc32(src), len(src), patch))
    out = bytearray(MAGIC + struct.pack("<II", 1, len(entries)))
    for i, crc, n, patch in entries:
        out += struct.pack("<IIII", i, crc, n, len(patch)) + patch
    return bytes(out)


def read(pack):
    assert pack[:4] == MAGIC
    _, count = struct.unpack_from("<II", pack, 4)
    pos, entries = 12, []
    for _ in range(count):
        i, crc, n, size = struct.unpack_from("<IIII", pack, pos)
        entries.append((i, crc, n, pack[pos + 16:pos + 16 + size]))
        pos += 16 + size
    return entries


def still_valid(pack, base):
    """True if every base file the pack was made from is unchanged."""
    files = rom_files(base)
    return all(i < len(files) and zlib.crc32(base[files[i][0]:files[i][1]]) == crc
               for i, crc, _, _ in read(pack))


def apply(base, pack):
    """Reference implementation of the web app's applyPack (for tests)."""
    rom = bytearray(base)
    files = rom_files(rom)
    fat = struct.unpack_from("<I", rom, 0x48)[0]
    cursor = (max(b for _, b in files) + 0x1FF) & ~0x1FF
    for i, crc, n, patch in read(pack):
        a, b = files[i]
        src = bytes(rom[a:b])
        assert len(src) == n and zlib.crc32(src) == crc, f"file {i} changed: rebuild this run"
        tgt = make_bps.apply(src, patch)
        if len(tgt) <= b - a:
            start = a
        else:
            start, cursor = cursor, (cursor + len(tgt) + 0x1FF) & ~0x1FF
            assert cursor <= len(rom), "not enough free space in the ROM"
        rom[start:start + len(tgt)] = tgt
        struct.pack_into("<II", rom, fat + 8 * i, start, start + len(tgt))
    return bytes(rom)
