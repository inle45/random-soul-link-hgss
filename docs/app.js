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

async function prepareRom(file, player, manifest) {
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
  await step(50, "Téléchargement du patch Soul Link…");
  const patch = await (await fetch("patches/" + manifest.players[player].patch + "?v=" + manifest.version)).arrayBuffer();
  await step(75, "Application du patch…");
  const rom = applyBps(buf, patch);
  await step(90, "Enregistrement sur le téléphone…");
  const blob = new Blob([rom], { type: "application/octet-stream" });
  await idbPut(romKey(player, manifest), blob);
  await step(100, "Prêt !");
  return blob;
}

const romKey = (player, manifest) => "rom-" + player + "-" + manifest.version;

// ---------------------------------------------------------------------------
// Game data (names)
// ---------------------------------------------------------------------------

let GD = { species: {}, mapsecs: {}, maps: {} };
const speciesName = (n) => GD.species[n] || ("#" + n);
const mapsecName = (n) => GD.mapsecs[n] || ("lieu " + n);
const mapName = (m) => (GD.maps[m] !== undefined ? mapsecName(GD.maps[m]) : "carte " + m);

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
  partyCount: 0x88, badges: 0x89, enabled: 0x8a, party: 0x8c,
};

class SoulLink {
  constructor(me, partnerName) {
    const store = pstore(me);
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
    return dv && this.base !== null && this.base + 0xd4 <= dv.byteLength &&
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
    w8(O.enabled, 1);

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
        toast(`${speciesName(death.species)} (${mapsecName(death.metLoc)}) est mort…`, true);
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
      party.push({ species: r16(q), level: r8(q + 2), flags: r8(q + 3), metLoc: r16(q + 4), hp: r16(q + 6), maxHp: r16(q + 8) });
    }
    this.myParty = party;
    const pkey = JSON.stringify(party);
    if (pkey !== this.lastPartySent || now - this.lastPartyTime > 20000) {
      if (this.net.send({ t: "party", from: this.me, mons: party })) {
        this.lastPartySent = pkey;
        this.lastPartyTime = now;
      }
    }

    // strict rule: a live Pokémon caught where the partner's linked one died, dies
    for (const mon of party) {
      if (!(mon.flags & 3) && this.linkedDead.includes(mon.metLoc) && !this.pendingKills.some((k) => k.loc === mon.metLoc)) {
        this.pendingKills.push({ loc: mon.metLoc });
        toast(`${mapsecName(mon.metLoc)} : cette route est déjà morte`, true);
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
      this.store.set("partnerParty", this.partnerParty);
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
      toast(`Lien brisé : ${speciesName(m.species)} de ${m.from} est mort → ton Pokémon de ${mapsecName(m.metLoc)} meurt aussi`, true);
    } else if (m.t === "ack") {
      if (this.sentDeaths[m.id]) {
        delete this.sentDeaths[m.id];
        this.store.set("sentDeaths", this.sentDeaths);
      }
    }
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
    const teams = [[this.me, this.myParty], [this.partnerName, this.partnerParty]];
    $("panel-teams").innerHTML = teams.map(([name, party]) => `
      <h2>${esc(name)}</h2>
      <table>${party.length ? party.map((m) => `<tr class="${m.flags & 1 ? "dead" : ""}">
        <td>${m.flags & 2 ? "Œuf" : esc(speciesName(m.species))}</td><td>N.${m.level}</td>
        <td>${m.hp}/${m.maxHp}</td><td class="mute">${esc(mapsecName(m.metLoc))}</td></tr>`).join("")
        : '<tr><td class="mute">Pas encore de données</td></tr>'}</table>`).join("");

    const routes = {};
    for (const [name, party] of teams) {
      for (const m of party) if (!(m.flags & 2)) (routes[m.metLoc] ||= {})[name] = { species: m.species, dead: !!(m.flags & 1) };
    }
    for (const g of this.graves) ((routes[g.metLoc] ||= {})[g.player] ||= { species: g.species, dead: true });
    const names = teams.map((t) => t[0]);
    $("panel-pairs").innerHTML = `<tr><th>Lieu</th>${names.map((n) => `<th>${esc(n)}</th>`).join("")}</tr>` +
      Object.entries(routes).map(([loc, ms]) => {
        const dead = Object.values(ms).some((x) => x.dead);
        return `<tr class="${dead ? "pdead" : ""}"><td>${esc(mapsecName(loc))}</td>${names.map((n) =>
          `<td>${ms[n] ? esc(speciesName(ms[n].species)) + (ms[n].dead ? " †" : "") : "—"}</td>`).join("")}</tr>`;
      }).join("");
    const info = manifest && manifest.players[this.me];
    $("panel-info").textContent = (info ? `Joueur : ${this.me} · graine « ${info.seed} » · starters : ${info.starters.join(", ")}` : "")
      + (window.cloud ? ` · Compte : ${window.cloud.status}` : "");
    $("panel-graves").innerHTML = this.graves.length ? this.graves.slice().reverse().map((g) =>
      `<tr><td>${new Date(g.time).toLocaleString()}</td><td>${esc(g.player)}</td><td>${esc(speciesName(g.species))}</td>
       <td class="mute">${esc(mapsecName(g.metLoc))}</td></tr>`).join("")
      : '<tr><td class="mute">Personne n’est mort. Pour l’instant.</td></tr>';
  }
}


// ---------------------------------------------------------------------------
// Accounts + cloud sync (Supabase RPCs protected by the player's code)
// ---------------------------------------------------------------------------

const RUN_STATE_KEYS = ["graves", "sentDeaths", "processedDeaths", "pendingKills", "linkedDead", "partnerParty"];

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
    this.store = pstore(player);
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
  // Before the game starts: take the newest run state (graves, kills...).
  async pullState() {
    try {
      this.cloud = await this.rpc("sl_get");
    } catch (e) {
      this.status = "hors ligne (" + e.message + ")";
      return;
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
    if (this.cloud && this.cloud.save_b64 && this.cloud.save_updated > synced) {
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
      if (await this.rpc("sl_put_save", { p_save: u8ToB64(bytes), p_time: now })) {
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
  async periodic(gm) {
    if (!SB) return;
    try {
      const bytes = gm.getSaveFile(true);
      if (bytes && hashU8(bytes) !== this.store.get("saveHash", "")) await this.pushSave(bytes);
    } catch (e) { console.error(e); }
    if (this.stateDirty) await this.pushState();
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

let manifest;
let soul = null;

function startEmulator(blob, player) {
  show("play");
  const others = Object.keys(manifest.players).filter((p) => p !== player);
  soul = new SoulLink(player, others[0] || "Partenaire");
  window.soul = soul;
  window.EJS_player = "#game";
  window.EJS_core = CONFIG.core;
  window.EJS_pathtodata = "emulatorjs/data/";
  window.EJS_gameUrl = new File([blob], "soullink-" + player.toLowerCase() + ".nds");
  window.EJS_gameName = "SoulLink-" + player;
  window.EJS_startOnLoaded = false;          // a tap on "Jouer" shows the touch gamepad and unlocks sound
  window.EJS_startButtonName = "Jouer";
  window.EJS_DEBUG_XX = true;
  window.EJS_color = "#f2c14e";
  window.EJS_defaultOptions = { "save-save-interval": "30", "desmume_pointer_type": "touch" };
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
  for (const name of Object.keys(manifest.players)) {
    const btn = document.createElement("button");
    btn.textContent = name;
    btn.onclick = () => { store.set("player", name); boot(); };
    $("who-buttons").appendChild(btn);
  }

  const player = URL_PLAYER || store.get("player", null);
  if (!player || !manifest.players[player]) { show("s-who"); return; }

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

  const saved = await idbGet(romKey(player, manifest));
  if (saved) { startEmulator(saved, player); return; }

  show("s-rom");
  $("rom-pick").onclick = () => $("rom-file").click();
  $("rom-file").onchange = async () => {
    const file = $("rom-file").files[0];
    if (!file) return;
    $("err").textContent = "";
    try {
      const blob = await prepareRom(file, player, manifest);
      startEmulator(blob, player);
    } catch (e) {
      show("s-rom");
      $("err").textContent = e.message;
    }
  };
}

$("change-who").onclick = () => { store.set("player", null); boot(); };
$("open-panel").onclick = () => { if (soul) soul.renderPanel(); $("panel").classList.remove("hidden"); };
$("close-panel").onclick = () => $("panel").classList.add("hidden");
$("logout").onclick = () => {
  const p = store.get("player", null);
  if (p) store.set(p + "_pin", null);
  store.set("player", null);
  location.reload();
};
$("reset-rom").onclick = async () => {
  if (!confirm("Effacer la ROM préparée et revenir à l'écran de départ ? (ta sauvegarde de jeu est conservée)")) return;
  await idbClear();
  store.set("player", null);
  location.reload();
};
boot();
