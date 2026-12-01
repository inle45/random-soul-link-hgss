// SoulLink — AI Game Master (Supabase Edge Function "sl-gm").
//
// The browser never talks to Claude and never holds an API key: it calls this
// function with the player's name + secret code. Claude only gets structured
// tools (read the two games, read the history, look up Pokémon, propose an
// event). Every proposed action goes through the rules engine below before it
// is stored; the players then approve it, each client applies it to its own
// emulator and reports the result (ack). Nothing here runs SQL from the model.
//
//   POST { op, name, pin, ... }
//   op = observe | feed | propose | decide | ack | config
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import GD from "./gamedata.json" with { type: "json" };

const MODEL = "claude-sonnet-5-5";
const REAL_PLAYERS = ["Inle", "Louis"];
// Test accounts exist only on test runs (>= 900000): they never see or touch the real game.
const TEST_PLAYERS = ["GMTestA", "GMTestB"];
const TEST_RUN = 900000;
let PLAYERS = REAL_PLAYERS;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const now = () => Date.now();
// Anthropic key: Edge Function secret, else Supabase Vault (secret "anthropic_api_key")
let KEY_CACHE: { key: string | null; at: number } = { key: null, at: 0 };
async function anthropicKey(): Promise<string | null> {
  const env = Deno.env.get("ANTHROPIC_API_KEY");
  if (env) return env;
  if (now() - KEY_CACHE.at < 60_000) return KEY_CACHE.key;
  const { data } = await db.rpc("sl_gm_anthropic_key");
  KEY_CACHE = { key: typeof data === "string" && data ? data.trim() : null, at: now() };
  return KEY_CACHE.key;
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Species = [string, string[], number, number]; // name, types, base stat total, legendary
const SPECIES = GD.species as Record<string, Species>;
const ITEMS = GD.items as Record<string, string>;
const MOVES = GD.moves as Record<string, string>;
const TYPES = ["Normal", "Fire", "Water", "Grass", "Electric", "Ice", "Fighting", "Poison", "Ground", "Flying",
  "Psychic", "Bug", "Rock", "Ghost", "Dragon", "Dark", "Steel"];

// ---------------------------------------------------------------------------
// Rules engine: the only gate between a proposal and the games
// ---------------------------------------------------------------------------

type Obs = Record<string, any>;
type Ctx = { obs: Record<string, Obs>; history: any[] };

function aliveSlots(o: Obs) {
  return (o.party || []).filter((m: any) => !m.dead && !m.egg).map((m: any) => m.slot);
}

// Returns a normalized action or throws a French message the model can act on.
function validateAction(player: string, a: any, ctx: Ctx, giving: { legendary: number }): any {
  const o = ctx.obs[player];
  if (!o) throw new Error(`pas d'observation récente de ${player}`);
  const cap = Number(o.cap) || 13;
  const slotOf = (s: any) => {
    if (s === "all") return 6;
    const n = Number(s);
    if (!Number.isInteger(n) || !aliveSlots(o).includes(n)) throw new Error(`slot ${s} : pas un Pokémon vivant de ${player}`);
    return n;
  };
  const species = (id: any) => {
    const n = Number(id);
    if (!SPECIES[n]) throw new Error(`espèce ${id} inconnue (1..493)`);
    return n;
  };
  switch (a.type) {
    case "message":
      if (!a.text || String(a.text).length > 280) throw new Error("message : texte de 1 à 280 caractères");
      return { type: "message", text: String(a.text) };
    case "heal":
      return { type: "heal" };
    case "item": {
      const id = Number(a.item), count = Number(a.count || 1);
      if (!ITEMS[id]) throw new Error(`objet ${a.item} non autorisé (liste : get_pokemon_info avec query "objets")`);
      const max = ITEMS[id] === "Master Ball" || ITEMS[id] === "Rare Candy" ? 1 : 3;
      if (!(count >= 1 && count <= max)) throw new Error(`quantité de ${ITEMS[id]} : 1 à ${max}`);
      if (ITEMS[id] === "Master Ball" && ctx.history.some((e) => JSON.stringify(e.actions).includes('"item":1,'))) {
        throw new Error("une seule Master Ball par run");
      }
      return { type: "item", item: id, count, name: ITEMS[id] };
    }
    case "wild": {
      const sp = species(a.species), level = Number(a.level);
      if (!(level >= 2 && level <= cap)) throw new Error(`niveau du sauvage : 2 à ${cap} (niveau max de ${player})`);
      if (SPECIES[sp][3]) {
        if (giving.legendary > 0 || ctx.history.some((e) => e.meta?.legendary)) throw new Error("un seul légendaire par run");
        giving.legendary++;
      }
      return { type: "wild", species: sp, level, shiny: !!a.shiny, name: SPECIES[sp][0] };
    }
    case "level": {
      const amount = Number(a.amount || 1);
      if (!(amount >= 1 && amount <= 3)) throw new Error("level : +1 à +3 niveaux (jamais au-delà du niveau max)");
      return { type: "level", slot: slotOf(a.slot ?? "all"), amount };
    }
    case "hp": {
      const percent = Number(a.percent);
      if (!(percent >= 25 && percent <= 100)) throw new Error("hp : 25 à 100 % des PV max (jamais mortel)");
      return { type: "hp", slot: slotOf(a.slot ?? "all"), percent };
    }
    case "move": {
      const move = Number(a.move), ms = Number(a.move_slot);
      if (!MOVES[move] || move > 467) throw new Error(`capacité ${a.move} inconnue`);
      if (!(ms >= 0 && ms <= 3)) throw new Error("move_slot : 0 à 3");
      return { type: "move", slot: slotOf(a.slot), move_slot: ms, move, name: MOVES[move] };
    }
    case "give": {
      const sp = species(a.species), level = Number(a.level);
      if (SPECIES[sp][3]) throw new Error("pas de légendaire offert (utilise plutôt une rencontre sauvage)");
      if ((o.party || []).length >= 6) throw new Error(`l'équipe de ${player} est pleine`);
      if (!(level >= 2 && level <= Math.max(2, cap - 3))) throw new Error(`niveau du cadeau : 2 à ${cap - 3}`);
      return { type: "give", species: sp, level, name: SPECIES[sp][0] };
    }
  }
  throw new Error(`action inconnue « ${a.type} » (message, heal, item, wild, level, hp, move, give)`);
}

const CHALLENGES: Record<string, (p: any) => any> = {
  no_death_until_badge: () => ({}),
  no_heal_until_badge: () => ({}),
  catch_count: (p) => {
    const n = Number(p?.count);
    if (!(n >= 1 && n <= 5)) throw new Error("catch_count : count de 1 à 5");
    return { count: n };
  },
  catch_type: (p) => {
    if (!TYPES.includes(p?.type)) throw new Error(`catch_type : type parmi ${TYPES.join(", ")}`);
    return { type: p.type };
  },
};

function validateEvent(input: any, ctx: Ctx) {
  const title = String(input.title || "").trim();
  if (!title || title.length > 80) throw new Error("title : 1 à 80 caractères");
  const story = String(input.story || "").trim();
  if (story.length > 700) throw new Error("story : 700 caractères max");
  const actions: Record<string, any[]> = {};
  const giving = { legendary: 0 };
  for (const [player, list] of Object.entries(input.actions || {})) {
    if (!PLAYERS.includes(player)) throw new Error(`joueur inconnu ${player}`);
    if (!Array.isArray(list) || list.length > 4) throw new Error("4 actions max par joueur");
    actions[player] = list.map((a) => validateAction(player, a, ctx, giving));
  }
  let challenge = null;
  if (input.challenge) {
    const c = input.challenge;
    if (!CHALLENGES[c.kind]) throw new Error(`défi inconnu ${c.kind} (${Object.keys(CHALLENGES).join(", ")})`);
    const targets = (c.players || PLAYERS).filter((p: string) => PLAYERS.includes(p));
    const reward: Record<string, any[]> = {}, penalty: Record<string, any[]> = {};
    for (const p of targets) {
      reward[p] = (c.reward?.[p] || c.reward_each || []).map((a: any) => validateAction(p, a, ctx, giving));
      penalty[p] = (c.penalty?.[p] || c.penalty_each || []).map((a: any) => validateAction(p, a, ctx, giving));
    }
    challenge = { kind: c.kind, params: CHALLENGES[c.kind](c.params), players: targets, reward, penalty, text: String(c.text || "").slice(0, 200) };
    for (const p of targets) if (!actions[p]) actions[p] = [];
  }
  if (!Object.keys(actions).length) throw new Error("aucun joueur ciblé");
  const scope = Object.keys(actions).length === 2 ? "both" : Object.keys(actions)[0];
  return { title, story, actions, challenge, scope, legendary: giving.legendary > 0 };
}

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

async function checkPin(name: string, pin: string) {
  if (!PLAYERS.includes(name)) throw new Error("joueur inconnu pour cette run");
  if (TEST_PLAYERS.includes(name)) {
    const { data } = await db.rpc("sl_gm_check_tester", { p_name: name, p_pin: pin });
    if (data !== true) throw new Error("code secret invalide");
    return;
  }
  const { error } = await db.rpc("sl_check", { p_name: name, p_pin: pin });
  if (error) throw new Error("code secret invalide");
}
async function loadCtx(run: number): Promise<Ctx> {
  const { data: rows } = await db.from("sl_gm_obs").select("*");
  const obs: Record<string, Obs> = {};
  for (const r of rows || []) if (r.run_id === run) obs[r.player] = { ...r.obs, ageSeconds: Math.round((now() - r.updated) / 1000) };
  const { data: history } = await db.from("sl_gm_events").select("id,created,title,story,actions,challenge,status,acks,trigger,source,meta")
    .eq("run_id", run).order("id", { ascending: false }).limit(30);
  return { obs, history: history || [] };
}
async function log(player: string | null, event_id: number | null, kind: string, data: unknown) {
  await db.from("sl_gm_log").insert({ at: now(), player, event_id, kind, data });
}
async function storeEvent(run: number, ev: any, source: string, trigger: string) {
  const { data, error } = await db.from("sl_gm_events").insert({
    run_id: run, created: now(), source, trigger, scope: ev.scope, title: ev.title, story: ev.story,
    actions: ev.actions, challenge: ev.challenge, status: "proposed", meta: { legendary: ev.legendary },
  }).select("id").single();
  if (error) throw error;
  await log(null, data.id, "proposed", { source, trigger, title: ev.title });
  return data.id;
}

// ---------------------------------------------------------------------------
// Challenges: evaluated server-side from the observations of both games
// ---------------------------------------------------------------------------

async function evaluateChallenges(run: number, ctx: Ctx) {
  for (const e of ctx.history) {
    const c = e.challenge;
    if (!c || e.status !== "applied" || e.meta?.challengeDone) continue;
    const base = e.meta?.baseline || {};
    const results: Record<string, string> = { ...(e.meta?.results || {}) };
    for (const p of c.players) {
      if (results[p]) continue;
      const o = ctx.obs[p], b = base[p];
      if (!o || !b) continue;
      const badgeUp = (o.badges || 0) > (b.badges || 0);
      if (c.kind === "no_death_until_badge") {
        if ((o.deaths || 0) > (b.deaths || 0)) results[p] = "lost";
        else if (badgeUp) results[p] = "won";
      } else if (c.kind === "no_heal_until_badge") {
        if ((o.healsUsed || 0) > (b.healsUsed || 0)) results[p] = "lost";
        else if (badgeUp) results[p] = "won";
      } else if (c.kind === "catch_count") {
        if ((o.caughtCount || 0) >= (b.caughtCount || 0) + c.params.count) results[p] = "won";
        else if (badgeUp) results[p] = "lost";
      } else if (c.kind === "catch_type") {
        const fresh = (o.caught || []).filter((s: number) => !(b.caught || []).includes(s));
        if (fresh.some((s: number) => SPECIES[s]?.[1].includes(c.params.type))) results[p] = "won";
        else if (badgeUp) results[p] = "lost";
      }
    }
    const done = c.players.every((p: string) => results[p]);
    if (JSON.stringify(results) === JSON.stringify(e.meta?.results || {}) && !done) continue;
    // outcome: an already-validated follow-up event, applied without a new vote
    for (const [p, r] of Object.entries(results)) {
      if (e.meta?.results?.[p]) continue;
      const acts = (r === "won" ? c.reward[p] : c.penalty[p]) || [];
      const text = r === "won" ? `Défi réussi par ${p} !` : `Défi perdu par ${p}…`;
      await db.from("sl_gm_events").insert({
        run_id: run, created: now(), source: "rules", trigger: "challenge", scope: p, title: text,
        story: e.title, actions: { [p]: [{ type: "message", text }, ...acts] }, status: "approved",
        approvals: { [p]: true }, meta: { parent: e.id, outcome: r },
      });
      await log(p, e.id, "challenge_" + r, {});
    }
    await db.from("sl_gm_events").update({ meta: { ...e.meta, results, challengeDone: done } }).eq("id", e.id);
  }
}

// ---------------------------------------------------------------------------
// Claude: the Game Master
// ---------------------------------------------------------------------------

const SYSTEM = `Tu es le Maître du jeu de « SoulLink », un Random Soul Link Nuzlocke de Pokémon HeartGold joué par deux amis, Inle et Louis, chacun sur sa propre partie (émulateur dans le navigateur, sur téléphone).

Règles du Soul Link : chaque joueur ne capture que le premier Pokémon de chaque zone ; les deux Pokémon capturés dans la même zone forment un duo lié (même lieu de capture) : si l'un meurt, l'autre meurt aussi. Un Pokémon K.O. est mort pour toujours. Il y a un niveau max (cap) fixé par le nombre de badges. Tout est aléatoire (Pokémon sauvages, dresseurs, attaques). Les Pokémon marqués bonus (★) viennent d'événements et sont liés par une clé spéciale, pas par une zone.

Ton rôle : rendre l'aventure mémorable. Tu observes les deux parties avec tes outils (jamais de suppositions : si une donnée manque, ne l'invente pas), tu consultes l'historique pour ne pas te répéter, puis tu proposes UN événement (deux au maximum s'ils se répondent) avec propose_event. Les joueurs valident avant toute application ; le moteur de règles refuse ce qui n'est pas permis et te dit pourquoi : corrige alors ta proposition.

Ce que tu peux faire dans les jeux (par joueur) : message, heal, item (liste fermée), wild (rencontre sauvage immédiate, niveau ≤ niveau max), level (+1 à +3, plafonné au niveau max), hp (25 à 100 % des PV, jamais mortel), move (apprendre une capacité), give (Pokémon bonus ★, équipe non pleine). Et des défis suivis automatiquement (no_death_until_badge, no_heal_until_badge, catch_count, catch_type) avec récompense et/ou pénalité.

Style : français, ton de narrateur malicieux mais bienveillant, phrases courtes, références à Johto/Kanto et à ce qui vient vraiment de se passer (noms des Pokémon, lieux, morts, badges). Équilibre : un bonus pour qui est en difficulté, un défi pour qui domine ; un événement commun quand ils sont au même stade. Pas de cadeau démesuré (pas de légendaire offert, pas d'objets à la pelle). Un événement doit avoir un vrai effet de jeu ou un vrai défi, pas seulement un texte.`;

const TOOLS: any[] = [
  {
    name: "get_game_state",
    description: "État réel des deux parties, tel que lu dans la mémoire des émulateurs : équipe (slot, espèce, niveau, PV, mort, bonus, lieu de capture, attaques), badges, niveau max, lieu actuel, morts, captures, temps de jeu. ageSeconds = fraîcheur de l'observation.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_history",
    description: "Événements déjà proposés ou joués dans cette run (titre, actions, statut, résultats des défis), du plus récent au plus ancien.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_pokemon_info",
    description: "Recherche dans les données du jeu : un Pokémon par nom anglais ou numéro (types, total des stats, légendaire), un type (« type:Fire » : liste d'espèces), « objets » (objets autorisés avec leur id) ou « capacité:<nom> » (id d'une attaque).",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "propose_event",
    description: "Propose un événement aux joueurs. actions : objet {Inle: [...], Louis: [...]} (un seul joueur ou les deux). Action = {type: message|heal|item|wild|level|hp|move|give, ...} avec item {item: id, count}, wild {species: numéro, level, shiny?}, level {slot: n|\"all\", amount}, hp {slot: n|\"all\", percent}, move {slot, move_slot 0-3, move: id}, give {species, level}. challenge optionnel : {kind, params, players?, text, reward_each?: [actions], penalty_each?: [actions]}.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        story: { type: "string", description: "Texte narratif affiché aux joueurs (français, 1 à 4 phrases)." },
        actions: { type: "object" },
        challenge: { type: "object" },
      },
      required: ["title", "story", "actions"],
    },
  },
];

function pokemonInfo(q: string) {
  q = q.trim();
  if (/^objets?$/i.test(q)) return ITEMS;
  const mv = q.match(/^capacit[ée]\s*:\s*(.+)$/i);
  if (mv) {
    const k = mv[1].toLowerCase();
    return Object.entries(MOVES).filter(([, n]) => n.toLowerCase().includes(k)).slice(0, 15);
  }
  const ty = q.match(/^type\s*:\s*(\w+)/i);
  if (ty) {
    const t = ty[1][0].toUpperCase() + ty[1].slice(1).toLowerCase();
    return Object.entries(SPECIES).filter(([, s]) => s[1].includes(t) && !s[3]).map(([id, s]) => `${id} ${s[0]} (${s[2]})`).slice(0, 60);
  }
  const hits = Object.entries(SPECIES).filter(([id, s]) => id === q || s[0].toLowerCase().includes(q.toLowerCase())).slice(0, 10);
  return hits.map(([id, s]) => ({ id: Number(id), name: s[0], types: s[1], bst: s[2], legendary: !!s[3] }));
}

async function runClaude(run: number, ctx: Ctx, trigger: string, note: string, screen: string | null, by: string) {
  const client = new Anthropic({ apiKey: (await anthropicKey())! });
  const created: number[] = [];
  const intro = `Déclencheur : ${trigger}${note ? ` — ${note}` : ""}. Demandé par ${by}. Observe, puis propose.`;
  const content: any[] = [];
  if (screen) {
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: screen } });
    content.push({ type: "text", text: `Écran actuel de ${by} (haut et bas de la DS).` });
  }
  content.push({ type: "text", text: intro });
  const messages: any[] = [{ role: "user", content }];
  for (let turn = 0; turn < 8; turn++) {
    const res: any = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      tools: TOOLS,
      messages,
    } as any);
    await log(by, null, "ai_turn", { stop: res.stop_reason, usage: res.usage });
    if (res.stop_reason === "refusal") break;
    messages.push({ role: "assistant", content: res.content });
    const uses = res.content.filter((b: any) => b.type === "tool_use");
    if (!uses.length || res.stop_reason === "end_turn") break;
    const results: any[] = [];
    for (const u of uses) {
      let out: unknown, isError = false;
      try {
        if (u.name === "get_game_state") out = { run, players: ctx.obs };
        else if (u.name === "get_history") {
          out = ctx.history.map((e) => ({ id: e.id, title: e.title, status: e.status, trigger: e.trigger, actions: e.actions, challenge: e.challenge?.kind, results: e.meta?.results }));
        } else if (u.name === "get_pokemon_info") out = pokemonInfo(String(u.input.query || ""));
        else if (u.name === "propose_event") {
          if (created.length >= 2) throw new Error("deux propositions maximum par appel");
          const ev = validateEvent(u.input, ctx);
          const id = await storeEvent(run, ev, "ai", trigger);
          created.push(id);
          out = { ok: true, id, note: "Proposé aux joueurs, en attente de validation." };
        } else throw new Error("outil inconnu");
      } catch (e) {
        out = { error: (e as Error).message };
        isError = true;
      }
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out), is_error: isError });
    }
    messages.push({ role: "user", content: results });
  }
  return created;
}

// Without an API key (or in "rules" mode): a deterministic game master built on
// the same rules engine, so the whole loop keeps working and can be tested.
function rulesProposal(ctx: Ctx, trigger: string) {
  const players = PLAYERS.filter((p) => ctx.obs[p]);
  if (!players.length) throw new Error("aucune partie observée pour l'instant");
  const score = (p: string) => (ctx.obs[p].badges || 0) * 10 - (ctx.obs[p].deaths || 0) * 4;
  const sorted = [...players].sort((a, b) => score(a) - score(b));
  const weak = sorted[0], strong = sorted[sorted.length - 1];
  const o = ctx.obs[weak];
  const done = new Set(ctx.history.map((e) => e.meta?.template));
  const pick = (ids: number[]) => ids[Math.floor(Math.random() * ids.length)];
  const commons = Object.entries(SPECIES).filter(([, s]) => !s[3] && s[2] >= 300 && s[2] <= 420).map(([id]) => Number(id));
  const templates: [string, () => any][] = [
    ["mystery_encounter", () => ({
      title: "Une présence mystérieuse", story: `Les hautes herbes frémissent autour de ${weak}… Quelque chose approche.`,
      actions: { [weak]: [{ type: "wild", species: pick(commons), level: Math.max(2, (o.cap || 13) - 2) }] },
    })],
    ["supply_drop", () => ({
      title: "Ravitaillement", story: `Un colis anonyme attend ${weak} au prochain Centre Pokémon.`,
      actions: { [weak]: [{ type: "item", item: 26, count: 2 }, { type: "item", item: 2, count: 2 }] },
    })],
    ["shared_challenge", () => ({
      title: "Pacte des âmes", story: "Jusqu'au prochain badge, aucune mort. Le lien vous observe.",
      actions: Object.fromEntries(players.map((p) => [p, [{ type: "message", text: "Défi : aucune mort jusqu'au prochain badge." }]])),
      challenge: { kind: "no_death_until_badge", text: "Aucune mort jusqu'au prochain badge", reward_each: [{ type: "item", item: 50, count: 1 }], penalty_each: [{ type: "hp", slot: "all", percent: 50 }] },
    })],
    ["hunter", () => ({
      title: "Chasseur de types", story: `${strong}, prouve ta maîtrise : capture un Pokémon de type Eau avant ton prochain badge.`,
      actions: { [strong]: [{ type: "message", text: "Défi : capturer un Pokémon de type Eau avant le prochain badge." }] },
      challenge: { kind: "catch_type", params: { type: "Water" }, players: [strong], text: "Capturer un type Eau", reward_each: [{ type: "item", item: 2, count: 3 }] },
    })],
  ];
  const free = templates.filter(([k]) => !done.has(k));
  const [key, make] = free.length ? free[Math.floor(Math.random() * free.length)] : templates[0];
  const ev = validateEvent(make(), ctx);
  return { ev, key };
}

// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json();
    const { op, name, pin } = body;
    const { data: game } = await db.from("sl_game").select("run_id").eq("id", 1).single();
    const run = Number(body.run ?? game?.run_id ?? 0);
    PLAYERS = run >= TEST_RUN ? TEST_PLAYERS : REAL_PLAYERS;
    await checkPin(name, String(pin || ""));

    if (op === "config") {
      return json({ ai: !!(await anthropicKey()), model: MODEL, run });
    }
    if (op === "observe") {
      const obs = body.obs || {};
      if (JSON.stringify(obs).length > 40000) throw new Error("observation trop grosse");
      await db.from("sl_gm_obs").upsert({ player: name, run_id: run, obs, updated: now() });
      return json({ ok: true });
    }
    if (op === "feed") {
      const ctx = await loadCtx(run);
      await evaluateChallenges(run, ctx);
      const { data: events } = await db.from("sl_gm_events").select("*").eq("run_id", run).order("id", { ascending: false }).limit(40);
      const ids = (events || []).map((e: any) => e.id);
      const { data: logs } = await db.from("sl_gm_log").select("*").in("event_id", ids.length ? ids : [-1]).order("id", { ascending: false }).limit(40);
      const seen = Object.fromEntries(Object.entries(ctx.obs).map(([p, o]) => [p, o.ageSeconds]));
      return json({ run, events, logs, seen, ai: !!(await anthropicKey()) });
    }
    if (op === "propose") {
      const ctx = await loadCtx(run);
      // cost and spam guard: 1 proposal / 60 s, 12 / hour per run
      const recent = ctx.history.filter((e) => now() - e.created < 3600_000 && e.source !== "rules");
      if (recent.length >= 12 && body.mode !== "test") throw new Error("le Maître du jeu se repose (12 événements par heure max)");
      if (recent.length && now() - recent[0].created < 60_000 && body.mode !== "test") throw new Error("patience, un événement vient d'être proposé");
      const trigger = String(body.trigger || "manual").slice(0, 40);
      if (body.mode === "test") {
        // test runs only: a hand-written event, through the same rules engine as Claude's
        if (run < TEST_RUN) throw new Error("mode test réservé aux runs de test");
        const ev = validateEvent(body.event || {}, ctx);
        const id = await storeEvent(run, ev, "test", trigger);
        return json({ ok: true, mode: "test", ids: [id] });
      }
      const useAi = body.mode !== "rules" && !!(await anthropicKey());
      if (useAi) {
        const screen = typeof body.screen === "string" && body.screen.length < 400_000 ? body.screen : null;
        const ids = await runClaude(run, ctx, trigger, String(body.note || "").slice(0, 300), screen, name);
        return json({ ok: true, mode: "ai", ids });
      }
      const { ev, key } = rulesProposal(ctx, trigger);
      const id = await storeEvent(run, ev, "rules-gm", trigger);
      await db.from("sl_gm_events").update({ meta: { legendary: ev.legendary, template: key } }).eq("id", id);
      return json({ ok: true, mode: "rules", ids: [id] });
    }
    if (op === "decide") {
      const { data: e } = await db.from("sl_gm_events").select("*").eq("id", body.id).eq("run_id", run).single();
      if (!e || e.status !== "proposed") throw new Error("événement introuvable ou déjà traité");
      if (!e.actions[name]) throw new Error("cet événement ne te concerne pas");
      const approvals = { ...e.approvals, [name]: !!body.approve };
      let status = "proposed";
      if (!body.approve) status = "rejected";
      else if (Object.keys(e.actions).every((p) => approvals[p])) status = "approved";
      // challenge baseline: the state of each game when everyone agreed
      const meta = { ...e.meta };
      if (status === "approved" && e.challenge) {
        const ctx = await loadCtx(e.run_id);
        meta.baseline = Object.fromEntries(e.challenge.players.map((p: string) => {
          const o = ctx.obs[p] || {};
          return [p, { badges: o.badges, deaths: o.deaths, healsUsed: o.healsUsed, caughtCount: o.caughtCount, caught: o.caught }];
        }));
      }
      await db.from("sl_gm_events").update({ approvals, status, meta }).eq("id", e.id);
      await log(name, e.id, body.approve ? "approve" : "reject", {});
      return json({ ok: true, status });
    }
    if (op === "ack") {
      const { data: e } = await db.from("sl_gm_events").select("*").eq("id", body.id).eq("run_id", run).single();
      if (!e || !e.actions[name]) throw new Error("événement introuvable");
      const st = ["applied", "simulated", "failed", "undone"].includes(body.status) ? body.status : "failed";
      if (e.status === "proposed" || e.status === "rejected") throw new Error("événement pas encore validé par tous");
      if (e.acks[name] && st !== "undone") throw new Error("déjà confirmé");
      const acks = { ...e.acks, [name]: { status: st, at: now(), detail: body.detail || null } };
      const targets = Object.keys(e.actions);
      let status = e.status;
      if (st === "undone") status = "undone";
      else if (targets.every((p) => acks[p])) {
        const ok = targets.filter((p) => ["applied", "simulated"].includes(acks[p].status));
        status = ok.length === targets.length ? "applied" : ok.length ? "partial" : "failed";
      }
      await db.from("sl_gm_events").update({ acks, status }).eq("id", e.id);
      await log(name, e.id, "ack_" + st, body.detail || {});
      return json({ ok: true, status });
    }
    throw new Error("op inconnue");
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
