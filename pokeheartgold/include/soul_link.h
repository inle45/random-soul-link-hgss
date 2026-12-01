#ifndef POKEHEARTGOLD_SOUL_LINK_H
#define POKEHEARTGOLD_SOUL_LINK_H

// Random Soul Link additions.
//
// The game exposes a small, fixed-layout block of RAM (gSoulLink) that the
// emulator Lua script (soullink/lua/soullink.lua) reads and writes every frame.
// The game never talks to the network itself: the Lua script relays this block
// to the partner through the relay server.
//
// KEEP THE LAYOUT IN SYNC WITH soullink/lua/soullink.lua (offsets in comments).

#include "global.h"
#include "field_types_def.h"
#include "pokemon_types_def.h"

#define SOULLINK_MAGIC_0       0x4C554F53 // "SOUL"
#define SOULLINK_MAGIC_1       0x314B4E4C // "LNK1"
#define SOULLINK_LAYOUT_VER    7

#define SOULLINK_DEATH_LOG_LEN 8
#define SOULLINK_KILL_QUEUE    8

// Marking used to flag a Pokémon as dead (Nuzlocke). Bit 5 = diamond.
#define SOULLINK_DEAD_MARKING  (1 << 5)
// Bonus Pokémon (static encounters, gifts, Eggs, Game Corner, in-game trades):
// they don't use an area. Bit 4 = star. They are linked with the partner's
// bonus Pokémon of the same event through a "link key":
//   normal Pokémon: met location (map section)
//   bonus Pokémon:  0x8000 | met level << 8 | met location (Eggs: level 0x7F, Egg location)
#define SOULLINK_BONUS_MARKING (1 << 4)
#define SOULLINK_BONUS_KEY     0x8000

// Per-run settings written by the randomizer (files/soullink/run.bin), so a
// new run only changes data files, never code.
#define SOULLINK_RUN_MAGIC      0x31524C53 // "SLR1"
#define SOULLINK_RUN_HIDDEN_MAX 256
#define SOULLINK_RUN_FLAG_NAME  1 // playerName/playerGender are valid (written by the web page)

typedef struct SoulLinkRunConfig {
    u32 magic;                              // 0x00
    u16 starters[3];                        // 0x04 Johto starters (Elm's lab)
    u16 togepiEgg;                          // 0x0A Mr. Pokémon's Egg
    u16 fossils[7];                         // 0x0C same order as sFossilPokemonMap
    u16 flags;                              // 0x1A SOULLINK_RUN_FLAG_*
    u16 playerName[8];                      // 0x1C game charset, EOS-terminated
    u8 playerGender;                        // 0x2C
    u8 unused;                              // 0x2D
    u16 hiddenCount;                        // 0x2E
    u16 hiddenItems[SOULLINK_RUN_HIDDEN_MAX]; // 0x30 item of each hidden item (sHiddenItemParam order)
} SoulLinkRunConfig; // size 0x230

// NULL when the file is missing (vanilla values are used then).
const SoulLinkRunConfig *SoulLink_GetRunConfig(void);
u16 SoulLink_RunStarter(int i, u16 vanilla);
u16 SoulLink_RunTogepiEgg(u16 vanilla);
u16 SoulLink_RunFossil(int i, u16 vanilla);
u16 SoulLink_RunHiddenItem(int i, u16 vanilla);
// Flags a Pokémon as a bonus (see SOULLINK_BONUS_MARKING).
void SoulLink_MarkBonus(Pokemon *mon);

// Unused save vars 0x4152-0x415F are reserved for Soul Link.
#define VAR_SOULLINK_REPEL_REQUEST 0x4152 // item id set by the repel script

// Local object id used for the partner's overworld sprite.
#define SOULLINK_GHOST_OBJ_ID  240

// Partner ghost is hidden if the Lua side stops updating for this long.
#define SOULLINK_STALE_FRAMES  300

typedef struct SoulLinkPlayerPos {
    u16 mapId;  // +0
    u16 x;      // +2
    u16 z;      // +4
    s16 y;      // +6
    u8 facing;  // +8  0=up 1=down 2=left 3=right
    u8 gender;  // +9  0=male 1=female
    u8 visible; // +10 self: 1 if free-roaming on the overworld. partner: 1 to show the ghost
    u8 unused;  // +11
} SoulLinkPlayerPos; // size 12

typedef struct SoulLinkDeath {
    u16 metLocation; // +0 link key (see SOULLINK_BONUS_KEY), used to find the linked Pokémon
    u16 species;     // +2
    u32 personality; // +4
} SoulLinkDeath; // size 8

typedef struct SoulLinkPartyMon {
    u16 species;     // +0
    u8 level;        // +2
    u8 flags;        // +3 bit0: dead, bit1: egg, bit2: bonus, bit3: shiny
    u16 metLocation; // +4
    u16 hp;          // +6
    u16 maxHp;       // +8
    u16 linkKey;     // +10 see SOULLINK_BONUS_KEY
} SoulLinkPartyMon; // size 12

typedef struct SoulLinkMonDetail {
    u32 ivs;         // +0  5 bits each: hp, atk, def, speed, spatk, spdef
    u16 moves[4];    // +4
    u16 heldItem;    // +12
    u8 nature;       // +14
    u8 ability;      // +15
    u32 status;      // +16
} SoulLinkMonDetail; // size 20

#define SOULLINK_CMD_HEAL    1
#define SOULLINK_CMD_PC      2
#define SOULLINK_CMD_RELEARN 3
#define SOULLINK_CMD_TRADE_EXPORT 4 // copy party[tradeSlot] to tradeOut
#define SOULLINK_CMD_TRADE_IMPORT 5 // replace party[tradeSlot] with tradeIn (becomes the player's own)
#define SOULLINK_CMD_GHOST        6 // battle the partner's ghost team (ghostIn)
#define SOULLINK_CMD_SAVE         8 // save the game (auto-save from the web page)
// Debug commands (web page with ?debug=1). Arguments: u16 at ghostIn[0..7].
#define SOULLINK_CMD_DBG_WARP     20 // map, x, z
#define SOULLINK_CMD_DBG_BADGES   21 // johto mask, kanto mask, game clear
#define SOULLINK_CMD_DBG_LEVEL    22 // level for the whole party (+ full heal)
#define SOULLINK_CMD_DBG_ITEM     23 // item, count
#define SOULLINK_CMD_DBG_TRAINER  24 // trainer id: start that trainer battle
#define SOULLINK_CMD_DBG_FLAG     25 // flag, value
#define SOULLINK_CMD_DBG_VAR      26 // var, value
#define SOULLINK_CMD_DBG_MON      27 // species, level
#define SOULLINK_CMD_DBG_MOVE     28 // party slot, move slot, move
#define SOULLINK_CMD_DBG_SWAP     29 // party slot a, party slot b
// AI Game Master commands (args in ghostIn as u16, result in gmResult: 1 done, 2 refused)
#define SOULLINK_CMD_GM_WILD      30 // species, level, shiny: wild battle now
#define SOULLINK_CMD_GM_ITEM      31 // item, count
#define SOULLINK_CMD_GM_LEVEL     32 // slot (6 = whole party), levels: never above the level cap
#define SOULLINK_CMD_GM_HP        33 // slot (6 = whole party), percent of max HP (1..100): never kills
#define SOULLINK_CMD_GM_MOVE      34 // slot, move slot, move
#define SOULLINK_CMD_GM_GIVE      35 // species, level: bonus Pokemon (star), party must have room
#define SOULLINK_GM_ALL           6
#define SOULLINK_CMD_BURY         7 // move the dead Pokémon of the party to the last PC box ("Graveyard")

#define SOULLINK_MON_SIZE 0xEC // sizeof(Pokemon)

#define SOULLINK_CATCH_OK        0
#define SOULLINK_CATCH_ZONE_USED 1 // first encounter of this area already happened
#define SOULLINK_CATCH_DUPE      2 // species already caught (dupes clause: search again)
#define SOULLINK_CATCH_PARTNER_DUPE 3 // species already caught by the partner (search again)

#define SOULLINK_OPT_NO_ZONE_RULE 1 // web option: disable the one-catch-per-area rule
#define SOULLINK_OPT_ALWAYS_SHINY 2 // easter egg: every wild Pokémon is shiny
#define SOULLINK_OPT_STARTER_CLAUSE 4 // can't pick a starter the partner already has
#define SOULLINK_OPT_HARD_CATCH   8 // vanilla catch rates (no x1.5 boost)
#define SOULLINK_OPT_LITE         16 // slow device mode: no partner ghost on the map, fewer updates
#define SOULLINK_OPT_EXT_OFF      32 // HeartGold Extended: "Classique" mode, no extended content
#define SOULLINK_OPT_EXT_ANYTIME  64 // HeartGold Extended: "Légendaire" mode, scripted encounters ignore the time

#define SOULLINK_NOTICE_STARTER_TAKEN 1 // gSoulLink.notice: the partner already has this starter

// Unused event flags 0x850+ store "first encounter used" per map section.
#define SOULLINK_ZONE_FLAG_BASE 0x850
#define SOULLINK_ZONE_COUNT     240

// Std scripts added to scr_seq_0003.s
#define std_soullink_pc      2072
#define std_soullink_relearn 2073

typedef struct SoulLinkShared {
    u32 magic[2];                                  // 0x00
    u16 layoutVersion;                             // 0x08
    u16 levelCap;                                  // 0x0A game -> lua
    u32 frame;                                     // 0x0C game -> lua
    SoulLinkPlayerPos self;                        // 0x10 game -> lua
    SoulLinkPlayerPos partner;                     // 0x1C lua -> game
    u32 partnerSeq;                                // 0x28 lua -> game, bump on every partner update
    u32 deathSeq;                                  // 0x2C game -> lua, total deaths recorded
    SoulLinkDeath deaths[SOULLINK_DEATH_LOG_LEN];  // 0x30 ring buffer indexed by seq % 8
    u32 killWriteSeq;                              // 0x70 lua -> game
    u32 killReadSeq;                               // 0x74 game -> lua
    u16 killLocations[SOULLINK_KILL_QUEUE];        // 0x78 ring buffer indexed by seq % 8
    u8 partyCount;                                 // 0x88
    u8 badges;                                     // 0x89
    u8 enabled;                                    // 0x8A lua sets to 1 once connected
    u8 command;                                    // 0x8B web -> game: SOULLINK_CMD_*, cleared when done
    SoulLinkPartyMon party[PARTY_SIZE];            // 0x8C
    // --- layout version 2 -------------------------------------------------
    SoulLinkMonDetail details[PARTY_SIZE];         // 0xD4 game -> web
    u8 inBattle;                                   // 0x14C 1 during a battle
    u8 catchBlocked;                               // 0x14D SOULLINK_CATCH_* for the current wild battle
    u16 trainersBeaten;                            // 0x14E
    u32 playSeconds;                               // 0x150
    u16 zonesUsed;                                 // 0x154 areas whose encounter is used up
    u8 expPercent;                                 // 0x156 web -> game: experience multiplier (100 = x1, 0 = default)
    u8 options;                                    // 0x157 web -> game: SOULLINK_OPT_*
    u8 commandDone;                                // 0x158 incremented after each command
    u8 unused2[1];                                 // 0x159 (debug builds)
    u8 gmResult;                                   // 0x15A web <-> game: result of the last GM command
    u8 notice;                                     // 0x15B game -> web: SOULLINK_NOTICE_*, cleared by the web
    // --- layout version 3 -------------------------------------------------
    u8 tradeSlot;                                  // 0x15C web -> game: party slot for the trade commands
    u8 tradeResult;                                // 0x15D game -> web: 1 ok, 2 failed
    s8 levelCapDelta;                              // 0x15E web -> game: added to the level cap (run event)
    u8 trainerLevelPercent;                        // 0x15F web -> game: trainer levels in % (0/100 = normal)
    u8 tradeOut[SOULLINK_MON_SIZE];                // 0x160 game -> web: exported Pokémon
    u8 tradeIn[SOULLINK_MON_SIZE];                 // 0x24C web -> game: Pokémon to import
    // --- layout version 4 -------------------------------------------------
    u8 caught[64];                                 // 0x338 game -> web: Pokédex caught flags, bit n = species n
    u8 partnerCaught[64];                          // 0x378 web -> game: the partner's flags (dupes clause)
    // --- layout version 7 -------------------------------------------------
    u8 teamOut[PARTY_SIZE * SOULLINK_MON_SIZE];    // 0x3B8 game -> web: copy of the party (ghost of this run)
    u8 ghostIn[PARTY_SIZE * SOULLINK_MON_SIZE];    // 0x940 web -> game: the partner's ghost team
    u16 ghostName[8];                              // 0xEC8 web -> game: ghost trainer name (game charset)
    u8 ghostCount;                                 // 0xED8 web -> game
    u8 ghostGender;                                // 0xED9 web -> game
    u8 ghostResult;                                // 0xEDA game -> web: 1 won, 2 lost
    u8 extNotice;                                  // 0xEDB game -> web: extended content n-1 just happened, cleared by the web
} SoulLinkShared; // size 0xEDC

extern SoulLinkShared gSoulLink;

// HeartGold Extended content (table generated from soullink/extended/content.json).
#define SOULLINK_EXT_BOSS 1 // optional trainer on the map, shown when the conditions are met, reward once beaten
#define SOULLINK_EXT_WILD 2 // scripted wild battle when entering the map
#define SOULLINK_EXT_GIFT 3 // item given as soon as the conditions are met
typedef struct SoulLinkExtEntry {
    u8 kind;
    u16 map;          // 0: any map
    u8 minBadges;
    u8 maxBadges;
    u8 night;         // only at night (evening/night/late night)
    u16 minCaught;    // Pokédex caught count
    u8 minDeaths;     // dead Pokémon (party + Graveyard box)
    u8 after;         // entry n-1 must be done first (multi-phase), 0: none
    u16 species[3];   // wild battle: one of them, chosen per run (same for both players)
    s8 levelFromCap;  // wild battle level = level cap + this
    u16 item;         // reward
    u8 count;
    u16 trainer;      // boss trainer id
} SoulLinkExtEntry;

// Level cap based on the number of badges / game progress.
u32 SoulLink_GetLevelCap(void);
// Experience a Pokémon may hold at most (experience at the level cap).
u32 SoulLink_GetMaxExpForMon(Pokemon *mon);

// Called once per frame from the field system main loop.
void SoulLink_FieldUpdate(FieldSystem *fieldSystem);

// Size-neutral hooks: these replace a call to the original function with the
// exact same signature, so the patched ARM9 code keeps its original size and
// every table after it keeps its offset (needed by the randomizer).

// Replaces FieldSystem_Control() in FieldSystem_Main().
void SoulLink_FieldControl(FieldSystem *fieldSystem);
// Replaces GetMonData(mon, MON_DATA_LEVEL, NULL) for the Rare Candy: reports
// MAX_LEVEL when the Pokémon already reached the level cap.
u32 SoulLink_GetMonLevelForCandy(Pokemon *mon, int attr, void *dest);

// Called when any battle starts (encounter.c). Applies the Nuzlocke area rule.
struct BattleSetup;
void SoulLink_OnBattleStart(struct BattleSetup *setup);
// TRUE if Poké Balls must fail in the current battle.
BOOL SoulLink_IsCatchBlocked(void);
// Nuzlocke: dead Pokémon stay at 0 HP (no healing, no revive).
BOOL SoulLink_MonIsDead(Pokemon *mon);
// Right after any battle (encounter.c), before a blackout heals the party.
void SoulLink_AfterBattle(FieldSystem *fieldSystem);
// Ghost battle against the partner's last team (encounter.c).
void SoulLink_StartGhostBattle(FieldSystem *fieldSystem);
// Trainer Pokémon level with the run event's percentage (trainer_data.c).
u32 SoulLink_TrainerLevel(u32 level);
void SoulLink_SetTrainerClass(u8 trainerClass);
// Starter clause (choose_starter_app.c): TRUE if the partner already has it.
BOOL SoulLink_StarterTaken(u16 species);
// Experience multiplier set from the web page (percent).
u32 SoulLink_ApplyExpMultiplier(u32 exp);

#endif // POKEHEARTGOLD_SOUL_LINK_H
