-- Random Soul Link HeartGold — script BizHawk (core melonDS / NDS)
--
-- Relie le jeu (bloc mémoire gSoulLink) au pont local soullink.py.
--   1. Lance d'abord :  python soullink.py host|join ...
--   2. Lance BizHawk avec :  --socket_ip=127.0.0.1 --socket_port=43210
--      (ou laisse ce script régler l'adresse si ta version de BizHawk le permet)
--   3. Ouvre la ROM, puis Tools > Lua Console > ouvre ce fichier.
--
-- Layout du bloc : voir pokeheartgold/include/soul_link.h

local BRIDGE_IP = "127.0.0.1"
local BRIDGE_PORT = 43210
local SEND_EVERY = 2          -- frames between two exchanges with the bridge
local PARTY_EVERY = 60        -- frames between two party summaries
local MESSAGE_FRAMES = 360    -- how long a notification stays on screen

local DOMAIN = "Main RAM"
local RAM_BASE = 0x02000000
local MAGIC0, MAGIC1 = 0x4C554F53, 0x314B4E4C -- "SOUL" "LNK1"
local KILL_QUEUE = 8
local DEATH_LOG = 8

-- offsets in gSoulLink
local O = {
    levelCap = 0x0A, frame = 0x0C,
    self = 0x10, partner = 0x1C, partnerSeq = 0x28,
    deathSeq = 0x2C, deaths = 0x30,
    killWriteSeq = 0x70, killReadSeq = 0x74, killLocations = 0x78,
    partyCount = 0x88, badges = 0x89, enabled = 0x8A, party = 0x8C,
}

memory.usememorydomain(DOMAIN)

local base = nil
local function r8(o) return memory.read_u8(base + o) end
local function r16(o) return memory.read_u16_le(base + o) end
local function rs16(o) return memory.read_s16_le(base + o) end
local function r32(o) return memory.read_u32_le(base + o) end
local function w8(o, v) memory.write_u8(base + o, v) end
local function w16(o, v) memory.write_u16_le(base + o, v) end
local function w32(o, v) memory.write_u32_le(base + o, v) end

local function check_magic(addr)
    return memory.read_u32_le(addr) == MAGIC0 and memory.read_u32_le(addr + 4) == MAGIC1
end

-- gSoulLink lives in the ARM9 .data section, near the end of the binary.
local function find_block()
    for addr = 0x0F0000, 0x130000, 4 do
        if check_magic(addr) then return addr end
    end
    return nil
end

-- ---------------------------------------------------------------------------
-- Socket (BizHawk "comm" library)
-- ---------------------------------------------------------------------------

local socket_ok = false
local socket_error = nil
local retry_at = 0         -- frame of the next attempt after a failure

local function setup_socket()
    pcall(function() comm.socketServerSetIp(BRIDGE_IP) end)
    pcall(function() comm.socketServerSetPort(BRIDGE_PORT) end)
    pcall(function() comm.socketServerSetTimeout(100) end)
end

local function exchange(request)
    local ok, err = pcall(comm.socketServerSend, request)
    if not ok then
        socket_ok = false
        socket_error = tostring(err)
        return nil
    end
    local ok2, reply = pcall(comm.socketServerResponse)
    if not ok2 or reply == nil or reply == "" then
        socket_ok = false
        socket_error = ok2 and "pas de réponse du pont" or tostring(reply)
        return nil
    end
    socket_ok = true
    -- older BizHawk versions hand back the raw "<length> <message>"
    reply = reply:gsub("^%d+ ", "", 1)
    return reply
end

-- ---------------------------------------------------------------------------
-- State
-- ---------------------------------------------------------------------------

local last_death_seq = nil
local applied_kills = {}   -- id -> true (applied to the game, ack pending or done)
local acks = {}            -- ids to ack in the next request
local messages = {}        -- {text=, until_frame=}
local hud = ""
local partner_seq = 0
local frame = 0

local function push_message(text)
    table.insert(messages, { text = text, until_frame = frame + MESSAGE_FRAMES })
    if #messages > 4 then table.remove(messages, 1) end
    print("[Soul Link] " .. text)
end

local function build_request()
    local lines = {}
    local s = O.self
    lines[#lines + 1] = string.format("S %d %d %d %d %d %d %d %d %d %d",
        r32(O.frame), r16(s), r16(s + 2), r16(s + 4), rs16(s + 6), r8(s + 8), r8(s + 9), r8(s + 10),
        r16(O.levelCap), r8(O.badges))

    -- deaths recorded by the game since last time (ring buffer of 8)
    local seq = r32(O.deathSeq)
    if last_death_seq == nil or seq < last_death_seq then
        -- first run, or the game was reset / a savestate was loaded:
        -- resend what is still in the ring buffer, the relay ignores duplicates
        last_death_seq = math.max(0, seq - DEATH_LOG)
    end
    while last_death_seq < seq do
        local d = O.deaths + (last_death_seq % DEATH_LOG) * 8
        lines[#lines + 1] = string.format("D %d %d %d %d", last_death_seq, r16(d), r16(d + 2), r32(d + 4))
        last_death_seq = last_death_seq + 1
    end

    if frame % PARTY_EVERY == 0 then
        local count = r8(O.partyCount)
        for i = 0, count - 1 do
            local p = O.party + i * 12
            lines[#lines + 1] = string.format("P %d %d %d %d %d %d %d",
                i, r16(p), r8(p + 2), r8(p + 3), r16(p + 4), r16(p + 6), r16(p + 8))
        end
    end

    for id, _ in pairs(acks) do
        lines[#lines + 1] = "A " .. id
    end
    acks = {}
    return table.concat(lines, "\n") .. "\n"
end

local function write_partner(vals)
    local p = O.partner
    w16(p, vals[2]); w16(p + 2, vals[3]); w16(p + 4, vals[4])
    w16(p + 6, vals[5] % 0x10000)
    w8(p + 8, vals[6]); w8(p + 9, vals[7]); w8(p + 10, vals[1])
    partner_seq = (partner_seq + 1) % 0x100000000
    w32(O.partnerSeq, partner_seq)
end

local function queue_kill(id, loc)
    if applied_kills[id] then
        acks[id] = true -- already in the game, the ack may have been lost
        return
    end
    local wseq, rseq = r32(O.killWriteSeq), r32(O.killReadSeq)
    if wseq - rseq >= KILL_QUEUE then return end -- game queue full, retry later
    w16(O.killLocations + (wseq % KILL_QUEUE) * 2, loc)
    w32(O.killWriteSeq, wseq + 1)
    applied_kills[id] = true
    acks[id] = true
end

local function apply_reply(reply)
    for line in reply:gmatch("[^\n]+") do
        local tag, rest = line:match("^(%a) ?(.*)$")
        if tag == "Q" then
            local v = {}
            for n in rest:gmatch("-?%d+") do v[#v + 1] = tonumber(n) end
            if #v >= 7 then write_partner(v) end
        elseif tag == "K" then
            local id, loc = rest:match("^(%d+) (%d+)")
            if id then queue_kill(tonumber(id), tonumber(loc)) end
        elseif tag == "M" then
            push_message(rest)
        elseif tag == "H" then
            hud = rest
        end
    end
end

-- ---------------------------------------------------------------------------
-- Drawing
-- ---------------------------------------------------------------------------

local function draw()
    local cap = base and r16(O.levelCap) or 0
    local status
    if not base then
        status = "Soul Link : jeu non détecté (ROM Soul Link ?)"
    elseif not socket_ok then
        status = "Soul Link : pont non connecté (" .. (socket_error or "?") .. ")"
    else
        status = hud
    end
    gui.text(2, 2, status, socket_ok and 0xFFFFFFFF or 0xFFFF6060)
    if base and cap > 0 then
        gui.text(2, 16, "Niveau max : " .. cap, 0xFFF2C14E)
    end
    local y = 34
    for i = #messages, 1, -1 do
        local m = messages[i]
        if m.until_frame < frame then
            table.remove(messages, i)
        end
    end
    for _, m in ipairs(messages) do
        gui.text(2, y, m.text, 0xFFFFE080)
        y = y + 14
    end
end

-- ---------------------------------------------------------------------------
-- Main loop
-- ---------------------------------------------------------------------------

setup_socket()
console.log("Soul Link : recherche du bloc gSoulLink...")

while true do
    frame = frame + 1
    if not base or not check_magic(base) then
        base = nil
        if frame % 60 == 1 then
            base = find_block()
            if base then console.log(string.format("Soul Link : bloc trouvé à 0x%08X", RAM_BASE + base)) end
        end
    end
    if base and frame % SEND_EVERY == 0 and frame >= retry_at then
        w8(O.enabled, 1)
        local reply = exchange(build_request())
        if reply then
            apply_reply(reply)
        else
            -- hide the partner while the bridge is down, retry in 2 seconds
            w8(O.partner + 10, 0)
            retry_at = frame + 120
        end
    end
    draw()
    emu.frameadvance()
end
