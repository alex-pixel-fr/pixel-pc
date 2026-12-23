// Clé d'accès (passkey WebAuthn) du portail Mon compte Pixel,
// sans serveur : GitHub Pages ne peut pas vérifier une assertion
// WebAuthn, donc la passkey ne sert pas d'identifiant serveur.
// Elle sert à déverrouiller, sur CET appareil et dans CE
// navigateur, une copie chiffrée du pseudo + mot de passe :
//  - création après une connexion classique réussie ;
//  - l'extension WebAuthn PRF fournit un secret stable propre à
//    la passkey (Face ID / empreinte / code de l'appareil) ;
//  - ce secret dérive (HKDF) la clé AES-GCM qui chiffre les
//    identifiants gardés dans localStorage ;
//  - sans la passkey, la copie locale est illisible ; le mot de
//    passe n'est jamais envoyé nulle part.
// Si le navigateur ou le gestionnaire de clés d'accès ne fournit
// pas le secret PRF, on refuse proprement plutôt que de stocker
// les identifiants avec une protection factice.
// Suppression : la copie chiffrée locale est effacée ici ; la
// clé d'accès elle-même reste dans le gestionnaire de l'appareil
// (appli Mots de passe sur iPhone) tant qu'Alex ne l'y supprime
// pas, mais elle ne peut plus rien déverrouiller sur ce site.
(function (global) {
  'use strict';
  var STORAGE_KEY = 'pixel-compte-passkey-v1';
  var INFO = 'mon-compte-pixel-passkey-v1';

  function subtle() { return global.crypto && global.crypto.subtle; }
  function utf8(s) { return new TextEncoder().encode(s); }
  function fromUtf8(b) { return new TextDecoder().decode(b); }
  function randomBytes(n) {
    var b = new Uint8Array(n);
    global.crypto.getRandomValues(b);
    return b;
  }
  function bytesToB64url(bytes) {
    var bin = '';
    var b = new Uint8Array(bytes);
    for (var i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_')
      .replace(/=+$/, '');
  }
  function b64urlToBytes(s) {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s)) {
      throw new Error('Données de clé d\'accès illisibles.');
    }
    var b64 = s.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var bin = atob(b64);
    var b = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    return b;
  }

  function storage() {
    try {
      var s = global.localStorage;
      var probe = '__pixel_passkey_probe__';
      s.setItem(probe, '1');
      s.removeItem(probe);
      return s;
    } catch (e) { return null; }
  }
  function supported() {
    return !!(global.isSecureContext !== false && subtle() &&
      global.PublicKeyCredential && global.navigator &&
      global.navigator.credentials &&
      global.navigator.credentials.create &&
      global.navigator.credentials.get && storage());
  }
  function parseRecord(raw) {
    if (!raw) return null;
    var r = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!r || r.v !== 1 || !r.credentialId || !r.salt ||
        !r.iv || !r.ciphertext) {
      throw new Error('Clé d\'accès locale illisible : ' +
        'supprime-la puis recrée-la après connexion.');
    }
    // Valide les encodages sans exposer le contenu.
    b64urlToBytes(r.credentialId);
    b64urlToBytes(r.salt);
    b64urlToBytes(r.iv);
    b64urlToBytes(r.ciphertext);
    return r;
  }
  function loadRecord() {
    var s = storage();
    if (!s) return null;
    var raw = s.getItem(STORAGE_KEY);
    return raw ? parseRecord(raw) : null;
  }
  function hasPasskey() {
    try { return !!loadRecord(); } catch (e) { return true; }
  }

  async function deriveKey(prfSecret, credentialId) {
    var base = await subtle().importKey('raw', prfSecret,
      'HKDF', false, ['deriveKey']);
    return subtle().deriveKey({
      name: 'HKDF', hash: 'SHA-256',
      salt: b64urlToBytes(credentialId), info: utf8(INFO)
    }, base, { name: 'AES-GCM', length: 256 }, false,
      ['encrypt', 'decrypt']);
  }
  async function encryptCredentials(prfSecret, credentialId,
                                    pseudo, password) {
    var key = await deriveKey(prfSecret, credentialId);
    var iv = randomBytes(12);
    var plain = utf8(JSON.stringify({
      pseudo: pseudo, password: password, createdAt: Date.now()
    }));
    var ct = await subtle().encrypt({
      name: 'AES-GCM', iv: iv,
      additionalData: utf8(credentialId)
    }, key, plain);
    return { iv: bytesToB64url(iv),
             ciphertext: bytesToB64url(ct) };
  }
  async function decryptCredentials(prfSecret, record) {
    var key = await deriveKey(prfSecret, record.credentialId);
    var plain;
    try {
      plain = await subtle().decrypt({
        name: 'AES-GCM', iv: b64urlToBytes(record.iv),
        additionalData: utf8(record.credentialId)
      }, key, b64urlToBytes(record.ciphertext));
    } catch (e) {
      throw new Error('Cette clé d\'accès ne déverrouille pas ' +
        'la copie gardée dans ce navigateur. Connecte-toi avec ' +
        'ton mot de passe, puis recrée la clé d\'accès.');
    }
    var data = JSON.parse(fromUtf8(new Uint8Array(plain)));
    if (!data || !data.pseudo || !data.password) {
      throw new Error('Identifiants déverrouillés illisibles : ' +
        'connecte-toi avec ton mot de passe.');
    }
    return data;
  }

  function friendlyError(e, action) {
    if (e && e.name === 'NotAllowedError') {
      return new Error(action + ' annulée ou refusée sur ' +
        'l\'appareil. Réessaie, ou connecte-toi avec ton mot ' +
        'de passe.');
    }
    if (e && e.name === 'InvalidStateError') {
      return new Error('Une clé d\'accès existe déjà pour ce ' +
        'compte sur cet appareil. Utilise « Se connecter avec ' +
        'la clé d\'accès », ou supprime l\'ancienne clé dans ' +
        'l\'appli Mots de passe avant d\'en recréer une.');
    }
    if (e && e.name === 'SecurityError') {
      return new Error('Clé d\'accès impossible sur cette ' +
        'adresse : ouvre le site depuis son adresse officielle ' +
        'en https, dans Safari ou ton navigateur habituel.');
    }
    return e instanceof Error ? e : new Error(String(e));
  }

  // Demande le secret PRF de la passkey (déverrouillage
  // biométrique / code de l'appareil). C'est ce secret, jamais
  // stocké, qui rend la copie locale lisible.
  async function prfSecret(credentialId, salt) {
    var assertion;
    try {
      assertion = await global.navigator.credentials.get({
        publicKey: {
          challenge: randomBytes(32),
          rpId: global.location.hostname,
          allowCredentials: [{
            type: 'public-key',
            id: b64urlToBytes(credentialId)
          }],
          userVerification: 'required',
          timeout: 120000,
          extensions: { prf: { eval: { first: salt } } }
        }
      });
    } catch (e) { throw friendlyError(e, 'Vérification'); }
    var ext = assertion && assertion.getClientExtensionResults
      ? assertion.getClientExtensionResults() : null;
    var first = ext && ext.prf && ext.prf.results &&
      ext.prf.results.first;
    if (!first) {
      throw new Error('Ce navigateur ou ce gestionnaire de ' +
        'clés d\'accès ne fournit pas le secret de ' +
        'déverrouillage (PRF) : impossible de protéger la ' +
        'copie locale correctement. Mets ton iPhone à jour ' +
        '(iOS 18 ou plus récent, Safari) ou connecte-toi avec ' +
        'ton mot de passe.');
    }
    return new Uint8Array(first);
  }

  async function create(pseudo, password) {
    if (!supported()) {
      throw new Error('Clé d\'accès non disponible dans ce ' +
        'navigateur. Sur iPhone : Safari à jour (iOS 18 ou ' +
        'plus récent) sur l\'adresse officielle du site.');
    }
    if (!pseudo || !password) {
      throw new Error('Connecte-toi d\'abord avec ton mot de ' +
        'passe, puis crée la clé d\'accès.');
    }
    var salt = randomBytes(32);
    var credential;
    try {
      credential = await global.navigator.credentials.create({
        publicKey: {
          challenge: randomBytes(32),
          rp: { id: global.location.hostname,
                name: 'Mon compte Pixel' },
          user: {
            id: randomBytes(16),
            name: '@' + pseudo,
            displayName: '@' + pseudo
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 }
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            residentKey: 'required',
            userVerification: 'required'
          },
          timeout: 120000,
          attestation: 'none',
          extensions: { prf: { eval: { first: salt } } }
        }
      });
    } catch (e) { throw friendlyError(e, 'Création'); }
    if (!credential || !credential.rawId) {
      throw new Error('Création de la clé d\'accès refusée ' +
        'par l\'appareil.');
    }
    var ext = credential.getClientExtensionResults
      ? credential.getClientExtensionResults() : null;
    if (ext && ext.prf && ext.prf.enabled === false) {
      throw new Error('La clé a été créée mais ce gestionnaire ' +
        'ne peut pas déverrouiller la copie locale (PRF ' +
        'absent). Supprime cette clé dans l\'appli Mots de ' +
        'passe et connecte-toi avec ton mot de passe.');
    }
    var credentialId = bytesToB64url(credential.rawId);
    // Deuxième vérification immédiate : récupérer le secret PRF
    // et prouver qu'il déverrouillera bien la copie locale.
    var secret = await prfSecret(credentialId, salt);
    var sealed = await encryptCredentials(secret, credentialId,
      pseudo, password);
    var record = {
      v: 1, credentialId: credentialId,
      salt: bytesToB64url(salt), iv: sealed.iv,
      ciphertext: sealed.ciphertext, createdAt: Date.now()
    };
    storage().setItem(STORAGE_KEY, JSON.stringify(record));
    return record;
  }

  async function unlock() {
    if (!supported()) {
      throw new Error('Clé d\'accès non disponible dans ce ' +
        'navigateur : connecte-toi avec ton mot de passe.');
    }
    var record = loadRecord();
    if (!record) {
      throw new Error('Aucune clé d\'accès dans ce navigateur : ' +
        'connecte-toi avec ton mot de passe, puis crée-en une.');
    }
    var secret = await prfSecret(record.credentialId,
      b64urlToBytes(record.salt));
    return decryptCredentials(secret, record);
  }

  function remove() {
    var s = storage();
    var record = null;
    try { record = loadRecord(); } catch (e) { /* illisible */ }
    if (s) s.removeItem(STORAGE_KEY);
    // Signal API quand elle existe : dire au gestionnaire que
    // cette clé n'est plus reconnue ici. Best effort seulement.
    try {
      if (record && global.PublicKeyCredential &&
          global.PublicKeyCredential.signalUnknownCredential) {
        var p = global.PublicKeyCredential
          .signalUnknownCredential({
            rpId: global.location.hostname,
            credentialId: record.credentialId
          });
        if (p && p.catch) p.catch(function () { /* ignoré */ });
      }
    } catch (e) { /* ignoré */ }
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY, supported: supported,
    hasPasskey: hasPasskey, loadRecord: loadRecord,
    create: create, unlock: unlock, remove: remove,
    parseRecord: parseRecord,
    bytesToB64url: bytesToB64url,
    b64urlToBytes: b64urlToBytes,
    encryptCredentials: encryptCredentials,
    decryptCredentials: decryptCredentials
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.PixelPasskey = api;
})(typeof window !== 'undefined' ? window : globalThis);
