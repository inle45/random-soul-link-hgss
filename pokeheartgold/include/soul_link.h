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
#define SOULLINK_LAYOUT_VER    1

#define SOULLINK_DEATH_LOG_LEN 8
#define SOULLINK_KILL_QUEUE    8

// Marking used to flag a Pokémon as dead (Nuzlocke). Bit 5 = diamond.
#define SOULLINK_DEAD_MARKING  (1 << 5)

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
    u16 metLocation; // +0 (map section, used to find the linked Pokémon)
    u16 species;     // +2
    u32 personality; // +4
} SoulLinkDeath; // size 8

typedef struct SoulLinkPartyMon {
    u16 species;     // +0
    u8 level;        // +2
    u8 flags;        // +3 bit0: dead, bit1: egg
    u16 metLocation; // +4
    u16 hp;          // +6
    u16 maxHp;       // +8
    u16 unused;      // +10
} SoulLinkPartyMon; // size 12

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
    u8 unused;                                     // 0x8B
    SoulLinkPartyMon party[PARTY_SIZE];            // 0x8C
} SoulLinkShared; // size 0xD4

extern SoulLinkShared gSoulLink;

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

#endif // POKEHEARTGOLD_SOUL_LINK_H
