// Tests de l'identité locale de l'appareil PC (device-store.js)
// dans un dossier temporaire : création, persistance de l'id,
// acquittement de révocation qui ne recule jamais, fichier
// corrompu régénéré.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require(path.join(__dirname, '..', 'device-store.js'));

let failures = 0;
function check(name, cond) {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + name);
  if (!cond) failures++;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-pixel-'));
try {
  const a = store.loadOrCreate(dir);
  check('id créé (UUID)',
    /^[0-9a-f-]{36}$/i.test(a.id) && a.revokedAck === 0);
  const b = store.loadOrCreate(dir);
  check('id persistant entre deux lectures', b.id === a.id);

  check('acquittement enregistré',
    store.ackRevocation(dir, 12345) === 12345 &&
    store.loadOrCreate(dir).revokedAck === 12345);
  check('acquittement ne recule jamais',
    store.ackRevocation(dir, 100) === 12345);
  check('id inchangé après acquittement',
    store.loadOrCreate(dir).id === a.id);

  fs.writeFileSync(store.deviceFile(dir), '{corrompu');
  const c = store.loadOrCreate(dir);
  check('fichier corrompu régénéré proprement',
    /^[0-9a-f-]{36}$/i.test(c.id) && c.revokedAck === 0);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? failures + ' échec(s)'
  : 'Tous les tests device-store OK');
process.exit(failures ? 1 : 0);
