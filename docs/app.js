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
const settings = Object.assign({ expPercent: 100, zoneRule: true, lowHpSound: true, frameskip: "0", sameRom: true },
  (() => { try { return JSON.parse(localStorage.getItem("sl_settings") || "{}"); } catch (e) { return {}; } })());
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
  const pack = await (await fetch("patches/" + entry.pack + "?v=" + manifest.version)).arrayBuffer();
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
const BLOCK_SIZE = 0x3b8;
const LAYOUT_VERSION = 5;
const CAUGHT = { mine: 0x338, partner: 0x378, size: 64 };
const TRADE = { slot: 0x15c, result: 0x15d, out: 0x160, in: 0x24c, size: 0xec, max: 3 };
const OPT_NO_ZONE_RULE = 1, OPT_ALWAYS_SHINY = 2;
const F_DEAD = 1, F_EGG = 2, F_BONUS = 4; // party flags
const linkOf = (m) => (m.link !== undefined && m.link !== 0 ? m.link : m.metLoc);
const CMD = { heal: 1, pc: 2, relearn: 3, tradeExport: 4, tradeImport: 5 };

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

  find() {
    const h = this.heap();
    if (!h) return null;
    const u32 = new Uint32Array(h.buffer, 0, h.byteLength >>> 2);
    for (let i = 0; i < u32.length - 1; i++) {
      if (u32[i] === MAGIC0 && u32[i + 1] === MAGIC1) return i * 4;
    }
    return null;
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
      $("bar-text").textContent = "ROM Soul Link obsolète : recharge la page";
      return;
    }
    w8(O.enabled, 1);
    // options chosen on this device
    w8(O.expPercent, settings.expPercent);
    w8(O.options, (settings.zoneRule ? 0 : OPT_NO_ZONE_RULE) | (RUN.shiny ? OPT_ALWAYS_SHINY : 0));
    if (this.pendingCommand && r8(O.command) === 0) {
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
        this.graves.push({ player: this.me, ...death, time: now });
        this.store.set("graves", this.graves);
        this.store.set("sentDeaths", this.sentDeaths);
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
    if (this.lastCommandDone !== null && done !== this.lastCommandDone) toast("C’est fait ✔︎");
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
      if (this.net.send({ t: "party", from: this.me, mons: party, details, stats: this.stats, caught: this.myCaught, run: RUN.id })) {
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
    this.store.set("pendingKills", this.pendingKills);

    this.updateBar(state);
  }

  onMessage(m) {
    if (!m || m.from === this.me) return;
    this.partnerName = m.from;
    this.partnerSeen = Date.now();
    if (m.t === "state") {
      this.partner = m;
    } else if (m.t === "party") {
      this.partnerParty = m.mons || [];
      this.partnerDetails = m.details || [];
      this.partnerStats = m.stats || {};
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
    } else if (m.t === "runLost") {
      if (!this.runOver) this.endRun(m.reason || (m.from + " a perdu la run"), true);
    } else if (m.t === "newRun") {
      toast(`${m.from} lance la ${m.run} : nouvelle randomisation…`);
      if (m.info && m.info.id) store.set("run", m.info); // without the cloud (local tests)
      setTimeout(() => location.reload(), 1500);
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
    } else if (m.t === "ack") {
      if (this.sentDeaths[m.id]) {
        delete this.sentDeaths[m.id];
        this.store.set("sentDeaths", this.sentDeaths);
      }
    }
  }

  command(name) {
    this.pendingCommand = CMD[name];
    toast(name === "heal" ? "Soin en cours…" : "Ouverture… (dès que tu es libre de bouger)");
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
    if (this.trades >= TRADE.max) return toast(`Plus d’échange possible dans cette run (${TRADE.max} max).`, true);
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
    if (this.trade || !mine || used >= TRADE.max) {
      this.net.send({ t: "tradeDecline", from: this.me, id: m.id });
      return;
    }
    const ok = window.confirm(`${m.from} propose d’échanger son ${theirs ? speciesName(theirs.species) : "Pokémon"} contre ton `
      + `${speciesName(mine.species)} (${linkName(m.loc)}).\nÉchanges utilisés : ${used}/${TRADE.max}. Accepter ?`);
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
        toast(`Échange réussi ! (${this.trades}/${TRADE.max}) Pense à sauvegarder.`);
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
    $("panel-info").textContent = runLabel() + (RUN.shiny ? " · ✨ événement : tout shiny !" : "")
      + (RUN.same !== false ? " · même ROM pour les deux" : " · ROM différentes")
      + (info ? ` · graine « ${info.seed} »` : "")
      + (window.cloud ? ` · Compte : ${window.cloud.status}` : "");
    $("panel-graves").innerHTML = renderGraves(this.graves);
    const pairs = this.tradeablePairs();
    $("trade-title").textContent = `Échanges (${this.trades}/${TRADE.max})`;
    $("panel-trades").innerHTML = this.trades >= TRADE.max ? '<div class="mute">Plus d’échange possible dans cette run.</div>'
      : pairs.length ? pairs.map((p) => `<button class="ghost trade-btn" data-loc="${p.loc}">${esc(linkName(p.loc))} : `
        + `ton ${esc(speciesName(p.mine.species))} ⇄ son ${esc(speciesName(p.theirs.species))}</button>`).join("")
      : '<div class="mute">Aucune paire échangeable : il faut deux Pokémon vivants du même lieu, dans vos deux équipes.</div>';
    for (const btn of document.querySelectorAll(".trade-btn")) btn.onclick = () => this.offerTrade(Number(btn.dataset.loc));
    if (window.cloud) window.cloud.history().then((h) => { $("panel-history").innerHTML = renderHistory(h); });
  }
}

// ---------------------------------------------------------------------------
// Rendering helpers (also used by spectate.html)
// ---------------------------------------------------------------------------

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
      <div class="row1"><b>${egg ? "Œuf" : esc(speciesName(m.species))}</b> <span class="mute">N.${m.level}</span>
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
// Accounts + cloud sync (Supabase RPCs protected by the player's code)
// ---------------------------------------------------------------------------

const RUN_STATE_KEYS = ["graves", "sentDeaths", "processedDeaths", "pendingKills", "linkedDead", "partnerParty", "trades"];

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
      RUN = { id: this.cloud.run_id, shiny: !!this.cloud.shiny, same: this.cloud.same_rom !== false, roms: this.cloud.roms || null };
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
    if (this.cloud && this.cloud.save_b64 && this.cloud.save_run === RUN.id && this.cloud.save_updated > synced) {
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
    try {
      if (await this.rpc("sl_put_save", { p_save: u8ToB64(bytes), p_time: now, p_run: RUN.id })) {
        this.store.set("saveSynced", now);
        this.store.set("saveHash", hashU8(bytes));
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
    return this.rpc("sl_new_run", { p_run: run.id, p_shiny: run.shiny, p_roms: run.roms, p_same: run.same });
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
        setTimeout(() => location.reload(), 1500);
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
  const same = settings.sameRom !== false;
  const roms = {};
  manifest.players.forEach((p, i) => { roms[p] = same ? used + 1 : used + 1 + i; });
  const shiny = Math.random() < ((manifest.eventChance || {}).alwaysShiny || 0);
  return { id: RUN.id + 1, shiny, same, roms };
}

async function startNewRun() {
  const next = nextRun();
  if (!confirm(`Lancer la run ${next.id} pour vous deux (${next.same ? "même ROM" : "ROM différentes"}) ? `
    + "La run actuelle sera terminée (elle reste dans l’historique).")) return;
  if (soul && !soul.runOver && window.cloud) await window.cloud.report(soul.summary());
  try {
    if (window.cloud && SB) await window.cloud.newRun(next);
  } catch (e) {
    alert("Impossible de lancer la run : " + e.message);
    return;
  }
  RUN = next;
  store.set("run", RUN);
  if (soul) soul.net.send({ t: "newRun", from: soul.me, run: "Run " + next.id, info: next });
  setTimeout(() => location.reload(), 800);
}

function startEmulator(blob, player) {
  show("play");
  const others = manifest.players.filter((p) => p !== player);
  soul = new SoulLink(player, others[0] || "Partenaire");
  window.soul = soul;
  window.EJS_player = "#game";
  window.EJS_core = CONFIG.core;
  window.EJS_pathtodata = "emulatorjs/data/";
  window.EJS_gameUrl = new File([blob], "soullink-" + player.toLowerCase() + "-run" + RUN.id + ".nds");
  window.EJS_gameName = "SoulLink-" + player + "-run" + RUN.id;
  window.EJS_startOnLoaded = false;          // a tap on "Jouer" shows the touch gamepad and unlocks sound
  window.EJS_startButtonName = "Jouer";
  window.EJS_DEBUG_XX = true;
  window.EJS_color = "#f2c14e";
  window.EJS_defaultOptions = { "save-save-interval": "30", "desmume_pointer_type": "touch",
                                "desmume_frameskip": settings.frameskip };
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
    try { gm.setFastForwardRatio(3); } catch (e) { /* older core */ }
    $("ff").onclick = () => {
      ff = !ff;
      gm.toggleFastForward(ff ? 1 : 0);
      $("ff").classList.toggle("on", ff);
    };
    setInterval(() => { try { soul.tick(); } catch (e) { console.error(e); } }, 100);
    if (window.cloud) window.cloud.onGameStart(gm).catch((e) => console.error(e));
  };
  const s = document.createElement("script");
  s.src = "emulatorjs/data/loader.js";
  document.body.appendChild(s);
  setInterval(() => soul.updateBar(soul.myState), 1000);
}

async function boot() {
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

  if (RUN.shiny) toast("✨ Événement : tous les Pokémon sauvages sont shiny dans cette run !");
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
  const players = {};
  const graves = [];
  for (const name of manifest.players) players[name] = { party: [], details: [], stats: {}, state: null, seen: 0 };
  const render = () => {
    $("spec-grid").innerHTML = manifest.players.map((name) => {
      const p = players[name];
      const online = Date.now() - p.seen < 6000;
      const where = p.state && p.state.map ? mapName(p.state.map) : "—";
      return `<div class="card"><div class="mute">${online ? "🟢 en ligne" : "⚫ hors ligne"} · ${esc(where)}</div>`
        + renderTeam(name, p.party, p.details, p.stats) + "</div>";
    }).join("");
    $("spec-pairs").innerHTML = renderPairs(manifest.players, manifest.players.map((n) => players[n].party), graves);
    $("spec-graves").innerHTML = renderGraves(graves);
  };
  const T = CONFIG.transport === "local" ? LocalTransport : SupabaseTransport;
  new T("spectator", (m) => {
    const p = players[m.from];
    if (!p) return;
    p.seen = Date.now();
    if (m.t === "state") p.state = m;
    if (m.t === "party") { p.party = m.mons || []; p.details = m.details || []; p.stats = m.stats || {}; }
    if (m.t === "death" && !graves.some((g) => g.id === m.id && g.player === m.from)) {
      graves.push({ player: m.from, id: m.id, metLoc: m.metLoc, species: m.species, time: Date.now() });
    }
  });
  render();
  setInterval(render, 1000);
}

if (document.body.dataset.page === "spectate") {
  spectate();
} else {
  $("change-who").onclick = () => { store.set("player", null); boot(); };
  $("open-panel").onclick = () => { if (soul) soul.renderPanel(); $("panel").classList.remove("hidden"); };
  $("close-panel").onclick = () => $("panel").classList.add("hidden");
  $("logout").onclick = () => {
    const p = store.get("player", null);
    if (p) store.set(p + "_pin", null);
    store.set("player", null);
    location.reload();
  };
  for (const [id, cmd] of [["cmd-heal", "heal"], ["cmd-pc", "pc"], ["cmd-relearn", "relearn"]]) {
    $(id).onclick = () => { if (soul) soul.command(cmd); $("panel").classList.add("hidden"); };
  }
  $("new-run").onclick = startNewRun;
  $("end-new-run").onclick = startNewRun;
  $("end-close").onclick = () => $("end").classList.add("hidden");
  $("spectate").onclick = () => window.open("spectate.html", "_blank");
  $("set-exp").value = String(settings.expPercent);
  $("set-zone").checked = settings.zoneRule;
  $("set-sound").checked = settings.lowHpSound;
  $("set-fs").value = settings.frameskip;
  $("set-same").checked = settings.sameRom !== false;
  $("set-same").onchange = () => { settings.sameRom = $("set-same").checked; saveSettings(); toast("Appliqué à la prochaine run"); };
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
