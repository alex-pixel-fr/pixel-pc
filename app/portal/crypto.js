// Crypto du portail web du compte Pixel — compatible bit à bit avec
// CryptoBox.java de Pixel Services (voir pixel-services/ARCHITECTURE.md) :
// - namespace MantleDB = "pixel-account-" + 32 premiers hex de
//   SHA-256("pixel-account-v1\n" + pseudo + "\n" + code)
// - clés : PBKDF2-HMAC-SHA256, 120 000 itérations, sel stocké dans
//   l'entrée "account", 32 octets dérivés = 16 AES + 16 HMAC
// - blob : base64(IV16 || AES-128-CBC/PKCS7 || HMAC-SHA256(IV||chiffré))
// Tout se passe dans le navigateur (WebCrypto). Le mot de passe ne
// quitte jamais la page ; seuls le namespace dérivé et les blobs
// chiffrés transitent vers le backend de synchro existant (MantleDB),
// exactement comme depuis le téléphone. Lecture pour toutes les
// applis ; écriture uniquement pour les espaces Documents, Tableur,
// Présentations et Appareils (registre des appareils connectés,
// révocation ; uploadApp refuse tout le reste, comme le téléphone :
// POST des morceaux {d} de 40 000 caractères puis manifeste
// {v,updated,chunks,size}, voir Account.uploadApp).
(function (global) {
  'use strict';
  var BASE = 'https://mantledb.sh/v2/';
  var ITERATIONS = 120000;
  var CHECK_PLAINTEXT = 'pixel-account-v1';
  var APPS = ['profile', 'messages', 'store', 'calendar', 'notes',
              'contacts', 'photos', 'photos2', 'photos3', 'photos4',
              'documents', 'tableur', 'presentations', 'appareils'];
  // Seuls espaces modifiables depuis le web / l'appli PC : les
  // trois espaces bureautiques et le registre des appareils
  // (espace isolé "appareils", format {v:1, devices:[…]}, voir
  // devices.js). Tout le reste est en lecture seule ici
  // (modifications depuis le téléphone).
  var WRITABLE_APPS = ['documents', 'tableur', 'presentations',
                       'appareils'];
  var CHUNK_CHARS = 40000; // CryptoBox.CHUNK_CHARS côté Android
  // ~1 Mo par namespace MantleDB gratuit : 23 morceaux de 40 000
  // caractères base64 + manifeste restent sous la limite.
  var MAX_CHUNKS = 23;
  var PHOTO_DRIVES = ['photos', 'photos2', 'photos3', 'photos4'];

  function subtle() { return global.crypto.subtle; }
  function utf8(s) { return new TextEncoder().encode(s); }
  function fromUtf8(b) { return new TextDecoder().decode(b); }

  function b64ToBytes(s) {
    var clean = String(s || '').replace(/[^A-Za-z0-9+/=]/g, '');
    var bin = atob(clean);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null,
        bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
    }
    return btoa(bin);
  }
  function hex(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      out += ('0' + bytes[i].toString(16)).slice(-2);
    }
    return out;
  }

  // Même normalisation que Account.normalizePseudo côté Android.
  function normalizePseudo(raw) {
    var p = String(raw || '').trim().toLowerCase();
    while (p.charAt(0) === '@') p = p.substring(1);
    return p.trim();
  }

  async function namespaceFor(pseudo, code) {
    var h = await subtle().digest('SHA-256',
      utf8('pixel-account-v1\n' + pseudo + '\n' + code));
    return 'pixel-account-' + hex(new Uint8Array(h)).substring(0, 32);
  }

  async function deriveKeys(code, saltBytes) {
    var base = await subtle().importKey('raw', utf8(code),
      'PBKDF2', false, ['deriveBits']);
    var bits = await subtle().deriveBits({
      name: 'PBKDF2', salt: saltBytes,
      iterations: ITERATIONS, hash: 'SHA-256'
    }, base, 256);
    var derived = new Uint8Array(bits);
    var enc = await subtle().importKey('raw', derived.subarray(0, 16),
      { name: 'AES-CBC' }, false, ['decrypt', 'encrypt']);
    var mac = await subtle().importKey('raw', derived.subarray(16, 32),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['verify', 'sign']);
    return { enc: enc, mac: mac };
  }

  // Retourne le clair, ou null si le MAC ne correspond pas
  // (mot de passe faux ou données altérées) : jamais de clair partiel.
  async function decryptBlob(keys, blobB64) {
    try {
      var blob = b64ToBytes(blobB64);
      if (blob.length < 16 + 16 + 32) return null;
      var iv = blob.subarray(0, 16);
      var ct = blob.subarray(16, blob.length - 32);
      var tag = blob.subarray(blob.length - 32);
      var signed = new Uint8Array(iv.length + ct.length);
      signed.set(iv, 0); signed.set(ct, iv.length);
      var ok = await subtle().verify('HMAC', keys.mac, tag, signed);
      if (!ok) return null;
      var plain = await subtle().decrypt(
        { name: 'AES-CBC', iv: iv }, keys.enc, ct);
      return fromUtf8(new Uint8Array(plain));
    } catch (e) { return null; }
  }

  // Rechiffrement compatible CryptoBox.encrypt (IV aléatoire,
  // AES-128-CBC/PKCS7, HMAC sur IV||chiffré). Sert à l'écriture
  // des espaces Documents/Tableur/Présentations/Appareils et aux
  // tests.
  async function encryptBlob(keys, plaintext) {
    var iv = global.crypto.getRandomValues(new Uint8Array(16));
    var ct = new Uint8Array(await subtle().encrypt(
      { name: 'AES-CBC', iv: iv }, keys.enc, utf8(plaintext)));
    var signed = new Uint8Array(iv.length + ct.length);
    signed.set(iv, 0); signed.set(ct, iv.length);
    var tag = new Uint8Array(
      await subtle().sign('HMAC', keys.mac, signed));
    var blob = new Uint8Array(16 + ct.length + 32);
    blob.set(iv, 0); blob.set(ct, 16); blob.set(tag, 16 + ct.length);
    return bytesToB64(blob);
  }

  async function getJson(fetchFn, ns, key) {
    var resp = await fetchFn(BASE + ns + '/' + key, {
      method: 'GET', headers: { 'Accept': 'application/json' }
    });
    if (resp.status === 404) return null;
    if (resp.status === 429) {
      throw new Error('Trop de demandes pour le moment, ' +
        'attends une minute puis réessaie.');
    }
    if (!resp.ok) {
      throw new Error('Le serveur a répondu une erreur ' +
        resp.status + '. Réessaie dans un moment.');
    }
    var text = await resp.text();
    if (!text || !text.trim()) return null;
    return JSON.parse(text);
  }

  // Connexion : dérive le namespace, lit l'entrée account, vérifie
  // le check chiffré. Aucun envoi du mot de passe, que des GET.
  async function login(pseudoRaw, code, fetchFn) {
    fetchFn = fetchFn || function (u, o) { return fetch(u, o); };
    var pseudo = normalizePseudo(pseudoRaw);
    if (!pseudo) throw new Error('Entre ton pseudo @.');
    if (!code) throw new Error('Entre ton mot de passe.');
    var ns = await namespaceFor(pseudo, code);
    var entry = await getJson(fetchFn, ns, 'account');
    if (!entry) {
      var err = new Error('Aucun compte synchronisé @' + pseudo +
        ' avec ce mot de passe. Vérifie le pseudo et le mot de ' +
        'passe. Si ton compte Pixel est en mode 100 % local sur ' +
        'ton téléphone, il n\'existe pas sur le serveur : il ' +
        'n\'est donc pas accessible depuis le web (active la ' +
        'synchronisation dans Pixel Services pour y accéder ici).');
      err.notFound = true;
      throw err;
    }
    var salt = b64ToBytes(entry.salt || '');
    var keys = await deriveKeys(code, salt);
    var check = await decryptBlob(keys, entry.check || '');
    if (check !== CHECK_PLAINTEXT) {
      throw new Error('Mot de passe incorrect pour @' + pseudo + '.');
    }
    return { pseudo: pseudo, namespace: ns, keys: keys,
             created: entry.created || 0 };
  }

  // Lit et déchiffre les données d'une appli. Espace propre à
  // l'appli (<ns>-<appli>) d'abord, ancien format (tout dans le
  // namespace du compte) en repli, comme Account.downloadApp.
  // Retourne {data, updated, size} ou null si rien de synchronisé.
  async function fetchApp(session, app, fetchFn) {
    fetchFn = fetchFn || function (u, o) { return fetch(u, o); };
    var namespaces = [session.namespace + '-' + app, session.namespace];
    for (var n = 0; n < namespaces.length; n++) {
      var ns = namespaces[n];
      var manifest = await getJson(fetchFn, ns, 'sync/' + app);
      if (!manifest) continue;
      var chunks = manifest.chunks || 0;
      var blob = '';
      for (var i = 0; i < chunks; i++) {
        var part = await getJson(fetchFn, ns, 'sync/' + app + '/' + i);
        if (!part) {
          throw new Error('Données incomplètes sur le serveur ' +
            'pour ' + app + '.');
        }
        blob += part.d || '';
      }
      var data = await decryptBlob(session.keys, blob);
      if (data === null) {
        throw new Error('Données illisibles pour ' + app +
          ' (mot de passe différent ?).');
      }
      return { data: data, updated: manifest.updated || 0,
               size: manifest.size || 0, chunks: chunks,
               namespace: ns };
    }
    return null;
  }


  function chunkBlob(blob) {
    var out = [];
    for (var i = 0; i < blob.length; i += CHUNK_CHARS) {
      out.push(blob.substring(i, i + CHUNK_CHARS));
    }
    if (!out.length) out.push('');
    return out;
  }

  // Même écriture que Account.putJson côté Android : POST JSON
  // vers <namespace>/<clé> (MantleDB ne connaît pas de PUT ici).
  async function putJson(fetchFn, ns, key, value) {
    var resp = await fetchFn(BASE + ns + '/' + key, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
                 'Accept': 'application/json' },
      body: JSON.stringify(value)
    });
    if (resp.status === 429) {
      throw new Error('Trop de demandes pour le moment, ' +
        'attends une minute puis réessaie.');
    }
    if (!resp.ok) {
      throw new Error('Le serveur a refusé l\'enregistrement ' +
        '(erreur ' + resp.status + '). Tes modifications sont ' +
        'toujours affichées ici, réessaie dans un moment.');
    }
  }

  async function deleteKey(fetchFn, ns, key) {
    try {
      await fetchFn(BASE + ns + '/' + key, { method: 'DELETE' });
    } catch (e) { /* nettoyage au mieux, comme Android */ }
  }

  // Écrit les données d'un espace modifiable, exactement comme
  // Account.uploadApp : chiffrement, morceaux {d} dans l'espace
  // isolé <ns>-<appli>, manifeste en dernier (un envoi interrompu
  // ne remplace pas l'ancienne version lisible), nettoyage des
  // morceaux en trop si previousChunks est connu. Conflits :
  // dernier écrivain gagne (updated), l'appelant avertit avant.
  // Retourne {updated, chunks, size}.
  async function uploadApp(session, app, data, updated, fetchFn,
                           previousChunks) {
    if (WRITABLE_APPS.indexOf(app) < 0) {
      throw new Error(app + ' est en lecture seule sur le web : ' +
        'modifie depuis ton téléphone.');
    }
    fetchFn = fetchFn || function (u, o) { return fetch(u, o); };
    var blob = await encryptBlob(session.keys, data);
    var parts = chunkBlob(blob);
    if (parts.length > MAX_CHUNKS) {
      throw new Error('Trop gros pour l\'espace de synchronisation ' +
        '(environ 1 Mo par appli) : raccourcis le contenu puis ' +
        'réessaie. Rien n\'a été envoyé.');
    }
    var ns = session.namespace + '-' + app;
    for (var i = 0; i < parts.length; i++) {
      await putJson(fetchFn, ns, 'sync/' + app + '/' + i,
        { d: parts[i] });
    }
    var size = utf8(data).length;
    await putJson(fetchFn, ns, 'sync/' + app,
      { v: 1, updated: updated, chunks: parts.length, size: size });
    for (var j = parts.length; j < (previousChunks || 0); j++) {
      await deleteKey(fetchFn, ns, 'sync/' + app + '/' + j);
    }
    return { updated: updated, chunks: parts.length, size: size };
  }

  var api = {
    BASE: BASE, APPS: APPS, PHOTO_DRIVES: PHOTO_DRIVES,
    normalizePseudo: normalizePseudo, namespaceFor: namespaceFor,
    deriveKeys: deriveKeys, decryptBlob: decryptBlob,
    encryptBlob: encryptBlob, login: login, fetchApp: fetchApp,
    uploadApp: uploadApp, chunkBlob: chunkBlob,
    WRITABLE_APPS: WRITABLE_APPS,
    b64ToBytes: b64ToBytes, bytesToB64: bytesToB64
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.PixelCompteCrypto = api;
})(typeof window !== 'undefined' ? window : globalThis);
