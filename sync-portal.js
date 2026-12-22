// Synchronise les fichiers du portail web dans app/portal/,
// pour que l'appli PC embarque exactement les mêmes pages que
// https://alex-pixel-fr.github.io/pixel-compte/ (source :
// ../pixel-compte-site). À lancer après chaque modification du
// portail ; les copies app/portal/ sont commitées avec l'appli
// pour que le build Windows (GitHub Actions, sans le dossier
// voisin) fonctionne quand même : si la source est absente, on
// garde les copies commitées et on le dit.
'use strict';
const fs = require('fs');
const path = require('path');

const FILES = ['index.html', 'style.css', 'app.js', 'crypto.js',
               'office.js', 'devices.js', 'logo.png'];
const srcDir = path.join(__dirname, '..', 'pixel-compte-site');
const dstDir = path.join(__dirname, 'app', 'portal');

if (!fs.existsSync(path.join(srcDir, 'index.html'))) {
  const missing = FILES.filter(
    (f) => !fs.existsSync(path.join(dstDir, f)));
  if (missing.length) {
    console.error('Portail introuvable : ni ' + srcDir +
      ' ni copies app/portal/ complètes (manque : ' +
      missing.join(', ') + ').');
    process.exit(1);
  }
  console.log('Source du portail absente (' + srcDir + ') : ' +
    'copies app/portal/ commitées conservées telles quelles.');
  process.exit(0);
}

fs.mkdirSync(dstDir, { recursive: true });
let changed = 0;
for (const f of FILES) {
  const src = path.join(srcDir, f);
  const dst = path.join(dstDir, f);
  const data = fs.readFileSync(src);
  const same = fs.existsSync(dst) &&
    fs.readFileSync(dst).equals(data);
  if (!same) {
    fs.writeFileSync(dst, data);
    changed++;
    console.log('copié  app/portal/' + f);
  } else {
    console.log('à jour app/portal/' + f);
  }
}
console.log(changed
  ? changed + ' fichier(s) du portail synchronisé(s).'
  : 'Portail déjà à jour dans app/portal/.');
