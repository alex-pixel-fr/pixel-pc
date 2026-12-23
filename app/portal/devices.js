// Registre des appareils du compte Pixel — logique pure, sans
// réseau ni DOM (testée en Node : tests/test-devices.js).
//
// Espace isolé "appareils" (voir crypto.js), chiffré comme les
// autres espaces. Format synchronisé :
//   { v: 1, devices: [ { id, name, model, platform, firstSeen,
//       lastSeen, revoked, revokedAt, updated, batteryLevel,
//       batteryCharging, batteryAt } ] }
// batteryLevel 0-100 (absent = inconnu), batteryAt = heure de
// la mesure reçue : en ligne = mesure récente, hors ligne =
// dernière batterie reçue affichée telle quelle.
// Horodatages en millisecondes epoch. Les champs inconnus d'une
// entrée sont conservés à la fusion/réécriture (compatibilité
// avec les autres clients : Pixel Services, appli PC).
//
// Règles de fusion (fusion par id, jamais d'écrasement aveugle :
// l'appelant relit le serveur, fusionne, puis écrit) :
// - un appareil présent d'un seul côté est gardé ;
// - deux entrées actives : la plus récemment mise à jour
//   (updated) gagne pour nom/modèle/plateforme, firstSeen = le
//   plus ancien, lastSeen = le plus récent ;
// - une révocation est "collante" : une entrée révoquée gagne
//   contre une entrée active périmée, même si celle-ci a un
//   updated plus récent (un appareil qui écrirait son activité
//   sans avoir vu la révocation ne doit pas se ressusciter) ;
// - seule exception : la réinscription explicite après
//   acquittement de la révocation (reconnexion manuelle sur
//   l'appareil déconnecté). Elle se reconnaît à revoked=false
//   avec revokedAt conservé à la valeur de la révocation et
//   updated > revokedAt (voir upsertDevice). Un battement
//   d'activité périmé a revokedAt à 0 ou plus ancien, donc il
//   ne peut pas être confondu avec une réinscription ;
// - deux révocations : la plus récente gagne.
(function (global) {
  'use strict';

  function num(x) {
    var n = Number(x);
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  function str(x) {
    return x == null ? '' : String(x);
  }

  // Normalise une entrée brute ; null si pas d'id exploitable.
  function normalizeDevice(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = str(raw.id).trim();
    if (!id) return null;
    var d = {};
    Object.keys(raw).forEach(function (k) { d[k] = raw[k]; });
    d.id = id;
    d.name = str(raw.name);
    d.model = str(raw.model);
    d.platform = str(raw.platform);
    d.firstSeen = num(raw.firstSeen);
    d.lastSeen = num(raw.lastSeen);
    d.revoked = raw.revoked === true;
    d.revokedAt = num(raw.revokedAt);
    d.updated = num(raw.updated) ||
      Math.max(d.lastSeen, d.revokedAt, d.firstSeen);
    var bl = Number(raw.batteryLevel);
    if (isFinite(bl) && bl >= 0) {
      d.batteryLevel = Math.min(100, Math.round(bl));
      d.batteryCharging = raw.batteryCharging === true;
      d.batteryAt = num(raw.batteryAt);
    } else {
      delete d.batteryLevel;
      delete d.batteryCharging;
      delete d.batteryAt;
    }
    return d;
  }

  // Lit le clair déchiffré de l'espace "appareils". Tolérant :
  // null, JSON invalide, ancien/absent registre (anciens Pixel
  // Services qui ne s'enregistrent pas encore) -> registre vide.
  // Doublons d'id dans le même registre : fusionnés.
  function parseRegistry(data) {
    var root = null;
    if (typeof data === 'string' && data.trim()) {
      try { root = JSON.parse(data); } catch (e) { root = null; }
    } else if (data && typeof data === 'object') {
      root = data;
    }
    var list = root && Array.isArray(root.devices)
      ? root.devices : [];
    var devices = [];
    list.forEach(function (raw) {
      var d = normalizeDevice(raw);
      if (d) devices = mergeDevices(devices, [d]);
    });
    return { v: 1, devices: devices };
  }

  function serializeRegistry(devices) {
    var clean = (devices || []).map(normalizeDevice)
      .filter(Boolean)
      .sort(function (a, b) {
        return (a.firstSeen || 0) - (b.firstSeen || 0) ||
          String(a.id).localeCompare(String(b.id));
      });
    return JSON.stringify({ v: 1, devices: clean });
  }

  // Fusionne deux entrées du même id selon les règles ci-dessus.
  function mergeEntry(a, b) {
    var winner, loser;
    if (a.revoked && b.revoked) {
      winner = a.revokedAt >= b.revokedAt ? a : b;
    } else if (a.revoked || b.revoked) {
      var rev = a.revoked ? a : b;
      var act = a.revoked ? b : a;
      // Réinscription explicite après acquittement : l'entrée
      // active a gardé le revokedAt de cette révocation et a
      // été mise à jour après. Sinon la révocation gagne.
      var reregistered = act.revokedAt === rev.revokedAt &&
        rev.revokedAt > 0 && act.updated > rev.revokedAt;
      winner = reregistered ? act : rev;
    } else {
      winner = a.updated >= b.updated ? a : b;
    }
    loser = winner === a ? b : a;
    var out = {};
    Object.keys(loser).forEach(function (k) { out[k] = loser[k]; });
    Object.keys(winner).forEach(function (k) { out[k] = winner[k]; });
    var firsts = [a.firstSeen, b.firstSeen].filter(function (t) {
      return t > 0;
    });
    // Batterie : la mesure la plus récente gagne, même si
    // l'autre entrée gagne pour le reste (dernière reçue).
    var batt = (a.batteryAt || 0) >= (b.batteryAt || 0) ? a : b;
    if (typeof batt.batteryLevel === 'number') {
      out.batteryLevel = batt.batteryLevel;
      out.batteryCharging = batt.batteryCharging === true;
      out.batteryAt = batt.batteryAt || 0;
    } else {
      delete out.batteryLevel;
      delete out.batteryCharging;
      delete out.batteryAt;
    }
    out.firstSeen = firsts.length ? Math.min.apply(null, firsts) : 0;
    out.lastSeen = Math.max(a.lastSeen, b.lastSeen);
    out.updated = Math.max(a.updated, b.updated);
    if (!out.revoked) {
      out.revokedAt = Math.max(a.revokedAt, b.revokedAt);
    }
    return out;
  }

  // Fusion par id de deux listes d'appareils (déjà normalisées
  // ou brutes). Ne perd aucun appareil d'un côté ou de l'autre.
  function mergeDevices(listA, listB) {
    var byId = {};
    var order = [];
    [listA || [], listB || []].forEach(function (list) {
      list.forEach(function (raw) {
        var d = normalizeDevice(raw);
        if (!d) return;
        if (byId[d.id]) {
          byId[d.id] = mergeEntry(byId[d.id], d);
        } else {
          byId[d.id] = d;
          order.push(d.id);
        }
      });
    });
    return order.map(function (id) { return byId[id]; });
  }

  function findDevice(devices, id) {
    var found = null;
    (devices || []).forEach(function (d) {
      if (d && d.id === id) found = d;
    });
    return found;
  }

  // Révoque un appareil (bouton Déconnecter). Déjà révoqué ou
  // inconnu : liste inchangée (changed=false), on ne réécrit pas
  // pour rien et on ne déplace pas revokedAt.
  function revokeDevice(devices, id, now) {
    var changed = false;
    var out = (devices || []).map(function (d) {
      if (!d || d.id !== id || d.revoked) return d;
      changed = true;
      var copy = {};
      Object.keys(d).forEach(function (k) { copy[k] = d[k]; });
      copy.revoked = true;
      copy.revokedAt = now;
      copy.updated = now;
      return copy;
    });
    return { devices: out, changed: changed };
  }

  // Enregistre / rafraîchit CET appareil (appli PC ; le web ne
  // s'enregistre pas, voir app.js). info : {id, name, model,
  // platform}. acknowledgedRevokedAt : dernière révocation déjà
  // vue et acquittée localement par cet appareil (0 si aucune).
  // - Entrée révoquée non acquittée (revokedAt > acquittement) :
  //   status "revoked", liste inchangée : l'appelant doit
  //   déconnecter localement et acquitter, pas se réinscrire.
  // - Sinon : status "registered", entrée créée ou rafraîchie
  //   (firstSeen conservé, lastSeen/updated = now, revoked=false,
  //   revokedAt conservé comme marqueur de réinscription).
  // changed=false si l'entrée existante est déjà à jour
  // (même nom/modèle/plateforme, activité de moins de 5 min) :
  // inutile de réécrire sur le serveur à chaque ouverture.
  var FRESH_MS = 5 * 60 * 1000;
  function upsertDevice(devices, info, now,
                        acknowledgedRevokedAt) {
    var list = mergeDevices(devices || [], []);
    var existing = info && info.id
      ? findDevice(list, str(info.id)) : null;
    if (!info || !str(info.id).trim()) {
      return { devices: list, status: 'invalid',
               changed: false, entry: null };
    }
    if (existing && existing.revoked &&
        existing.revokedAt > num(acknowledgedRevokedAt)) {
      return { devices: list, status: 'revoked',
               changed: false, entry: existing };
    }
    var entry = {};
    if (existing) {
      Object.keys(existing).forEach(function (k) {
        entry[k] = existing[k];
      });
    }
    entry.id = str(info.id);
    entry.name = str(info.name) || entry.name || '';
    entry.model = str(info.model) || entry.model || '';
    entry.platform = str(info.platform) || entry.platform || '';
    var ibl = Number(info.batteryLevel);
    if (isFinite(ibl) && ibl >= 0) {
      entry.batteryLevel = Math.min(100, Math.round(ibl));
      entry.batteryCharging = info.batteryCharging === true;
      entry.batteryAt = now;
    }
    entry.firstSeen = (existing && existing.firstSeen) || now;
    entry.lastSeen = now;
    entry.revoked = false;
    entry.revokedAt = existing ? existing.revokedAt : 0;
    entry.updated = now;
    var fresh = existing && !existing.revoked &&
      existing.name === entry.name &&
      existing.model === entry.model &&
      existing.platform === entry.platform &&
      existing.batteryLevel === entry.batteryLevel &&
      existing.batteryCharging === entry.batteryCharging &&
      now - existing.lastSeen >= 0 &&
      now - existing.lastSeen < FRESH_MS;
    if (fresh) {
      return { devices: list, status: 'registered',
               changed: false, entry: existing };
    }
    var out = list.filter(function (d) {
      return d.id !== entry.id;
    });
    out.push(entry);
    return { devices: out, status: 'registered',
             changed: true, entry: entry };
  }

  var ONLINE_MS = 10 * 60 * 1000;
  function isOnline(d, now) {
    if (!d || d.revoked) return false;
    var seen = Math.max(d.lastSeen || 0, d.batteryAt || 0);
    return seen > 0 && now - seen < ONLINE_MS;
  }
  // Libellé batterie : actuelle si en ligne, sinon dernière
  // reçue (la date est ajoutée par l'appelant, format local).
  function batteryLabel(d, now) {
    if (!d || typeof d.batteryLevel !== 'number') {
      return '🔋 Batterie inconnue (pas encore transmise)';
    }
    var pct = d.batteryLevel + ' %' +
      (d.batteryCharging ? ' · en charge ⚡' : '');
    return isOnline(d, now)
      ? '🟢 En ligne · 🔋 ' + pct
      : '⚪ Hors ligne · 🔋 Dernière batterie reçue : ' + pct;
  }

  var api = {
    normalizeDevice: normalizeDevice,
    parseRegistry: parseRegistry,
    serializeRegistry: serializeRegistry,
    mergeDevices: mergeDevices,
    findDevice: findDevice,
    revokeDevice: revokeDevice,
    upsertDevice: upsertDevice,
    isOnline: isOnline,
    batteryLabel: batteryLabel
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.PixelDevices = api;
})(typeof window !== 'undefined' ? window : globalThis);
