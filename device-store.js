// Identité locale de cet appareil PC : un id persistant (UUID)
// et l'acquittement de la dernière révocation vue, gardés dans
// device.json sous le dossier de données de l'appli (userData
// Electron, %APPDATA%\Mon Pixel sous Windows). Aucun mot de
// passe, aucune donnée du compte ici : juste de quoi apparaître
// comme UN appareil stable dans le registre "appareils" et
// savoir qu'une révocation a déjà été vue (pour pouvoir se
// reconnecter ensuite en connaissance de cause).
// Testé en Node : tests/test-device-store.js.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function deviceFile(dir) {
  return path.join(dir, 'device.json');
}

// Lit device.json ; le crée (nouvel UUID) s'il est absent ou
// illisible. Retourne {id, createdAt, revokedAck}.
function loadOrCreate(dir) {
  const file = deviceFile(dir);
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && typeof data.id === 'string' && data.id.trim()) {
      return {
        id: data.id,
        createdAt: Number(data.createdAt) || 0,
        revokedAck: Number(data.revokedAck) || 0
      };
    }
  } catch (e) { /* absent ou corrompu : on régénère */ }
  const fresh = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    revokedAck: 0
  };
  save(dir, fresh);
  return fresh;
}

function save(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  const file = deviceFile(dir);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// Acquitte une révocation (revokedAt vu) : ne recule jamais.
// Retourne l'acquittement courant.
function ackRevocation(dir, revokedAt) {
  const data = loadOrCreate(dir);
  const ts = Number(revokedAt) || 0;
  if (ts > data.revokedAck) {
    data.revokedAck = ts;
    save(dir, data);
  }
  return data.revokedAck;
}

module.exports = { loadOrCreate, ackRevocation, deviceFile };
