# Random Soul Link — Pokémon HeartGold

Un **Soul Link Nuzlocke randomisé à deux**, construit sur la décompilation
[pret/pokeheartgold](https://github.com/pret/pokeheartgold), avec :

- **On se voit dans le jeu** : ton partenaire apparaît dans ton monde sous la
  forme d'un personnage qui marche en temps réel quand vous êtes sur la même carte.
  On peut lui passer au travers et il ne gêne pas les dialogues.
- **Level cap automatique** : impossible de dépasser le niveau du prochain
  champion. L'expérience est bloquée en combat et le Super Bonbon aussi.
- **Mort liée automatique** : quand un de tes Pokémon tombe K.O., il est marqué
  mort (marque ♦). Le Pokémon de ton partenaire capturé **au même endroit**
  meurt aussi, dans son équipe comme dans son PC.
- **Randomizer intégré** : Pokémon sauvages, starters, dresseurs, Parc Safari,
  Concours de Capture, fossiles et objets cachés. **Chaque nouvelle run est
  re-randomisée** (réserve de dizaines de runs prêtes : le reset est
  instantané et synchronisé pour les deux).
- **Même ROM ou pas** (réglage) : par défaut vous avez la même randomisation
  (mêmes dresseurs, mêmes Pokémon). La clause des doublons vaut **entre vous
  deux** : on ne peut pas capturer une espèce que l'autre a déjà (la zone reste
  libre).
- **Mode gacha** : les Pokémon fixes (légendaires, Ronflex, Simularbre,
  Léviator rouge…), les Pokémon donnés (Évoli, starters de Kanto et Hoenn,
  lots du Casino, œufs dont celui de M. Pokémon) et les échanges in-game sont
  tirés au sort (4 % de chance de légendaire). Ce sont des **bonus ★** : ils
  ne prennent pas de zone et ne sont liés à personne. Les PNJ d'échange acceptent
  **n'importe quel Pokémon** (pas d'œuf) et ne disent pas ce qu'ils donnent
  (« my surprise »).
- **Casinos mystère** : au comptoir des lots (Doublonville et Céladopole), les
  Pokémon coûtent 0 jeton mais sont cachés derrière « MYSTERY BALL A/B/C ».
  Un seul choix par casino (bonus ★, sans lien).
- **Tableau de bord web** : les deux équipes, les paires par route et le cimetière.

```
 BizHawk + soullink.lua  ◄──►  soullink.py (pont)  ◄── Internet ──►  soullink.py (hôte)
   (ta ROM Soul Link)          sur ton PC                              relais + tableau de bord
```

> Le jeu est en **anglais** : la décompilation ne couvre que la version US.

---

## Sur téléphone Android (le plus simple)

Pas d'installation : tout se passe dans Chrome.

1. Ouvre le lien du jeu : **https://inle45.github.io/random-soul-link-hgss/**
2. Touche ton prénom (**Inle** ou **Louis**).
3. Choisis ton fichier **Pokémon HeartGold (US)**, en `.nds` ou en `.zip`. Le site le
   transforme en version Soul Link et le garde sur le téléphone. C'est à faire
   une seule fois.
4. Touche **Jouer**. Ensuite, il suffit de rouvrir le lien.

La connexion entre vous deux est automatique. En haut de l'écran, tu vois où est
l'autre et le niveau max. Le bouton **Équipes** affiche vos deux équipes, les
paires et le cimetière.

- **Sauvegarde** : sauvegarde dans le jeu comme d'habitude. Le site enregistre
  ta partie sur le téléphone toutes les 30 secondes.
- Chacun a sa propre graine : des starters et des Pokémon sauvages différents.
- Ajoute le lien à l'écran d'accueil (menu ⋮ de Chrome → « Ajouter à l'écran
  d'accueil ») pour l'ouvrir comme une appli.

### Pendant la partie

- **Équipes** (bouton en haut) : vos deux équipes en détail (PV, IV, nature, talent, attaques, objet), les paires par route, le cimetière, l’historique des runs et les réglages.
- **❤️ Soigner / 💻 PC / 📖 Réapprendre** : utilisables n’importe où, dès que tu peux te déplacer.
- **1 capture par zone** : seule la première rencontre de chaque zone peut être capturée (dès que tu as des Poké Balls). Doublon (espèce déjà capturée) : la zone reste libre, cherche autre chose. Shiny : toujours capturable. Un bandeau rouge s’affiche en combat quand la capture est impossible.
- **Alarme** : quand un Pokémon de l’autre passe dans le rouge en combat, ça sonne chez toi.
- **Fin de run** : quand toute l’équipe d’un joueur est morte, les deux voient le bilan (badges, dresseurs battus, morts, temps). **Nouvelle run** relance tout de suite une run re-randomisée pour vous deux : le téléphone de l’autre recharge tout seul (une run sur 7 n’a que des légendaires ; parfois un événement « tout shiny »).
- **Échanges** : dans le panneau Équipes, tu peux échanger un de tes Pokémon contre celui de l’autre **capturé au même endroit** (la paire reste liée), **3 fois maximum par run**. L’autre doit accepter, et vous devez être tous les deux connectés et libres de bouger. Le Pokémon reçu devient le tien (il t’obéit).
- **Vue spectateur** (dans Réglages) : une page à ouvrir sur un 2e écran ou un PC pour suivre les deux runs en direct.
- **Réglages** : multiplicateur d’XP, règle de capture, alarme, saut d’images pour les téléphones lents.

### Outil de réglages du randomizer

Les runs sont préparées d’avance (`soullink/tools/build_pool.py`) : une ROM de
base (le code) + un petit pack par run (seulement les fichiers de données
randomisés, `soullink/tools/runpack.py`). Modifier le **code** du jeu ne rend
pas les runs obsolètes : `build_pool.py <vanilla.nds> --base-only --fix` refait
la base et ne reconstruit que les runs dont un fichier de données a changé. Pour en
fabriquer d’autres ou changer les options, onglet **Actions** → **Construire
les runs** → **Run workflow**.

La suite de ce README concerne la version PC (BizHawk) et le développement.

## 1. Ce qu'il faut installer (chacun de son côté)

| Quoi | Pour quoi faire |
|---|---|
| **WSL2 + Ubuntu** (Windows) | compiler la ROM |
| **Python 3.8+** ([python.org](https://www.python.org/downloads/)) | lancer le pont réseau |
| **BizHawk 2.9 ou plus récent** ([tasvideos.org/BizHawk](https://tasvideos.org/BizHawk)) | jouer, avec son émulateur DS (melonDS) et Lua |
| **Tailscale** ou **Radmin VPN** | relier vos deux PC sans configurer la box |

### Installer WSL et les outils de compilation

Dans PowerShell **en administrateur** :

```powershell
wsl --install -d Ubuntu
```

Redémarre, ouvre « Ubuntu » depuis le menu Démarrer, puis :

```bash
sudo dpkg --add-architecture i386 && sudo apt update
sudo apt install -y bison flex g++ gcc-arm-none-eabi git make ninja-build pkg-config wget python3 xz-utils nasm libc6:i386 libpng-dev
```

(Détails et autres systèmes : [pokeheartgold/INSTALL.md](pokeheartgold/INSTALL.md).)

## 2. Compiler votre ROM

Dans Ubuntu (WSL) :

```bash
cd ~
git clone https://github.com/inle45/random-soul-link-hgss.git
cd random-soul-link-hgss

# Randomiser (choisis ta graine, n'importe quel texte)
python3 soullink/randomizer/randomize.py --seed "inle-et-louis"

# Compiler (la première fois prend 15 à 30 minutes)
cd pokeheartgold
make
```

La ROM est créée ici : `pokeheartgold/build/heartgold.us/pokeheartgold.us.nds`.
Pour la copier sous Windows :
`cp build/heartgold.us/pokeheartgold.us.nds /mnt/c/Users/<TonNom>/Desktop/soullink.nds`

**Même graine ou pas ?**
- **Même graine** pour les deux : mêmes starters, mêmes Pokémon sur chaque route,
  mêmes dresseurs.
- **Graines différentes** (conseillé) : chacun a ses propres rencontres, ce qui
  donne des paires plus variées.

Options du randomizer (`--help` pour la liste) :

| Option | Effet |
|---|---|
| `--no-wild` / `--no-trainers` / `--no-starters` | garder la version d'origine pour cette partie |
| `--wild-fully-random` | Pokémon sauvages totalement aléatoires (par défaut : force comparable à l'original) |
| `--legendaries` | autoriser les légendaires |
| `--no-statics` / `--no-gifts` / `--no-trades` | garder les Pokémon fixes / donnés / échanges d'origine |
| `--restore` | remettre les données d'origine |

Le résumé (graine, starters) est écrit dans `pokeheartgold/soullink_seed.txt`.
Pour changer de graine, relance le script puis `make`.

> N'utilisez **pas** Universal Pokémon Randomizer sur cette ROM : il écrit à des
> adresses fixes du code principal et casserait les ajouts Soul Link.

## 3. Se connecter ensemble

1. Installez tous les deux **Tailscale** (ou Radmin VPN) et rejoignez le même
   réseau. Chacun obtient une IP du genre `100.x.y.z`.
2. **L'hôte** (un seul des deux) lance, dans un terminal Windows, depuis le dossier `soullink/bridge` :
   ```
   python soullink.py host --name Inle
   ```
3. **L'autre joueur** lance :
   ```
   python soullink.py join --name Louis --server 100.x.y.z
   ```
   (avec l'IP Tailscale de l'hôte)
4. Laissez ces fenêtres ouvertes pendant toute la partie.

Sans VPN, l'hôte peut aussi ouvrir le **port TCP 7777** sur sa box.

**Tableau de bord** : http://localhost:8080 chez l'hôte, http://100.x.y.z:8080 chez l'autre.
L'état de la run (morts, équipes) est sauvegardé chez l'hôte dans `soullink_state.json`.

## 4. Jouer avec BizHawk

1. Lance BizHawk avec l'adresse du pont. Crée un raccourci vers
   `EmuHawk.exe` et ajoute à la fin de la cible :
   ```
   --socket_ip=127.0.0.1 --socket_port=43210
   ```
2. Ouvre ta ROM `soullink.nds` (core NDS / melonDS).
3. Va dans **Tools → Lua Console**, puis **Script → Open Script** et ouvre
   `soullink/lua/soullink.lua`.
4. En haut de l'écran tu dois voir où est ton partenaire, ainsi que le
   **niveau max** actuel.

Quand vous êtes sur la **même carte**, vous vous voyez marcher. Si l'autre se
déconnecte, son personnage disparaît au bout de 5 secondes.

## 5. Ce qui est automatique, ce qui reste à votre honneur

| Règle | Comment |
|---|---|
| Level cap | **automatique** : l'expérience est bloquée et le Super Bonbon refusé |
| Pokémon K.O. = mort | **automatique** : il reçoit la marque ♦ (dans le résumé du Pokémon) |
| Mort liée (même lieu de capture) | **automatique** : équipe et PC |
| Capture sur une route déjà « morte » | **automatique** : le Pokémon meurt (désactivable avec `host --lenient`) |
| Seule la 1re rencontre de chaque route compte | à votre honneur |
| Ne pas soigner ni réutiliser un Pokémon ♦ | à votre honneur (rangez-les au PC) |
| Surnoms, objets en combat, etc. | comme vous voulez |

Les paires sont formées par **lieu de capture** : ton Pokémon de la Route 30
est lié à celui de Louis de la Route 30. Les starters sont liés entre eux
(Bourg Geon / *New Bark Town*).

### Niveaux max

| Badges (Johto) | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 (Ligue) |
|---|---|---|---|---|---|---|---|---|---|
| Niveau max | 13 | 17 | 19 | 25 | 31 | 35 | 35 | 41 | 50 |

Après être devenu Maître, par badges de Kanto : 51, 54, 54, 55, 56, 59, 59, 60 (Blue), 88 (Red).
Pour les modifier : `pokeheartgold/src/soul_link.c` (tableaux `sJohtoLevelCaps` et `sKantoLevelCaps`), puis `make`.

## Équilibrage

Une centaine de dernières évolutions trop faibles ont des stats remontées (Papilusion, Dardargnan, Rattatac, Canarticho, Cadoizo, Lovdisc…) et certains talents inutiles sont remplacés. La liste complète est dans [soullink/BALANCE.md](soullink/BALANCE.md).

## Dépannage

- **« pont non connecté »** dans BizHawk : `soullink.py` n'est pas lancé, ou
  BizHawk n'a pas été démarré avec `--socket_ip/--socket_port`.
- **« jeu non détecté »** : la ROM chargée n'est pas la ROM Soul Link, ou le jeu
  n'a pas fini de démarrer.
- **« Serveur non connecté »** : l'IP de l'hôte est fausse, ou le VPN ou le pare-feu
  bloque le port 7777. Chez l'hôte, autorisez Python dans le pare-feu Windows.
- **Le partenaire n'apparaît pas** : il faut être sur exactement la même carte
  (même maison, même étage), et lui doit être en train de se promener (pas dans
  un menu ni en combat).
- **Recompiler après une mise à jour** : `git pull` puis `make` dans `pokeheartgold/`.

## Limites connues

- L'expérience gagnée à la Pension n'est pas plafonnée.
- Les fossiles, le Parc Safari et le Concours de Capture ne sont pas randomisés.
- Avec le gacha, le sprite d'un Pokémon fixe sur la carte reste celui d'origine
  (ex. un Ronflex qui dort sur la route) : c'est le combat qui révèle le tirage.
- Charger une sauvegarde d'état (savestate) ne ressuscite pas un Pokémon chez le
  partenaire.

## Pour les curieux (structure du projet)

```
pokeheartgold/                 la décompilation (base pret, modifiée)
  include/soul_link.h          bloc mémoire partagé avec le script Lua
  src/soul_link.c              level cap, fantôme du partenaire, morts liées
docs/                          le site web (GitHub Pages) : EmulatorJS + patchs + synchro Supabase
soullink/
  randomizer/randomize.py      randomizer (modifie les données avant compilation)
  bridge/soullink.py           relais + pont BizHawk + tableau de bord
  lua/soullink.lua             script BizHawk
  tools/export_gamedata.py     génère data/gamedata.json (noms)
  tools/make_bps.py            crée les patchs BPS du site
  tools/build_web_patches.sh   recompile les deux ROMs et les patchs du site
```

Modifications du jeu :

| Fichier | Modification |
|---|---|
| `src/field_system.c` | appel de la mise à jour Soul Link à chaque image (via une enveloppe autour de `FieldSystem_Control`) |
| `src/battle/battle_command.c` | plafonnement de l'expérience gagnée |
| `src/use_item_on_mon.c` | Super Bonbon refusé au niveau max |
| `subprojects/yyjson.wrap` | dépendance de build fournie localement |
