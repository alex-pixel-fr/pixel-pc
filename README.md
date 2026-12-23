# Mon Pixel — appli PC Windows

**Version 2.0.1** : deux onglets en haut de la fenêtre —
**Mes données** (tout le compte Pixel : galerie, calendrier,
contacts, notes, Documents/Tableur/Présentations **modifiables**,
favoris Store, Sécurité clé d'accès + appareils) et
**Messages** (le vrai Pixel Messages complet : discussions,
envoi de messages/photos/vocaux, amis, stories et appels audio
avec le micro du PC). Connexion Messages avec le même @ et le
mot de passe du compte Pixel (ou le mot de passe Messages pour
un compte Messages seul).

Le portail du compte Pixel (le même que
<https://alex-pixel-fr.github.io/pixel-compte/>) en application
de bureau Windows : galerie, calendrier, contacts, notes,
messages, Documents / Tableur / Présentations modifiables, et
l'onglet **Appareils**. Connexion avec le même pseudo @ et le
même mot de passe que Pixel Services ; tout est chiffré et
déchiffré dans l'appli, le mot de passe n'est ni envoyé ni
stocké (fermer l'appli déconnecte, comme recharger la page web).

Différence avec le navigateur : **ce PC s'enregistre comme
appareil** dans ton compte (il apparaît dans l'onglet
Appareils, avec le nom du PC). Si tu le déconnectes depuis un
autre appareil, l'appli se déconnecte toute seule à la
prochaine vérification (à l'ouverture, puis toutes les
5 minutes tant qu'elle reste ouverte) ; tu peux ensuite te
reconnecter normalement avec ton mot de passe.

## Installer (Windows 10/11, 64 bits)

1. Va dans **Releases** du dépôt GitHub et télécharge
   directement le .exe voulu (ou l'artifact **MonPixel-Windows**
   du dernier run Actions réussi, à dézipper) :
   - `MonPixel-Setup-2.0.1.exe` : l'installateur (raccourcis
     bureau et menu Démarrer, désinstallation classique).
   - `MonPixel-Portable-2.0.1.exe` : la version portable, à
     lancer telle quelle sans installer (clé USB, etc.).
2. Lance celui que tu veux.
3. **Windows SmartScreen va afficher un avertissement**
   (« Windows a protégé votre PC ») : c'est normal, l'appli
   n'est pas signée avec un certificat payant. Si le fichier
   vient bien de ton dépôt GitHub, clique **Informations
   complémentaires** puis **Exécuter quand même**. Ne fais ça
   que pour un fichier dont tu es sûr de la source.
4. Connecte-toi avec ton @ et ton mot de passe Pixel.

## Limites honnêtes

- **Non signée** : avertissement SmartScreen à chaque première
  installation d'une nouvelle version (voir ci-dessus). Pas de
  mise à jour automatique : pour une nouvelle version, retélécharge
  l'artifact et réinstalle par-dessus.
- Windows **64 bits uniquement** pour l'instant.
- Compte **100 % local** sur le téléphone : pas accessible ici
  non plus (active la synchronisation dans Pixel Services).
- Déconnecter un appareil prend effet à sa prochaine ouverture
  ou synchronisation, pas instantanément s'il est éteint ou
  hors ligne. Ça ne change pas ton mot de passe.
- L'appli embarque Electron : elle pèse donc quelques dizaines
  de Mo, comme les autres applis Electron.
- Pas encore testée sur un vrai PC Windows : premier lancement à
  valider (connexion, chaque onglet, apparition du PC dans
  Appareils, déconnexion du PC depuis le web puis réouverture).

## Côté technique

- Electron (`main.js`, fenêtre « Mon Pixel », icône
  `assets/icon.png` = le logo Pixel, une seule instance, liens
  externes ouverts dans le navigateur du PC). Isolation de
  contexte, pas d'accès Node depuis les pages.
- Les pages sont **celles du portail web**, copiées dans
  `app/portal/` par `sync-portal.js` depuis
  `../pixel-compte-site` (`npm run sync`, aussi lancé par
  `npm start` et `npm run dist:win`). Les copies sont commitées
  pour que le build GitHub Actions fonctionne sans le dossier
  voisin ; après une modification du portail, relancer la synchro
  et commiter `app/portal/`.
- Identité de l'appareil : `device-store.js` garde un UUID
  persistant + la dernière révocation acquittée dans
  `device.json`, sous le dossier de données de l'appli
  (`%APPDATA%\Mon Pixel` sous Windows). `preload.js` l'injecte
  dans la page sous `window.__PIXEL_PC__` ; c'est `app.js` du
  portail qui enregistre l'appareil après connexion, vérifie la
  révocation (connexion + toutes les 5 minutes) et déconnecte
  localement si besoin. Supprimer `device.json` = le PC
  réapparaîtra comme un nouvel appareil.
- Build : `package.json` (electron-builder, cibles NSIS +
  portable x64), workflow `.github/workflows/build-windows.yml`
  (windows-latest, artifact `MonPixel-Windows`, déclenché à la
  main ou sur push `main` touchant l'appli).
- Développement : `npm install`, `npm start` (lance Electron),
  `npm test` (syntaxe de tous les JS + tests de
  `device-store.js`), `npm run dist:win` (construit les .exe,
  sous Windows ou via le workflow).
