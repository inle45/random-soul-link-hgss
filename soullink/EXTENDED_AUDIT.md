# HeartGold Extended — audit technique (phase A)

État au 1er décembre 2026. Rien de ce document n'est encore implémenté, sauf mention
contraire. Sources : dépôt Random Soul Link (mesures ci-dessous), README et wiki de
hg-engine (github.com/BluRosie/hg-engine), README et licence de DSPRE Reloaded
(github.com/DS-Pokemon-Rom-Editor/DSPRE), README de pret/pokeheartgold.

## 1. Notre base actuelle (mesuré)

| Élément | Valeur |
|---|---|
| Base | décompilation pret/pokeheartgold (C, build meson/ninja, compilateur mwcc via metroskrew) |
| Espèces | 493 (Gen 1 à 4) + formes, `NATIONAL_DEX_COUNT = SPECIES_ARCEUS` |
| Attaques / talents | 467 / 123, pas de type Fée |
| Dresseurs | 738, décrits dans `files/poketool/trainer/trainers.json` (ajout possible) |
| Cartes / scripts | 492 fichiers d'événements de carte, 965 scripts |
| Code Soul Link | `src/soul_link.c` (~970 lignes) + crochets dans 15 fichiers du jeu |
| Données de run | patch de base `base.bps` + paquets par run et par joueur (`.slpk`) |
| Émulateur | EmulatorJS 4.2.3, cœur desmume2015 ; mémoire, états, captures accessibles |

Ce que la base permet **déjà** de faire sans outil externe, testable dans le navigateur :
- nouveaux dresseurs et boss (données + texte) ;
- nouveaux personnages sur les cartes existantes (objets d'événement + scripts) ;
- événements de carte conditionnés par drapeaux, variables, badges, heure, hasard ;
- combats scriptés contre des Pokémon (légendaires compris), enchaînés pour faire des « phases » ;
- options de campagne lues par le jeu (`run.bin`), règles appliquées en C ;
- tout le randomizer, l'audit (`soullink/tools/audit_randomizer.py`), le Maître du jeu IA.

Ce que la base ne permet **pas** sans gros chantier : de nouvelles espèces, attaques,
talents, le type Fée, les Méga-Évolutions, de nouvelles cartes.

## 2. hg-engine

- **Nature** : moteur qui *patche une ROM HeartGold US d'origine* (armips + code C compilé
  avec gcc-arm-none-eabi), pas une décompilation. Il faut fournir `rom.nds` (même SHA-1 que notre ROM d'origine).
- **Fonctions documentées** : Pokédex étendu « jusqu'à la Gen 6 presque entièrement », données
  définies jusqu'à la Gen 9 mais sprites en cours de dessin ; talents jusqu'à 512 ; attaques et objets des générations
  suivantes ; type Fée ; Méga-Évolutions et Primo-Résurgences ; talents cachés ; nouvelles météos ;
  formes ; 30 boîtes de PC. Plusieurs fonctions activables à la compilation (CONFIG.md).
- **Build** : Linux supporté (gcc-arm-none-eabi, python, rust), image Docker fournie.
- **Licence** : pas de licence standard trouvée ; le wiki autorise l'usage pour ses hacks sauf
  gain financier, et les créations doivent rester gratuites. Compatible avec notre projet (gratuit).
- **Assets** : les crédits citent des cris des Gen 5 à 9 extraits par la communauté et des sprites
  du Smogon Sprite Project. Les cris sont donc des fichiers de jeux Nintendo plus récents.
- **Compatibilité avec la décompilation** : aucune ; ce sont deux approches différentes. Notre code
  Soul Link (crochets dans 15 fichiers) devrait être réécrit pour hg-engine, à partir des adresses
  de la ROM d'origine.
- **Émulateurs** : rien de documenté pour DeSmuME / melonDS.

## 3. DSPRE Reloaded

Éditeur graphique Windows (.NET 4.8) : cartes, scripts, événements, dresseurs, rencontres, données
de Pokémon… Licence AGPL-3.0. Pas de ligne de commande documentée, support partiel des ROM
hg-engine, rien de documenté pour les ROM issues de la décompilation. Utile pour dessiner de
nouvelles cartes à la main sur un PC Windows ; inutilisable dans notre chaîne automatique.

## 4. Points bloquants

1. **Assets protégés.** Les espèces des Gen 5 à 9 demandent des sprites et des cris. Les cris
   cités par hg-engine viennent des jeux Nintendo récents. Nos patches sont publics (site GitHub Pages,
   dépôt public) : les y inclure serait une redistribution d'assets protégés, ce que le cahier des
   charges interdit. Les sprites « style HeartGold » de la communauté sont des créations de fans
   mais représentent des personnages Nintendo, comme le reste du projet.
2. **Deux bases incompatibles.** Passer à hg-engine = réécrire tout le Soul Link côté jeu
   (morts liées, zones, commandes du site, Maître du jeu, intro, niveau max…), soit plusieurs semaines,
   avec un risque de régression sur ce qui marche aujourd'hui.
3. **Accès depuis cet environnement.** Le dépôt hg-engine n'est pas dans le périmètre GitHub de cette
   session : je ne peux ni le cloner ni le compiler ici pour un prototype sans qu'il soit ajouté.

## 5. Recommandation

**Garder la décompilation comme base de « HeartGold Extended »** et livrer d'abord tout ce qui
n'exige pas de nouvelles espèces : boss fixes, légendaires scénarisés, événements, quêtes,
modes de campagne, randomizer étendu, vérification de compatibilité des deux ROM. C'est la
partie qui donne le plus l'impression d'une nouvelle aventure, et elle est testable de bout en bout.

**Pokédex étendu : piste séparée**, à décider après :
- (a) prototype hg-engine seul (sans Soul Link) pour mesurer : démarrage dans EmulatorJS,
  combats, sauvegarde, taille du patch ;
- (b) décision sur les assets (rester en dépôt privé, ou n'utiliser que des créations de fans) ;
- (c) seulement ensuite, estimer le portage du Soul Link.

## 6. Plan proposé (version étendue distincte)

- Branche de développement séparée `hg-extended` ; la version actuelle reste intacte et en ligne.
- Version étendue publiée à part (page de test non liée au site de production) uniquement après validation.
- Contenu en couches : chaque boss/événement/quête est un fichier de données + un script, avec ses
  conditions de déclenchement documentées dans `soullink/extended/CONTENT.md`.
