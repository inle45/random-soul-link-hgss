# HeartGold Extended — contenu et conditions

Branche `hg-extended` uniquement. Le site en ligne n'est pas modifié tant que ce n'est pas validé.

## Comment ça marche

- Tout le contenu est décrit dans `content.json`. `build_extended.py` l'écrit dans la décompilation
  (dresseurs, textes, objets de carte, table du moteur) et dans `docs/data/extended.json` (textes du site).
- Le moteur est dans `pokeheartgold/src/soul_link.c` (`SoulLink_ExtUpdate`). Il est **déterministe** :
  mêmes conditions → même résultat, et le choix d'un légendaire dépend seulement des starters de la run,
  donc il est le même pour les deux joueurs.
- Chaque entrée a un drapeau de sauvegarde « fait » (0xA60 + n) : elle n'arrive qu'une fois par partie.
  Un boss a aussi un drapeau « caché » (0xA80 + n) qui fait apparaître ou disparaître son personnage.
  Ces drapeaux étaient inutilisés par le jeu (vérifié : aucune référence dans les scripts ni le code).
- Quand une entrée se déclenche, le jeu écrit son numéro à l'adresse 0xEDB du bloc Soul Link ; le site
  affiche alors le titre et le texte de l'entrée puis remet l'adresse à 0.
- Ajouter une entrée : l'ajouter **à la fin** de `content.json` (ne jamais réordonner : la position fixe
  les drapeaux), lancer `python3 soullink/extended/build_extended.py`, compiler.

Limites : 32 entrées, 29 boss maximum (dresseurs 738 à 766). Les équipes des boss sont randomisées
comme celles des autres dresseurs ; seuls les niveaux sont fixés.

## Modes de jeu (choisis dans Réglages avant de lancer la run, appliqués aux deux joueurs)

| Mode | Effet |
|---|---|
| Soul Link | Mode normal, contenu étendu actif |
| Classique | Contenu étendu désactivé (boss cachés, aucune rencontre ni cadeau) |
| Challenge | Dresseurs +10 %, taux de capture d'origine, pas de soin à distance |
| Légendaire | Les rencontres qui exigent la nuit arrivent à toute heure |
| Chaos | Deux événements de run tirés au hasard |

## Contenu actuel

| Entrée | Type | Où | Conditions | Effet |
|---|---|---|---|---|
| `boss_armand` | Boss optionnel | Route 31 (hors chemin) | ≥ 1 badge | Dresseur Armand, 4 Pokémon niv. 15-17, dialogues propres (intro, dernier Pokémon, défaite, après). Récompense : 2 Super Bonbons |
| `legend_herald` | Rencontre scénarisée (phase 1) | Route 32 | ≥ 1 badge, nuit, ≥ 5 Pokémon capturés | Combat contre Airmure, Scarhino ou Farfuret (selon la run) au niveau max. Capture libre (ne compte pas la zone) |
| `legend_beast` | Rencontre légendaire (phase 2) | Route 36 | ≥ 2 badges, nuit, phase 1 faite | Combat contre Artikodin, Électhor ou Sulfura (selon la run) au niveau max. Capture libre |
| `gift_spirits` | Événement lié aux morts | Partout | ≥ 3 Pokémon morts | 3 Hyper Potions |
| `gift_collector` | Événement lié aux captures | Partout | ≥ 10 Pokémon capturés | 1 Œuf Chance |

« Nuit » = soir, nuit ou fin de nuit selon l'horloge du jeu.

## État des tests (1er décembre 2026, émulateur du site, version de test locale)

| Élément | État |
|---|---|
| Boss Armand caché sans badge / visible avec 1 badge / caché en mode Classique | testé, OK |
| Combat contre Armand en lui parlant, récompense + message sur le site | testé, OK |
| Armand qui repère le joueur à distance | non vérifié : arrivé par l'ouest (passage surélevé), il ne l'a pas vu |
| Phase 1 légendaire (Route 32), mode Légendaire, ≥ 5 captures | testé, OK (combat lancé, message affiché) |
| Phase 2 légendaire (Route 36) après la phase 1 | testé, OK (Électhor pour cette run) |
| Condition « nuit » sans le mode Légendaire | non testé |
| Cadeaux (morts, 10 captures) | non testés en jeu (le test ne pouvait pas dépasser 6 Pokémon) |
| Choix du mode dans Réglages, transmis à l'autre joueur | code écrit, non testé à deux |
