#!/usr/bin/env python3
"""Create a BPS patch (vanilla ROM -> Soul Link ROM).

Finds moved data (NitroFS files shift when a randomized file changes size)
by indexing the source at 512-byte boundaries, so the patch stays small.

usage: make_bps.py <source.nds> <target.nds> <out.bps>
"""
import sys
import zlib

BLOCK = 64     # bytes hashed for a lookup
ALIGN = 512    # NitroFS files start on 512-byte boundaries
MIN_RUN = 32
SEARCH_STEP = 32   # literal bytes between two window searches
WINDOW = 64 * 1024


def varint(n):
    out = bytearray()
    while True:
        x = n & 0x7F
        n >>= 7
        if n == 0:
            out.append(0x80 | x)
            return bytes(out)
        out.append(x)
        n -= 1


def match_len(a, ai, b, bi, limit):
    """Length of the common run a[ai:] / b[bi:], compared in big chunks."""
    n = 0
    step = 4096
    while n < limit:
        s = min(step, limit - n)
        if a[ai + n:ai + n + s] == b[bi + n:bi + n + s]:
            n += s
        elif s > 1:
            step = max(1, s // 8)
        else:
            break
    return n


def make(src, tgt):
    index = {}
    for off in range(0, len(src) - BLOCK, ALIGN):
        index.setdefault(src[off:off + BLOCK], off)

    out = bytearray(b"BPS1")
    out += varint(len(src)) + varint(len(tgt)) + varint(0)

    t = 0
    last_src_rel = 0       # SourceCopy offsets are relative to the previous one
    literal_start = None

    def flush_literal(end):
        nonlocal literal_start
        if literal_start is not None and end > literal_start:
            n = end - literal_start
            out.extend(varint(((n - 1) << 2) | 1))
            out.extend(tgt[literal_start:end])
        literal_start = None

    src_cursor = None  # where the current SourceCopy would continue
    while t < len(tgt):
        best_src, best_len = None, 0
        # 1. same offset (SourceRead)
        if t < len(src):
            n = match_len(src, t, tgt, t, min(len(src), len(tgt)) - t)
            if n >= MIN_RUN:
                best_src, best_len = t, n
        # 2. continue the previous copy
        if best_len == 0 and src_cursor is not None and src_cursor < len(src):
            n = match_len(src, src_cursor, tgt, t, min(len(src) - src_cursor, len(tgt) - t))
            if n >= MIN_RUN:
                best_src, best_len = src_cursor, n
        # 3. moved block
        if best_len == 0 and t % ALIGN == 0:
            cand = index.get(tgt[t:t + BLOCK])
            if cand is not None:
                n = match_len(src, cand, tgt, t, min(len(src) - cand, len(tgt) - t))
                if n >= MIN_RUN:
                    best_src, best_len = cand, n

        # 4. data shifted by a few bytes/KB inside a file (e.g. a text archive
        #    where one message got longer): search a window around t.
        if best_len == 0 and t % SEARCH_STEP == 0 and t + BLOCK <= len(tgt):
            lo, hi = max(0, t - WINDOW), min(len(src), t + WINDOW + BLOCK)
            key = tgt[t:t + MIN_RUN]
            cand = src.find(key, lo, hi)
            while cand >= 0:
                n = match_len(src, cand, tgt, t, min(len(src) - cand, len(tgt) - t))
                if n >= MIN_RUN * 2:
                    best_src, best_len = cand, n
                    break
                cand = src.find(key, cand + 1, hi)

        if best_len == 0:
            if literal_start is None:
                literal_start = t
            # skip ahead to the next boundary where a lookup is possible
            nxt = min(len(tgt), (t // SEARCH_STEP + 1) * SEARCH_STEP)
            # but stop early if the same-offset data matches again
            t2 = t + 1
            while t2 < nxt:
                if t2 < len(src) and src[t2:t2 + MIN_RUN] == tgt[t2:t2 + MIN_RUN]:
                    break
                t2 += 1
            t = t2
            continue

        flush_literal(t)
        if best_src == t:
            out.extend(varint(((best_len - 1) << 2) | 0))
        else:
            out.extend(varint(((best_len - 1) << 2) | 2))
            rel = best_src - last_src_rel
            out.extend(varint((abs(rel) << 1) | (1 if rel < 0 else 0)))
            last_src_rel = best_src + best_len
        src_cursor = best_src + best_len
        t += best_len
    flush_literal(t)

    out += zlib.crc32(src).to_bytes(4, "little")
    out += zlib.crc32(tgt).to_bytes(4, "little")
    out += zlib.crc32(out).to_bytes(4, "little")
    return bytes(out)


def apply(src, patch):
    """Reference decoder, used to self-check the result."""
    assert patch[:4] == b"BPS1"
    pos = 4

    def rd():
        nonlocal pos
        data, shift = 0, 1
        while True:
            x = patch[pos]
            pos += 1
            data += (x & 0x7F) * shift
            if x & 0x80:
                return data
            shift <<= 7
            data += shift
    rd()
    tsize = rd()
    meta = rd()
    pos += meta
    out = bytearray(tsize)
    o = 0
    src_rel = tgt_rel = 0
    end = len(patch) - 12
    while pos < end:
        d = rd()
        mode, n = d & 3, (d >> 2) + 1
        if mode == 0:
            out[o:o + n] = src[o:o + n]
        elif mode == 1:
            out[o:o + n] = patch[pos:pos + n]
            pos += n
        elif mode == 2:
            r = rd()
            src_rel += -(r >> 1) if r & 1 else (r >> 1)
            out[o:o + n] = src[src_rel:src_rel + n]
            src_rel += n
        else:
            r = rd()
            tgt_rel += -(r >> 1) if r & 1 else (r >> 1)
            for i in range(n):
                out[o + i] = out[tgt_rel]
                tgt_rel += 1
        o += n
    return bytes(out)


def main():
    src = open(sys.argv[1], "rb").read()
    tgt = open(sys.argv[2], "rb").read()
    patch = make(src, tgt)
    assert apply(src, patch) == tgt, "self-check failed"
    open(sys.argv[3], "wb").write(patch)
    print(f"{sys.argv[3]}: {len(patch)} bytes (verified)")


if __name__ == "__main__":
    main()
