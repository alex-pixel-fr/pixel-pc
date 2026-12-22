// Pont minimal entre l'appli PC et les pages du portail.
// Expose window.__PIXEL_PC__ : c'est sa présence (absente sur le
// web) qui dit à app.js « tu es l'appli PC, enregistre cet
// appareil ». Contenu : identité locale de l'appareil (id
// persistant, nom du PC, modèle, plateforme, dernière
// révocation acquittée) et ackRevocation(ts) pour acquitter une
// révocation avant la déconnexion locale. Rien d'autre : pas
// d'accès Node, pas de mot de passe, pas de données du compte.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const device = ipcRenderer.sendSync('pixel-pc:device-info');

contextBridge.exposeInMainWorld('__PIXEL_PC__', {
  isPc: true,
  device: device,
  ackRevocation: (revokedAt) =>
    ipcRenderer.sendSync('pixel-pc:ack-revocation', revokedAt)
});
