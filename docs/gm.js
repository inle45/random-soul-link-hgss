// SoulLink — AI Game Master (client side).
//
// observe  : every 30 s (and on important changes) this device sends what it
//            reads in its own emulator memory to the sl-gm Edge Function.
// propose  : on demand or after a key moment (death, badge, run start) the
//            backend asks Claude (or the rules GM) for an event.
// decide   : each targeted player approves or refuses on their own device.
// apply    : once every target agreed, each device applies its part to its own
//            emulator, after a save state (undo), and reports the result (ack).
// No API key and no direct database access here: only the Edge Function.
"use strict";

const GM = {
  url: CONFIG.supabaseUrl + "/functions/v1/sl-gm",
  events: [], logs: [], seen: {}, ai: null, err: "", busy: false,
  applying: new Set(), lastObs: "", lastObsAt: 0, lastBadges: null, lastDeaths: null, started: false,
  backups: {}, // event id -> save state (this session only)
  get sim() { return store.get("gmSim", false); },
  get auto() { return store.get("gmAuto", true); },
};

// test hook (?debug=1&gmas=GMTestA&gmrun=900002&gmpin=...): talks to the backend as a test account
const GM_TEST = (() => {
  const q = new URLSearchParams(location.search);
  return q.get("debug") === "1" && q.get("gmas") ? { name: q.get("gmas"), run: +q.get("gmrun"), pin: q.get("gmpin") } : null;
})();

const GM_CMD = { wild: 30, item: 31, level: 32, hp: 33, move: 34, give: 35, heal: 1 };

function gmPin() { return GM_TEST ? GM_TEST.pin : soul ? store.get(soul.me + "_pin", null) : null; }
function gmMe() { return GM_TEST ? GM_TEST.name : soul.me; }

async function gmCall(op, extra = {}) {
  const res = await fetch(GM.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: CONFIG.supabaseKey },
    body: JSON.stringify({ op, name: gmMe(), pin: gmPin(), run: GM_TEST ? GM_TEST.run : RUN.id, ...extra }),
  });
  const data = await res.json().catch(() => ({ error: "réponse illisible" }));
  if (!res.ok || data.error) throw new Error(data.error || res.statusText);
  return data;
}

// --- observation: only what the emulator really reports ---------------------

function gmObservation() {
  const s = soul, st = s.stats || {};
  const caughtBytes = s.myCaught ? b64ToU8(s.myCaught) : new Uint8Array(0);
  const caught = [];
  for (let i = 0; i < caughtBytes.length * 8; i++) if (caughtBytes[i >> 3] & (1 << (i & 7))) caught.push(i);
  return {
    player: gmMe(), run: RUN.id,
    badges: st.badges || 0, cap: st.cap || 0, location: st.location || "", inBattle: !!st.inBattle,
    trainersBeaten: st.trainers || 0, zonesUsed: st.zones || 0, playMinutes: Math.round((st.seconds || 0) / 60),
    deaths: s.myDeaths ? s.myDeaths() : 0, healsUsed: (s.heals && s.heals.used) || 0,
    caughtCount: caught.length, caught: caught.slice(-80),
    party: (s.myParty || []).map((m, i) => {
      const d = (s.myDetails || [])[i] || {};
      return {
        slot: i, species: m.species, name: speciesName(m.species), level: m.level, hp: m.hp, maxHp: m.maxHp,
        dead: !!(m.flags & 1), egg: !!(m.flags & 2), bonus: !!(m.flags & 4), shiny: !!(m.flags & 8),
        caughtAt: linkName(linkOf(m)), moves: (d.moves || []).filter((x) => x).map(moveName),
        item: d.item ? itemName(d.item) : null,
      };
    }),
    graves: (s.graves || []).filter((g) => g.player === s.me).slice(-12).map((g) => ({ species: speciesName(g.species), level: g.level, at: linkName(g.metLoc) })),
    partnerGraves: (s.graves || []).filter((g) => g.player !== s.me).length,
    runEvent: typeof eventText === "function" ? eventText(RUN.event) : "",
  };
}

async function gmObserve(force) {
  if (!soul || !soul.myParty || !gmPin()) return;
  const obs = gmObservation();
  const key = JSON.stringify(obs);
  if (!force && key === GM.lastObs && Date.now() - GM.lastObsAt < 120000) return;
  try {
    await gmCall("observe", { obs });
    GM.lastObs = key; GM.lastObsAt = Date.now();
  } catch (e) { GM.err = e.message; }
  // key moments: the GM may intervene on its own (rate-limited by the backend)
  if (GM.lastBadges !== null && obs.badges > GM.lastBadges) gmPropose("badge", `${soul.me} vient d'obtenir son badge n°${obs.badges}`);
  else if (GM.lastDeaths !== null && obs.deaths > GM.lastDeaths) {
    const g = obs.graves[obs.graves.length - 1];
    gmPropose("death", g ? `${soul.me} vient de perdre ${g.species} (niv. ${g.level}, ${g.at})` : "");
  }
  GM.lastBadges = obs.badges; GM.lastDeaths = obs.deaths;
}

// --- proposals and decisions ------------------------------------------------

async function gmScreen() {
  try {
    const png = await EJS_emulator.gameManager.screenshot();
    const img = await createImageBitmap(new Blob([png], { type: "image/png" }));
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    c.getContext("2d").drawImage(img, 0, 0);
    return c.toDataURL("image/jpeg", 0.8).split(",")[1];
  } catch (e) { return null; }
}

async function gmPropose(trigger, note, withScreen) {
  if (trigger !== "manual" && !GM.auto) return;
  if (GM.busy) return;
  GM.busy = true; gmRender();
  try {
    await gmObserve(true);
    const screen = withScreen ? await gmScreen() : null;
    const r = await gmCall("propose", { trigger, note: note || "", screen, mode: store.get("gmMode", "ai") });
    if (trigger === "manual") toast(r.ids.length ? "Le Maître du jeu a une proposition" : "Le Maître du jeu n’a rien proposé cette fois");
    await gmFeed();
  } catch (e) {
    if (trigger === "manual") toast("Maître du jeu : " + e.message, true);
    GM.err = e.message;
  }
  GM.busy = false; gmRender();
}

async function gmDecide(id, approve) {
  try { await gmCall("decide", { id, approve }); } catch (e) { toast(e.message, true); }
  gmFeed();
}

// --- applying an event to this emulator ------------------------------------

function gmEmulatorReady() {
  return soul && soul.base !== null && soul.valid(soul.dv()) && window.EJS_emulator && EJS_emulator.gameManager;
}

// one game command through the existing queue; resolves with the game's answer
function gmCommand(cmd, args) {
  return new Promise((resolve) => {
    const dv = soul.dv(), b = soul.base;
    const before = dv.getUint8(b + 0x158);
    dv.setUint8(b + 0x15a, 0);
    (soul.debugQueue = soul.debugQueue || []).push([cmd, args]);
    soul.silentCommand = true;
    const t0 = Date.now();
    const iv = setInterval(() => {
      const d = soul.dv();
      if (!d) return;
      const queued = (soul.debugQueue || []).some((q) => q[0] === cmd && q[1] === args) || soul.pendingCommand === cmd;
      if (!queued && d.getUint8(b + 0x8b) === 0 && d.getUint8(b + 0x158) !== before) {
        clearInterval(iv);
        resolve(cmd === 1 ? 1 : d.getUint8(b + 0x15a));
      } else if (Date.now() - t0 > 300000) {
        clearInterval(iv);
        soul.debugQueue = (soul.debugQueue || []).filter((q) => q[1] !== args);
        resolve(0);
      }
    }, 250);
  });
}

function gmActionArgs(a) {
  switch (a.type) {
    case "wild": return [a.species, a.level, a.shiny ? 1 : 0];
    case "item": return [a.item, a.count];
    case "level": return [a.slot, a.amount];
    case "hp": return [a.slot, a.percent];
    case "move": return [a.slot, a.move_slot, a.move];
    case "give": return [a.species, a.level];
    default: return [];
  }
}

function gmStory(e, mine) {
  const lines = mine.filter((a) => a.type !== "message").map(gmActionText).join("<br>");
  const msgs = mine.filter((a) => a.type === "message").map((a) => `<div>${esc(a.text)}</div>`).join("");
  overlay(`<div class="gm-fx"><div class="gm-fx-tag">${icon("sparkle")} Maître du jeu</div><div class="fx-title">${esc(e.title)}</div>
    <div class="gm-fx-story">${esc(e.story)}</div>${msgs}${lines ? `<div class="gm-fx-acts">${lines}</div>` : ""}
    <div class="mute small">Touchez pour continuer</div></div>`, "fx-dark", 12000);
  vibrate([60, 40, 60]);
}

async function gmApply(e) {
  if (GM.applying.has(e.id)) return;
  const mine = e.actions[gmMe()] || [];
  GM.applying.add(e.id);
  const detail = { results: [] };
  try {
    if (GM.sim) {
      gmStory(e, mine);
      await gmCall("ack", { id: e.id, status: "simulated", detail: { note: "mode simulation : aucune modification du jeu", actions: mine.map(gmActionText) } });
      return;
    }
    const touchesGame = mine.some((a) => a.type !== "message");
    if (touchesGame && !gmEmulatorReady()) { GM.applying.delete(e.id); return; } // retry when the game runs
    if (touchesGame) {
      // safety first: a save state of this exact moment, to undo the event
      GM.backups[e.id] = { state: EJS_emulator.gameManager.getState(), at: Date.now() };
      try { await idbPut("gm-backup-" + e.id, GM.backups[e.id]); } catch (x) { /* memory copy is enough */ }
    }
    gmStory(e, mine);
    let ok = true;
    for (const a of mine) {
      if (a.type === "message") { detail.results.push({ type: "message", ok: true }); continue; }
      const before = JSON.stringify([soul.myParty, soul.myDetails]);
      const r = await gmCommand(GM_CMD[a.type], gmActionArgs(a));
      // the party summary is refreshed by the game every ~1 s: wait for it before checking
      let changed = false;
      for (let t = 0; t < 20 && !changed; t++) {
        await new Promise((res) => setTimeout(res, 300));
        changed = JSON.stringify([soul.myParty, soul.myDetails]) !== before;
      }
      const res = { type: a.type, game: r === 1 ? "fait" : r === 2 ? "refusé par le jeu" : "pas de réponse", partyChanged: changed };
      if (["level", "hp", "give", "move"].includes(a.type) && r === 1 && !changed) res.warning = "équipe inchangée";
      if (r !== 1) ok = false;
      detail.results.push(res);
    }
    await gmCall("ack", { id: e.id, status: ok ? "applied" : "failed", detail });
    if (!ok) toast("Une action du Maître du jeu a échoué (voir le panneau)", true);
  } catch (x) {
    try { await gmCall("ack", { id: e.id, status: "failed", detail: { error: x.message, ...detail } }); } catch (y) { /* offline */ }
  } finally {
    gmFeed();
  }
}

async function gmUndo(e) {
  const backup = GM.backups[e.id] || await idbGet("gm-backup-" + e.id).catch(() => null);
  if (!backup || !backup.state) return toast("Plus de sauvegarde pour annuler cet événement", true);
  // events applied on this game after that moment are undone too
  const later = GM.events.filter((x) => x.id !== e.id && x.acks[gmMe()]?.status === "applied" && x.acks[gmMe()].at >= backup.at);
  const more = later.length ? `\nCela annule aussi : ${later.map((x) => "« " + x.title + " »").join(", ")}.` : "";
  if (!confirm("Revenir à l’instant juste avant « " + e.title + " » ? Tout ce qui a été fait depuis sur ton jeu sera perdu." + more)) return;
  EJS_emulator.gameManager.loadState(backup.state);
  delete GM.backups[e.id];
  for (const x of [e, ...later]) {
    try { await gmCall("ack", { id: x.id, status: "undone", detail: { by: gmMe(), restoredTo: e.id } }); } catch (y) { toast(y.message, true); }
  }
  toast("Événement annulé sur ton jeu");
  gmFeed();
}

// --- feed -------------------------------------------------------------------

async function gmFeed() {
  if (!soul || !gmPin()) return;
  try {
    const r = await gmCall("feed");
    for (const e of r.events || []) {
      if (e.acks[gmMe()]?.status === "applied" && !GM.backups[e.id] && !GM.checked?.has(e.id)) {
        (GM.checked ||= new Set()).add(e.id);
        idbGet("gm-backup-" + e.id).then((b) => { if (b && b.state) { GM.backups[e.id] = b; gmRender(); } }).catch(() => {});
      }
    }
    GM.events = r.events || []; GM.logs = r.logs || []; GM.seen = r.seen || {}; GM.ai = r.ai; GM.err = "";
    for (const e of GM.events) {
      if (e.status === "approved" && e.actions[gmMe()] && !e.acks[gmMe()]) gmApply(e);
      if (e.status === "proposed" && e.actions[gmMe()] && e.approvals[gmMe()] === undefined && !GM.notified?.has(e.id)) {
        (GM.notified ||= new Set()).add(e.id);
        toast(`Maître du jeu : « ${e.title} » attend ta validation`);
        $("gm-open")?.classList.add("gm-ping");
      }
    }
  } catch (e) { GM.err = e.message; }
  gmRender();
}

// --- UI ---------------------------------------------------------------------

const GM_STATUS = {
  proposed: "En attente", approved: "Validé", rejected: "Refusé", applied: "Appliqué", partial: "Partiel",
  failed: "Échec", undone: "Annulé", expired: "Expiré",
};

function gmActionText(a) {
  switch (a.type) {
    case "message": return "Message";
    case "heal": return `${icon("heal")} Soin complet de l’équipe`;
    case "item": return `${icon("ball")} ${a.count} × ${esc(a.name || itemName(a.item))}`;
    case "wild": return `${icon("swirl")} Rencontre : ${esc(a.name || speciesName(a.species))} niv. ${a.level}${a.shiny ? " ✨" : ""}`;
    case "level": return `${icon("chart")} +${a.amount} niveau${a.amount > 1 ? "x" : ""} (${a.slot === 6 ? "toute l’équipe" : "slot " + (a.slot + 1)})`;
    case "hp": return `${icon("broken")} PV à ${a.percent} % (${a.slot === 6 ? "toute l’équipe" : "slot " + (a.slot + 1)})`;
    case "move": return `${icon("book")} Apprend ${esc(a.name || moveName(a.move))} (slot ${a.slot + 1})`;
    case "give": return `${icon("egg")} Cadeau : ${esc(a.name || speciesName(a.species))} niv. ${a.level} ★`;
  }
  return esc(a.type);
}

function gmCard(e) {
  const players = Object.keys(e.actions);
  const mineToDecide = e.status === "proposed" && e.actions[gmMe()] && e.approvals[gmMe()] === undefined;
  const per = players.map((p) => {
    const ack = e.acks[p], appr = e.approvals[p];
    const state = ack ? ({ applied: "appliqué", simulated: "simulé", failed: "échec", undone: "annulé" }[ack.status])
      : appr === true ? "a validé" : appr === false ? "a refusé" : e.status === "proposed" ? "doit valider" : "";
    const acts = e.actions[p].filter((a) => a.type !== "message").map((a) => `<li>${gmActionText(a)}</li>`).join("");
    return `<div class="gm-who"><b>${esc(p)}</b> <span class="gm-state">${state}</span>${acts ? `<ul>${acts}</ul>` : ""}</div>`;
  }).join("");
  const ch = e.challenge ? `<div class="gm-challenge">${icon("trophy")} Défi : ${esc(e.challenge.text || e.challenge.kind)}
    ${e.meta?.results ? Object.entries(e.meta.results).map(([p, r]) => ` · ${esc(p)} : ${r === "won" ? "réussi" : "perdu"}`).join("") : " · en cours"}</div>` : "";
  const canUndo = !!GM.backups[e.id] && ["applied", "partial", "failed"].includes(e.status) && e.acks[gmMe()]?.status === "applied";
  return `<div class="gm-card s-${e.status}">
    <div class="gm-card-top"><span class="gm-chip">${GM_STATUS[e.status] || e.status}</span>
      <span class="mute small">${e.source === "ai" ? "Claude" : "règles"} · ${esc(e.trigger || "")} · ${new Date(e.created).toLocaleTimeString().slice(0, 5)}</span></div>
    <div class="gm-title">${esc(e.title)}</div>
    ${e.story ? `<div class="gm-story">${esc(e.story)}</div>` : ""}
    ${ch}${per}
    ${mineToDecide ? `<div class="row gm-btns"><button data-gm-ok="${e.id}">Valider</button><button class="ghost" data-gm-no="${e.id}">Refuser</button></div>` : ""}
    ${canUndo ? `<div class="row gm-btns"><button class="ghost" data-gm-undo="${e.id}">Annuler sur mon jeu</button></div>` : ""}
  </div>`;
}

function gmRender() {
  const root = $("gm-body");
  if (!root || $("gm").classList.contains("hidden")) return;
  const evs = GM.events;
  const pending = evs.filter((e) => e.status === "proposed");
  const active = evs.filter((e) => e.status === "approved" || (e.challenge && e.status === "applied" && !e.meta?.challengeDone));
  const done = evs.filter((e) => !pending.includes(e) && !active.includes(e));
  const link = (p) => {
    const age = GM.seen[p];
    const cls = age === undefined ? "off" : age < 90 ? "on" : "stale";
    return `<span class="gm-link ${cls}"><i></i>${esc(p)} <span class="mute">${age === undefined ? "jamais vu" : age < 90 ? "connecté" : "il y a " + Math.round(age / 60) + " min"}</span></span>`;
  };
  const players = GM_TEST ? Object.keys(GM.seen).concat(Object.keys(GM.seen).length ? [] : [gmMe()]) : [soul.me, soul.partnerName];
  const mode = store.get("gmMode", "ai");
  root.innerHTML = `
    <div class="gm-status">
      <div class="gm-ai ${GM.ai ? "on" : "off"}"><i></i>${GM.ai === null ? "Connexion…" : GM.ai ? "Claude (Sonnet 5.5) prêt" : "Clé Claude non configurée : le moteur de règles répond"}${GM.busy ? " · réfléchit…" : ""}</div>
      <div class="gm-links">${players.map(link).join("")}</div>
      ${GM.err ? `<div class="gm-err">${esc(GM.err)}</div>` : ""}
    </div>
    <div class="gm-ask">
      <button id="gm-ask" ${GM.busy ? "disabled" : ""}>${icon("sparkle")} Invoquer le Maître du jeu</button>
      <label class="opt"><span>Lui montrer mon écran</span><input type="checkbox" id="gm-screen"></label>
      <label class="opt"><span>Interventions automatiques (mort, badge)</span><input type="checkbox" id="gm-auto" ${GM.auto ? "checked" : ""}></label>
      <label class="opt"><span>Mode simulation (aucune modification du jeu)</span><input type="checkbox" id="gm-sim" ${GM.sim ? "checked" : ""}></label>
      <label class="opt"><span>Moteur</span><select id="gm-mode"><option value="ai" ${mode === "ai" ? "selected" : ""}>Claude</option><option value="rules" ${mode === "rules" ? "selected" : ""}>Règles (sans IA)</option></select></label>
    </div>
    <h2>En attente de validation</h2>${pending.map(gmCard).join("") || '<div class="mute small">Rien pour l’instant.</div>'}
    <h2>Événements actifs</h2>${active.map(gmCard).join("") || '<div class="mute small">Aucun.</div>'}
    <h2>Historique</h2>${done.map(gmCard).join("") || '<div class="mute small">L’aventure commence.</div>'}
    <h2>Journal des actions</h2>
    <table class="gm-log">${GM.logs.slice(0, 25).map((l) => `<tr><td>${new Date(l.at).toLocaleTimeString().slice(0, 5)}</td><td>${esc(l.player || "MJ")}</td><td>${esc(l.kind)}${l.event_id ? " #" + l.event_id : ""}</td></tr>`).join("")}</table>`;
  $("gm-ask").onclick = () => gmPropose("manual", "", $("gm-screen").checked);
  $("gm-auto").onchange = (ev) => store.set("gmAuto", ev.target.checked);
  $("gm-sim").onchange = (ev) => { store.set("gmSim", ev.target.checked); gmRender(); };
  $("gm-mode").onchange = (ev) => store.set("gmMode", ev.target.value);
  root.querySelectorAll("[data-gm-ok]").forEach((b) => (b.onclick = () => gmDecide(+b.dataset.gmOk, true)));
  root.querySelectorAll("[data-gm-no]").forEach((b) => (b.onclick = () => gmDecide(+b.dataset.gmNo, false)));
  root.querySelectorAll("[data-gm-undo]").forEach((b) => (b.onclick = () => gmUndo(GM.events.find((e) => e.id === +b.dataset.gmUndo))));
}

function gmOpen() {
  $("gm").classList.remove("hidden");
  $("gm-open").classList.remove("gm-ping");
  gmRender();
  gmFeed();
}

function gmStart() {
  if (GM.started) return;
  GM.started = true;
  $("gm-open").onclick = gmOpen;
  $("gm-close").onclick = () => $("gm").classList.add("hidden");
  setInterval(() => gmObserve(false), 30000);
  setInterval(() => gmFeed(), 15000);
  setTimeout(() => { gmObserve(true); gmFeed(); }, 4000);
}

// wait for the game: the Soul Link core exists once a player is chosen
(function gmWait() {
  if (typeof soul !== "undefined" && soul && soul.me) gmStart();
  else setTimeout(gmWait, 2000);
})();
