#ifndef POKEHEARTGOLD_SOULLINK_CONFIG_H
#define POKEHEARTGOLD_SOULLINK_CONFIG_H

// Per-build Soul Link settings. This default is overwritten by
// soullink/randomizer/randomize.py (and restored by --restore).

// Player name in the game charset (A=0x12B, a=0x145), EOS-terminated, max 7 chars.
#define SOULLINK_PLAYER_NAME { 0x12F, 0x158, 0x14C, 0x145, 0x152, 0xFFFF } // "Ethan"
#define SOULLINK_PLAYER_GENDER 0 // 0 = boy, 1 = girl

#endif // POKEHEARTGOLD_SOULLINK_CONFIG_H
