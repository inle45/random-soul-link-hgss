#!/usr/bin/env python3
"""Random Soul Link — relay server, emulator bridge and web dashboard.

Python 3.8+, standard library only.

One player hosts, the other joins:

    python soullink.py host --name Inle
    python soullink.py join --name Louis --server 100.64.12.34

Both players then start BizHawk with soullink/lua/soullink.lua loaded.

    BizHawk (Lua) <--127.0.0.1:43210--> bridge <--TCP 7777--> relay (host)
                                                               |
                                                  dashboard http://host:8080

Bridge <-> Lua protocol: text lines, one request per frame batch, one reply.
Relay <-> bridge protocol: JSON lines.
"""
import argparse
import asyncio
import json
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
GAMEDATA_PATH = HERE.parent / "data" / "gamedata.json"

DEFAULT_RELAY_PORT = 7777
DEFAULT_WEB_PORT = 8080
DEFAULT_LUA_PORT = 43210


# ---------------------------------------------------------------------------
# Names
# ---------------------------------------------------------------------------

class GameData:
    def __init__(self):
        try:
            raw = json.loads(GAMEDATA_PATH.read_text(encoding="utf-8"))
        except OSError:
            raw = {"species": {}, "mapsecs": {}, "maps": {}}
        self.species = {int(k): v for k, v in raw["species"].items()}
        self.mapsecs = {int(k): v for k, v in raw["mapsecs"].items()}
        self.maps = {int(k): int(v) for k, v in raw["maps"].items()}

    def species_name(self, num):
        return self.species.get(int(num), f"#{num}")

    def mapsec_name(self, sec):
        return self.mapsecs.get(int(sec), f"lieu {sec}")

    def map_name(self, map_id):
        sec = self.maps.get(int(map_id))
        return self.mapsec_name(sec) if sec is not None else f"carte {map_id}"


GD = GameData()


def log(*args):
    print(time.strftime("[%H:%M:%S]"), *args, flush=True)


async def send_json(writer, obj):
    writer.write((json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8"))
    await writer.drain()


# ---------------------------------------------------------------------------
# Relay server (runs on the host's machine)
# ---------------------------------------------------------------------------

class Relay:
    """Keeps the shared run state and forwards events between the two players."""

    def __init__(self, state_path, strict_routes):
        self.state_path = Path(state_path)
        self.strict_routes = strict_routes
        self.clients = {}  # name -> writer
        self.state = {
            "players": {},        # name -> {party, pos, cap, badges, lastSeen}
            "deaths": [],         # [{player, species, metLoc, pid, time, linked}]
            "pendingKills": {},   # name -> [kill]
            "linkedDead": {},     # name -> [metLoc] killed because of the partner
            "nextKillId": 1,
        }
        if self.state_path.exists():
            try:
                self.state.update(json.loads(self.state_path.read_text(encoding="utf-8")))
                log(f"relay: état chargé depuis {self.state_path}")
            except (OSError, ValueError) as e:
                log(f"relay: impossible de lire {self.state_path}: {e}")

    def save(self):
        tmp = self.state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self.state_path)

    def player(self, name):
        return self.state["players"].setdefault(name, {"party": [], "pos": None, "cap": 0, "badges": 0, "lastSeen": 0})

    def others(self, name):
        return [n for n in self.state["players"] if n != name]

    async def send_to(self, name, obj):
        w = self.clients.get(name)
        if w is None:
            return
        try:
            await send_json(w, obj)
        except (ConnectionError, OSError):
            pass

    async def broadcast_msg(self, text):
        for n in list(self.clients):
            await self.send_to(n, {"t": "msg", "text": text})

    async def add_kill(self, target, met_loc, species, source):
        kill = {"id": self.state["nextKillId"], "metLoc": met_loc, "species": species, "from": source}
        self.state["nextKillId"] += 1
        self.state["pendingKills"].setdefault(target, []).append(kill)
        linked = self.state["linkedDead"].setdefault(target, [])
        if met_loc not in linked:
            linked.append(met_loc)
        self.save()
        await self.send_to(target, {"t": "kill", **kill})

    async def handle_death(self, name, msg):
        pid = msg.get("pid")
        if any(d["player"] == name and d.get("pid") == pid for d in self.state["deaths"]):
            return  # already known (savestate reload, reconnect...)
        loc, species = int(msg["metLoc"]), int(msg["species"])
        self.state["deaths"].append({"player": name, "species": species, "metLoc": loc, "pid": pid,
                                     "time": time.time(), "linked": bool(msg.get("linked"))})
        self.save()
        text = f"{name} a perdu {GD.species_name(species)} ({GD.mapsec_name(loc)})"
        log("relay:", text)
        await self.broadcast_msg(text)
        for other in self.others(name):
            await self.add_kill(other, loc, species, name)

    async def check_late_catches(self, name):
        """Strict mode: a Pokémon caught where the partner's linked one already died, dies too."""
        if not self.strict_routes:
            return
        linked = set(self.state["linkedDead"].get(name, []))
        pending = {k["metLoc"] for k in self.state["pendingKills"].get(name, [])}
        for mon in self.player(name)["party"]:
            alive = not (mon["flags"] & 3)
            if alive and mon["metLoc"] in linked and mon["metLoc"] not in pending:
                log(f"relay: {name} a un Pokémon vivant de {GD.mapsec_name(mon['metLoc'])} déjà lié à un mort")
                await self.add_kill(name, mon["metLoc"], 0, "(route déjà morte)")
                pending.add(mon["metLoc"])

    async def handle_client(self, reader, writer):
        name = None
        peer = writer.get_extra_info("peername")
        try:
            while True:
                line = await reader.readline()
                if not line:
                    break
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                t = msg.get("t")
                if t == "hello":
                    name = str(msg.get("name", "?"))[:20]
                    old = self.clients.get(name)
                    if old is not None and old is not writer:
                        old.close()
                    self.clients[name] = writer
                    self.player(name)["lastSeen"] = time.time()
                    self.save()
                    log(f"relay: {name} connecté depuis {peer[0] if peer else '?'}")
                    await send_json(writer, {"t": "welcome", "players": list(self.state["players"])})
                    for kill in self.state["pendingKills"].get(name, []):
                        await send_json(writer, {"t": "kill", **kill})
                    for other in self.others(name):
                        pos = self.state["players"][other].get("pos")
                        if pos:
                            await send_json(writer, {"t": "partner", "name": other, **pos})
                        await self.send_to(other, {"t": "peer", "name": name, "online": True})
                        await send_json(writer, {"t": "peer", "name": other, "online": other in self.clients})
                    continue
                if name is None:
                    continue
                p = self.player(name)
                p["lastSeen"] = time.time()
                if t == "state":
                    p["pos"] = {k: msg[k] for k in ("map", "x", "z", "y", "facing", "gender", "visible") if k in msg}
                    p["cap"] = msg.get("cap", p["cap"])
                    p["badges"] = msg.get("badges", p["badges"])
                    for other in self.others(name):
                        await self.send_to(other, {"t": "partner", "name": name, **p["pos"], "cap": p["cap"]})
                elif t == "party":
                    p["party"] = msg.get("mons", [])
                    self.save()
                    await self.check_late_catches(name)
                elif t == "death":
                    await self.handle_death(name, msg)
                elif t == "ackkill":
                    kills = self.state["pendingKills"].get(name, [])
                    self.state["pendingKills"][name] = [k for k in kills if k["id"] != msg.get("id")]
                    self.save()
        except (ConnectionError, OSError):
            pass
        finally:
            if name is not None and self.clients.get(name) is writer:
                del self.clients[name]
                log(f"relay: {name} déconnecté")
                for other in self.others(name):
                    await self.send_to(other, {"t": "peer", "name": name, "online": False})
            writer.close()

    # -- dashboard ---------------------------------------------------------

    def snapshot(self):
        players = {}
        for name, p in self.state["players"].items():
            pos = p.get("pos") or {}
            players[name] = {
                "online": name in self.clients,
                "location": GD.map_name(pos["map"]) if pos.get("map") is not None else "?",
                "cap": p.get("cap", 0),
                "badges": p.get("badges", 0),
                "party": [{
                    "species": GD.species_name(m["species"]),
                    "level": m["level"],
                    "dead": bool(m["flags"] & 1),
                    "egg": bool(m["flags"] & 2),
                    "metLoc": m["metLoc"],
                    "route": GD.mapsec_name(m["metLoc"]),
                    "hp": m["hp"], "maxHp": m["maxHp"],
                } for m in p.get("party", [])],
            }
        deaths = [{**d, "speciesName": GD.species_name(d["species"]), "route": GD.mapsec_name(d["metLoc"])}
                  for d in self.state["deaths"]]
        return {"players": players, "deaths": deaths}


DASHBOARD_HTML = r"""<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Random Soul Link</title>
<style>
 :root{--bg:#14161c;--card:#1e222b;--fg:#e8e8ec;--mute:#9aa0ad;--ok:#5bd17a;--dead:#e05b5b;--acc:#f2c14e}
 body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.4 system-ui,sans-serif}
 main{max-width:1000px;margin:auto;padding:16px}
 h1{font-size:20px;margin:4px 0 16px} h2{font-size:16px;margin:0 0 8px}
 .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}
 .card{background:var(--card);border-radius:10px;padding:12px 14px}
 .mute{color:var(--mute)} .dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px}
 table{width:100%;border-collapse:collapse} td,th{padding:4px 6px;text-align:left;border-bottom:1px solid #2a2f3a}
 th{color:var(--mute);font-weight:500;font-size:13px} .dead{color:var(--dead);text-decoration:line-through}
 .pair-dead td{color:var(--dead)}
</style></head><body><main>
<h1>Random Soul Link <span class="mute" id="upd"></span></h1>
<div class="grid" id="players"></div>
<div class="card" style="margin-top:12px"><h2>Paires (par lieu de capture)</h2><table id="pairs"></table></div>
<div class="card" style="margin-top:12px"><h2>Cimetière</h2><table id="deaths"></table></div>
</main><script>
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function tick(){
 let d; try{d=await (await fetch('api/state')).json()}catch(e){return}
 const names=Object.keys(d.players);
 document.getElementById('players').innerHTML=names.map(n=>{const p=d.players[n];
  return `<div class="card"><h2><span class="dot" style="background:${p.online?'var(--ok)':'#555'}"></span>${esc(n)}</h2>
  <div class="mute">${esc(p.location)} · ${p.badges} badge(s) · niveau max ${p.cap}</div>
  <table>${p.party.map(m=>`<tr class="${m.dead?'dead':''}"><td>${m.egg?'Œuf':esc(m.species)}</td><td>N.${m.level}</td><td>${m.hp}/${m.maxHp}</td><td class="mute">${esc(m.route)}</td></tr>`).join('')}</table></div>`}).join('');
 const routes={};
 names.forEach(n=>d.players[n].party.forEach(m=>{if(m.egg)return;(routes[m.route]??={})[n]=m}));
 d.deaths.forEach(x=>{(routes[x.route]??={})[x.player]??={species:x.speciesName,dead:true}});
 document.getElementById('pairs').innerHTML=`<tr><th>Lieu</th>${names.map(n=>`<th>${esc(n)}</th>`).join('')}</tr>`+
  Object.entries(routes).map(([r,ms])=>{const dead=Object.values(ms).some(m=>m.dead);
   return `<tr class="${dead?'pair-dead':''}"><td>${esc(r)}</td>${names.map(n=>`<td>${ms[n]?esc(ms[n].species)+(ms[n].dead?' †':''):'—'}</td>`).join('')}</tr>`}).join('');
 document.getElementById('deaths').innerHTML=d.deaths.length?d.deaths.slice().reverse().map(x=>`<tr><td>${new Date(x.time*1000).toLocaleString()}</td><td>${esc(x.player)}</td><td>${esc(x.speciesName)}</td><td class="mute">${esc(x.route)}</td></tr>`).join(''):'<tr><td class="mute">Personne n’est mort. Pour l’instant.</td></tr>';
 document.getElementById('upd').textContent='· '+new Date().toLocaleTimeString();
}
tick();setInterval(tick,2000);
</script></body></html>
"""


async def serve_dashboard(relay, reader, writer):
    try:
        request = await reader.readuntil(b"\r\n\r\n")
        path = request.split(b" ", 2)[1].decode("latin-1") if b" " in request else "/"
        if path.startswith("/api/state"):
            body = json.dumps(relay.snapshot(), ensure_ascii=False).encode("utf-8")
            ctype = "application/json; charset=utf-8"
        else:
            body = DASHBOARD_HTML.encode("utf-8")
            ctype = "text/html; charset=utf-8"
        writer.write(f"HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {len(body)}\r\n"
                     f"Cache-Control: no-store\r\nConnection: close\r\n\r\n".encode() + body)
        await writer.drain()
    except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError, OSError, IndexError):
        pass
    finally:
        writer.close()


# ---------------------------------------------------------------------------
# Bridge (runs on each player's machine, talks to BizHawk)
# ---------------------------------------------------------------------------

class Bridge:
    def __init__(self, name, server_host, server_port):
        self.name = name
        self.server_host = server_host
        self.server_port = server_port
        self.relay_writer = None
        self.partner = None          # dict from the relay
        self.partner_name = None
        self.partner_online = False
        self.partner_last = 0.0
        self.kills = {}              # id -> kill, until the Lua script acks it
        self.messages = []           # text to show in the emulator
        self.sent_deaths = set()     # pids already sent
        self.last_state = None
        self.last_state_time = 0.0
        self.last_party = None
        self.lua_connected = False

    # -- relay side ----------------------------------------------------------

    async def relay_loop(self):
        while True:
            try:
                reader, writer = await asyncio.open_connection(self.server_host, self.server_port)
            except OSError as e:
                log(f"bridge: serveur {self.server_host}:{self.server_port} injoignable ({e}), nouvel essai dans 3 s")
                await asyncio.sleep(3)
                continue
            log(f"bridge: connecté au serveur {self.server_host}:{self.server_port}")
            self.relay_writer = writer
            self.last_party = None   # resend everything after a reconnect
            self.last_state = None
            try:
                await send_json(writer, {"t": "hello", "name": self.name})
                while True:
                    line = await reader.readline()
                    if not line:
                        break
                    try:
                        self.on_relay(json.loads(line))
                    except ValueError:
                        pass
            except (ConnectionError, OSError):
                pass
            self.relay_writer = None
            self.partner_online = False
            log("bridge: connexion au serveur perdue, reconnexion...")
            await asyncio.sleep(2)

    def on_relay(self, msg):
        t = msg.get("t")
        if t == "partner":
            self.partner = msg
            self.partner_name = msg.get("name")
            self.partner_last = time.time()
        elif t == "peer":
            if msg.get("name") != self.name:
                self.partner_name = msg.get("name")
                self.partner_online = bool(msg.get("online"))
                self.messages.append(f"{self.partner_name} est {'connecté' if self.partner_online else 'déconnecté'}")
        elif t == "kill":
            if msg["id"] not in self.kills:
                self.kills[msg["id"]] = msg
                src = msg.get("from", "?")
                if msg.get("species"):
                    self.messages.append(
                        f"Lien brisé : {GD.species_name(msg['species'])} de {src} est mort -> "
                        f"ton Pokémon de {GD.mapsec_name(msg['metLoc'])} meurt aussi")
                else:
                    self.messages.append(f"{GD.mapsec_name(msg['metLoc'])} : cette route est déjà morte")
        elif t == "msg":
            self.messages.append(msg.get("text", ""))
        elif t == "welcome":
            others = [p for p in msg.get("players", []) if p != self.name]
            if others:
                self.partner_name = others[0]

    async def to_relay(self, obj):
        if self.relay_writer is None:
            return False
        try:
            await send_json(self.relay_writer, obj)
            return True
        except (ConnectionError, OSError):
            return False

    # -- Lua side --------------------------------------------------------------

    async def handle_request(self, body):
        state = None
        party = []
        for line in body.split("\n"):
            parts = line.split()
            if not parts:
                continue
            tag, vals = parts[0], parts[1:]
            try:
                nums = [int(v) for v in vals]
            except ValueError:
                continue
            if tag == "S" and len(nums) >= 10:
                state = {"map": nums[1], "x": nums[2], "z": nums[3], "y": nums[4], "facing": nums[5],
                         "gender": nums[6], "visible": nums[7], "cap": nums[8], "badges": nums[9]}
            elif tag == "D" and len(nums) >= 4:
                seq, loc, species, pid = nums[:4]
                if pid not in self.sent_deaths:
                    if await self.to_relay({"t": "death", "metLoc": loc, "species": species, "pid": pid}):
                        self.sent_deaths.add(pid)
            elif tag == "P" and len(nums) >= 7:
                party.append({"species": nums[1], "level": nums[2], "flags": nums[3], "metLoc": nums[4],
                              "hp": nums[5], "maxHp": nums[6]})
            elif tag == "A" and nums:
                kid = nums[0]
                if kid in self.kills:
                    del self.kills[kid]
                    await self.to_relay({"t": "ackkill", "id": kid})

        now = time.time()
        if state is not None and (state != self.last_state or now - self.last_state_time > 1.0):
            if await self.to_relay({"t": "state", **state}):
                self.last_state = state
                self.last_state_time = now
        if party and party != self.last_party:
            if await self.to_relay({"t": "party", "mons": party}):
                self.last_party = party

        out = []
        partner_fresh = self.partner is not None and now - self.partner_last < 5
        out.append(f"C {1 if self.relay_writer else 0} {1 if self.partner_online else 0}")
        if partner_fresh:
            p = self.partner
            out.append("Q {} {} {} {} {} {} {}".format(
                int(p.get("visible", 0)), int(p.get("map", 0)), int(p.get("x", 0)), int(p.get("z", 0)),
                int(p.get("y", 0)), int(p.get("facing", 0)), int(p.get("gender", 0))))
            out.append("H {}: {} (niv. max {})".format(
                self.partner_name or "?", GD.map_name(p.get("map", 0)), p.get("cap", "?")))
        else:
            out.append("Q 0 0 0 0 0 0 0")
            if self.relay_writer is None:
                out.append("H Serveur non connecté")
            else:
                out.append(f"H {self.partner_name or 'Partenaire'} : hors ligne")
        for kill in self.kills.values():
            out.append(f"K {kill['id']} {kill['metLoc']}")
        for text in self.messages:
            out.append("M " + text.replace("\n", " "))
        self.messages.clear()
        return "\n".join(out) + "\n"

    async def handle_lua(self, reader, writer):
        log("bridge: émulateur connecté")
        buf = b""
        try:
            while True:
                chunk = await reader.read(65536)
                if not chunk:
                    break
                buf += chunk
                while True:
                    # BizHawk sends "<length> <message>"; accept raw messages ending
                    # with a lone "." line as a fallback.
                    m = re.match(rb"(\d+) ", buf)
                    if m:
                        n = int(m.group(1))
                        start = m.end()
                        if len(buf) < start + n:
                            break
                        body, buf = buf[start:start + n], buf[start + n:]
                    elif b"\n.\n" in buf:
                        body, buf = buf.split(b"\n.\n", 1)
                    else:
                        break
                    reply = (await self.handle_request(body.decode("utf-8", "replace"))).encode("utf-8")
                    writer.write(str(len(reply)).encode() + b" " + reply)
                    await writer.drain()
        except (ConnectionError, OSError):
            pass
        log("bridge: émulateur déconnecté")
        writer.close()


# ---------------------------------------------------------------------------

def parse_server(text):
    if ":" in text:
        host, port = text.rsplit(":", 1)
        return host, int(port)
    return text, DEFAULT_RELAY_PORT


async def amain(args):
    tasks = []
    if args.mode == "host":
        relay = Relay(args.state, strict_routes=not args.lenient)
        relay_srv = await asyncio.start_server(relay.handle_client, "0.0.0.0", args.port)
        web_srv = await asyncio.start_server(lambda r, w: serve_dashboard(relay, r, w), "0.0.0.0", args.web)
        log(f"serveur relais sur le port {args.port}, tableau de bord : http://localhost:{args.web}")
        tasks += [relay_srv.serve_forever(), web_srv.serve_forever()]
        server_host, server_port = "127.0.0.1", args.port
    else:
        server_host, server_port = parse_server(args.server)

    bridge = Bridge(args.name, server_host, server_port)
    lua_srv = await asyncio.start_server(bridge.handle_lua, "127.0.0.1", args.lua_port)
    log(f"en attente de BizHawk sur 127.0.0.1:{args.lua_port} (joueur : {args.name})")
    tasks += [lua_srv.serve_forever(), bridge.relay_loop()]
    await asyncio.gather(*tasks)


def main():
    ap = argparse.ArgumentParser(description="Random Soul Link HeartGold — relais / pont émulateur")
    sub = ap.add_subparsers(dest="mode", required=True)
    for mode in ("host", "join"):
        sp = sub.add_parser(mode, help="héberger la partie" if mode == "host" else "rejoindre la partie")
        sp.add_argument("--name", required=True, help="ton pseudo (le même à chaque session)")
        sp.add_argument("--lua-port", type=int, default=DEFAULT_LUA_PORT, help="port local pour BizHawk")
        if mode == "host":
            sp.add_argument("--port", type=int, default=DEFAULT_RELAY_PORT, help="port du serveur relais")
            sp.add_argument("--web", type=int, default=DEFAULT_WEB_PORT, help="port du tableau de bord")
            sp.add_argument("--state", default="soullink_state.json", help="fichier de sauvegarde de la run")
            sp.add_argument("--lenient", action="store_true",
                            help="ne pas tuer les captures faites sur une route déjà morte")
        else:
            sp.add_argument("--server", required=True, help="adresse de l'hôte, ex. 100.64.1.2 ou 100.64.1.2:7777")
    args = ap.parse_args()
    try:
        asyncio.run(amain(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
