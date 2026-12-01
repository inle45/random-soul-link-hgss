// Random Soul Link — web app (EmulatorJS + Supabase Realtime)
"use strict";

const CONFIG = {
  supabaseUrl: "https://rdjtdxsdexgfudtrjazl.supabase.co",
  supabaseKey: "sb_publishable_bCTpefhPHUNxm6tF_xcqQw_j1sltsTd",
  room: "inle-louis-1",
  core: new URLSearchParams(location.search).get("core") || "desmume2015",
  transport: new URLSearchParams(location.search).get("transport") || "supabase",
};

const $ = (id) => document.getElementById(id);
const show = (id) => {
  for (const s of ["s-who", "s-pin", "s-rom", "s-busy", "play"]) $(s).classList.toggle("hidden", s !== id);
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------------------------------------------------------------------------
// Persistent storage
// ---------------------------------------------------------------------------

const URL_PLAYER = new URLSearchParams(location.search).get("player");
const store = {
  prefix: "sl_",
  get(key, def) {
    try { const v = localStorage.getItem(this.prefix + key); return v === null ? def : JSON.parse(v); } catch (e) { return def; }
  },
  set(key, val) {
    try { localStorage.setItem(this.prefix + key, JSON.stringify(val)); } catch (e) { /* private mode */ }
  },
};
// device settings
const settings = Object.assign({ expPercent: 100, zoneRule: true, lowHpSound: true, frameskip: "0", sameWild: false, lite: false },
  (() => { try { return JSON.parse(localStorage.getItem("sl_settings") || "{}"); } catch (e) { return {}; } })());
// Slow device mode: everything that is not needed to play is turned off.
const LITE = () => settings.lite === true;
function saveSettings() { try { localStorage.setItem("sl_settings", JSON.stringify(settings)); } catch (e) { /* ignore */ } }

// per-player run state (lets two players share one browser for testing)
const pstore = (player) => ({
  get: (k, d) => store.get(player + "_" + k, d),
  set: (k, v) => store.set(player + "_" + k, v),
});

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("soullink", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("roms");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve) => {
    const r = db.transaction("roms").objectStore("roms").get(key);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => resolve(null);
  });
}
async function idbPut(key, val) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("roms", "readwrite");
    tx.objectStore("roms").put(val, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
async function idbClear() {
  const db = await idb();
  return new Promise((resolve) => {
    const tx = db.transaction("roms", "readwrite");
    tx.objectStore("roms").clear();
    tx.oncomplete = resolve;
  });
}

// ---------------------------------------------------------------------------
// ROM: unzip, check, BPS patch
// ---------------------------------------------------------------------------

async function unzipFirstNds(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  // end of central directory
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("fichier .zip illisible");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let n = 0; n < count; n++) {
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commLen;
    if (!name.toLowerCase().endsWith(".nds")) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = u8.subarray(start, start + csize);
    if (method === 0) return data.slice().buffer;
    if (method !== 8) throw new Error("compression .zip non supportée, dézippe le fichier d'abord");
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).arrayBuffer();
  }
  throw new Error("aucun fichier .nds dans ce .zip");
}

async function sha1Hex(buf) {
  const h = await crypto.subtle.digest("SHA-1", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function applyBps(source, patch) {
  const p = new Uint8Array(patch);
  const src = new Uint8Array(source);
  let pos = 4;
  const rd = () => {
    let data = 0, shift = 1;
    for (;;) {
      const x = p[pos++];
      data += (x & 0x7f) * shift;
      if (x & 0x80) return data;
      shift *= 128;
      data += shift;
    }
  };
  if (String.fromCharCode(p[0], p[1], p[2], p[3]) !== "BPS1") throw new Error("patch invalide");
  rd();
  const out = new Uint8Array(rd());
  const meta = rd();
  pos += meta;
  const end = p.length - 12;
  let o = 0, srcRel = 0, tgtRel = 0;
  while (pos < end) {
    const d = rd();
    const mode = d % 4, n = Math.floor(d / 4) + 1;
    if (mode === 0) {
      out.set(src.subarray(o, o + n), o);
    } else if (mode === 1) {
      out.set(p.subarray(pos, pos + n), o);
      pos += n;
    } else if (mode === 2) {
      const r = rd();
      srcRel += (r & 1 ? -1 : 1) * Math.floor(r / 2);
      out.set(src.subarray(srcRel, srcRel + n), o);
      srcRel += n;
    } else {
      const r = rd();
      tgtRel += (r & 1 ? -1 : 1) * Math.floor(r / 2);
      for (let i = 0; i < n; i++) out[o + i] = out[tgtRel++];
    }
    o += n;
  }
  return out;
}

// Number of times the game saved (footer of the general save block, the most
// recent of its two copies); 0 = no valid save in this file.
function saveCount(u8) {
  if (!u8 || u8.length < 0x50000) return 0;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let best = 0;
  for (const base of [0, 0x40000]) {
    const f = base + 0xf620;
    if (dv.getUint32(f, true) === 0x20060623 && dv.getUint32(f - 4, true) === 63016) best = Math.max(best, dv.getUint32(f - 8, true));
  }
  return best;
}

// CRC-32 (zlib), to check that a run pack matches the base ROM files
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Run pack (soullink/tools/runpack.py): per-file BPS patches of the
// randomized data files, applied to the base ROM's NitroFS files. A file that
// grows is moved to the free space at the end of the cartridge.
function applyPack(rom, pack) {
  const p = new DataView(pack), dv = new DataView(rom.buffer);
  if (String.fromCharCode(...new Uint8Array(pack, 0, 4)) !== "SLPK") throw new Error("run invalide");
  const fat = dv.getUint32(0x48, true), nfiles = dv.getUint32(0x4c, true) / 8;
  let cursor = 0;
  for (let i = 0; i < nfiles; i++) cursor = Math.max(cursor, dv.getUint32(fat + 8 * i + 4, true));
  cursor = (cursor + 0x1ff) & ~0x1ff;
  const count = p.getUint32(8, true);
  let pos = 12;
  for (let n = 0; n < count; n++) {
    const id = p.getUint32(pos, true), crc = p.getUint32(pos + 4, true), len = p.getUint32(pos + 8, true), size = p.getUint32(pos + 12, true);
    const patch = pack.slice(pos + 16, pos + 16 + size);
    pos += 16 + size;
    const a = dv.getUint32(fat + 8 * id, true), b = dv.getUint32(fat + 8 * id + 4, true);
    const src = rom.subarray(a, b);
    if (src.length !== len || crc32(src) !== crc) throw new Error("Cette run n’est plus compatible avec le jeu (fichier " + id + "). Recharge la page.");
    const tgt = applyBps(src.slice().buffer, patch);
    let start = a;
    if (tgt.length > b - a) {
      start = cursor;
      cursor = (cursor + tgt.length + 0x1ff) & ~0x1ff;
      if (cursor > rom.length) throw new Error("plus de place dans la ROM");
    }
    rom.set(tgt, start);
    dv.setUint32(fat + 8 * id, start, true);
    dv.setUint32(fat + 8 * id + 4, start + tgt.length, true);
  }
}

async function prepareRom(file, manifest) {
  show("s-busy");
  const bar = $("progress").firstElementChild;
  const step = (pct, text) => { bar.style.width = pct + "%"; $("busy-text").textContent = text; return new Promise((r) => setTimeout(r, 30)); };
  await step(5, "Lecture du fichier…");
  let buf = await file.arrayBuffer();
  if (file.name.toLowerCase().endsWith(".zip") || new DataView(buf).getUint32(0, true) === 0x04034b50) {
    await step(15, "Décompression…");
    buf = await unzipFirstNds(buf);
  }
  if (buf.byteLength < manifest.romSize) {
    // trimmed dump: the end of the cartridge is 0xFF padding
    const full = new Uint8Array(manifest.romSize).fill(0xff);
    full.set(new Uint8Array(buf));
    buf = full.buffer;
  }
  await step(30, "Vérification de la ROM…");
  const sha = await sha1Hex(buf);
  if (sha !== manifest.vanillaSha1) {
    throw new Error("Ce n'est pas la bonne ROM. Il faut Pokémon HeartGold version US (USA), non modifiée. " +
      "(SHA-1 trouvé : " + sha.slice(0, 12) + "…)");
  }
  await step(90, "Enregistrement sur le téléphone…");
  const blob = new Blob([buf], { type: "application/octet-stream" });
  await idbPut("vanilla", blob);
  await step(100, "Prêt !");
  return blob;
}

// The vanilla ROM stays on the device. The Soul Link base ROM (code) is made
// once from it and cached; each run is a small patch on top of the base.
function poolEntry(player) {
  const pool = manifest.pool;
  const k = (RUN.roms && RUN.roms[player]) || RUN.id;
  return pool.find((e) => e.id === k) || pool[(k - 1) % pool.length];
}

function runLabel() {
  const e = soul ? poolEntry(soul.me) : null;
  return `Run ${RUN.id}` + (e && e.label ? " — " + e.label : "");
}

// Player name in the game charset (A=0x12B, a=0x145, 0-9=0x121), max 7 letters.
function encodeName(name) {
  const codes = [];
  for (const ch of name.slice(0, 7)) {
    if (ch >= "A" && ch <= "Z") codes.push(0x12b + ch.charCodeAt(0) - 65);
    else if (ch >= "a" && ch <= "z") codes.push(0x145 + ch.charCodeAt(0) - 97);
    else if (ch >= "0" && ch <= "9") codes.push(0x121 + ch.charCodeAt(0) - 48);
  }
  return codes.concat([0xffff]);
}

async function baseRom(vanillaBlob, progress) {
  const cached = await idbGet("base");
  if (cached && cached.version === manifest.base.version) return cached.blob.arrayBuffer();
  progress(20, "Construction de la ROM Soul Link (une seule fois)…");
  const patch = await (await fetch("patches/" + manifest.base.patch + "?v=" + manifest.base.version)).arrayBuffer();
  const rom = applyBps(await vanillaBlob.arrayBuffer(), patch);
  progress(45, "Enregistrement…");
  try { await idbPut("base", { version: manifest.base.version, blob: new Blob([rom]) }); } catch (e) { console.error(e); }
  return rom.buffer;
}

async function patchForRun(vanillaBlob, player) {
  const entry = poolEntry(player);
  show("s-busy");
  $("busy-title").textContent = `Run ${RUN.id}` + (entry.label ? " — " + entry.label : "");
  const progress = (pct, text) => {
    $("progress").firstElementChild.style.width = pct + "%";
    $("busy-text").textContent = text;
    return new Promise((r) => setTimeout(r, 30));
  };
  await progress(10, "Préparation de la run…");
  const base = await baseRom(vanillaBlob, progress);
  await progress(60, "Randomisation de la run…");
  // own wild Pokémon and starters unless "same randomization" was chosen for this run
  const owner = RUN.same === true ? manifest.players[0] : player;
  const packPath = entry.packs ? entry.packs[owner] : entry.pack;
  const pack = await (await fetch("patches/" + packPath + "?v=" + manifest.version)).arrayBuffer();
  const rom = new Uint8Array(base);
  applyPack(rom, pack);
  // player name / gender in files/soullink/run.bin (SoulLinkRunConfig)
  const dv = new DataView(rom.buffer);
  const runBin = dv.getUint32(dv.getUint32(0x48, true) + 8 * manifest.base.runBinId, true);
  const name = encodeName(player);
  dv.setUint16(runBin + 0x1a, 1, true);
  for (let i = 0; i < 8; i++) dv.setUint16(runBin + 0x1c + 2 * i, i < name.length ? name[i] : 0, true);
  dv.setUint8(runBin + 0x2c, 0); // boy
  await progress(100, "C’est parti !");
  return new Blob([rom], { type: "application/octet-stream" });
}

// ---------------------------------------------------------------------------
// Game data (names)
// ---------------------------------------------------------------------------

let GD = { species: {}, mapsecs: {}, maps: {} };
const speciesName = (n) => GD.species[n] || ("#" + n);
const mapsecName = (n) => GD.mapsecs[n] || ("lieu " + n);
// Link key (gSoulLink party/deaths): map section, or a bonus event (★)
const BONUS_KEY = 0x8000;
const linkName = (k) => {
  k = Number(k);
  if (!(k & BONUS_KEY)) return mapsecName(k);
  const level = (k >> 8) & 0x7f;
  return level === 0x7f ? "★ Œuf bonus" : `★ ${mapsecName(k & 0xff)} (N.${level})`;
};
const mapName = (m) => (GD.maps[m] !== undefined ? mapsecName(GD.maps[m]) : "carte " + m);
const moveName = (n) => (GD.moves && GD.moves[n]) || "—";
const abilityName = (n) => (GD.abilities && GD.abilities[n]) || "?";
const itemName = (n) => (n && GD.items && GD.items[n]) || "";
const natureName = (n) => (GD.natures && GD.natures[n]) || "?";
const fmtTime = (sec) => `${Math.floor(sec / 3600)} h ${String(Math.floor(sec / 60) % 60).padStart(2, "0")}`;

// ---------------------------------------------------------------------------
// Toasts and panel
// ---------------------------------------------------------------------------

function toast(text, bad) {
  const el = document.createElement("div");
  el.className = "toast" + (bad ? " bad" : "");
  el.textContent = text;
  $("toasts").appendChild(el);
  while ($("toasts").children.length > 4) $("toasts").firstChild.remove();
  setTimeout(() => el.remove(), 7000);
  console.log("[Soul Link]", text);
}

// ---------------------------------------------------------------------------
// Transport: Supabase Realtime broadcast, or BroadcastChannel for local tests
// ---------------------------------------------------------------------------

const SB = (window.supabase && CONFIG.transport !== "local")
  ? window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, { realtime: { params: { eventsPerSecond: 20 } } })
  : null;

class SupabaseTransport {
  constructor(me, onMessage) {
    this.ready = false;
    // a small API request so the free Supabase project counts as "active"
    fetch(CONFIG.supabaseUrl + "/rest/v1/", { headers: { apikey: CONFIG.supabaseKey } }).catch(() => {});
    this.channel = SB.channel("soullink:" + CONFIG.room, { config: { broadcast: { self: false } } });
    this.channel.on("broadcast", { event: "m" }, ({ payload }) => onMessage(payload));
    this.channel.subscribe((status) => { this.ready = status === "SUBSCRIBED"; });
  }
  send(msg) {
    if (!this.ready) return false;
    this.channel.send({ type: "broadcast", event: "m", payload: msg });
    return true;
  }
}

class LocalTransport {
  constructor(me, onMessage) {
    this.ready = true;
    this.bc = new BroadcastChannel("soullink-" + CONFIG.room);
    this.bc.onmessage = (e) => onMessage(e.data);
  }
  send(msg) { this.bc.postMessage(msg); return true; }
}

// ---------------------------------------------------------------------------
// Soul Link core: talks to gSoulLink in the emulated DS RAM
// ---------------------------------------------------------------------------

const MAGIC0 = 0x4c554f53, MAGIC1 = 0x314b4e4c;
const O = {
  levelCap: 0x0a, frame: 0x0c, self: 0x10, partner: 0x1c, partnerSeq: 0x28,
  deathSeq: 0x2c, deaths: 0x30, killWriteSeq: 0x70, killReadSeq: 0x74, killLocations: 0x78,
  partyCount: 0x88, badges: 0x89, enabled: 0x8a, command: 0x8b, party: 0x8c,
  details: 0xd4, inBattle: 0x14c, catchBlocked: 0x14d, trainersBeaten: 0x14e, playSeconds: 0x150,
  zonesUsed: 0x154, expPercent: 0x156, options: 0x157, commandDone: 0x158,
};
const BLOCK_SIZE = 0xedc;
const LAYOUT_VERSION = 7;
const CAUGHT = { mine: 0x338, partner: 0x378, size: 64 };
const TRADE = { slot: 0x15c, result: 0x15d, out: 0x160, in: 0x24c, size: 0xec, max: 3 };
const OPT_NO_ZONE_RULE = 1, OPT_ALWAYS_SHINY = 2;
const F_DEAD = 1, F_EGG = 2, F_BONUS = 4; // party flags
const linkOf = (m) => (m.link !== undefined && m.link !== 0 ? m.link : m.metLoc);
const CMD = { heal: 1, pc: 2, relearn: 3, tradeExport: 4, tradeImport: 5, ghost: 6, bury: 7, save: 8 };

// current run (shared by both players through the cloud).
// roms: pool entry (docs/patches/manifest.json "pool") used by each player.
let RUN = { id: 1, shiny: false, same: true, roms: null };
const runStore = (player) => pstore(player + "_r" + RUN.id);

class SoulLink {
  constructor(me, partnerName) {
    const store = runStore(me);
    this.store = {
      get: store.get,
      set: (k, v) => {
        const changed = JSON.stringify(store.get(k, null)) !== JSON.stringify(v);
        store.set(k, v);
        if (changed && RUN_STATE_KEYS.includes(k) && window.cloud) window.cloud.stateDirty = true;
      },
    };
    this.me = me;
    this.partnerName = partnerName;
    this.base = null;          // offset of gSoulLink in the wasm heap
    this.module = null;
    this.partner = null;       // last state message from the partner
    this.partnerSeen = 0;
    this.partnerParty = store.get("partnerParty", []);
    this.partnerCaught = store.get("partnerCaught", null);
    this.bets = store.get("bets", []);
    this.heals = store.get("heals", { badges: 0, used: 0 });
    this.partnerMeta = null;
    this.lowWatch = {};
    this.streamer = new Streamer(this);
    this.myParty = [];
    this.lastStateSent = "";
    this.lastStateTime = 0;
    this.lastPartySent = "";
    this.lastPartyTime = 0;
    this.lastDeathSeq = null;
    this.partnerSeq = 0;
    this.sentDeaths = store.get("sentDeaths", {});          // pid -> death, until acked
    this.processedDeaths = store.get("processedDeaths", []); // partner pids already handled
    this.pendingKills = store.get("pendingKills", []);       // [{loc, writeSeq?}]
    this.linkedDead = store.get("linkedDead", []);           // locations killed by the partner
    this.graves = store.get("graves", []);
    this.partnerDetails = store.get("partnerDetails", []);
    this.myDetails = [];
    this.stats = {};
    this.partnerStats = store.get("partnerStats", {});
    this.partnerInBattle = false;
    this.lowHpAlerted = {};
    this.runOver = false;
    this.allDeadSince = 0;
    this.lastCommandDone = null;
    this.trades = store.get("trades", 0);
    this.trade = null; // trade in progress
    const T = CONFIG.transport === "local" ? LocalTransport : SupabaseTransport;
    this.net = new T(me, (m) => this.onMessage(m));
  }

  // -- memory --------------------------------------------------------------

  heap() {
    const M = this.module;
    if (!M) return null;
    if (M.HEAPU8 && M.HEAPU8.buffer.byteLength) return M.HEAPU8;
    const mem = M.wasmMemory || (M.asm && M.asm.memory) || (M.wasmExports && M.wasmExports.memory);
    return mem ? new Uint8Array(mem.buffer) : null;
  }

  // The magic can also be found in copies of the ROM (static data of the game):
  // the live block is the one whose frame counter moves between two scans.
  find() {
    const h = this.heap();
    if (!h) return null;
    const u32 = new Uint32Array(h.buffer, 0, h.byteLength >>> 2);
    const cands = [];
    for (let i = 0; i < u32.length - 1; i++) {
      if (u32[i] === MAGIC0 && u32[i + 1] === MAGIC1) cands.push(i * 4);
    }
    const prev = this.prevFrames || {};
    this.prevFrames = {};
    let live = null;
    for (const off of cands) {
      if (off + BLOCK_SIZE > h.byteLength) continue;
      const frame = u32[(off + 0x0c) >>> 2];
      this.prevFrames[off] = frame;
      if (prev[off] !== undefined && prev[off] !== frame && live === null) live = off;
    }
    return live;
  }

  dv() {
    const h = this.heap();
    return h ? new DataView(h.buffer) : null;
  }

  valid(dv) {
    return dv && this.base !== null && this.base + BLOCK_SIZE <= dv.byteLength &&
      dv.getUint32(this.base, true) === MAGIC0 && dv.getUint32(this.base + 4, true) === MAGIC1;
  }

  // -- main tick -----------------------------------------------------------

  tick() {
    let dv = this.dv();
    if (!this.valid(dv)) {
      // scanning the emulator memory is expensive: at most every 1.5 s
      if (Date.now() - (this.lastFind || 0) < 1500) { this.updateBar(null); return; }
      this.lastFind = Date.now();
      this.base = this.find();
      dv = this.dv();
      if (!this.valid(dv)) { this.updateBar(null); return; }
      console.log("[Soul Link] gSoulLink trouvé dans la mémoire", this.base);
    }
    const b = this.base;
    const r8 = (o) => dv.getUint8(b + o), r16 = (o) => dv.getUint16(b + o, true);
    const rs16 = (o) => dv.getInt16(b + o, true), r32 = (o) => dv.getUint32(b + o, true);
    const w8 = (o, v) => dv.setUint8(b + o, v), w16 = (o, v) => dv.setUint16(b + o, v & 0xffff, true);
    const w32 = (o, v) => dv.setUint32(b + o, v >>> 0, true);
    const now = Date.now();
    if (r16(0x08) !== LAYOUT_VERSION) {
      $("bar-text").textContent = "ROM obsolète : mise à jour…";
      if (!this.reloading && !sessionStorage.getItem("sl_reloaded")) {
        this.reloading = true;
        sessionStorage.setItem("sl_reloaded", "1");
        idbPut("base", null).catch(() => {}).finally(() => setTimeout(() => location.reload(), 1500));
      }
      return;
    }
    w8(O.enabled, 1);
    // options chosen on this device
    const fx = runEffects();
    w8(O.expPercent, fx.expPercent || settings.expPercent);
    w8(O.options, (settings.zoneRule ? 0 : OPT_NO_ZONE_RULE) | (fx.shiny ? OPT_ALWAYS_SHINY : 0)
      | (fx.starterClause ? 4 : 0) | (fx.hardCatch ? 8 : 0) | (LITE() ? 16 : 0));
    w8(0x15e, fx.capDelta & 0xff);
    w8(0x15f, fx.trainerPct);
    if (r8(0x15b) === 1) {
      w8(0x15b, 0);
      toast(`${this.partnerName} a déjà ce starter : choisis-en un autre !`, true);
      unlock("too_slow");
    }
    if (!this.pendingCommand && this.debugQueue && this.debugQueue.length && r8(O.command) === 0) {
      [this.pendingCommand, this.pendingArgs] = this.debugQueue.shift();
    }
    if (this.pendingCommand && r8(O.command) === 0) {
      (this.pendingArgs || []).forEach((v, i) => { w8(0x940 + 2 * i, v & 0xff); w8(0x941 + 2 * i, (v >> 8) & 0xff); });
      this.pendingArgs = null;
      w8(O.command, this.pendingCommand);
      this.pendingCommand = 0;
    }
    if (this.trade) this.tradeStep(dv, b, now);

    // my position -> partner
    const s = O.self;
    const state = {
      map: r16(s), x: r16(s + 2), z: r16(s + 4), y: rs16(s + 6), facing: r8(s + 8), gender: r8(s + 9),
      visible: r8(s + 10), cap: r16(O.levelCap), badges: r8(O.badges),
    };
    const key = JSON.stringify(state);
    if (key !== this.lastStateSent || now - this.lastStateTime > 2000) {
      if (this.net.send({ t: "state", from: this.me, ...state })) {
        this.lastStateSent = key;
        this.lastStateTime = now;
      }
    }
    this.myState = state;

    // partner -> ghost in my game
    const online = now - this.partnerSeen < 6000;
    const p = this.partner;
    const P = O.partner;
    if (p && online) {
      w16(P, p.map); w16(P + 2, p.x); w16(P + 4, p.z); w16(P + 6, p.y);
      w8(P + 8, p.facing); w8(P + 9, p.gender); w8(P + 10, p.visible ? 1 : 0);
      this.partnerSeq = (this.partnerSeq + 1) >>> 0;
      w32(O.partnerSeq, this.partnerSeq);
    } else {
      w8(P + 10, 0);
    }

    // my deaths
    const seq = r32(O.deathSeq);
    if (this.lastDeathSeq === null || seq < this.lastDeathSeq) this.lastDeathSeq = Math.max(0, seq - 8);
    while (this.lastDeathSeq < seq) {
      const d = O.deaths + (this.lastDeathSeq % 8) * 8;
      const death = { id: String(r32(d + 4)), metLoc: r16(d), species: r16(d + 2) };
      this.lastDeathSeq++;
      if (!this.sentDeaths[death.id] && !this.graves.some((g) => g.player === this.me && g.id === death.id)) {
        this.sentDeaths[death.id] = death;
        if (!this.graves.length) unlock("first_blood");
        if (this.partnerParty.some((t) => linkOf(t) === death.metLoc && !(t.flags & (F_DEAD | F_EGG)))) unlock("traitor");
        this.graves.push({ player: this.me, ...death, time: now });
        this.store.set("graves", this.graves);
        this.store.set("sentDeaths", this.sentDeaths);
        meta.data.totalDeaths += 1;
        meta.save();
        if (!this.linkedDead.includes(death.metLoc)) deathScreen(death, false);
        toast(`${speciesName(death.species)} (${linkName(death.metLoc)}) est mort…`, true);
      }
    }
    // (re)send unacked deaths
    if (now - (this.lastDeathResend || 0) > 4000) {
      this.lastDeathResend = now;
      for (const death of Object.values(this.sentDeaths)) this.net.send({ t: "death", from: this.me, ...death });
    }

    // party summary
    const party = [];
    for (let i = 0; i < r8(O.partyCount) && i < 6; i++) {
      const q = O.party + i * 12;
      party.push({ species: r16(q), level: r8(q + 2), flags: r8(q + 3), metLoc: r16(q + 4), hp: r16(q + 6), maxHp: r16(q + 8), link: r16(q + 10) });
    }
    this.myParty = party;
    const details = [];
    for (let i = 0; i < party.length; i++) {
      const q = O.details + i * 20;
      const ivs = r32(q);
      details.push({
        ivs: [0, 1, 2, 3, 4, 5].map((k) => (ivs >>> (5 * k)) & 31),
        moves: [0, 1, 2, 3].map((k) => r16(q + 4 + 2 * k)),
        item: r16(q + 12), nature: r8(q + 14), ability: r8(q + 15), status: r32(q + 16),
      });
    }
    this.myDetails = details;
    const inBattle = r8(O.inBattle) === 1;
    this.stats = {
      badges: r8(O.badges), cap: r16(O.levelCap), trainers: r16(O.trainersBeaten),
      seconds: r32(O.playSeconds), zones: r16(O.zonesUsed), inBattle,
      deaths: this.graves.filter((g) => g.player === this.me).length,
      location: state.map ? mapName(state.map) : "",
    };
    this.updateCatchBanner(inBattle ? r8(O.catchBlocked) : 0);
    // dupes clause between players: my Pokédex -> partner, theirs -> my game
    this.myCaught = u8ToB64(new Uint8Array(dv.buffer, b + CAUGHT.mine, CAUGHT.size).slice());
    if (this.partnerCaught) {
      const bytes = b64ToU8(this.partnerCaught);
      if (bytes.length === CAUGHT.size) new Uint8Array(dv.buffer, b + CAUGHT.partner, CAUGHT.size).set(bytes);
    }
    const done = r8(O.commandDone);
    if (this.lastCommandDone !== null && done !== this.lastCommandDone) {
      if (this.silentCommand) { this.silentCommand = false; $("bar-cap").textContent = "💾"; } else toast("C’est fait ✔︎");
    }
    this.lastCommandDone = done;

    // run lost: every Pokémon of the party is dead
    const alive = party.filter((m) => !(m.flags & 3));
    if (party.length && !alive.length && !this.runOver) {
      if (!this.allDeadSince) this.allDeadSince = now;
      if (now - this.allDeadSince > 4000) this.endRun("Toute l’équipe de " + this.me + " est morte");
    } else {
      this.allDeadSince = 0;
    }

    const pkey = JSON.stringify([party, details, this.stats, this.myCaught]);
    if (pkey !== this.lastPartySent || now - this.lastPartyTime > (inBattle ? 1500 : 20000)) {
      if (this.net.send({ t: "party", from: this.me, mons: party, details, stats: this.stats, caught: this.myCaught, run: RUN.id,
        meta: meta.summary(), bets: this.bets.filter((x) => x.by === this.me), ev: eventText(RUN.event) })) {
        this.lastPartySent = pkey;
        this.lastPartyTime = now;
      }
    }

    // strict rule: a live Pokémon caught where the partner's linked one died, dies
    for (const mon of party) {
      if (!(mon.flags & (F_DEAD | F_EGG)) && this.linkedDead.includes(mon.link) && !this.pendingKills.some((k) => k.loc === mon.link)) {
        this.pendingKills.push({ loc: mon.link });
        toast(`${linkName(mon.link)} : ce lien est déjà mort`, true);
      }
    }

    // kill queue -> game
    const wseq = r32(O.killWriteSeq), rseq = r32(O.killReadSeq);
    for (const k of this.pendingKills) {
      if (k.writeSeq !== undefined && k.writeSeq >= wseq) delete k.writeSeq; // game was reset: write again
    }
    let w = wseq;
    for (const k of this.pendingKills) {
      if (k.writeSeq !== undefined || w - rseq >= 8) continue;
      w16(O.killLocations + (w % 8) * 2, k.loc);
      k.writeSeq = w;
      w++;
    }
    if (w !== wseq) w32(O.killWriteSeq, w);
    this.pendingKills = this.pendingKills.filter((k) => k.writeSeq === undefined || k.writeSeq >= rseq);
    const pk = JSON.stringify(this.pendingKills);
    if (pk !== this.lastPk) { this.lastPk = pk; this.store.set("pendingKills", this.pendingKills); }

    // measured game speed: suggest the slow device mode once if it can't keep up
    const fr = r32(O.frame);
    if (!this.fpsAt) { this.fpsAt = now; this.fpsFrame = fr; }
    else if (now - this.fpsAt > 15000) {
      const fps = (fr - this.fpsFrame) * 1000 / (now - this.fpsAt);
      this.fps = Math.round(fps);
      this.fpsAt = now; this.fpsFrame = fr;
      if (fps > 5 && fps < 45 && !LITE() && !store.get("liteAsked", false) && !$("ff").classList.contains("on")) {
        store.set("liteAsked", true);
        if (confirm(`Le jeu tourne à ${Math.round(fps)} images/s sur cet appareil (60 = fluide). Activer le mode appareil lent ? (sauvegarde d'abord dans le jeu)`)) {
          settings.lite = true; saveSettings(); location.reload();
        }
      }
    }
    // auto-save: every 6 minutes while walking around, only if the game changed since the
    // last one (a DS save pauses the game ~1 s: it is announced so it is not a "freeze")
    if (!this.lastAutoSave) this.lastAutoSave = now;
    if (state.visible && !inBattle && !this.trade && r8(O.command) === 0 && !this.pendingCommand && now - this.lastAutoSave > 360000) {
      this.lastAutoSave = now;
      const key = JSON.stringify([party, state.badges, state.map]);
      if (key !== this.lastAutoSaveKey) {
        this.lastAutoSaveKey = key;
        this.pendingCommand = CMD.save;
        this.silentCommand = true;
        toast("Sauvegarde automatique… (le jeu se fige 1 seconde)");
      }
    }
    if (r8(O.catchBlocked) === 3 && inBattle) unlock("dupe");
    this.ghostStep(dv, b, now, state, inBattle);
    this.streamer.tick();
    this.watchSurvivor(party, inBattle);
    if (now - (this.lastSlow || 0) > (LITE() ? 10000 : 2000)) {
      this.lastSlow = now;
      this.resolveBets();
      for (const a of ACHIEVEMENTS) if (a.check && !meta.data.ach[a.id]) { try { if (a.check(this)) unlock(a.id); } catch (e) { /* data not ready */ } }
      if (this.stats.seconds) { meta.data.runSeconds[RUN.id] = this.stats.seconds; }
    }

    this.updateBar(state);
  }

  onMessage(m) {
    if (!m || m.from === this.me) return;
    if (m.to) { // stream signaling (spectators)
      if (m.to === this.me) this.streamer.onMessage(m).catch((e) => console.error(e));
      return;
    }
    if (m.t === "ghost") {
      if (m.ghost && m.ghost.from) store.set("ghost_" + m.ghost.from, m.ghost);
      return;
    }
    if (String(m.from).startsWith("spec-")) return;
    this.partnerName = m.from;
    this.partnerSeen = Date.now();
    if (m.t === "state") {
      this.partner = m;
    } else if (m.t === "party") {
      this.partnerParty = m.mons || [];
      this.partnerDetails = m.details || [];
      this.partnerStats = m.stats || {};
      if (m.meta) this.partnerMeta = m.meta;
      if (m.bets && (!m.run || m.run === RUN.id)) this.mergeBets(m.bets);
      if (m.caught && (!m.run || m.run === RUN.id)) {
        this.partnerCaught = m.caught;
        this.store.set("partnerCaught", m.caught);
      }
      this.store.set("partnerParty", this.partnerParty);
      this.store.set("partnerDetails", this.partnerDetails);
      this.store.set("partnerStats", this.partnerStats);
      this.checkPartnerLowHp();
      if (!$("panel").classList.contains("hidden")) this.renderPanel();
    } else if (m.t === "tradeOffer") {
      this.onTradeOffer(m);
    } else if (m.t === "tradeAccept") {
      if (this.trade && this.trade.id === m.id && this.trade.stage === "offered") {
        this.trade.stage = "export";
        toast(`${m.from} accepte l’échange…`);
      }
    } else if (m.t === "tradeDecline") {
      if (this.trade && this.trade.id === m.id) {
        this.trade = null;
        toast(`${m.from} refuse l’échange.`);
      }
    } else if (m.t === "tradeData") {
      if (this.trade && this.trade.id === m.id) this.trade.partnerData = m.data;
    } else if (m.t === "bet") {
      this.mergeBets([m.bet]);
      toast(`${m.from} parie ${m.bet.guess === 3 ? "3+" : m.bet.guess} mort(s) pour ${m.bet.on === this.me ? "toi" : "lui"} avant le prochain badge 🎲`);
    } else if (m.t === "newRunPending") {
      pendingReset(m.info, m.from, false);
    } else if (m.t === "newRunCancel") {
      cancelReset(m.from);
    } else if (m.t === "runLost") {
      if (!this.runOver) this.endRun(m.reason || (m.from + " a perdu la run"), true);
    } else if (m.t === "newRun") {
      toast(`${m.from} lance la ${m.run} : nouvelle randomisation…`);
      if (m.info && m.info.id) store.set("run", m.info); // without the cloud (local tests)
      setTimeout(() => { sessionStorage.setItem("sl_fresh", "1"); location.reload(); }, 1500);
    } else if (m.t === "death") {
      this.net.send({ t: "ack", from: this.me, id: m.id });
      if (this.processedDeaths.includes(m.id)) return;
      this.processedDeaths.push(m.id);
      this.store.set("processedDeaths", this.processedDeaths);
      this.graves.push({ player: m.from, id: m.id, metLoc: m.metLoc, species: m.species, time: Date.now() });
      this.store.set("graves", this.graves);
      if (!this.linkedDead.includes(m.metLoc)) this.linkedDead.push(m.metLoc);
      this.store.set("linkedDead", this.linkedDead);
      this.pendingKills.push({ loc: m.metLoc });
      this.store.set("pendingKills", this.pendingKills);
      toast(`Lien brisé : ${speciesName(m.species)} de ${m.from} est mort → ton Pokémon de ${linkName(m.metLoc)} meurt aussi`, true);
      const victim = this.myParty.find((x) => linkOf(x) === m.metLoc && !(x.flags & (F_DEAD | F_EGG)));
      if (victim) {
        unlock("victim");
        deathScreen(victim, true, m.from);
        // my Pokémon died too: it counts in my deaths (bets, stats)
        this.graves.push({ player: this.me, id: "link:" + m.id, metLoc: m.metLoc, species: victim.species, time: Date.now(), linked: true });
        this.store.set("graves", this.graves);
      }
    } else if (m.t === "ack") {
      if (this.sentDeaths[m.id]) {
        delete this.sentDeaths[m.id];
        this.store.set("sentDeaths", this.sentDeaths);
      }
    }
  }

  alive() { return this.myParty.filter((m) => !(m.flags & (F_DEAD | F_EGG))); }

  // The partner's ghost waits where their last run ended.
  myGhost() { return RUN.event && RUN.event.ghosts ? RUN.event.ghosts[this.me] : null; }
  ghostStep(dv, b, now, state, inBattle) {
    const g = this.myGhost();
    if (!g || g.mapsec == null || this.store.get("ghostDone", false)) return;
    if (this.ghost) {
      const res = dv.getUint8(b + GHOST.result);
      if (this.ghost.sent && res) {
        this.store.set("ghostDone", res);
        if (res === 1) { toast(`👻 Tu as vaincu le fantôme de ${g.from} !`); unlock("exorcist"); }
        else { toast(`👻 Le fantôme de ${g.from} t’a terrassé…`, true); unlock("haunted"); }
        this.ghost = null;
      } else if (!this.ghost.sent && now >= this.ghost.at && dv.getUint8(b + O.command) === 0 && state.visible) {
        const team = b64ToU8(g.team);
        new Uint8Array(dv.buffer, b + GHOST.in, team.length).set(team);
        const name = encodeName(g.from);
        for (let i = 0; i < 8; i++) dv.setUint16(b + GHOST.name + 2 * i, i < name.length ? name[i] : 0xffff, true);
        dv.setUint8(b + GHOST.count, g.count);
        dv.setUint8(b + GHOST.gender, 0);
        dv.setUint8(b + GHOST.result, 0);
        dv.setUint8(b + O.command, CMD.ghost);
        this.ghost.sent = true;
      }
      return;
    }
    if (!state.visible || inBattle || !this.alive().length || GD.maps[state.map] !== g.mapsec) return;
    this.ghost = { at: now + 3000, sent: false };
    overlay(`<div class="fx-big">👻</div><div class="fx-title">Le fantôme de ${esc(g.from)} te défie !</div>
      <div class="mute">Son équipe de la run ${g.run} : ${g.species.map((n) => esc(speciesName(n))).join(", ")}</div>`, "fx-dark", 3000);
    playNotes([[196, 0.3], [185, 0.3], [175, 0.3], [165, 0.8]], "sine", 0.1);
  }
  myDeaths() { return this.graves.filter((g) => g.player === this.me).length; }
  deathsOf(who) {
    return who === this.me ? this.myDeaths() : Math.max((this.partnerStats || {}).deaths || 0, this.graves.filter((g) => g.player === who).length);
  }
  badgesOf(who) { return who === this.me ? (this.stats.badges || 0) : ((this.partnerStats || {}).badges || 0); }

  // a Pokémon in the red (< 10 % HP) that is still alive when the battle ends
  watchSurvivor(party, inBattle) {
    if (inBattle) {
      party.forEach((m, i) => { if (m.hp > 0 && m.maxHp && m.hp * 10 <= m.maxHp) this.lowWatch[i + ":" + m.species] = true; });
    } else if (Object.keys(this.lowWatch).length) {
      if (party.some((m, i) => this.lowWatch[i + ":" + m.species] && m.hp > 0 && !(m.flags & F_DEAD))) unlock("survivor");
      this.lowWatch = {};
    }
  }

  mergeBets(list) {
    let changed = false;
    for (const b of list || []) {
      const cur = this.bets.find((x) => x.id === b.id);
      if (!cur) { this.bets.push(b); changed = true; }
      else if (b.resolved && !cur.resolved) { Object.assign(cur, b); changed = true; }
    }
    if (changed) this.store.set("bets", this.bets);
  }

  placeBet(on, guess) {
    if (this.bets.some((b) => !b.resolved && b.by === this.me && b.on === on)) return;
    const bet = { id: this.me + ":" + Date.now(), by: this.me, on, guess, d0: this.deathsOf(on), b0: this.badgesOf(on), time: Date.now() };
    this.bets.push(bet);
    this.store.set("bets", this.bets);
    this.net.send({ t: "bet", from: this.me, bet });
    toast(`Pari enregistré : ${guess === 3 ? "3+" : guess} mort(s) pour ${on === this.me ? "toi" : on} 🎲`);
  }

  // A bet is settled when its player gets the next badge (or the run ends).
  resolveBets(force) {
    let changed = false;
    for (const b of this.bets) {
      if (b.resolved) continue;
      if (!force && this.badgesOf(b.on) <= b.b0) continue;
      const actual = Math.max(0, this.deathsOf(b.on) - b.d0);
      const diff = Math.abs(Math.min(actual, 3) - b.guess);
      b.resolved = true; b.actual = actual; b.pts = diff === 0 ? 3 : diff === 1 ? 1 : 0;
      changed = true;
      if (b.by === this.me) {
        meta.data.points += b.pts;
        if (b.pts === 3) meta.data.betsExact += 1;
        if (b.on === this.me && b.guess === 0 && actual >= 2) unlock("overconfident");
        meta.save();
        toast(`🎲 Pari sur ${b.on === this.me ? "toi" : b.on} : ${actual} mort(s) → +${b.pts} point(s)`);
      }
    }
    if (changed) this.store.set("bets", this.bets);
  }

  healsLeft() {
    const limit = runEffects().heals;
    if (limit < 0) return Infinity;
    const badges = this.stats.badges || 0;
    if (this.heals.badges !== badges) this.heals = { badges, used: 0 };
    return Math.max(0, limit - this.heals.used);
  }

  command(name) {
    if (name === "heal") {
      if (this.healsLeft() <= 0) return toast(runHas("noheal") ? "Pas de soin à distance dans cette run 🚑" : "Plus de soin à distance avant le prochain badge.", true);
      this.heals.used += 1;
      this.store.set("heals", this.heals);
    }
    this.pendingCommand = CMD[name];
    toast(name === "heal" ? "Soin en cours…" : name === "bury" ? "Les morts vont au cimetière (boîte « Graveyard » du PC)…"
      : "Ouverture… (dès que tu es libre de bouger)");
  }

  debug(cmd, args) {
    (this.debugQueue = this.debugQueue || []).push([cmd, args]);
    toast("Debug : commande " + cmd + " envoyée");
  }

  // -- trades between linked Pokémon (same capture area), 3 per run ---------

  tradeablePairs() {
    const pairs = [];
    this.myParty.forEach((mine) => {
      if (mine.flags & (F_DEAD | F_EGG)) return;
      const theirs = this.partnerParty.find((t) => linkOf(t) === linkOf(mine) && !(t.flags & (F_DEAD | F_EGG)));
      if (theirs) pairs.push({ loc: linkOf(mine), mine, theirs });
    });
    return pairs;
  }

  offerTrade(loc) {
    if (this.trades >= runEffects().trades) return toast(`Plus d’échange possible dans cette run (${runEffects().trades} max).`, true);
    if (Date.now() - this.partnerSeen > 6000) return toast(`${this.partnerName} n’est pas connecté.`, true);
    if (this.trade) return toast("Un échange est déjà en cours.", true);
    const id = String(Date.now());
    this.trade = { id, loc, stage: "offered", started: Date.now() };
    this.net.send({ t: "tradeOffer", from: this.me, id, loc, trades: this.trades });
    toast(`Proposition envoyée à ${this.partnerName}…`);
    $("panel").classList.add("hidden");
  }

  onTradeOffer(m) {
    const linked = (x) => linkOf(x) === m.loc && !(x.flags & (F_DEAD | F_EGG));
    const mine = this.myParty.find(linked);
    const theirs = this.partnerParty.find(linked);
    const used = Math.max(this.trades, m.trades || 0);
    if (this.trade || !mine || used >= runEffects().trades) {
      this.net.send({ t: "tradeDecline", from: this.me, id: m.id });
      return;
    }
    const ok = window.confirm(`${m.from} propose d’échanger son ${theirs ? speciesName(theirs.species) : "Pokémon"} contre ton `
      + `${speciesName(mine.species)} (${linkName(m.loc)}).\nÉchanges utilisés : ${used}/${runEffects().trades}. Accepter ?`);
    if (!ok) {
      this.net.send({ t: "tradeDecline", from: this.me, id: m.id });
      return;
    }
    this.trade = { id: m.id, loc: m.loc, stage: "export", started: Date.now() };
    this.net.send({ t: "tradeAccept", from: this.me, id: m.id });
    toast("Échange accepté, ne bouge plus quelques secondes…");
  }

  tradeStep(dv, b, now) {
    const t = this.trade;
    const r8 = (o) => dv.getUint8(b + o);
    if (now - t.started > 90000) {
      this.trade = null;
      return toast("Échange annulé (trop long). Réessayez quand vous êtes libres de bouger.", true);
    }
    if (r8(O.command) !== 0) return; // a command is still waiting for the game
    if (t.stage === "export") {
      const slot = this.myParty.findIndex((x) => linkOf(x) === t.loc && !(x.flags & (F_DEAD | F_EGG)));
      if (slot < 0) {
        this.trade = null;
        return toast("Échange annulé : le Pokémon n’est plus dans l’équipe.", true);
      }
      t.slot = slot;
      dv.setUint8(b + TRADE.slot, slot);
      dv.setUint8(b + TRADE.result, 0);
      dv.setUint8(b + O.command, CMD.tradeExport);
      t.stage = "exporting";
    } else if (t.stage === "exporting" && r8(TRADE.result) !== 0) {
      if (r8(TRADE.result) !== 1) { this.trade = null; return toast("Échange impossible.", true); }
      const bytes = new Uint8Array(dv.buffer, b + TRADE.out, TRADE.size).slice();
      this.net.send({ t: "tradeData", from: this.me, id: t.id, data: u8ToB64(bytes) });
      t.stage = "waiting";
    } else if (t.stage === "waiting" && t.partnerData) {
      const bytes = b64ToU8(t.partnerData);
      if (bytes.length !== TRADE.size) { this.trade = null; return toast("Échange corrompu, annulé.", true); }
      new Uint8Array(dv.buffer, b + TRADE.in, TRADE.size).set(bytes);
      dv.setUint8(b + TRADE.slot, t.slot);
      dv.setUint8(b + TRADE.result, 0);
      dv.setUint8(b + O.command, CMD.tradeImport);
      t.stage = "importing";
    } else if (t.stage === "importing" && r8(TRADE.result) !== 0) {
      const ok = r8(TRADE.result) === 1;
      this.trade = null;
      if (ok) {
        this.trades += 1;
        this.store.set("trades", this.trades);
        toast(`Échange réussi ! (${this.trades}/${runEffects().trades}) Pense à sauvegarder.`);
      } else {
        toast("L’import a échoué.", true);
      }
    }
  }

  updateCatchBanner(code) {
    const el = $("catch-banner");
    const text = code === 1 ? "Zone déjà utilisée : capture impossible"
      : code === 2 ? "Doublon : espèce déjà capturée, la zone reste libre"
      : code === 3 ? `Doublon : ${this.partnerName} l’a déjà, la zone reste libre` : "";
    el.textContent = text;
    el.classList.toggle("hidden", !text);
  }

  checkPartnerLowHp() {
    const st = this.partnerStats || {};
    this.partnerInBattle = !!st.inBattle;
    this.partnerParty.forEach((mon, i) => {
      const low = st.inBattle && mon.hp > 0 && mon.maxHp && mon.hp * 4 <= mon.maxHp && !(mon.flags & 3);
      const key = i + ":" + mon.species;
      if (low && !this.lowHpAlerted[key]) {
        this.lowHpAlerted[key] = true;
        lowHpAlarm();
        toast(`⚠️ ${speciesName(mon.species)} de ${this.partnerName} est dans le rouge (${mon.hp}/${mon.maxHp}) !`, true);
      } else if (!low) {
        delete this.lowHpAlerted[key];
      }
    });
  }

  summary() {
    const mine = { ...this.stats, deaths: this.graves.filter((g) => g.player === this.me).length };
    return mine;
  }

  async endRun(reason, fromPartner) {
    this.runOver = true;
    this.resolveBets(true);
    if ((this.stats.badges || 0) === 0) unlock("cursed");
    SFX.gameover();
    vibrate([500, 200, 500, 200, 1000]);
    $("end").classList.add("gameover");
    try {
      const ghost = makeGhost(this, this.dv());
      store.set("ghost_" + this.me, ghost);
      this.net.send({ t: "ghost", from: this.me, ghost });
    } catch (e) { console.error(e); }
    if (!fromPartner) this.net.send({ t: "runLost", from: this.me, reason });
    if (window.cloud) window.cloud.report(this.summary());
    const me = this.summary(), them = this.partnerStats || {};
    const graves = (who) => this.graves.filter((g) => g.player === who).length;
    const row = (label, a, b) => `<tr><td class="mute">${label}</td><td>${a ?? "—"}</td><td>${b ?? "—"}</td></tr>`;
    $("end-reason").textContent = reason;
    $("end-stats").innerHTML = `<tr><th></th><th>${esc(this.me)}</th><th>${esc(this.partnerName)}</th></tr>` +
      row("Badges", me.badges, them.badges) +
      row("Dresseurs battus", me.trainers, them.trainers) +
      row("Pokémon morts", graves(this.me), graves(this.partnerName)) +
      row("Zones explorées", me.zones, them.zones) +
      row("Temps de jeu", me.seconds != null ? fmtTime(me.seconds) : null, them.seconds != null ? fmtTime(them.seconds) : null) +
      row("Dernier lieu", esc(me.location || ""), esc(them.location || ""));
    const worst = graves(this.me) === graves(this.partnerName) ? "égalité"
      : (graves(this.me) > graves(this.partnerName) ? this.me : this.partnerName);
    $("end-worst").textContent = "Le plus gros fossoyeur : " + worst;
    $("end").classList.remove("hidden");
  }

  updateBar(state) {
    const online = Date.now() - this.partnerSeen < 6000;
    $("dot").style.background = online ? "var(--ok)" : (this.net.ready ? "#555" : "var(--dead)");
    let text;
    if (!this.net.ready) text = "Connexion au serveur…";
    else if (!online) text = `${this.partnerName} : hors ligne`;
    else if (!this.partner || !this.partner.map) text = `${this.partnerName} : connecté (pas encore en jeu)`;
    else text = `${this.partnerName} : ${mapName(this.partner.map)}` + (this.partner.visible ? "" : " (menu/combat)");
    $("bar-text").textContent = text;
    $("bar-cap").textContent = state && state.cap ? "Niv. max " + state.cap : "";
  }

  renderPanel() {
    $("panel-teams").innerHTML = renderTeam(this.me, this.myParty, this.myDetails, this.stats)
      + renderTeam(this.partnerName, this.partnerParty, this.partnerDetails, this.partnerStats);
    $("panel-pairs").innerHTML = renderPairs([this.me, this.partnerName], [this.myParty, this.partnerParty], this.graves);
    const info = manifest && poolEntry(this.me);
    $("panel-info").textContent = runLabel() + " · " + eventText(RUN.event)
      + ` · soins à distance : ${this.healsLeft() === Infinity ? "illimités" : this.healsLeft() + " avant le prochain badge"}`
      + (runEffects().starterClause ? " · clause du starter" : "")
      + (this.myGhost() ? ` · 👻 fantôme de ${this.myGhost().from} : ${mapsecName(this.myGhost().mapsec)}`
        + (this.store.get("ghostDone", 0) === 1 ? " (vaincu)" : this.store.get("ghostDone", 0) ? " (perdu)" : " (rôde encore)") : "")
      + (RUN.same === true ? " · mêmes Pokémon sauvages" : " · Pokémon sauvages différents, mêmes dresseurs")
      + (info ? ` · graine « ${info.seed} »` : "")
      + (window.cloud ? ` · Compte : ${window.cloud.status}` : "");
    $("panel-graves").innerHTML = renderGraves(this.graves);
    const pairs = this.tradeablePairs();
    $("trade-title").textContent = `Échanges (${this.trades}/${runEffects().trades})`;
    $("panel-trades").innerHTML = this.trades >= runEffects().trades ? '<div class="mute">Plus d’échange possible dans cette run.</div>'
      : pairs.length ? pairs.map((p) => `<button class="ghost trade-btn" data-loc="${p.loc}">${esc(linkName(p.loc))} : `
        + `ton ${esc(speciesName(p.mine.species))} ⇄ son ${esc(speciesName(p.theirs.species))}</button>`).join("")
      : '<div class="mute">Aucune paire échangeable : il faut deux Pokémon vivants du même lieu, dans vos deux équipes.</div>';
    for (const btn of document.querySelectorAll(".trade-btn")) btn.onclick = () => this.offerTrade(Number(btn.dataset.loc));
    $("cmd-heal").textContent = "❤️ Soigner" + (this.healsLeft() === Infinity ? "" : ` (${this.healsLeft()})`);
    $("panel-bets").innerHTML = renderBets(this);
    for (const btn of document.querySelectorAll(".bet-btn")) {
      btn.onclick = () => {
        const sel = [...document.querySelectorAll(".bet-sel")].find((x) => x.dataset.on === btn.dataset.on);
        this.placeBet(btn.dataset.on, Number(sel.value));
        this.renderPanel();
      };
    }
    $("panel-ach").innerHTML = renderAchievements(this.partnerMeta, this.partnerName);
    if (window.cloud) window.cloud.history().then((h) => { $("panel-history").innerHTML = renderHistory(h); });
  }
}

// ---------------------------------------------------------------------------
// Rendering helpers (also used by spectate.html)
// ---------------------------------------------------------------------------

// Pokémon sprites (PokeAPI sprite repository, HeartGold/SoulSilver style)
function spriteImg(species, shiny) {
  if (!species || species > 493) return "";
  return `<img class="sprite" loading="lazy" alt="" src="https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/versions/generation-iv/heartgold-soulsilver/${shiny ? "shiny/" : ""}${species}.png">`;
}

function hpBar(hp, max) {
  const pct = max ? Math.round(100 * hp / max) : 0;
  const color = pct > 50 ? "var(--ok)" : pct > 20 ? "var(--acc)" : "var(--dead)";
  return `<div class="hp"><div style="width:${pct}%;background:${color}"></div></div>`;
}

function renderTeam(name, party, details, stats) {
  stats = stats || {};
  const head = `<h2>${esc(name)} <span class="mute" style="font-weight:400;font-size:13px">`
    + `${stats.badges ?? 0} badge(s) · niv. max ${stats.cap ?? "?"} · ${stats.trainers ?? 0} dresseurs battus`
    + `${stats.inBattle ? " · ⚔️ en combat" : ""}</span></h2>`;
  if (!party || !party.length) return head + '<div class="mute">Pas encore de données</div>';
  return head + party.map((m, i) => {
    const d = (details || [])[i] || {};
    const dead = m.flags & 1, egg = m.flags & 2;
    const ivs = d.ivs ? `IV ${d.ivs.join("/")}` : "";
    const moves = d.moves ? d.moves.filter((x) => x).map(moveName).join(" · ") : "";
    return `<div class="mon ${dead ? "dead" : ""}">
      <div class="row1">${egg ? "" : spriteImg(m.species, m.flags & 8)}<b>${egg ? "Œuf" : esc(speciesName(m.species))}</b>${m.flags & 8 ? " ✨" : ""} <span class="mute">N.${m.level}</span>
        <span class="mute" style="margin-left:auto">${esc(linkName(linkOf(m)))}</span></div>
      ${egg ? "" : hpBar(m.hp, m.maxHp)}
      ${egg ? "" : `<div class="mute small">${m.hp}/${m.maxHp} PV · ${esc(natureName(d.nature))} · ${esc(abilityName(d.ability))}${d.item ? " · " + esc(itemName(d.item)) : ""}</div>
      <div class="small">${esc(moves)}</div><div class="mute small">${ivs} (PV/Atq/Déf/Vit/AtqS/DéfS)</div>`}
    </div>`;
  }).join("");
}

function renderPairs(names, parties, graves) {
  const routes = {};
  names.forEach((name, k) => {
    for (const m of parties[k] || []) if (!(m.flags & F_EGG)) (routes[linkOf(m)] ||= {})[name] = { species: m.species, dead: !!(m.flags & 1) };
  });
  for (const g of graves) ((routes[g.metLoc] ||= {})[g.player] ||= { species: g.species, dead: true });
  return `<tr><th>Lieu</th>${names.map((n) => `<th>${esc(n)}</th>`).join("")}</tr>` +
    Object.entries(routes).map(([loc, ms]) => {
      const dead = Object.values(ms).some((x) => x.dead);
      return `<tr class="${dead ? "pdead" : ""}"><td>${esc(linkName(loc))}</td>${names.map((n) =>
        `<td>${ms[n] ? esc(speciesName(ms[n].species)) + (ms[n].dead ? " †" : "") : "—"}</td>`).join("")}</tr>`;
    }).join("");
}

function renderGraves(graves) {
  return graves.length ? graves.slice().reverse().map((g) =>
    `<tr><td>${new Date(g.time).toLocaleString()}</td><td>${esc(g.player)}</td><td>${esc(speciesName(g.species))}</td>
     <td class="mute">${esc(linkName(g.metLoc))}</td></tr>`).join("")
    : '<tr><td class="mute">Personne n’est mort. Pour l’instant.</td></tr>';
}

function renderHistory(list) {
  if (!list || !list.length) return '<tr><td class="mute">Aucune run terminée.</td></tr>';
  return list.map((r) => {
    const players = Object.entries(r.summary || {});
    return `<tr><td>${new Date(r.ended_at || r.started_at || 0).toLocaleDateString()}</td><td>Run ${r.run_id}</td>
      <td>${players.map(([n, s]) => `${esc(n)} : ${s.badges ?? 0} badges, ${s.trainers ?? 0} dresseurs, ${s.deaths ?? 0} morts`).join("<br>")}</td></tr>`;
  }).join("");
}

// short alarm (two beeps) for the partner's low HP
function lowHpAlarm() {
  if (!settings.lowHpSound) return;
  try {
    const ctx = lowHpAlarm.ctx || (lowHpAlarm.ctx = new (window.AudioContext || window.webkitAudioContext)());
    for (let k = 0; k < 3; k++) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "square"; o.frequency.value = 880;
      g.gain.value = 0.06;
      o.connect(g); g.connect(ctx.destination);
      const t = ctx.currentTime + k * 0.25;
      o.start(t); o.stop(t + 0.12);
    }
  } catch (e) { /* no audio */ }
}

// ---------------------------------------------------------------------------
// Run events (wheel), rules, bets, achievements, effects
// ---------------------------------------------------------------------------

const LEGENDS = new Set([144, 145, 146, 150, 151, 243, 244, 245, 249, 250, 251, 377, 378, 379, 380, 381, 382, 383,
  384, 385, 386, 480, 481, 482, 483, 484, 485, 486, 487, 488, 489, 490, 491, 492, 493]);

const EVENTS = [
  { id: "normal", icon: "🎮", label: "Run normale", desc: "Aucune surprise. Juste vous et la mort." },
  { id: "shiny", icon: "✨", label: "Tout shiny", desc: "Tous les Pokémon sauvages sont shiny." },
  { id: "tough", icon: "💪", label: "Dresseurs costauds", desc: "Les dresseurs ont +10 % de niveaux." },
  { id: "brutal", icon: "😡", label: "Dresseurs enragés", desc: "Les dresseurs ont +20 % de niveaux." },
  { id: "lowcap", icon: "⬇️", label: "Niveau max −3", desc: "Le niveau maximum est 3 niveaux plus bas." },
  { id: "highcap", icon: "⬆️", label: "Niveau max +3", desc: "Un peu de marge : niveau maximum +3." },
  { id: "hardcatch", icon: "🥎", label: "Captures difficiles", desc: "Taux de capture d’origine (pas de bonus)." },
  { id: "noheal", icon: "🚑", label: "Pas de soin à distance", desc: "Le bouton Soigner est désactivé : Centres Pokémon only." },
  { id: "xp2", icon: "📈", label: "XP x2", desc: "Expérience doublée." },
  { id: "xphalf", icon: "🐢", label: "XP x0,5", desc: "Expérience divisée par deux." },
  { id: "notrade", icon: "🚫", label: "Pas d’échange", desc: "Aucun échange entre vous cette run." },
  { id: "freetrade", icon: "🔁", label: "Échanges illimités", desc: "Échangez autant que vous voulez." },
  { id: "chaos", icon: "🌀", label: "Chaos", desc: "Deux événements en même temps !" },
];
const EVENT_WEIGHTS = { never: 0, rare: 1, normal: 3, often: 6 };
const DEFAULT_WHEEL = Object.fromEntries(EVENTS.map((e) => [e.id, e.id === "normal" ? "often" : "rare"]));
const eventById = (id) => EVENTS.find((e) => e.id === id) || EVENTS[0];

function wheelSettings() {
  return Object.assign({}, DEFAULT_WHEEL, settings.wheel || {});
}

function pickWeighted(list, weight) {
  const total = list.reduce((s, x) => s + weight(x), 0);
  if (total <= 0) return list[0];
  let r = Math.random() * total;
  for (const x of list) { r -= weight(x); if (r < 0) return x; }
  return list[list.length - 1];
}

// Event of the next run, drawn with the weights chosen in the settings.
function drawEvent() {
  const w = wheelSettings();
  if (settings.wheelOn === false) return { ids: ["normal"] };
  const first = pickWeighted(EVENTS, (e) => EVENT_WEIGHTS[w[e.id]] || 0);
  if (first.id !== "chaos") return { ids: [first.id] };
  const pool = EVENTS.filter((e) => !["normal", "chaos"].includes(e.id) && (EVENT_WEIGHTS[w[e.id]] || 0) > 0);
  const a = pickWeighted(pool, () => 1);
  const b = pickWeighted(pool.filter((e) => e !== a), () => 1) || a;
  return { ids: ["chaos", a.id, b.id].filter((x, i, arr) => arr.indexOf(x) === i) };
}

// Rules of the run (chosen in the settings of whoever starts it)
function runRules() {
  return Object.assign({ starterClause: true, healsPerBadge: 3 }, (RUN.event && RUN.event.rules) || {});
}
const runHas = (id) => !!(RUN.event && RUN.event.ids && RUN.event.ids.includes(id));

// Everything the run's event and rules change in the game.
function runEffects() {
  const rules = runRules();
  return {
    shiny: RUN.shiny || runHas("shiny"),
    trainerPct: runHas("brutal") ? 120 : runHas("tough") ? 110 : 100,
    capDelta: (runHas("lowcap") ? -3 : 0) + (runHas("highcap") ? 3 : 0),
    hardCatch: runHas("hardcatch"),
    expPercent: runHas("xp2") ? 200 : runHas("xphalf") ? 50 : null,
    heals: runHas("noheal") ? 0 : rules.healsPerBadge,
    trades: runHas("notrade") ? 0 : runHas("freetrade") ? 999 : TRADE.max,
    starterClause: rules.starterClause !== false,
  };
}

function eventText(ev) {
  const ids = (ev && ev.ids) || ["normal"];
  const shown = ids.filter((i) => i !== "chaos" || ids.length === 1);
  return (ids.includes("chaos") ? "🌀 Chaos : " : "") + shown.map((i) => eventById(i).icon + " " + eventById(i).label).join(" + ");
}

// ---- overlays -------------------------------------------------------------

function overlay(html, cls, ms) {
  const el = document.createElement("div");
  el.className = "fx " + (cls || "");
  el.innerHTML = html;
  el.onclick = () => el.remove();
  document.body.appendChild(el);
  if (ms) setTimeout(() => el.remove(), ms);
  return el;
}

function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* no */ } }

// small synth (no sound files)
function playNotes(notes, type = "triangle", vol = 0.08) {
  if (settings.lowHpSound === false || LITE()) return;
  try {
    const ctx = lowHpAlarm.ctx || (lowHpAlarm.ctx = new (window.AudioContext || window.webkitAudioContext)());
    let t = ctx.currentTime;
    for (const [freq, dur] of notes) {
      if (freq) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type; o.frequency.value = freq;
        g.gain.setValueAtTime(vol, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.95);
        o.connect(g); g.connect(ctx.destination);
        o.start(t); o.stop(t + dur);
      }
      t += dur;
    }
  } catch (e) { /* no audio */ }
}
const SFX = {
  death: () => playNotes([[392, 0.18], [370, 0.18], [349, 0.18], [330, 0.6]], "sawtooth", 0.05),
  broken: () => playNotes([[220, 0.12], [0, 0.05], [220, 0.12], [0, 0.05], [165, 0.9]], "square", 0.06),
  // Chopin's funeral march (public domain)
  gameover: () => playNotes([[147, 0.6], [147, 0.45], [147, 0.15], [147, 0.6], [175, 0.45], [165, 0.15],
    [165, 0.45], [147, 0.15], [147, 0.45], [139, 0.15], [147, 1.2]], "triangle", 0.12),
  achievement: () => playNotes([[523, 0.1], [659, 0.1], [784, 0.1], [1047, 0.3]], "square", 0.04),
  wheelTick: () => playNotes([[880, 0.03]], "square", 0.02),
  wheelEnd: () => playNotes([[659, 0.12], [784, 0.12], [988, 0.4]], "triangle", 0.08),
};

function deathScreen(mon, linked, partnerName) {
  if (linked) {
    overlay(`<div class="fx-big">💔</div><div class="fx-title">LIEN BRISÉ</div>
      <div>Ton <b>${esc(speciesName(mon.species))}</b> meurt avec celui de ${esc(partnerName)}…</div>
      <div class="mute small">${esc(linkName(mon.metLoc))}</div>`, "fx-red fx-shake", 4500);
    SFX.broken();
    vibrate([200, 100, 400]);
  } else {
    overlay(`<div class="fx-big">💀</div><div class="fx-title">${esc(speciesName(mon.species))} est mort</div>
      <div class="mute small">${esc(linkName(mon.metLoc))}</div>`, "fx-dark", 3500);
    SFX.death();
    vibrate(300);
  }
}

// Wheel shown once per run on each device.
function showWheel(ev, onDone) {
  if (LITE()) { toast("Run " + RUN.id + " : " + eventText(ev)); if (onDone) onDone(); return; }
  const ids = (ev && ev.ids) || ["normal"];
  const final = ids.includes("chaos") ? eventById("chaos") : eventById(ids[0]);
  const el = overlay(`<div class="mute">Run ${RUN.id} — la roue tourne…</div>
    <div class="wheel"><div class="wheel-item" id="wheel-item">🎰</div></div>
    <div id="wheel-desc" class="mute" style="min-height:3em"></div>`, "fx-wheel");
  el.onclick = null;
  const item = el.querySelector("#wheel-item");
  let k = 0, delay = 60;
  const spin = () => {
    const e = k < 26 ? EVENTS[Math.floor(Math.random() * EVENTS.length)] : final;
    item.textContent = e.icon + " " + e.label;
    SFX.wheelTick();
    k++;
    if (k <= 26) { delay *= 1.12; setTimeout(spin, delay); return; }
    SFX.wheelEnd();
    item.textContent = eventText(ev);
    el.querySelector("#wheel-desc").innerHTML = ids.filter((i) => i !== "chaos" || ids.length === 1)
      .map((i) => esc(eventById(i).desc)).join("<br>") + "<br><br><b>Touchez pour jouer</b>";
    el.onclick = () => { el.remove(); if (onDone) onDone(); };
  };
  spin();
}

// ---- player meta (kept across runs, in the cloud) --------------------------

const meta = {
  data: null,
  player: null,
  load(player, cloudMeta) {
    this.player = player;
    const local = store.get(player + "_meta", null);
    this.data = Object.assign({ points: 0, betsExact: 0, ach: {}, totalDeaths: 0, runs: 0, seen: {}, runSeconds: {} },
      (cloudMeta && (!local || (cloudMeta.t || 0) >= (local.t || 0))) ? cloudMeta : local || {});
    if (this.data.lastRun !== RUN.id) {
      this.data.lastRun = RUN.id;
      this.data.runs += 1;
      this.save();
    }
  },
  save() {
    this.data.t = Date.now();
    store.set(this.player + "_meta", this.data);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (window.cloud && SB) window.cloud.rpc("sl_put_meta", { p_meta: this.data }).catch(() => {});
    }, 4000);
  },
  summary() {
    return { points: this.data.points, ach: Object.keys(this.data.ach).length };
  },
};

// ---- achievements ------------------------------------------------------------

// check(s): s = SoulLink instance, called every 2 s. Hidden ones show "???" until unlocked.
const ACHIEVEMENTS = [
  { id: "first_catch", name: "Premier compagnon", desc: "Utiliser sa première zone de capture.", check: (s) => s.stats.zones >= 1 },
  { id: "badge1", name: "Premier badge", desc: "Gagner un badge.", check: (s) => s.stats.badges >= 1 },
  { id: "badge4", name: "À mi-chemin", desc: "4 badges dans une run.", check: (s) => s.stats.badges >= 4 },
  { id: "badge8", name: "Maître de Johto", desc: "8 badges dans une run.", check: (s) => s.stats.badges >= 8 },
  { id: "badge16", name: "Légende de Kanto", desc: "16 badges dans une run.", check: (s) => s.stats.badges >= 16 },
  { id: "full_team", name: "Équipe complète", desc: "6 Pokémon vivants dans l’équipe.", check: (s) => s.alive().length >= 6 },
  { id: "lvl50", name: "Vétéran", desc: "Un Pokémon niveau 50.", check: (s) => s.myParty.some((m) => m.level >= 50 && !(m.flags & F_EGG)) },
  { id: "trade1", name: "Donnant-donnant", desc: "Faire un échange entre vous.", check: (s) => s.trades >= 1 },
  { id: "trade3", name: "Marchand de tapis", desc: "3 échanges dans une run.", check: (s) => s.trades >= 3 },
  { id: "bonus", name: "Cadeau !", desc: "Obtenir un Pokémon bonus ★.", check: (s) => s.myParty.some((m) => m.flags & F_BONUS) },
  { id: "legend", name: "Légendaire", desc: "Un légendaire vivant dans l’équipe.", check: (s) => s.alive().some((m) => LEGENDS.has(m.species)) },
  { id: "shiny", name: "Brillant", desc: "Un shiny dans l’équipe.", check: (s) => s.myParty.some((m) => m.flags & 8) },
  { id: "zones10", name: "Explorateur", desc: "10 zones utilisées dans une run.", check: (s) => s.stats.zones >= 10 },
  { id: "trainers50", name: "Bagarreur", desc: "50 dresseurs battus dans une run.", check: (s) => s.stats.trainers >= 50 },
  { id: "nodeath1", name: "Sans bavure", desc: "Premier badge sans aucune mort.", check: (s) => s.stats.badges >= 1 && s.myDeaths() === 0 },
  { id: "nodeath4", name: "Intouchable", desc: "4 badges sans aucune mort.", check: (s) => s.stats.badges >= 4 && s.myDeaths() === 0 },
  { id: "deaths10", name: "Fossoyeur", desc: "10 Pokémon morts au total.", check: () => meta.data.totalDeaths >= 10 },
  { id: "deaths50", name: "Croque-mort", desc: "50 Pokémon morts au total.", check: () => meta.data.totalDeaths >= 50 },
  { id: "runs5", name: "Acharné", desc: "Jouer 5 runs.", check: () => meta.data.runs >= 5 },
  { id: "runs20", name: "Accro", desc: "Jouer 20 runs.", check: () => meta.data.runs >= 20 },
  { id: "marathon", name: "Marathon", desc: "10 h de jeu au total.", check: () => Object.values(meta.data.runSeconds).reduce((a, b) => a + b, 0) >= 36000 },
  { id: "wheel", name: "Tourne la roue", desc: "Tomber sur un événement.", check: () => !!RUN.event && !runHas("normal") },
  { id: "bet_exact", name: "Devin", desc: "Gagner un pari exact.", check: () => meta.data.betsExact >= 1 },
  { id: "bet_oracle", name: "Oracle", desc: "3 paris exacts.", check: () => meta.data.betsExact >= 3 },
  { id: "points20", name: "Bookmaker", desc: "20 points de paris.", check: () => meta.data.points >= 20 },
  // hidden
  { id: "jackpot", hidden: true, name: "Jackpot", desc: "Un légendaire bonus ★.", check: (s) => s.myParty.some((m) => (m.flags & F_BONUS) && LEGENDS.has(m.species)) },
  { id: "speedrun", hidden: true, name: "Pressé", desc: "Premier badge en moins de 30 min de jeu.", check: (s) => s.stats.badges >= 1 && s.stats.seconds > 0 && s.stats.seconds < 1800 },
  { id: "insomnia", hidden: true, name: "Insomniaque", desc: "Jouer entre 2 h et 5 h du matin.", check: () => { const h = new Date().getHours(); return h >= 2 && h < 5; } },
  { id: "graveyard", hidden: true, name: "Cimetière plein", desc: "6 morts dans une seule run.", check: (s) => s.myDeaths() >= 6 },
  { id: "dazzled", hidden: true, name: "Ébloui", desc: "Tomber sur « Tout shiny ».", check: () => runHas("shiny") },
  { id: "chaos", hidden: true, name: "Agent du chaos", desc: "Tomber sur « Chaos ».", check: () => runHas("chaos") },
  { id: "first_blood", hidden: true, name: "Premier sang", desc: "Être le premier à perdre un Pokémon dans la run." },
  { id: "traitor", hidden: true, name: "Traître", desc: "Ta mort a tué le Pokémon de l’autre." },
  { id: "victim", hidden: true, name: "Victime collatérale", desc: "Perdre un Pokémon à cause de l’autre." },
  { id: "cursed", hidden: true, name: "Run maudite", desc: "Perdre une run avant le premier badge." },
  { id: "quitter", hidden: true, name: "Lâcheur", desc: "Relancer une run alors que personne n’est mort." },
  { id: "saved", hidden: true, name: "Sauvé par le gong", desc: "Annuler un reset." },
  { id: "survivor", hidden: true, name: "Sur le fil", desc: "Un Pokémon à moins de 10 % de PV survit au combat." },
  { id: "too_slow", hidden: true, name: "Trop lent", desc: "Vouloir un starter que l’autre a déjà pris." },
  { id: "dupe", hidden: true, name: "Chasse gardée", desc: "Tomber sur un Pokémon que l’autre a déjà." },
  { id: "exorcist", hidden: true, name: "Exorciste", desc: "Vaincre le fantôme de l’autre." },
  { id: "haunted", hidden: true, name: "Hanté", desc: "Se faire battre par le fantôme de l’autre." },
  { id: "overconfident", hidden: true, name: "Excès de confiance", desc: "Parier 0 mort sur toi et en perdre 2 ou plus." },
];

function unlock(id) {
  if (!meta.data || meta.data.ach[id]) return;
  const a = ACHIEVEMENTS.find((x) => x.id === id);
  if (!a) return;
  meta.data.ach[id] = Date.now();
  meta.save();
  toast(`🏆 Succès débloqué : ${a.name} — ${a.desc}`);
  SFX.achievement();
}

function renderAchievements(partnerSummary, partnerName) {
  const got = meta.data ? meta.data.ach : {};
  const n = Object.keys(got).length;
  const list = ACHIEVEMENTS.map((a) => {
    const ok = !!got[a.id];
    if (!ok && a.hidden) return `<div class="ach locked">❓ <b>???</b> <span class="mute small">succès caché</span></div>`;
    return `<div class="ach ${ok ? "" : "locked"}">${ok ? "🏆" : "🔒"} <b>${esc(a.name)}</b> <span class="mute small">${esc(a.desc)}</span></div>`;
  }).join("");
  return `<div class="mute small">${n}/${ACHIEVEMENTS.length} pour toi`
    + (partnerSummary ? ` · ${esc(partnerName)} : ${partnerSummary.ach ?? "?"}/${ACHIEVEMENTS.length}` : "") + `</div>${list}`;
}

// ---- bets -------------------------------------------------------------------

function renderBets(s) {
  const players = [s.me, s.partnerName];
  const open = s.bets.filter((b) => !b.resolved);
  const rows = players.map((on) => {
    const mine = open.find((b) => b.by === s.me && b.on === on);
    const theirs = open.find((b) => b.by === s.partnerName && b.on === on);
    const who = on === s.me ? "toi" : esc(on);
    let html = `<div class="bet"><b>Morts de ${who} avant son prochain badge</b><br>`;
    html += mine ? `Ton pari : <b>${mine.guess === 3 ? "3+" : mine.guess}</b> (en cours)`
      : `<select data-on="${esc(on)}" class="bet-sel"><option value="0">0</option><option value="1">1</option>`
        + `<option value="2">2</option><option value="3">3+</option></select> <button class="ghost bet-btn" data-on="${esc(on)}">Parier</button>`;
    if (theirs) html += `<br><span class="mute small">Pari de ${esc(s.partnerName)} : ${theirs.guess === 3 ? "3+" : theirs.guess}</span>`;
    return html + "</div>";
  }).join("");
  const done = s.bets.filter((b) => b.resolved).slice(-6).reverse().map((b) =>
    `<div class="mute small">${esc(b.by)} a parié ${b.guess === 3 ? "3+" : b.guess} sur ${esc(b.on)} → ${b.actual} mort(s) : +${b.pts} pt</div>`).join("");
  const pts = `<div class="small">Points : ${esc(s.me)} <b>${meta.data.points}</b> · ${esc(s.partnerName)} <b>${(s.partnerMeta && s.partnerMeta.points) ?? "?"}</b>`
    + ` <span class="mute">(exact = 3 pts, à 1 près = 1 pt)</span></div>`;
  return pts + rows + done;
}

// ---------------------------------------------------------------------------
// Live stream of the game screen to the spectator page (WebRTC, read-only).
// Signaling goes through the same realtime channel. If no direct connection
// can be made (some mobile networks), the spectator gets 1 image per second.
// ---------------------------------------------------------------------------

const RTC_CONFIG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };

class Streamer {
  constructor(soul) {
    this.soul = soul;
    this.peers = {};      // spectator id -> RTCPeerConnection
    this.snapUntil = {};  // spectator id -> time until which images are sent
    this.stream = null;
  }
  canvas() { return document.querySelector("#game canvas"); }
  getStream() {
    if (this.stream && this.stream.getVideoTracks().some((t) => t.readyState === "live")) return this.stream;
    const c = this.canvas();
    this.stream = c && c.captureStream ? c.captureStream(12) : null;
    return this.stream;
  }
  send(m) { this.soul.net.send({ from: this.soul.me, ...m }); }

  async onMessage(m) {
    if (m.to !== this.soul.me || settings.stream === false || LITE()) return;
    if (m.t === "watch") await this.offer(m.from);
    else if (m.t === "rtc-answer" && this.peers[m.from]) await this.peers[m.from].setRemoteDescription(m.sdp).catch(() => {});
    else if (m.t === "rtc-ice" && this.peers[m.from]) await this.peers[m.from].addIceCandidate(m.c).catch(() => {});
    else if (m.t === "snapReq") this.snapUntil[m.from] = Date.now() + 15000;
  }

  async offer(id) {
    const old = this.peers[id];
    if (old && ["connected", "connecting", "new"].includes(old.connectionState) && Date.now() - old.created < 20000) return;
    if (old) old.close();
    const stream = this.getStream();
    if (!stream || typeof RTCPeerConnection === "undefined") return;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    pc.created = Date.now();
    this.peers[id] = pc;
    stream.getTracks().forEach((t) => {
      const sender = pc.addTrack(t, stream);
      try { // keep the phone light: low bitrate, half resolution
        const prm = sender.getParameters();
        prm.encodings = [{ maxBitrate: 350000, scaleResolutionDownBy: 2, maxFramerate: 12 }];
        sender.setParameters(prm).catch(() => {});
      } catch (e) { /* older browser */ }
    });
    pc.onicecandidate = (e) => { if (e.candidate) this.send({ t: "rtc-ice", to: id, c: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(pc.connectionState)) { pc.close(); if (this.peers[id] === pc) delete this.peers[id]; }
    };
    await pc.setLocalDescription(await pc.createOffer());
    this.send({ t: "rtc-offer", to: id, sdp: pc.localDescription.toJSON() });
  }

  // fallback: a small JPEG per second to spectators without video
  tick() {
    if (settings.stream === false || LITE()) return;
    const now = Date.now();
    const ids = Object.keys(this.snapUntil).filter((id) => this.snapUntil[id] > now);
    if (!ids.length || now - (this.lastSnap || 0) < 1000) return;
    this.lastSnap = now;
    const stream = this.getStream();
    if (!stream) return;
    if (!this.video) {
      this.video = document.createElement("video");
      this.video.muted = true; this.video.playsInline = true;
      this.video.srcObject = stream;
      this.video.play().catch(() => {});
      this.snapCanvas = document.createElement("canvas");
    }
    const v = this.video;
    if (!v.videoWidth) return;
    const scale = 240 / v.videoWidth;
    this.snapCanvas.width = 240; this.snapCanvas.height = Math.round(v.videoHeight * scale);
    this.snapCanvas.getContext("2d").drawImage(v, 0, 0, this.snapCanvas.width, this.snapCanvas.height);
    this.send({ t: "snap", to: "spectators", img: this.snapCanvas.toDataURL("image/jpeg", 0.55), state: this.soul.myState || null });
  }
}

// ---------------------------------------------------------------------------
// Ghosts: when a run is lost, each player's team becomes a ghost trainer in
// the partner's next run, waiting where the run ended.
// ---------------------------------------------------------------------------

const GHOST = { team: 0x3b8, in: 0x940, name: 0xec8, count: 0xed8, gender: 0xed9, result: 0xeda };

function makeGhost(s, dv) {
  const team = new Uint8Array(dv.buffer, s.base + GHOST.team, PARTY_MONS * TRADE.size).slice();
  const map = s.myState && s.myState.map;
  return {
    from: s.me, run: RUN.id, team: u8ToB64(team), count: Math.min(6, s.myParty.length),
    species: s.myParty.map((m) => m.species), mapsec: map ? GD.maps[map] : null, time: Date.now(),
  };
}
const PARTY_MONS = 6;

// ---------------------------------------------------------------------------
// Accounts + cloud sync (Supabase RPCs protected by the player's code)
// ---------------------------------------------------------------------------

const RUN_STATE_KEYS = ["graves", "sentDeaths", "processedDeaths", "pendingKills", "linkedDead", "partnerParty", "trades", "bets", "heals", "ghostDone"];

function u8ToB64(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToU8(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
function hashU8(u8) {
  let h = 0x811c9dc5;
  for (let i = 0; i < u8.length; i++) { h ^= u8[i]; h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16) + ":" + u8.length;
}

class CloudSync {
  constructor(player, pin) {
    this.player = player;
    this.pin = pin;
    this.store = runStore(player);
    this.status = SB ? "connexion…" : "désactivé";
    this.cloud = null;
    this.stateDirty = false;
  }
  async rpc(fn, args = {}) {
    if (!SB) throw new Error("hors ligne");
    const { data, error } = await SB.rpc(fn, { p_name: this.player, p_pin: this.pin, ...args });
    if (error) throw new Error(error.message);
    return data;
  }
  static async login(player, pin) {
    if (!SB) return true;
    const { data, error } = await SB.rpc("sl_login", { p_name: player, p_pin: pin });
    if (error) throw new Error(error.message);
    return data === true;
  }
  // Before the game starts: which run are we on, and the newest run state.
  async pullState() {
    try {
      this.cloud = await this.rpc("sl_get");
    } catch (e) {
      this.status = "hors ligne (" + e.message + ")";
      return;
    }
    if (this.cloud.run_id) {
      RUN = { id: this.cloud.run_id, shiny: !!this.cloud.shiny, same: this.cloud.same_rom !== false, roms: this.cloud.roms || null,
              event: this.cloud.event || null };
      store.set("run", RUN);
      this.store = runStore(this.player);
    }
    const localTime = this.store.get("stateSynced", 0);
    if (this.cloud.state && this.cloud.state_updated > localTime) {
      for (const k of RUN_STATE_KEYS) if (k in this.cloud.state) this.store.set(k, this.cloud.state[k]);
      this.store.set("stateSynced", this.cloud.state_updated);
    }
    this.status = "synchronisé";
  }
  // Once the emulator runs: restore a newer save from another device, or upload ours.
  async onGameStart(gm) {
    const path = gm.getSaveFilePath();
    const local = gm.FS.analyzePath(path).exists ? gm.FS.readFile(path) : null;
    const synced = this.store.get("saveSynced", 0);
    // a damaged or older save on this device never wins over a good cloud save of the same run
    let cloudBetter = false;
    if (this.cloud && this.cloud.save_b64 && this.cloud.save_run === RUN.id && local) {
      const c = saveCount(b64ToU8(this.cloud.save_b64)), l = saveCount(local);
      cloudBetter = c > 0 && l < c;
      if (cloudBetter) console.warn("save on this device", l, "< cloud", c, ": restoring the cloud save");
    }
    if (this.cloud && this.cloud.save_b64 && this.cloud.save_run === RUN.id && (this.cloud.save_updated > synced || cloudBetter)) {
      const bytes = b64ToU8(this.cloud.save_b64);
      const dir = path.substring(0, path.lastIndexOf("/"));
      try { gm.FS.mkdirTree ? gm.FS.mkdirTree(dir) : gm.FS.mkdir(dir); } catch (e) { /* exists */ }
      gm.FS.writeFile(path, bytes);
      gm.loadSaveFiles();
      gm.functions.restart();
      this.store.set("saveSynced", this.cloud.save_updated);
      this.store.set("saveHash", hashU8(bytes));
      toast("Sauvegarde récupérée depuis ton compte ☁️");
    } else if (local && hashU8(local) !== this.store.get("saveHash", "")) {
      await this.pushSave(local);
    }
    setInterval(() => this.periodic(gm), 20000);
  }
  async pushSave(bytes) {
    const now = Date.now();
    // never send a damaged save, nor one older than the last one sent for this run
    const count = saveCount(bytes);
    const last = this.store.get("saveCount", null);
    if (!count || (last && last.run === RUN.id && count < last.count)) {
      if (!this.warnedBadSave) {
        this.warnedBadSave = true;
        toast(count ? "Sauvegarde plus ancienne que celle du cloud : pas envoyée (la bonne est gardée)." : "Sauvegarde illisible : pas envoyée, la dernière bonne reste dans le cloud.", true);
      }
      return;
    }
    try {
      if (await this.rpc("sl_put_save", { p_save: u8ToB64(bytes), p_time: now, p_run: RUN.id })) {
        this.store.set("saveSynced", now);
        this.store.set("saveHash", hashU8(bytes));
        this.store.set("saveCount", { run: RUN.id, count });
        this.status = "sauvegardé à " + new Date(now).toLocaleTimeString();
      }
    } catch (e) {
      this.status = "hors ligne (" + e.message + ")";
    }
  }
  async pushState() {
    const now = Date.now();
    const state = {};
    for (const k of RUN_STATE_KEYS) state[k] = this.store.get(k, null);
    try {
      if (await this.rpc("sl_put_state", { p_state: state, p_time: now })) {
        this.store.set("stateSynced", now);
        this.stateDirty = false;
      }
    } catch (e) {
      this.status = "hors ligne (" + e.message + ")";
    }
  }
  async report(summary) {
    try { await this.rpc("sl_run_report", { p_run: RUN.id, p_summary: summary }); } catch (e) { console.error(e); }
  }
  async history() {
    try { return await this.rpc("sl_history"); } catch (e) { return []; }
  }
  async newRun(run) {
    return this.rpc("sl_new_run", { p_run: run.id, p_shiny: run.shiny, p_roms: run.roms, p_same: run.same, p_event: run.event });
  }
  async periodic(gm) {
    if (!SB) return;
    try {
      const bytes = gm.getSaveFile(true);
      if (bytes && hashU8(bytes) !== this.store.get("saveHash", "")) await this.pushSave(bytes);
    } catch (e) { console.error(e); }
    if (this.stateDirty) await this.pushState();
    // the partner reset while our realtime message got lost: follow
    try {
      const meta = await this.rpc("sl_meta");
      if (meta && meta.run_id && meta.run_id !== RUN.id) {
        toast(`Nouvelle run lancée par ${soul ? soul.partnerName : "ton partenaire"} : chargement…`);
        setTimeout(() => { sessionStorage.setItem("sl_fresh", "1"); location.reload(); }, 1500);
      }
    } catch (e) { /* offline */ }
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

let manifest;
let soul = null;

// A new run takes the next unused runs of the pool: re-randomized, no download
// of a whole ROM, and both players switch at once.
function nextRun() {
  const used = Math.max(RUN.id, ...Object.values(RUN.roms || {}));
  const same = settings.sameWild === true;
  const event = drawEvent();
  event.rules = { starterClause: settings.starterClause !== false, healsPerBadge: settings.healsPerBadge ?? 3 };
  // each player's last team haunts the other one
  const ghosts = {};
  manifest.players.forEach((p) => {
    const other = manifest.players.find((q) => q !== p);
    const g = store.get("ghost_" + other, null);
    if (g && g.run === RUN.id && g.mapsec != null && g.count) ghosts[p] = g;
  });
  if (Object.keys(ghosts).length) event.ghosts = ghosts;
  // one run at a time: always the next run built after the current one (never one already played);
  // a GitHub job keeps one ready in advance
  const current = Math.max(0, ...Object.values(RUN.roms || {}));
  const pick = manifest.pool.filter((e) => e.id > current).sort((a, b) => a.id - b.id)[0];
  if (!pick) return null;
  const roms = {};
  manifest.players.forEach((p) => { roms[p] = pick.id; }); // one run, one pack per player
  return { id: RUN.id + 1, shiny: event.ids.includes("shiny"), same, roms, event };
}

let PENDING = null; // reset waiting for the 10 s countdown

async function startNewRun() {
  if (PENDING) return;
  try { manifest = await (await fetch("patches/manifest.json", { cache: "no-store" })).json(); } catch (e) { /* offline: keep */ }
  const next = nextRun();
  if (!next) return toast("La prochaine run est encore en fabrication (environ 15 min après la dernière relance). Réessaie un peu plus tard.", true);
  if (!confirm(`Lancer la run ${next.id} pour vous deux ? `
    + "La run actuelle sera terminée (elle reste dans l’historique). Vous aurez 10 secondes pour annuler.")) return;
  if (soul && !soul.graves.length) unlock("quitter");
  if (soul) soul.net.send({ t: "newRunPending", from: soul.me, info: next });
  pendingReset(next, soul ? soul.me : "", true);
}

// 10 s countdown on both phones; either player can cancel.
function pendingReset(info, from, mine) {
  if (PENDING) PENDING.el.remove();
  const el = overlay(`<div class="fx-big">⏳</div><div class="fx-title">Nouvelle run dans <span id="reset-count">10</span> s</div>
    <div>${mine ? "Tu relances" : esc(from) + " relance"} la run ${info.id}.</div>
    <button id="reset-cancel" style="margin-top:14px">Annuler</button>`, "fx-dark");
  el.onclick = null;
  PENDING = { info, mine, el, left: 10 };
  // the one who started may have closed the page: don't leave the overlay forever
  if (!mine) setTimeout(() => { if (PENDING && PENDING.el === el) { clearInterval(PENDING.timer); el.remove(); PENDING = null; } }, 25000);
  el.querySelector("#reset-cancel").onclick = () => {
    if (soul) soul.net.send({ t: "newRunCancel", from: soul.me });
    cancelReset(null);
  };
  PENDING.timer = setInterval(async () => {
    if (!PENDING) return;
    PENDING.left -= 1;
    const c = document.getElementById("reset-count");
    if (c) c.textContent = PENDING.left;
    if (PENDING.left > 0) return;
    clearInterval(PENDING.timer);
    if (!PENDING.mine) return; // the one who started commits
    await commitNewRun(PENDING.info);
  }, 1000);
}

function cancelReset(by) {
  if (!PENDING) return;
  clearInterval(PENDING.timer);
  PENDING.el.remove();
  PENDING = null;
  unlock("saved");
  toast(by ? `${by} a annulé le reset 😮‍💨` : "Reset annulé.");
}

async function commitNewRun(next) {
  if (soul && !soul.runOver && window.cloud) await window.cloud.report(soul.summary());
  try {
    if (window.cloud && SB) await window.cloud.newRun(next);
  } catch (e) {
    alert("Impossible de lancer la run : " + e.message);
    PENDING = null;
    return;
  }
  RUN = next;
  store.set("run", RUN);
  if (soul) soul.net.send({ t: "newRun", from: soul.me, run: "Run " + next.id, info: next });
  setTimeout(() => { sessionStorage.setItem("sl_fresh", "1"); location.reload(); }, 800);
}

function startEmulator(blob, player) {
  show("play");
  const others = manifest.players.filter((p) => p !== player);
  soul = new SoulLink(player, others[0] || "Partenaire");
  window.soul = soul;
  window.EJS_player = "#game";
  window.EJS_core = CONFIG.core;
  window.EJS_pathtodata = "emulatorjs/data/";
  window.EJS_gameUrl = new File([blob], "soullink-" + player.toLowerCase() + "-run" + RUN.id + "-" + manifest.base.version + ".nds");
  window.EJS_gameName = "SoulLink-" + player + "-run" + RUN.id;
  window.EJS_startOnLoaded = false;          // a tap on "Jouer" shows the touch gamepad and unlocks sound
  window.EJS_startButtonName = "Jouer";
  window.EJS_DEBUG_XX = true;
  window.EJS_color = "#f2c14e";
  // emulator menu: only harmless buttons (Exit/Restart/load .sav could wipe the game)
  window.EJS_Buttons = { exitEmulation: false, restart: false, saveSavFiles: false, loadSavFiles: false, saveState: false,
    loadState: false, quickSave: false, quickLoad: false, cacheManager: false, netplay: false, cheat: false, gamepad: false,
    settings: false, contextMenu: false, screenRecord: false, screenshot: false, diskButton: false, playPause: false };
  window.EJS_defaultOptions = { "save-save-interval": "30", "desmume_pointer_type": "touch",
                                "desmume_frameskip": LITE() ? String(Math.max(2, Number(settings.frameskip) || 0)) : settings.frameskip };
  if (LITE()) Object.assign(window.EJS_defaultOptions, {
    "desmume_advanced_timing": "disabled", "desmume_gfx_edgemark": "disabled", "desmume_gfx_linehack": "disabled",
    "desmume_internal_resolution": "256x192", "shader": "disabled", "save-save-interval": "60",
  });
  window.EJS_onGameStart = () => {
    const emu = window.EJS_emulator;
    soul.module = emu.gameManager.Module;
    if (emu.hasTouchScreen || "ontouchstart" in window) {
      emu.touch = true;
      document.body.classList.add("touch");
      if (emu.toggleVirtualGamepad) emu.toggleVirtualGamepad(true);
      // our own toggle replaces EmulatorJS' hold-to-use Fast/Slow buttons
      for (const el of document.querySelectorAll("#game .ejs_virtualGamepad_parent *")) {
        if (/^(Fast|Slow)$/.test(el.textContent.trim()) && el.children.length === 0) el.style.display = "none";
      }
      window.dispatchEvent(new Event("resize"));
    }
    let ff = false;
    const gm = emu.gameManager;
    // fast forward: no speed limit (0) and fewer frames drawn, the screen is what limits phones
    try { gm.setFastForwardRatio(0); } catch (e) { /* older core */ }
    const normalSkip = LITE() ? String(Math.max(2, Number(settings.frameskip) || 0)) : settings.frameskip;
    $("ff").onclick = () => {
      ff = !ff;
      gm.toggleFastForward(ff ? 1 : 0);
      try { gm.setVariable("desmume_frameskip", ff ? "6" : normalSkip); } catch (e) { /* option missing */ }
      $("ff").classList.toggle("on", ff);
    };
    setInterval(() => { try { soul.tick(); } catch (e) { console.error(e); } }, LITE() ? 1000 : 250);
    if (window.cloud) window.cloud.onGameStart(gm).catch((e) => console.error(e));
  };
  const s = document.createElement("script");
  s.src = "emulatorjs/data/loader.js";
  document.body.appendChild(s);
  setInterval(() => soul.updateBar(soul.myState), 1000);
}

// Bump to wipe everything local (runs, achievements, cached ROMs) on every device.
const DATA_EPOCH = 2;
async function freshStart(full) {
  try { await idbPut("base", null); } catch (e) { /* ignore */ }
  try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch (e) { /* ignore */ }
  if (full) {
    const keep = ["sl_player", "sl_settings"];
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith("sl_") && !keep.includes(k) && !/_pin$/.test(k)) localStorage.removeItem(k);
    }
  }
}

async function boot() {
  if (store.get("epoch", 0) !== DATA_EPOCH) { await freshStart(true); store.set("epoch", DATA_EPOCH); }
  if (sessionStorage.getItem("sl_fresh")) { sessionStorage.removeItem("sl_fresh"); await freshStart(false); }
  try {
    manifest = await (await fetch("patches/manifest.json", { cache: "no-store" })).json();
    GD = await (await fetch("data/gamedata.json")).json();
  } catch (e) {
    show("s-rom");
    $("err").textContent = "Impossible de charger le site : " + e.message;
    return;
  }

  $("who-buttons").innerHTML = "";
  for (const name of manifest.players) {
    const btn = document.createElement("button");
    btn.textContent = name;
    btn.onclick = () => { store.set("player", name); boot(); };
    $("who-buttons").appendChild(btn);
  }

  const player = URL_PLAYER || store.get("player", null);
  if (!player || !manifest.players.includes(player)) { show("s-who"); return; }
  RUN = store.get("run", RUN);

  // account: player + secret code
  let pin = store.get(player + "_pin", null);
  if (SB && !pin) {
    show("s-pin");
    $("pin-title").textContent = "Code secret de " + player;
    $("pin-back").onclick = () => { store.set("player", null); boot(); };
    $("pin-ok").onclick = async () => {
      const value = $("pin-input").value.trim();
      $("pin-err").textContent = "";
      if (value.length < 4) { $("pin-err").textContent = "4 caractères minimum."; return; }
      try {
        if (await CloudSync.login(player, value)) { store.set(player + "_pin", value); boot(); }
        else $("pin-err").textContent = "Mauvais code pour " + player + ".";
      } catch (e) {
        $("pin-err").textContent = "Connexion impossible : " + e.message;
      }
    };
    return;
  }
  window.cloud = new CloudSync(player, pin);
  await window.cloud.pullState();

  meta.load(player, window.cloud.cloud && window.cloud.cloud.meta);
  if (RUN.event && !store.get(player + "_wheelShown_" + RUN.id, false)) {
    store.set(player + "_wheelShown_" + RUN.id, true);
    showWheel(RUN.event);
  }
  const vanilla = await idbGet("vanilla");
  if (vanilla) {
    try {
      startEmulator(await patchForRun(vanilla, player), player);
      return;
    } catch (e) {
      $("err").textContent = e.message;
    }
  }

  show("s-rom");
  $("rom-pick").onclick = () => $("rom-file").click();
  $("rom-file").onchange = async () => {
    const file = $("rom-file").files[0];
    if (!file) return;
    $("err").textContent = "";
    try {
      const vanillaBlob = await prepareRom(file, manifest);
      startEmulator(await patchForRun(vanillaBlob, player), player);
    } catch (e) {
      show("s-rom");
      $("err").textContent = e.message;
    }
  };
}


// ---------------------------------------------------------------------------
// Spectator page (spectate.html): both runs live, for a second screen
// ---------------------------------------------------------------------------

async function spectate() {
  manifest = await (await fetch("patches/manifest.json", { cache: "no-store" })).json();
  GD = await (await fetch("data/gamedata.json")).json();
  const me = "spec-" + Math.random().toString(36).slice(2, 8);
  const COLORS = ["#4ea8ff", "#ff9f43"];
  const players = {};
  const graves = [];
  manifest.players.forEach((name, i) => {
    players[name] = { party: [], details: [], stats: {}, state: null, seen: 0, color: COLORS[i % 2], pc: null, video: false, lastWatch: 0, ev: "" };
  });

  // cards with the live screen of each player
  $("spec-screens").innerHTML = manifest.players.map((name) => `<div class="card screen-card">
      <div class="row1"><span class="dot" style="background:${players[name].color}"></span><b>${esc(name)}</b>
        <span class="mute small" id="where-${name}"></span><span class="mute small" style="margin-left:auto" id="live-${name}">⚫ hors ligne</span></div>
      <div class="screen"><video id="video-${name}" autoplay playsinline muted></video><img id="img-${name}" class="hidden" alt="">
        <div class="mute screen-wait" id="wait-${name}">En attente de l’écran…</div></div>
      <div id="team-${name}" class="mini-team"></div></div>`).join("");

  const T = CONFIG.transport === "local" ? LocalTransport : SupabaseTransport;
  const net = new T(me, (m) => onMessage(m));
  const send = (m) => net.send({ from: me, ...m });

  async function connect(name) {
    const p = players[name];
    if (p.pc) p.pc.close();
    const pc = new RTCPeerConnection(RTC_CONFIG);
    p.pc = pc;
    pc.ontrack = (e) => {
      const v = $("video-" + name);
      v.srcObject = e.streams[0];
      v.play().catch(() => {});
      p.video = true;
      $("img-" + name).classList.add("hidden");
      v.classList.remove("hidden");
      $("wait-" + name).classList.add("hidden");
    };
    pc.onicecandidate = (e) => { if (e.candidate) send({ t: "rtc-ice", to: name, c: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => { if (["failed", "closed", "disconnected"].includes(pc.connectionState)) p.video = false; };
    return pc;
  }

  async function onMessage(m) {
    const p = players[m.from];
    if (!p) return;
    p.seen = Date.now();
    if (m.t === "state") p.state = m;
    else if (m.t === "party") { p.party = m.mons || []; p.details = m.details || []; p.stats = m.stats || {}; p.ev = m.ev || ""; }
    else if (m.t === "death" && !graves.some((g) => g.id === m.id && g.player === m.from)) {
      graves.push({ player: m.from, id: m.id, metLoc: m.metLoc, species: m.species, time: Date.now() });
    } else if (m.t === "rtc-offer" && m.to === me) {
      const pc = await connect(m.from);
      await pc.setRemoteDescription(m.sdp);
      await pc.setLocalDescription(await pc.createAnswer());
      send({ t: "rtc-answer", to: m.from, sdp: pc.localDescription.toJSON() });
    } else if (m.t === "rtc-ice" && m.to === me && p.pc) {
      await p.pc.addIceCandidate(m.c).catch(() => {});
    } else if (m.t === "snap" && !p.video) {
      const img = $("img-" + m.from);
      img.src = m.img;
      img.classList.remove("hidden");
      $("video-" + m.from).classList.add("hidden");
      $("wait-" + m.from).classList.add("hidden");
    }
  }

  // ask for the video until it plays; fall back to images after 8 s
  setInterval(() => {
    const now = Date.now();
    for (const name of manifest.players) {
      const p = players[name];
      if (now - p.seen > 6000) continue;
      if (!p.video && now - p.lastWatch > 6000) {
        p.lastWatch = now;
        p.firstWatch = p.firstWatch || now;
        send({ t: "watch", to: name });
      }
      if (!p.video && p.firstWatch && now - p.firstWatch > 8000 && now - (p.lastSnapReq || 0) > 8000) {
        p.lastSnapReq = now;
        send({ t: "snapReq", to: name });
      }
    }
  }, 1000);

  const render = () => {
    const now = Date.now();
    for (const name of manifest.players) {
      const p = players[name];
      const online = now - p.seen < 6000;
      $("live-" + name).textContent = online ? (p.video ? "🔴 en direct" : p.seen ? "🟢 en ligne" : "") : "⚫ hors ligne";
      $("where-" + name).textContent = p.state && p.state.map ? " · " + mapName(p.state.map) + (p.stats.inBattle ? " · ⚔️ combat" : "") : "";
      $("team-" + name).innerHTML = (p.party || []).map((m) => `<span class="mini ${m.flags & 1 ? "dead" : ""}" title="${esc(speciesName(m.species))} N.${m.level}">`
        + `${m.flags & 2 ? "🥚" : spriteImg(m.species, m.flags & 8)}<span class="small">N.${m.level}</span>${m.flags & 2 ? "" : hpBar(m.hp, m.maxHp)}</span>`).join("")
        + `<div class="mute small">${p.stats.badges ?? 0} badge(s) · niv. max ${p.stats.cap ?? "?"} · ${p.stats.deaths ?? 0} mort(s)${p.ev ? " · " + esc(p.ev) : ""}</div>`;
    }
    $("spec-map").innerHTML = renderLiveMap(players, graves);
    $("spec-teams").innerHTML = manifest.players.map((name) => `<div class="card">${renderTeam(name, players[name].party, players[name].details, players[name].stats)}</div>`).join("");
    $("spec-pairs").innerHTML = renderPairs(manifest.players, manifest.players.map((n) => players[n].party), graves);
    $("spec-graves").innerHTML = renderGraves(graves);
  };
  render();
  setInterval(render, 1000);
}

// Live map: the Pokégear town map grid (map sections), the players' positions,
// the routes where a Pokémon died (red) and the linked pairs (green).
function renderLiveMap(players, graves) {
  const pos = GD.mapPos || {};
  const cell = 22, W = 46 * cell, H = 17 * cell;
  const dead = new Set(graves.filter((g) => !(g.metLoc & BONUS_KEY)).map((g) => String(g.metLoc)));
  const used = new Set();
  for (const p of Object.values(players)) for (const m of p.party || []) if (!(m.flags & 4)) used.add(String(m.metLoc));
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="livemap">`;
  for (const [sec, [x, y]] of Object.entries(pos)) {
    const fill = dead.has(sec) ? "#7a2a2a" : used.has(sec) ? "#2f6b3e" : "#2a2f3a";
    svg += `<rect x="${x * cell + 1}" y="${y * cell + 1}" width="${cell - 2}" height="${cell - 2}" rx="4" fill="${fill}"><title>${esc(mapsecName(sec))}</title></rect>`;
  }
  Object.entries(players).forEach(([name, p], i) => {
    const sec = p.state && p.state.map != null ? GD.maps[p.state.map] : null;
    const xy = sec != null ? pos[sec] : null;
    if (!xy) return;
    const cx = xy[0] * cell + cell / 2 + (i ? 4 : -4), cy = xy[1] * cell + cell / 2;
    svg += `<circle cx="${cx}" cy="${cy}" r="8" fill="${p.color}" stroke="#fff" stroke-width="2"><animate attributeName="r" values="7;10;7" dur="1.6s" repeatCount="indefinite"/></circle>`
      + `<text x="${cx}" y="${i ? cy + 24 : cy - 13}" text-anchor="middle" font-size="13" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">${esc(name)}</text>`;
  });
  return svg + `</svg><div class="mute small">🟩 zone avec une paire vivante · 🟥 route où un Pokémon est mort · survole une case pour son nom</div>`;
}

if (LITE()) document.body.classList.add("lite");
if (document.body.dataset.page === "spectate") {
  spectate();
} else {
  $("change-who").onclick = () => { store.set("player", null); boot(); };
  // the panel always opens, even if part of it fails to render
  $("open-panel").onclick = () => {
    $("panel").classList.remove("hidden");
    if (soul) {
      try { soul.renderPanel(); } catch (e) { console.error(e); toast("Erreur du panneau : " + e.message, true); }
    }
  };
  $("close-panel").onclick = () => $("panel").classList.add("hidden");
  $("logout").onclick = () => {
    const p = store.get("player", null);
    if (p) store.set(p + "_pin", null);
    store.set("player", null);
    location.reload();
  };
  for (const [id, cmd] of [["cmd-heal", "heal"], ["cmd-pc", "pc"], ["cmd-relearn", "relearn"], ["cmd-bury", "bury"]]) {
    $(id).onclick = () => { if (soul) soul.command(cmd); $("panel").classList.add("hidden"); };
  }
  if (new URLSearchParams(location.search).get("debug") === "1") setupDebug();
  $("new-run").onclick = startNewRun;
  $("end-new-run").onclick = startNewRun;
  $("end-close").onclick = () => $("end").classList.add("hidden");
  $("spectate").onclick = () => window.open("spectate.html", "_blank");
  $("set-exp").value = String(settings.expPercent);
  $("set-zone").checked = settings.zoneRule;
  $("set-sound").checked = settings.lowHpSound;
  $("set-fs").value = settings.frameskip;
  $("set-same").checked = settings.sameWild === true;
  $("set-lite").checked = LITE();
  $("set-lite").onchange = () => {
    settings.lite = $("set-lite").checked;
    saveSettings();
    if (confirm("Mode appareil lent " + (settings.lite ? "activé" : "désactivé") + ". Sauvegarde dans le jeu, puis OK pour recharger.")) location.reload();
  };
  $("set-stream").checked = settings.stream !== false;
  $("set-stream").onchange = () => { settings.stream = $("set-stream").checked; saveSettings(); toast(settings.stream ? "Stream activé" : "Stream coupé (plus fluide)"); };
  $("set-starter").checked = settings.starterClause !== false;
  $("set-starter").onchange = () => { settings.starterClause = $("set-starter").checked; saveSettings(); toast("Appliqué à la prochaine run"); };
  $("set-heals").value = String(settings.healsPerBadge ?? 3);
  $("set-heals").onchange = () => { settings.healsPerBadge = Number($("set-heals").value); saveSettings(); toast("Appliqué à la prochaine run"); };
  $("set-wheel").checked = settings.wheelOn !== false;
  $("set-wheel").onchange = () => { settings.wheelOn = $("set-wheel").checked; saveSettings(); };
  const ws = wheelSettings();
  $("wheel-list").innerHTML = EVENTS.map((e) => `<label class="opt small">${e.icon} ${esc(e.label)}
    <select data-ev="${e.id}">${Object.keys(EVENT_WEIGHTS).map((k) => `<option value="${k}" ${ws[e.id] === k ? "selected" : ""}>${{ never: "Jamais", rare: "Rare", normal: "Normal", often: "Souvent" }[k]}</option>`).join("")}</select></label>`).join("");
  for (const sel of document.querySelectorAll("#wheel-list select")) {
    sel.onchange = () => { settings.wheel = Object.assign(wheelSettings(), { [sel.dataset.ev]: sel.value }); saveSettings(); };
  }
  $("set-same").onchange = () => { settings.sameWild = $("set-same").checked; saveSettings(); toast("Appliqué à la prochaine run"); };
  $("set-exp").onchange = () => { settings.expPercent = Number($("set-exp").value); saveSaveSettings(); };
  $("set-zone").onchange = () => { settings.zoneRule = $("set-zone").checked; saveSaveSettings(); };
  $("set-sound").onchange = () => { settings.lowHpSound = $("set-sound").checked; saveSaveSettings(); };
  $("set-fs").onchange = () => { settings.frameskip = $("set-fs").value; saveSaveSettings(); toast("Appliqué au prochain lancement"); };
  function saveSaveSettings() { saveSettings(); }
  $("reset-rom").onclick = async () => {
    if (!confirm("Effacer la ROM préparée et revenir à l'écran de départ ? (ta sauvegarde de jeu est conservée)")) return;
    await idbClear();
    store.set("player", null);
    location.reload();
  };
  boot();
}

// ---------------------------------------------------------------------------
// Debug menu (?debug=1): warp, badges, levels, items, boss battles, flags
// ---------------------------------------------------------------------------
async function setupDebug() {
  const d = await fetch("data/debug.json").then((r) => r.json()).catch(() => ({ warps: [], bosses: [], items: [] }));
  const box = document.createElement("div");
  box.id = "debug";
  box.style.cssText = "position:fixed;right:6px;top:6px;z-index:99;background:#222a;color:#fff;font:13px sans-serif;padding:6px;border-radius:8px;max-width:260px";
  const opt = (arr, f) => arr.map((x, i) => `<option value="${i}">${f(x)}</option>`).join("");
  box.innerHTML = `<button id="dbg-t">🐞</button><div id="dbg-b" class="hidden" style="display:grid;gap:4px;margin-top:4px">
    <select id="dbg-w">${opt(d.warps, (w) => w.name)}</select><button id="dbg-wgo">Téléporter</button>
    <label>Badges Johto <input id="dbg-bj" type="number" min="0" max="8" value="8" style="width:40px"></label>
    <label>Badges Kanto <input id="dbg-bk" type="number" min="0" max="8" value="0" style="width:40px"></label>
    <label><input id="dbg-gc" type="checkbox"> Jeu fini (Ligue)</label><button id="dbg-bgo">Appliquer badges</button>
    <label>Niveau équipe <input id="dbg-lv" type="number" min="1" max="100" value="50" style="width:50px"></label><button id="dbg-lgo">Fixer niveau</button>
    <select id="dbg-it">${opt(d.items, (x) => x[0] + " ×" + x[2])}</select><button id="dbg-igo">Donner objet</button>
    <select id="dbg-bo">${opt(d.bosses, (x) => x.name)}</select><button id="dbg-fgo">Combattre</button>
    <label>Pokémon # <input id="dbg-sp" type="number" value="25" style="width:50px"> niv <input id="dbg-sl" type="number" value="50" style="width:40px"></label><button id="dbg-mgo">Donner Pokémon</button>
    <label>Flag <input id="dbg-fl" type="number" style="width:60px"> = <input id="dbg-fv" type="number" value="1" style="width:30px"></label><button id="dbg-flgo">Fixer flag</button>
    <label>Var <input id="dbg-vr" type="number" style="width:60px"> = <input id="dbg-vv" type="number" value="0" style="width:50px"></label><button id="dbg-vrgo">Fixer var</button>
  </div>`;
  document.body.appendChild(box);
  const v = (id) => Number($(id).value) || 0;
  const send = (cmd, args) => (soul ? soul.debug(cmd, args) : toast("Lance le jeu d'abord", true));
  $("dbg-t").onclick = () => $("dbg-b").classList.toggle("hidden");
  $("dbg-wgo").onclick = () => { const w = d.warps[v("dbg-w")]; send(20, [w.map, w.x, w.z, 1]); };
  $("dbg-bgo").onclick = () => send(21, [(1 << v("dbg-bj")) - 1, (1 << v("dbg-bk")) - 1, $("dbg-gc").checked ? 1 : 0]);
  $("dbg-lgo").onclick = () => send(22, [v("dbg-lv")]);
  $("dbg-igo").onclick = () => { const it = d.items[v("dbg-it")]; send(23, [it[1], it[2]]); };
  $("dbg-fgo").onclick = () => send(24, [d.bosses[v("dbg-bo")].id]);
  $("dbg-mgo").onclick = () => send(27, [v("dbg-sp"), v("dbg-sl")]);
  $("dbg-flgo").onclick = () => send(25, [v("dbg-fl"), v("dbg-fv")]);
  $("dbg-vrgo").onclick = () => send(26, [v("dbg-vr"), v("dbg-vv")]);
}
