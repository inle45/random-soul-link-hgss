#include "soul_link.h"

#include "constants/maps.h"
#include "constants/movements.h"
#include "constants/sprites.h"

#include "field_system.h"
#include "map_object.h"
#include "party.h"
#include "player_avatar.h"
#include "player_data.h"
#include "pokemon.h"
#include "pokemon_storage_system.h"
#include "save.h"
#include "save_arrays.h"
#include "save_vars_flags.h"
#include "roamer.h"
#include "constants/items.h"
#include "unk_02062108.h"
#include "bag.h"
#include "battle/battle_setup.h"
#include "constants/battle.h"
#include "heap.h"
#include "igt.h"
#include "pokedex.h"
#include "script_manager.h"
#include "use_item_on_mon.h"
#include "filesystem.h"
#include "pm_string.h"
#include "constants/map_sections.h"
#include "constants/trainer_class.h"
#include "soul_link_family.h"
#include "encounter.h"
#include "task.h"
#include "script_pokemon_util.h"
#include "field_warp_tasks.h"
#include "overlay_01.h"
#include "gf_rtc.h"
#include "constants/trainers.h"
#include "soul_link_ext_data.h"

// Lives in .data (not .bss) so the magic is in RAM from boot and the Lua
// script can find the block before the overworld is even loaded.
SoulLinkShared gSoulLink = {
    .magic = { SOULLINK_MAGIC_0, SOULLINK_MAGIC_1 },
    .layoutVersion = SOULLINK_LAYOUT_VER,
};

static u32 sLastPartnerSeq;
static u32 sPartnerStaleFrames;

// ---------------------------------------------------------------------------
// Level cap
// ---------------------------------------------------------------------------

// Highest level in the next gym leader's / boss's team, by number of Johto
// badges owned. Index 8 = Elite Four + Lance.
static const u8 sJohtoLevelCaps[9] = {
    13, // Falkner  (Pidgeotto)
    17, // Bugsy    (Scyther)
    19, // Whitney  (Miltank)
    25, // Morty    (Gengar)
    31, // Chuck    (Poliwrath)
    35, // Jasmine  (Steelix) / Pryce (Piloswine 34)
    35, // Pryce / Jasmine
    41, // Clair    (Kingdra)
    50, // Elite Four + Champion Lance (Dragonite)
};

// After becoming Champion: by number of Kanto badges owned. The Kanto gyms can
// be done in any order, so these grow progressively. Index 8 = Red.
static const u8 sKantoLevelCaps[9] = {
    52,
    53,
    54,
    55,
    56,
    57,
    58,
    62, // Blue
    80, // Red
};

// Kanto leaders are built with an ace at this level; the game shifts their team
// to the current level cap, so the gyms can be done in any order.
#define SOULLINK_KANTO_LEADER_ACE 60
static u8 sTrainerClass;

void SoulLink_SetTrainerClass(u8 trainerClass) {
    sTrainerClass = trainerClass;
}

static int CountBits8(u8 bits) {
    int n = 0;
    while (bits != 0) {
        n += bits & 1;
        bits >>= 1;
    }
    return n;
}

u32 SoulLink_GetLevelCap(void) {
    SaveData *saveData = SaveData_Get();
    if (saveData == NULL) {
        return MAX_LEVEL;
    }
    PlayerProfile *profile = Save_PlayerData_GetProfile(saveData);
    int johto = CountBits8(profile->johtoBadges);
    int kanto = CountBits8(profile->kantoBadges);
    u32 cap;

    if (!PlayerProfile_GetGameClearFlag(profile)) {
        cap = sJohtoLevelCaps[johto];
    } else {
        cap = sKantoLevelCaps[kanto];
    }
    if ((int)cap + gSoulLink.levelCapDelta < 2) {
        cap = 2;
    } else {
        cap += gSoulLink.levelCapDelta;
    }
    if (cap > MAX_LEVEL) {
        cap = MAX_LEVEL;
    }
    return cap;
}

u32 SoulLink_GetMonLevelForCandy(Pokemon *mon, int attr, void *dest) {
    u32 level = GetMonData(mon, attr, dest);
    if (level >= SoulLink_GetLevelCap()) {
        return MAX_LEVEL;
    }
    return level;
}

u32 SoulLink_GetMaxExpForMon(Pokemon *mon) {
    return GetMonExpBySpeciesAndLevel(GetMonData(mon, MON_DATA_SPECIES, NULL), SoulLink_GetLevelCap());
}

// ---------------------------------------------------------------------------
// Nuzlocke deaths / soul link
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Per-run config (files/soullink/run.bin)
// ---------------------------------------------------------------------------

static SoulLinkRunConfig sRunConfig;
static u8 sRunConfigState; // 0 not loaded, 1 ok, 2 missing

const SoulLinkRunConfig *SoulLink_GetRunConfig(void) {
    if (sRunConfigState == 0) {
        FSFile file;
        sRunConfigState = 2;
        FS_InitFile(&file);
        if (FS_OpenFile(&file, "soullink/run.bin")) {
            if (FS_ReadFile(&file, &sRunConfig, sizeof(sRunConfig)) == sizeof(sRunConfig) && sRunConfig.magic == SOULLINK_RUN_MAGIC) {
                sRunConfigState = 1;
            }
            FS_CloseFile(&file);
        }
    }
    return sRunConfigState == 1 ? &sRunConfig : NULL;
}

static u16 RunSpecies(u16 species, u16 vanilla) {
    return (species != SPECIES_NONE && species <= SPECIES_ARCEUS) ? species : vanilla;
}

u16 SoulLink_RunStarter(int i, u16 vanilla) {
    const SoulLinkRunConfig *cfg = SoulLink_GetRunConfig();
    return cfg != NULL && i >= 0 && i < 3 ? RunSpecies(cfg->starters[i], vanilla) : vanilla;
}

u16 SoulLink_RunTogepiEgg(u16 vanilla) {
    const SoulLinkRunConfig *cfg = SoulLink_GetRunConfig();
    return cfg != NULL ? RunSpecies(cfg->togepiEgg, vanilla) : vanilla;
}

u16 SoulLink_RunFossil(int i, u16 vanilla) {
    const SoulLinkRunConfig *cfg = SoulLink_GetRunConfig();
    return cfg != NULL && i >= 0 && i < 7 ? RunSpecies(cfg->fossils[i], vanilla) : vanilla;
}

u16 SoulLink_RunHiddenItem(int i, u16 vanilla) {
    const SoulLinkRunConfig *cfg = SoulLink_GetRunConfig();
    if (cfg == NULL || i < 0 || i >= cfg->hiddenCount || i >= SOULLINK_RUN_HIDDEN_MAX || cfg->hiddenItems[i] == ITEM_NONE) {
        return vanilla;
    }
    return cfg->hiddenItems[i];
}

void SoulLink_MarkBonus(Pokemon *mon) {
    u8 markings = GetMonData(mon, MON_DATA_MARKINGS, NULL);
    markings |= SOULLINK_BONUS_MARKING;
    SetMonData(mon, MON_DATA_MARKINGS, &markings);
}

static BOOL BoxMonIsBonus(BoxPokemon *boxMon) {
    return (GetBoxMonData(boxMon, MON_DATA_MARKINGS, NULL) & SOULLINK_BONUS_MARKING) != 0;
}

static u16 LinkKey(BoxPokemon *boxMon) {
    u16 location = GetBoxMonData(boxMon, MON_DATA_MET_LOCATION, NULL);
    if (!BoxMonIsBonus(boxMon)) {
        return location;
    }
    u32 level = GetBoxMonData(boxMon, MON_DATA_MET_LEVEL, NULL);
    if (level == 0) { // Egg (hatched or not): where it was received
        return SOULLINK_BONUS_KEY | 0x7F00 | (GetBoxMonData(boxMon, MON_DATA_EGG_LOCATION, NULL) & 0xFF);
    }
    return SOULLINK_BONUS_KEY | ((level & 0x7F) << 8) | (location & 0xFF);
}

static BOOL BoxMonIsDead(BoxPokemon *boxMon) {
    return (GetBoxMonData(boxMon, MON_DATA_MARKINGS, NULL) & SOULLINK_DEAD_MARKING) != 0;
}

static void BoxMonSetDead(BoxPokemon *boxMon) {
    u8 markings = GetBoxMonData(boxMon, MON_DATA_MARKINGS, NULL);
    markings |= SOULLINK_DEAD_MARKING;
    SetBoxMonData(boxMon, MON_DATA_MARKINGS, &markings);
}

static void RecordDeath(Pokemon *mon) {
    SoulLinkDeath *death = &gSoulLink.deaths[gSoulLink.deathSeq % SOULLINK_DEATH_LOG_LEN];
    death->metLocation = LinkKey(Mon_GetBoxMon(mon));
    death->species = GetMonData(mon, MON_DATA_SPECIES, NULL);
    death->personality = GetMonData(mon, MON_DATA_PERSONALITY, NULL);
    gSoulLink.deathSeq++;
}

// Any party Pokémon at 0 HP that is not yet marked dead just fainted: mark it
// and report it so the partner's linked Pokémon dies too.
static void ScanPartyForDeaths(Party *party) {
    int count = Party_GetCount(party);
    for (int i = 0; i < count; i++) {
        Pokemon *mon = Party_GetMonByIndex(party, i);
        if (GetMonData(mon, MON_DATA_SPECIES, NULL) == SPECIES_NONE || GetMonData(mon, MON_DATA_IS_EGG, NULL)) {
            continue;
        }
        // a dead Pokémon taken out of the PC comes back with full HP: keep it dead
        if (BoxMonIsDead(Mon_GetBoxMon(mon)) && GetMonData(mon, MON_DATA_HP, NULL) != 0) {
            u16 zero = 0;
            SetMonData(mon, MON_DATA_HP, &zero);
            continue;
        }
        if (GetMonData(mon, MON_DATA_HP, NULL) != 0) {
            continue;
        }
        BoxPokemon *boxMon = Mon_GetBoxMon(mon);
        if (BoxMonIsDead(boxMon)) {
            continue;
        }
        BoxMonSetDead(boxMon);
        RecordDeath(mon);
    }
}

BOOL SoulLink_MonIsDead(Pokemon *mon) {
    return BoxMonIsDead(Mon_GetBoxMon(mon));
}

void SoulLink_AfterBattle(FieldSystem *fieldSystem) {
    ScanPartyForDeaths(SaveArray_Party_Get(fieldSystem->saveData));
    gSoulLink.inBattle = FALSE;
}

// The partner's Pokémon met at `location` died: kill ours (party and PC).
// Killed Pokémon are marked dead directly so they are NOT reported back.
static void KillLinkedMons(SaveData *saveData, u16 location) {
    Party *party = SaveArray_Party_Get(saveData);
    int count = Party_GetCount(party);
    for (int i = 0; i < count; i++) {
        Pokemon *mon = Party_GetMonByIndex(party, i);
        if (GetMonData(mon, MON_DATA_SPECIES, NULL) == SPECIES_NONE || GetMonData(mon, MON_DATA_IS_EGG, NULL)) {
            continue;
        }
        BoxPokemon *boxMon = Mon_GetBoxMon(mon);
        if (BoxMonIsDead(boxMon) || LinkKey(boxMon) != location) {
            continue;
        }
        u16 hp = 0;
        u32 status = 0;
        SetMonData(mon, MON_DATA_HP, &hp);
        SetMonData(mon, MON_DATA_STATUS, &status);
        BoxMonSetDead(boxMon);
    }

    PCStorage *storage = SaveArray_PCStorage_Get(saveData);
    for (u32 box = 0; box < NUM_BOXES; box++) {
        for (u32 slot = 0; slot < MONS_PER_BOX; slot++) {
            BoxPokemon *boxMon = PCStorage_GetMonByIndexPair(storage, box, slot);
            if (GetBoxMonData(boxMon, MON_DATA_SPECIES, NULL) == SPECIES_NONE || GetBoxMonData(boxMon, MON_DATA_IS_EGG, NULL)) {
                continue;
            }
            if (BoxMonIsDead(boxMon) || LinkKey(boxMon) != location) {
                continue;
            }
            BoxMonSetDead(boxMon);
        }
    }
}

static void ProcessKillQueue(SaveData *saveData) {
    // Never process more than the queue can hold, even if the Lua side overran.
    if (gSoulLink.killWriteSeq - gSoulLink.killReadSeq > SOULLINK_KILL_QUEUE) {
        gSoulLink.killReadSeq = gSoulLink.killWriteSeq - SOULLINK_KILL_QUEUE;
    }
    while (gSoulLink.killReadSeq != gSoulLink.killWriteSeq) {
        KillLinkedMons(saveData, gSoulLink.killLocations[gSoulLink.killReadSeq % SOULLINK_KILL_QUEUE]);
        gSoulLink.killReadSeq++;
    }
}

static void UpdatePartySummary(Party *party) {
    int count = Party_GetCount(party);
    gSoulLink.partyCount = count;
    for (int i = 0; i < PARTY_SIZE; i++) {
        SoulLinkPartyMon *out = &gSoulLink.party[i];
        if (i >= count) {
            out->species = SPECIES_NONE;
            out->level = 0;
            out->flags = 0;
            out->metLocation = 0;
            out->hp = 0;
            out->maxHp = 0;
            out->linkKey = 0;
            continue;
        }
        Pokemon *mon = Party_GetMonByIndex(party, i);
        out->species = GetMonData(mon, MON_DATA_SPECIES, NULL);
        out->level = GetMonData(mon, MON_DATA_LEVEL, NULL);
        out->flags = (BoxMonIsDead(Mon_GetBoxMon(mon)) ? 1 : 0) | (GetMonData(mon, MON_DATA_IS_EGG, NULL) ? 2 : 0)
            | (BoxMonIsBonus(Mon_GetBoxMon(mon)) ? 4 : 0) | (MonIsShiny(mon) ? 8 : 0);
        out->metLocation = GetMonData(mon, MON_DATA_MET_LOCATION, NULL);
        out->linkKey = LinkKey(Mon_GetBoxMon(mon));
        out->hp = GetMonData(mon, MON_DATA_HP, NULL);
        out->maxHp = GetMonData(mon, MON_DATA_MAX_HP, NULL);

        SoulLinkMonDetail *det = &gSoulLink.details[i];
        det->ivs = 0;
        for (int k = 0; k < 6; k++) {
            det->ivs |= (GetMonData(mon, MON_DATA_HP_IV + k, NULL) & 31) << (5 * k);
        }
        for (int k = 0; k < 4; k++) {
            det->moves[k] = GetMonData(mon, MON_DATA_MOVE1 + k, NULL);
        }
        det->heldItem = GetMonData(mon, MON_DATA_HELD_ITEM, NULL);
        det->nature = GetMonNature(mon);
        det->ability = GetMonData(mon, MON_DATA_ABILITY, NULL);
        det->status = GetMonData(mon, MON_DATA_STATUS, NULL);
    }
}

// ---------------------------------------------------------------------------
// Partner "ghost" on the overworld
// ---------------------------------------------------------------------------

static int AbsInt(int v) {
    return v < 0 ? -v : v;
}

static LocalMapObject *CreateGhost(FieldSystem *fieldSystem, const SoulLinkPlayerPos *partner, u32 sprite) {
    LocalMapObject *ghost = MapObject_Create(fieldSystem->mapObjectManager, partner->x, partner->z, partner->facing, sprite, 0, fieldSystem->location->mapId);
    if (ghost == NULL) {
        return NULL;
    }
    MapObject_SetID(ghost, SOULLINK_GHOST_OBJ_ID);
    MapObject_SetType(ghost, 0);
    MapObject_SetEventFlag(ghost, 0);
    MapObject_SetScriptID(ghost, 0);
    MapObject_SetXRange(ghost, -1);
    MapObject_SetYRange(ghost, -1);
    MapObject_SetFlagsBits(ghost, (MapObjectFlagBits)(MAPOBJECTFLAG_KEEP | MAPOBJECTFLAG_UNK13));
    MapObject_ClearFlagsBits(ghost, (MapObjectFlagBits)(MAPOBJECTFLAG_UNK7 | MAPOBJECTFLAG_UNK8));
    // UNK18: ignored by object collision checks -> the player walks through it.
    MapObject_SetFlagsBits(ghost, MAPOBJECTFLAG_UNK18);
    // UNK19: cannot be talked to.
    MapObject_SetFlag19(ghost, TRUE);
    MapObject_SetFlag29(ghost, TRUE);
    MapObject_SetPositionFromXYZAndDirection(ghost, partner->x, partner->y, partner->z, partner->facing);
    return ghost;
}

static void UpdateGhost(FieldSystem *fieldSystem, BOOL canMove) {
    MapObjectManager *manager = fieldSystem->mapObjectManager;
    if (manager == NULL) {
        return;
    }

    const SoulLinkPlayerPos *partner = &gSoulLink.partner;
    LocalMapObject *ghost = MapObjectManager_GetFirstActiveObjectByID(manager, SOULLINK_GHOST_OBJ_ID);
    BOOL show = !(gSoulLink.options & SOULLINK_OPT_LITE) && gSoulLink.enabled
        && partner->visible
        && sPartnerStaleFrames < SOULLINK_STALE_FRAMES
        && partner->mapId == fieldSystem->location->mapId;
    u32 sprite = partner->gender ? SPRITE_HEROINE : SPRITE_HERO;

    if (ghost != NULL && (!show || MapObject_GetSpriteID(ghost) != sprite)) {
        MapObject_Remove(ghost);
        ghost = NULL;
    }
    if (!show || !canMove) {
        return;
    }
    if (ghost == NULL) {
        CreateGhost(fieldSystem, partner, sprite);
        return;
    }
    if (!MapObject_AreBitsSetForMovementScriptInit(ghost)) {
        return; // still walking
    }

    int dx = (int)partner->x - (int)MapObject_GetXCoord(ghost);
    int dz = (int)partner->z - (int)MapObject_GetZCoord(ghost);
    int dist = AbsInt(dx) + AbsInt(dz);

    if (dist == 0) {
        if (MapObject_GetFacingDirection(ghost) != partner->facing) {
            MapObject_SetHeldMovement(ghost, MOVEMENT_FACE_UP + partner->facing);
        }
        return;
    }
    if (dist > 4 || AbsInt(partner->y - MapObject_GetYCoord(ghost)) > 4) {
        MapObject_SetPositionFromXYZAndDirection(ghost, partner->x, partner->y, partner->z, partner->facing);
        return;
    }

    u32 dir;
    if (AbsInt(dx) >= AbsInt(dz)) {
        dir = dx < 0 ? 2 : 3; // left / right
    } else {
        dir = dz < 0 ? 0 : 1; // up / down
    }
    // Catch up faster when lagging behind.
    MapObject_SetHeldMovement(ghost, (dist >= 2 ? MOVEMENT_RUN_UP : MOVEMENT_STEP_UP) + dir);
}

static void UpdateSelfPosition(FieldSystem *fieldSystem, BOOL freeRoam) {
    SoulLinkPlayerPos *self = &gSoulLink.self;
    if (fieldSystem->playerAvatar == NULL) {
        self->visible = FALSE;
        return;
    }
    LocalMapObject *playerObj = PlayerAvatar_GetMapObject(fieldSystem->playerAvatar);
    self->mapId = fieldSystem->location->mapId;
    self->x = PlayerAvatar_GetXCoord(fieldSystem->playerAvatar);
    self->z = PlayerAvatar_GetZCoord(fieldSystem->playerAvatar);
    self->y = MapObject_GetYCoord(playerObj);
    self->facing = PlayerAvatar_GetFacingDirection(fieldSystem->playerAvatar);
    self->gender = PlayerAvatar_GetGender(fieldSystem->playerAvatar);
    self->visible = freeRoam;
}

// ---------------------------------------------------------------------------
// Repel re-use ("Use another one?" in the repel wore-off script)
// ---------------------------------------------------------------------------

static void ApplyRepelRequest(SaveData *saveData) {
    u16 *request = Save_VarsFlags_GetVarAddr(Save_VarsFlags_Get(saveData), VAR_SOULLINK_REPEL_REQUEST);
    u8 steps;
    switch (*request) {
    case ITEM_REPEL:
        steps = 100;
        break;
    case ITEM_SUPER_REPEL:
        steps = 200;
        break;
    case ITEM_MAX_REPEL:
        steps = 250;
        break;
    default:
        return;
    }
    *RoamerSave_GetRepelAddr(Save_Roamers_Get(saveData)) = steps;
    *request = 0;
}

// ---------------------------------------------------------------------------
// Nuzlocke area rule: only the first encounter of each area can be caught.
// Dupes clause: a species already caught doesn't use the area up and can't be
// caught. Shiny clause: shinies can always be caught.
// ---------------------------------------------------------------------------

static BOOL PlayerHasPokeBalls(SaveData *saveData) {
    Bag *bag = Save_Bag_Get(saveData);
    for (u16 item = ITEM_MASTER_BALL; item <= ITEM_CHERISH_BALL; item++) {
        if (Bag_HasItem(bag, item, 1, HEAP_ID_FIELD2)) {
            return TRUE;
        }
    }
    return FALSE;
}

static u8 sExtBattle; // a HeartGold Extended wild battle is starting: free catch, no area used

void SoulLink_OnBattleStart(BattleSetup *setup) {
    gSoulLink.inBattle = TRUE;
    gSoulLink.catchBlocked = SOULLINK_CATCH_OK;
    if (sExtBattle) {
        sExtBattle = FALSE;
        return;
    }

    if (setup->battleType & (BATTLE_TYPE_TRAINER | BATTLE_TYPE_LINK | BATTLE_TYPE_SAFARI | BATTLE_TYPE_PAL_PARK
                             | BATTLE_TYPE_TUTORIAL | BATTLE_TYPE_BUG_CONTEST | BATTLE_TYPE_FRONTIER)) {
        return;
    }
    if (gSoulLink.options & SOULLINK_OPT_NO_ZONE_RULE || setup->mapSection >= SOULLINK_ZONE_COUNT) {
        return;
    }
    SaveData *saveData = SaveData_Get();
    Pokemon *wild = Party_GetMonByIndex(setup->party[BATTLER_ENEMY], 0);
    // Static encounters are bonus Pokémon: free catch, no area used.
    if (wild == NULL || MonIsShiny(wild) || BoxMonIsBonus(Mon_GetBoxMon(wild)) || !PlayerHasPokeBalls(saveData)) {
        return;
    }
    SaveVarsFlags *flags = Save_VarsFlags_Get(saveData);
    u16 flag = SOULLINK_ZONE_FLAG_BASE + setup->mapSection;
    if (Save_VarsFlags_CheckFlagInArray(flags, flag)) {
        gSoulLink.catchBlocked = SOULLINK_CATCH_ZONE_USED;
        return;
    }
    // Dupes clause on whole evolution families: meeting a relative of a
    // Pokémon already caught (by me or by my partner) doesn't use the area up.
    u16 species = GetMonData(wild, MON_DATA_SPECIES, NULL);
    if (species > 0 && species <= 493) {
        u16 family = sSoulLinkFamily[species];
        Pokedex *dex = Save_Pokedex_Get(saveData);
        for (u16 s = 1; s <= 493; s++) {
            if (sSoulLinkFamily[s] != family) {
                continue;
            }
            if (Pokedex_CheckMonCaughtFlag(dex, s)) {
                gSoulLink.catchBlocked = SOULLINK_CATCH_DUPE;
                return;
            }
            if (gSoulLink.partnerCaught[s >> 3] & (1 << (s & 7))) {
                gSoulLink.catchBlocked = SOULLINK_CATCH_PARTNER_DUPE;
                return;
            }
        }
    }
    Save_VarsFlags_SetFlagInArray(flags, flag);
}

BOOL SoulLink_IsCatchBlocked(void) {
    return gSoulLink.catchBlocked != SOULLINK_CATCH_OK;
}

static BOOL IsLeaderClass(u8 trainerClass) {
    return (trainerClass >= TRAINERCLASS_LEADER_FALKNER && trainerClass <= TRAINERCLASS_LEADER_CLAIR
               && trainerClass != 68 && trainerClass != 69 && trainerClass != 71)
        || trainerClass == TRAINERCLASS_LEADER_BROCK
        || (trainerClass >= TRAINERCLASS_LEADER_MISTY && trainerClass <= TRAINERCLASS_LEADER_BLAINE)
        || trainerClass == TRAINERCLASS_LEADER_BLUE;
}

// Gym leader rematches are built with an ace at this level (65..70): after the
// League they are moved to the level cap + 3, so they stay a challenge.
#define SOULLINK_REMATCH_ACE 70

static BOOL GameCleared(void) {
    SaveData *saveData = SaveData_Get();
    return saveData != NULL && PlayerProfile_GetGameClearFlag(Save_PlayerData_GetProfile(saveData));
}

u32 SoulLink_TrainerLevel(u32 level) {
    if (IsLeaderClass(sTrainerClass) && level >= SOULLINK_REMATCH_ACE - 5 && level <= SOULLINK_REMATCH_ACE && GameCleared()) {
        level = level + SoulLink_GetLevelCap() + 3 - SOULLINK_REMATCH_ACE;
        if (level > MAX_LEVEL) {
            level = MAX_LEVEL;
        }
    } else switch (sTrainerClass) {
    case TRAINERCLASS_LEADER_BROCK:
    case TRAINERCLASS_LEADER_MISTY:
    case TRAINERCLASS_LEADER_LT_SURGE:
    case TRAINERCLASS_LEADER_ERIKA:
    case TRAINERCLASS_LEADER_JANINE:
    case TRAINERCLASS_LEADER_SABRINA:
    case TRAINERCLASS_LEADER_BLAINE:
        if (level <= SOULLINK_KANTO_LEADER_ACE + 2) {
            level = level + SoulLink_GetLevelCap() - SOULLINK_KANTO_LEADER_ACE;
        }
        break;
    }
    if (gSoulLink.trainerLevelPercent == 0 || gSoulLink.trainerLevelPercent == 100) {
        return level;
    }
    level = (level * gSoulLink.trainerLevelPercent + 50) / 100;
    return level < 1 ? 1 : (level > MAX_LEVEL ? MAX_LEVEL : level);
}

BOOL SoulLink_StarterTaken(u16 species) {
    if (!(gSoulLink.options & SOULLINK_OPT_STARTER_CLAUSE) || species >= 512
        || !(gSoulLink.partnerCaught[species >> 3] & (1 << (species & 7)))) {
        return FALSE;
    }
    gSoulLink.notice = SOULLINK_NOTICE_STARTER_TAKEN;
    return TRUE;
}

u32 SoulLink_ApplyExpMultiplier(u32 exp) {
    if (gSoulLink.expPercent == 0 || gSoulLink.expPercent == 100) {
        return exp;
    }
    return exp * gSoulLink.expPercent / 100;
}

// ---------------------------------------------------------------------------
// Commands from the web page and run statistics
// ---------------------------------------------------------------------------

// Trades between linked Pokémon: the web page exports ours, sends it to the
// partner and imports theirs in the same party slot. The received Pokémon
// becomes the player's own (OT), so it obeys and doesn't get traded exp.
static BOOL TradeExport(Party *party) {
    if (gSoulLink.tradeSlot >= Party_GetCount(party)) {
        return FALSE;
    }
    Pokemon *mon = Party_GetMonByIndex(party, gSoulLink.tradeSlot);
    MI_CpuCopy8(mon, gSoulLink.tradeOut, SOULLINK_MON_SIZE);
    return TRUE;
}

static BOOL TradeImport(SaveData *saveData, Party *party) {
    if (gSoulLink.tradeSlot >= Party_GetCount(party)) {
        return FALSE;
    }
    Pokemon *mon = Party_GetMonByIndex(party, gSoulLink.tradeSlot);
    MI_CpuCopy8(gSoulLink.tradeIn, mon, SOULLINK_MON_SIZE);
    PlayerProfile *profile = Save_PlayerData_GetProfile(saveData);
    u32 otId = PlayerProfile_GetTrainerID(profile);
    u32 otGender = PlayerProfile_GetTrainerGender(profile);
    SetMonData(mon, MON_DATA_OT_ID, &otId);
    SetMonData(mon, MON_DATA_OT_NAME, PlayerProfile_GetNamePtr(profile));
    SetMonData(mon, MON_DATA_OT_GENDER, &otGender);
    Pokedex_SetMonSeenFlag(Save_Pokedex_Get(saveData), mon);
    Pokedex_SetMonCaughtFlag(Save_Pokedex_Get(saveData), mon);
    return TRUE;
}

// Dead Pokémon of the party go to the last PC box, renamed "Graveyard".
// The party always keeps at least one Pokémon.
static void BuryDead(SaveData *saveData, Party *party) {
    static const u16 graveyard[] = { 0x131, 0x156, 0x145, 0x15A, 0x149, 0x15D, 0x145, 0x156, 0x148, EOS }; // "Graveyard"
    PCStorage *storage = SaveArray_PCStorage_Get(saveData);
    String *name = String_New(16, HEAP_ID_FIELD2);
    CopyU16ArrayToString(name, graveyard);
    PCStorage_SetBoxName(storage, NUM_BOXES - 1, name);
    String_Delete(name);
    for (int i = Party_GetCount(party) - 1; i >= 0; i--) {
        Pokemon *mon = Party_GetMonByIndex(party, i);
        if (Party_GetCount(party) <= 1 || GetMonData(mon, MON_DATA_IS_EGG, NULL) || !BoxMonIsDead(Mon_GetBoxMon(mon))) {
            continue;
        }
        if (PCStorage_PlaceMonInBoxFirstEmptySlot(storage, NUM_BOXES - 1, Mon_GetBoxMon(mon))
            || PCStorage_PlaceMonInFirstEmptySlotInAnyBox(storage, Mon_GetBoxMon(mon))) {
            Party_RemoveMon(party, i);
        }
    }
}

// ---- debug commands (only sent by the web page in ?debug=1 mode) ----------
static u32 sDbgTrainer, sDbgWin;
static BOOL Task_DbgTrainerBattle(TaskManager *taskman) {
    u32 *state = TaskManager_GetStatePtr(taskman);
    if (*state == 0) {
        (*state)++;
        SetupAndStartTrainerBattle(taskman, sDbgTrainer, 0, 0, FALSE, FALSE, HEAP_ID_FIELD2, &sDbgWin);
        return FALSE;
    }
    return TRUE;
}

// --- AI Game Master -------------------------------------------------------

static u32 sGmWin;
static u16 sGmSpecies;
static u8 sGmLevel, sGmShiny;
static BOOL Task_GmWildBattle(TaskManager *taskman) {
    u32 *state = TaskManager_GetStatePtr(taskman);
    if (*state == 0) {
        (*state)++;
        SetupAndStartWildBattle(taskman, sGmSpecies, sGmLevel, &sGmWin, TRUE, sGmShiny);
        return FALSE;
    }
    return TRUE;
}

static BOOL GmMonUsable(Pokemon *mon) {
    return !GetMonData(mon, MON_DATA_IS_EGG, NULL) && !(GetMonData(mon, MON_DATA_MARKINGS, NULL) & SOULLINK_DEAD_MARKING)
        && GetMonData(mon, MON_DATA_HP, NULL) != 0;
}

static u8 RunGmCommand(FieldSystem *fieldSystem, Party *party, u8 cmd) {
    const u16 *arg = (const u16 *)gSoulLink.ghostIn;
    SaveData *saveData = fieldSystem->saveData;
    int count = Party_GetCount(party);
    u32 cap = SoulLink_GetLevelCap();
    int from = arg[0] == SOULLINK_GM_ALL ? 0 : arg[0], to = arg[0] == SOULLINK_GM_ALL ? count : arg[0] + 1;
    BOOL done = FALSE;

    switch (cmd) {
    case SOULLINK_CMD_GM_WILD:
        if (arg[0] == 0 || arg[0] > 493 || arg[1] == 0 || arg[1] > cap) {
            return 2;
        }
        sGmSpecies = arg[0];
        sGmLevel = arg[1];
        sGmShiny = arg[2] != 0;
        FieldSystem_CreateTask(fieldSystem, Task_GmWildBattle, NULL);
        return 1;
    case SOULLINK_CMD_GM_ITEM:
        if (arg[0] == 0 || arg[1] == 0 || arg[1] > 10) {
            return 2;
        }
        return Bag_AddItem(Save_Bag_Get(saveData), arg[0], arg[1], HEAP_ID_FIELD2) ? 1 : 2;
    case SOULLINK_CMD_GM_LEVEL:
        if (to > count || arg[1] == 0 || arg[1] > 10) {
            return 2;
        }
        for (int i = from; i < to; i++) {
            Pokemon *mon = Party_GetMonByIndex(party, i);
            u32 level = GetMonData(mon, MON_DATA_LEVEL, NULL);
            if (!GmMonUsable(mon) || level >= cap) {
                continue;
            }
            level = level + arg[1] > cap ? cap : level + arg[1];
            u32 exp = GetMonExpBySpeciesAndLevel(GetMonData(mon, MON_DATA_SPECIES, NULL), level);
            SetMonData(mon, MON_DATA_EXPERIENCE, &exp);
            CalcMonLevelAndStats(mon);
            done = TRUE;
        }
        return done ? 1 : 2;
    case SOULLINK_CMD_GM_HP:
        if (to > count || arg[1] == 0 || arg[1] > 100) {
            return 2;
        }
        for (int i = from; i < to; i++) {
            Pokemon *mon = Party_GetMonByIndex(party, i);
            if (!GmMonUsable(mon)) {
                continue;
            }
            u32 hp = GetMonData(mon, MON_DATA_MAX_HP, NULL) * arg[1] / 100;
            hp = hp == 0 ? 1 : hp;
            SetMonData(mon, MON_DATA_HP, &hp);
            done = TRUE;
        }
        return done ? 1 : 2;
    case SOULLINK_CMD_GM_MOVE:
        if (arg[0] >= count || arg[1] > 3 || arg[2] == 0 || arg[2] > 467 || !GmMonUsable(Party_GetMonByIndex(party, arg[0]))) {
            return 2;
        }
        MonSetMoveInSlot_ResetPpUp(Party_GetMonByIndex(party, arg[0]), arg[2], arg[1]);
        return 1;
    case SOULLINK_CMD_GM_GIVE:
        if (count >= PARTY_SIZE || arg[0] == 0 || arg[0] > 493 || arg[1] == 0 || arg[1] > cap) {
            return 2;
        }
        GiveMon(HEAP_ID_FIELD2, saveData, arg[0], arg[1], 0, 0, 0, MAPSEC_MYSTERY_ZONE, 24);
        if (Party_GetCount(party) != count + 1) {
            return 2;
        }
        SoulLink_MarkBonus(Party_GetMonByIndex(party, count));
        return 1;
    }
    return 2;
}

static void RunDebugCommand(FieldSystem *fieldSystem, Party *party, u8 cmd) {
    const u16 *arg = (const u16 *)gSoulLink.ghostIn;
    SaveData *saveData = fieldSystem->saveData;
    PlayerProfile *profile = Save_PlayerData_GetProfile(saveData);
    switch (cmd) {
    case SOULLINK_CMD_DBG_SWAP:
        if (arg[0] < Party_GetCount(party) && arg[1] < Party_GetCount(party)) {
            Party_SwapSlots(party, arg[0], arg[1]);
        }
        break;
    case SOULLINK_CMD_DBG_MOVE:
        if (arg[0] < Party_GetCount(party)) {
            MonSetMoveInSlot_ResetPpUp(Party_GetMonByIndex(party, arg[0]), arg[2], arg[1] & 3);
        }
        break;
    case SOULLINK_CMD_DBG_WARP:
        sub_020538C0(fieldSystem, arg[0], -1, arg[1], arg[2], arg[3] & 3);
        break;
    case SOULLINK_CMD_DBG_BADGES:
        profile->johtoBadges = arg[0];
        profile->kantoBadges = arg[1];
        if (arg[2]) {
            PlayerProfile_SetGameClearFlag(profile);
        }
        break;
    case SOULLINK_CMD_DBG_LEVEL:
        for (int i = 0; i < Party_GetCount(party); i++) {
            Pokemon *mon = Party_GetMonByIndex(party, i);
            u32 exp = GetMonExpBySpeciesAndLevel(GetMonData(mon, MON_DATA_SPECIES, NULL), arg[0]);
            SetMonData(mon, MON_DATA_EXPERIENCE, &exp);
            CalcMonLevelAndStats(mon);
        }
        HealParty(party);
        break;
    case SOULLINK_CMD_DBG_ITEM:
        Bag_AddItem(Save_Bag_Get(saveData), arg[0], arg[1], HEAP_ID_FIELD2);
        break;
    case SOULLINK_CMD_DBG_TRAINER:
        sDbgTrainer = arg[0];
        FieldSystem_CreateTask(fieldSystem, Task_DbgTrainerBattle, NULL);
        break;
    case SOULLINK_CMD_DBG_FLAG:
        if (arg[1]) {
            Save_VarsFlags_SetFlagInArray(Save_VarsFlags_Get(saveData), arg[0]);
        } else {
            Save_VarsFlags_ClearFlagInArray(Save_VarsFlags_Get(saveData), arg[0]);
        }
        break;
    case SOULLINK_CMD_DBG_VAR:
        FieldSystem_VarSet(fieldSystem, arg[0], arg[1]);
        break;
    case SOULLINK_CMD_DBG_MON:
        GiveMon(HEAP_ID_FIELD2, saveData, arg[0], arg[1], 0, 0, 0, MAPSEC_MYSTERY_ZONE, 24);
        break;
    }
}

static void RunCommand(FieldSystem *fieldSystem, Party *party) {
    if (gSoulLink.command >= SOULLINK_CMD_GM_WILD && gSoulLink.command <= SOULLINK_CMD_GM_GIVE) {
        gSoulLink.gmResult = RunGmCommand(fieldSystem, party, gSoulLink.command);
        gSoulLink.command = 0;
        gSoulLink.commandDone++;
        return;
    }
    if (gSoulLink.command >= SOULLINK_CMD_DBG_WARP) {
        RunDebugCommand(fieldSystem, party, gSoulLink.command);
        gSoulLink.command = 0;
        gSoulLink.commandDone++;
        return;
    }
    switch (gSoulLink.command) {
    case SOULLINK_CMD_TRADE_EXPORT:
        gSoulLink.tradeResult = TradeExport(party) ? 1 : 2;
        break;
    case SOULLINK_CMD_TRADE_IMPORT:
        gSoulLink.tradeResult = TradeImport(fieldSystem->saveData, party) ? 1 : 2;
        UpdatePartySummary(party);
        break;
    case SOULLINK_CMD_HEAL:
        HealParty(party);
        break;
    case SOULLINK_CMD_SAVE:
        Field_SaveGameNormal(fieldSystem);
        break;
    case SOULLINK_CMD_BURY:
        BuryDead(fieldSystem->saveData, party);
        UpdatePartySummary(party);
        break;
    case SOULLINK_CMD_GHOST:
        if (gSoulLink.ghostCount > 0 && gSoulLink.ghostCount <= PARTY_SIZE) {
            gSoulLink.ghostResult = 0;
            SoulLink_StartGhostBattle(fieldSystem);
        }
        break;
    case SOULLINK_CMD_PC:
        StartMapSceneScript(fieldSystem, std_soullink_pc, NULL);
        break;
    case SOULLINK_CMD_RELEARN:
        StartMapSceneScript(fieldSystem, std_soullink_relearn, NULL);
        break;
    default:
        break;
    }
    gSoulLink.command = 0;
    gSoulLink.commandDone++;
}

static void UpdateStats(SaveData *saveData) {
    u16 beaten = 0;
    for (u32 i = 1; i < LAST_TRAINER_INDEX; i++) {
        if (TrainerFlagCheck(saveData, i)) {
            beaten++;
        }
    }
    gSoulLink.trainersBeaten = beaten;

    SaveVarsFlags *flags = Save_VarsFlags_Get(saveData);
    u16 zones = 0;
    for (u16 i = 0; i < SOULLINK_ZONE_COUNT; i++) {
        if (Save_VarsFlags_CheckFlagInArray(flags, SOULLINK_ZONE_FLAG_BASE + i)) {
            zones++;
        }
    }
    gSoulLink.zonesUsed = zones;

    Pokedex *pokedex = Save_Pokedex_Get(saveData);
    for (u16 species = 1; species <= SPECIES_ARCEUS; species++) {
        u8 bit = 1 << (species & 7);
        if (Pokedex_CheckMonCaughtFlag(pokedex, species)) {
            gSoulLink.caught[species >> 3] |= bit;
        } else {
            gSoulLink.caught[species >> 3] &= ~bit;
        }
    }

    IGT *igt = Save_PlayerData_GetIGTAddr(saveData);
    gSoulLink.playSeconds = GetIGTHours(igt) * 3600 + GetIGTMinutes(igt) * 60 + GetIGTSeconds(igt);
}

// ---------------------------------------------------------------------------
// HeartGold Extended: optional bosses, scripted wild battles, gifts
// (soullink/extended/content.json). Each entry has a "done" save flag; a boss
// also has a "hidden" flag driving its map object (set = not on the map).
// ---------------------------------------------------------------------------

static u16 sExtLastMap = 0xFFFF;

static BOOL ExtFlag(SaveVarsFlags *flags, u16 flag) {
    return Save_VarsFlags_CheckFlagInArray(flags, flag);
}

static void ExtSetFlag(SaveVarsFlags *flags, u16 flag, BOOL on) {
    if (on) {
        Save_VarsFlags_SetFlagInArray(flags, flag);
    } else {
        Save_VarsFlags_ClearFlagInArray(flags, flag);
    }
}

static u8 CountDead(SaveData *saveData, Party *party) {
    u8 dead = 0;
    for (int i = 0; i < Party_GetCount(party); i++) {
        if (BoxMonIsDead(Mon_GetBoxMon(Party_GetMonByIndex(party, i)))) {
            dead++;
        }
    }
    PCStorage *storage = SaveArray_PCStorage_Get(saveData);
    for (int i = 0; i < MONS_PER_BOX; i++) {
        BoxPokemon *boxMon = PCStorage_GetMonByIndexPair(storage, NUM_BOXES - 1, i);
        if (GetBoxMonData(boxMon, MON_DATA_SPECIES, NULL) != SPECIES_NONE && BoxMonIsDead(boxMon)) {
            dead++;
        }
    }
    return dead;
}

static BOOL ExtConditions(const SoulLinkExtEntry *e, SaveData *saveData, Party *party) {
    SaveVarsFlags *flags = Save_VarsFlags_Get(saveData);
    if (gSoulLink.badges < e->minBadges || gSoulLink.badges > e->maxBadges) {
        return FALSE;
    }
    if (e->after != 0 && !ExtFlag(flags, SOULLINK_EXT_FLAG_DONE + e->after - 1)) {
        return FALSE;
    }
    if (e->night && !(gSoulLink.options & SOULLINK_OPT_EXT_ANYTIME)) {
        TIMEOFDAY t = GF_RTC_GetTimeOfDay();
        if (t != RTC_TIMEOFDAY_EVE && t != RTC_TIMEOFDAY_NITE && t != RTC_TIMEOFDAY_LATE) {
            return FALSE;
        }
    }
    if (e->minCaught != 0 && Pokedex_CountNationalDexOwned(Save_Pokedex_Get(saveData)) < e->minCaught) {
        return FALSE;
    }
    if (e->minDeaths != 0 && CountDead(saveData, party) < e->minDeaths) {
        return FALSE;
    }
    return TRUE;
}

// Same choice for both players: depends on the run's starters only.
static u16 ExtSpecies(const SoulLinkExtEntry *e) {
    const SoulLinkRunConfig *config = SoulLink_GetRunConfig();
    u32 n = e->species[2] ? 3 : e->species[1] ? 2 : 1;
    u32 seed = config ? config->starters[0] * 7 + config->starters[1] * 3 + config->starters[2] : 0;
    return e->species[seed % n];
}

static void ExtGive(SaveData *saveData, const SoulLinkExtEntry *e) {
    if (e->item != ITEM_NONE && e->count != 0) {
        Bag_AddItem(Save_Bag_Get(saveData), e->item, e->count, HEAP_ID_FIELD2);
    }
}

static void SoulLink_ExtUpdate(FieldSystem *fieldSystem, Party *party, BOOL freeRoam) {
    SaveData *saveData = fieldSystem->saveData;
    SaveVarsFlags *flags = Save_VarsFlags_Get(saveData);
    BOOL off = (gSoulLink.options & SOULLINK_OPT_EXT_OFF) != 0;
    if (!gSoulLink.enabled) {
        return; // options not received from the web page yet
    }

    // boss objects: shown only while their conditions hold (applied on the next map load)
    if ((gSoulLink.frame & 63) == 32) {
        for (int i = 0; i < SOULLINK_EXT_COUNT; i++) {
            const SoulLinkExtEntry *e = &sSoulLinkExt[i];
            if (e->kind == SOULLINK_EXT_BOSS) {
                ExtSetFlag(flags, SOULLINK_EXT_FLAG_HIDE + i, off || !ExtConditions(e, saveData, party));
            }
        }
    }
    if (!freeRoam || off) {
        return;
    }

    u16 map = fieldSystem->location->mapId;
    BOOL entered = map != sExtLastMap;
    sExtLastMap = map;
    for (int i = 0; i < SOULLINK_EXT_COUNT; i++) {
        const SoulLinkExtEntry *e = &sSoulLinkExt[i];
        u16 done = SOULLINK_EXT_FLAG_DONE + i;
        if (ExtFlag(flags, done)) {
            continue;
        }
        switch (e->kind) {
        case SOULLINK_EXT_BOSS:
            if (TrainerFlagCheck(saveData, e->trainer)) {
                ExtGive(saveData, e);
                ExtSetFlag(flags, done, TRUE);
                gSoulLink.extNotice = i + 1;
                return;
            }
            break;
        case SOULLINK_EXT_GIFT:
            if ((gSoulLink.frame & 255) == 64 && ExtConditions(e, saveData, party)) {
                ExtGive(saveData, e);
                ExtSetFlag(flags, done, TRUE);
                gSoulLink.extNotice = i + 1;
                return;
            }
            break;
        case SOULLINK_EXT_WILD:
            if (entered && (e->map == 0 || e->map == map) && ExtConditions(e, saveData, party)) {
                s32 level = (s32)SoulLink_GetLevelCap() + e->levelFromCap;
                ExtSetFlag(flags, done, TRUE);
                gSoulLink.extNotice = i + 1;
                sGmSpecies = ExtSpecies(e);
                sGmLevel = level < 2 ? 2 : level > 100 ? 100 : level;
                sGmShiny = FALSE;
                sExtBattle = TRUE;
                FieldSystem_CreateTask(fieldSystem, Task_GmWildBattle, NULL);
                return;
            }
            break;
        }
    }
}

// ---------------------------------------------------------------------------
// Main hook
// ---------------------------------------------------------------------------

void SoulLink_FieldUpdate(FieldSystem *fieldSystem) {
    gSoulLink.frame++;

    if (gSoulLink.partnerSeq != sLastPartnerSeq) {
        sLastPartnerSeq = gSoulLink.partnerSeq;
        sPartnerStaleFrames = 0;
    } else if (sPartnerStaleFrames < SOULLINK_STALE_FRAMES) {
        sPartnerStaleFrames++;
    }

    SaveData *saveData = fieldSystem->saveData;
    PlayerProfile *profile = Save_PlayerData_GetProfile(saveData);
    gSoulLink.levelCap = SoulLink_GetLevelCap();
    gSoulLink.badges = PlayerProfile_CountBadges(profile);

    // Party summary also during battles (live HP for the partner's screen).
    Party *party = SaveArray_Party_Get(saveData);
    // lighter outside battles (menus/cutscenes must stay smooth on slow phones)
    BOOL lite = (gSoulLink.options & SOULLINK_OPT_LITE) != 0;
    if ((gSoulLink.frame & (gSoulLink.inBattle ? 15 : (lite ? 255 : 63))) == 0) {
        UpdatePartySummary(party);
    }
    if ((gSoulLink.frame & (lite ? 2047 : 511)) == 0) {
        UpdateStats(saveData);
    }
    if ((gSoulLink.frame & (lite ? 1023 : 255)) == 128 && !gSoulLink.inBattle) {
        int n = Party_GetCount(party);
        for (int i = 0; i < PARTY_SIZE; i++) {
            if (i < n) {
                MI_CpuCopy8(Party_GetMonByIndex(party, i), gSoulLink.teamOut + i * SOULLINK_MON_SIZE, SOULLINK_MON_SIZE);
            } else {
                MI_CpuFill8(gSoulLink.teamOut + i * SOULLINK_MON_SIZE, 0, SOULLINK_MON_SIZE);
            }
        }
    }

    // Only touch the overworld while the field map is actually running.
    BOOL mapRunning = fieldSystem->processManager->parent != NULL && fieldSystem->runningFieldMap;
    if (!mapRunning || fieldSystem->location == NULL) {
        gSoulLink.self.visible = FALSE;
        return;
    }
    // No field task (script, warp, menu...) -> the player is walking around freely.
    BOOL freeRoam = fieldSystem->taskman == NULL;

    ApplyRepelRequest(saveData);
    if (freeRoam) {
        gSoulLink.inBattle = FALSE;
        ScanPartyForDeaths(party);
        ProcessKillQueue(saveData);
        if (gSoulLink.command != 0) {
            RunCommand(fieldSystem, party);
        }
    }
    SoulLink_ExtUpdate(fieldSystem, party, freeRoam && fieldSystem->taskman == NULL);

    UpdateSelfPosition(fieldSystem, freeRoam);
    UpdateGhost(fieldSystem, freeRoam);
}

void SoulLink_FieldControl(FieldSystem *fieldSystem) {
    SoulLink_FieldUpdate(fieldSystem);
    FieldSystem_Control(fieldSystem);
}
