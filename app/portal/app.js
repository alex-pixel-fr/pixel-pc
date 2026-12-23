// Portail web du compte Pixel (aussi embarqué dans l'appli PC
// Mon Pixel, voir pixel-pc/).
// Connexion @ + mot de passe dans le navigateur, déchiffrement local
// (crypto.js, compatible Pixel Services), affichage par appli.
// Galerie/calendrier/contacts/notes/messages/Store : lecture seule
// (GET seulement). Documents/Tableur/Présentations : modifiables
// ici, rechiffrés dans le navigateur puis envoyés dans leur espace
// isolé (conflits dernier-écrivain, avertissement avant écrasement).
// Appareils : registre des appareils connectés (espace "appareils",
// devices.js), déconnexion = révocation rechiffrée après relecture
// et fusion par id.
// Rien n'est stocké par le portail web lui-même, sauf si Alex
// crée une clé d'accès : copie chiffrée des identifiants dans
// ce navigateur, déverrouillable seulement par la passkey
// (passkey.js). Recharger la page déconnecte. Le formulaire est
// sémantique (autocomplete username/current-password) pour que
// le navigateur puisse proposer, après une connexion réussie,
// d'enregistrer pseudo + mot de passe dans SON gestionnaire
// (Mots de passe sur iPhone) ; c'est alors le navigateur qui les
// garde, jamais cette page. Conséquence assumée :
// le navigateur courant ne s'enregistre PAS comme appareil (un id
// de session éphémère créerait un doublon à chaque visite, et un
// id persistant exigerait de stocker quelque chose). Seuls les
// appareils qui savent garder un id stable s'enregistrent : le
// téléphone (Pixel Services) et l'appli PC, qui injecte son id
// persistant via window.__PIXEL_PC__ (preload Electron, id gardé
// dans les données locales de l'appli, jamais le mot de passe).
(function () {
  'use strict';
  var C = window.PixelCompteCrypto;
  var D = window.PixelDevices;
  var P = window.PixelPasskey;
  // Identifiants de la session en cours, en mémoire seulement,
  // pour créer la clé d'accès après connexion. Effacés à la
  // déconnexion ; jamais envoyés ni stockés en clair.
  var currentCredentials = null;
  var session = null;
  var loaded = {}; // onglet -> true une fois chargé
  var TABS = ['galerie', 'calendrier', 'contacts', 'notes',
              'messages', 'documents', 'tableur', 'presentations',
              'store', 'appareils'];
  // Appli PC uniquement : infos de cet appareil injectées par le
  // preload Electron. Sur le web, __PIXEL_PC__ est absent.
  var pc = window.__PIXEL_PC__ || null;
  var pcDevice = pc && pc.device && pc.device.id ? pc.device : null;
  var pcRevokedAck = pcDevice
    ? Number(pcDevice.revokedAck) || 0 : 0;
  var revokeTimer = null;
  var passwordClearTimer = null;

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function parseJson(data) {
    try { return JSON.parse(data); } catch (e) { return null; }
  }
  function fmtDate(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return d.toLocaleDateString('fr-FR',
      { day: 'numeric', month: 'short', year: 'numeric' }) +
      ' · ' + d.toLocaleTimeString('fr-FR',
      { hour: '2-digit', minute: '2-digit' });
  }
  function syncInfo(panel, updated, label) {
    if (updated) {
      panel.appendChild(el('p', 'syncInfo',
        label + ' synchronisé le ' + fmtDate(updated) +
        ' · lecture seule, modifie depuis ton téléphone.'));
    }
  }
  function empty(panel, text) {
    var card = el('div', 'card empty', text);
    panel.appendChild(card);
  }
  function loading(panel) {
    panel.textContent = '';
    empty(panel, 'Chargement et déchiffrement…');
  }
  function failed(panel, e) {
    panel.textContent = '';
    empty(panel, 'Impossible de charger : ' +
      (e && e.message ? e.message : e));
  }

  // ---------- connexion ----------
  // Après une connexion réussie, laisser le navigateur proposer
  // l'enregistrement dans son gestionnaire de mots de passe :
  //  - Credential Management API quand elle existe (Chrome…) :
  //    PasswordCredential construit depuis le formulaire, stocké
  //    seulement après succès ;
  //  - sinon (Safari iPhone) : les heuristiques du navigateur
  //    lisent le formulaire sémantique (username/current-password)
  //    à la soumission puis au changement d'écran. On simule la
  //    navigation d'une page classique par pushState (#compte)
  //    et on ne vide le champ mot de passe qu'après un court
  //    délai, le temps que Safari capture les identifiants —
  //    l'effacer tout de suite empêchait la proposition.
  function offerCredentialSave(credential) {
    if (credential && navigator.credentials &&
        navigator.credentials.store) {
      try {
        var p = navigator.credentials.store(credential);
        if (p && p.catch) p.catch(function () { /* refusé */ });
      } catch (e) { /* gestionnaire indisponible */ }
    }
    try {
      if (window.history && history.pushState &&
          location.hash !== '#compte') {
        history.pushState({ pixelCompte: true }, '', '#compte');
      }
    } catch (e) { /* appli PC / contexte sans historique */ }
    if (passwordClearTimer) clearTimeout(passwordClearTimer);
    passwordClearTimer = setTimeout(function () {
      passwordClearTimer = null;
      var field = $('password');
      if (field) field.value = '';
    }, 2000);
  }

  function doLogin(pseudo, password, credential) {
    var btn = $('loginBtn'), err = $('loginError'),
        status = $('loginStatus');
    if (btn.disabled) return Promise.resolve(false);
    err.hidden = true;
    status.hidden = false;
    status.textContent = 'Dérivation de la clé et connexion…';
    btn.disabled = true;
    return C.login(pseudo, password)
      .then(function (s) {
        session = s;
        currentCredentials = { pseudo: s.pseudo,
          password: password };
        var shown = showPortal();
        if (credential) offerCredentialSave(credential);
        return shown.then(function () { return true; });
      }).catch(function (e) {
        // Échec : rien n'est proposé au gestionnaire, le mot de
        // passe reste dans le champ pour corriger et réessayer.
        err.textContent = e && e.message ? e.message : String(e);
        err.hidden = false;
        return false;
      }).then(function (ok) {
        status.hidden = true;
        btn.disabled = false;
        return ok;
      });
  }

  $('loginForm').addEventListener('submit', function (ev) {
    // Connexion 100 % locale : jamais de vraie soumission HTTP,
    // le mot de passe ne part pas vers le serveur du site.
    ev.preventDefault();
    var form = ev.currentTarget || $('loginForm');
    var credential = null;
    try {
      if (window.PasswordCredential && navigator.credentials &&
          navigator.credentials.store) {
        credential = new PasswordCredential(form);
      }
    } catch (e) { credential = null; }
    doLogin($('username').value, $('password').value, credential);
  });

  // ---------- clé d'accès (passkey, sans serveur) ----------
  // La passkey déverrouille une copie chiffrée des identifiants
  // gardée dans CE navigateur (passkey.js, secret PRF). Même
  // appareil / même navigateur uniquement, mot de passe jamais
  // envoyé, suppression possible ici et sur l'écran de connexion.
  function refreshPasskeyUi(message, isError) {
    var has = !!(P && P.hasPasskey());
    var supported = !!(P && P.supported());
    $('passkeyLogin').hidden = !has;
    $('passkeyCreateBtn').hidden = has;
    $('passkeyCreateBtn').disabled = !supported;
    $('passkeyRemoveBtn').hidden = !has;
    var status = $('passkeyStatus');
    status.className = isError ? 'error' : 'note';
    status.textContent = message || (!supported
      ? 'Non disponible dans ce navigateur. Sur iPhone : ' +
        'Safari à jour (iOS 18 ou plus récent) sur l\'adresse ' +
        'officielle du site. Ton mot de passe marche toujours.'
      : has
        ? 'Une clé d\'accès existe dans ce navigateur : tu ' +
          'peux te reconnecter avec Face ID, ton empreinte ou ' +
          'le code de l\'appareil.'
        : 'Aucune clé d\'accès dans ce navigateur pour le moment.');
  }

  $('passkeyLoginBtn').addEventListener('click', function () {
    var btn = $('passkeyLoginBtn'), err = $('loginError'),
        status = $('loginStatus');
    if (btn.disabled) return;
    btn.disabled = true;
    err.hidden = true;
    status.hidden = false;
    status.textContent = 'Déverrouillage avec ta clé d\'accès…';
    P.unlock().then(function (creds) {
      $('username').value = '@' + creds.pseudo;
      status.hidden = true;
      btn.disabled = false;
      return doLogin(creds.pseudo, creds.password, null);
    }).catch(function (e) {
      status.hidden = true;
      btn.disabled = false;
      err.textContent = e && e.message ? e.message : String(e);
      err.hidden = false;
    });
  });

  function removePasskeyUi() {
    if (!window.confirm('Supprimer la clé d\'accès de ce ' +
        'navigateur ? La copie chiffrée de tes identifiants ' +
        'sera effacée ici : il faudra ton mot de passe pour te ' +
        'reconnecter. La clé elle-même reste dans l\'appli ' +
        'Mots de passe de ton appareil tant que tu ne l\'y ' +
        'supprimes pas, mais elle ne pourra plus rien ' +
        'déverrouiller sur ce site.')) return;
    P.remove();
    refreshPasskeyUi('Clé d\'accès supprimée de ce navigateur ✓');
  }
  $('passkeyRemoveBtn').addEventListener('click', removePasskeyUi);
  $('passkeyRemoveLoginBtn').addEventListener('click',
    removePasskeyUi);

  $('passkeyCreateBtn').addEventListener('click', function () {
    var btn = $('passkeyCreateBtn');
    if (btn.disabled) return;
    if (!currentCredentials) {
      refreshPasskeyUi('Reconnecte-toi avec ton mot de passe, ' +
        'puis crée la clé d\'accès.', true);
      return;
    }
    btn.disabled = true;
    refreshPasskeyUi('Création de la clé d\'accès : valide ' +
      'avec Face ID, ton empreinte ou le code de l\'appareil. ' +
      'Une deuxième validation peut être demandée pour ' +
      'prouver que la clé déverrouille bien la copie locale…');
    P.create(currentCredentials.pseudo,
        currentCredentials.password)
      .then(function () {
        refreshPasskeyUi('Clé d\'accès créée ✓ La prochaine ' +
          'fois, « Se connecter avec la clé d\'accès » sur ' +
          'l\'écran de connexion, dans ce navigateur.');
      }).catch(function (e) {
        refreshPasskeyUi(e && e.message ? e.message : String(e),
          true);
      }).then(function () { btn.disabled = false; });
  });

  // Déconnexion locale (bouton, ou révocation de cet appareil PC
  // détectée dans le registre). message optionnel affiché sur
  // l'écran de connexion. Ne touche pas au registre serveur :
  // se déconnecter ici ne révoque pas l'appareil.
  function doLogout(message) {
    session = null;
    currentCredentials = null;
    loaded = {};
    devicesState = null;
    if (revokeTimer) {
      clearInterval(revokeTimer);
      revokeTimer = null;
    }
    setDrawer(false);
    showSecuriteHome();
    $('portal').hidden = true;
    $('loginCard').hidden = false;
    // Le pseudo reste (remplissage automatique), le mot de passe
    // est effacé du champ à la déconnexion.
    if (passwordClearTimer) {
      clearTimeout(passwordClearTimer);
      passwordClearTimer = null;
    }
    if ($('password')) $('password').value = '';
    try {
      if (window.history && history.replaceState &&
          location.hash === '#compte') {
        history.replaceState(null, '',
          location.pathname + location.search);
      }
    } catch (e) { /* contexte sans historique */ }
    office = {};
    TABS.forEach(function (t) { $('tab-' + t).textContent = ''; });
    refreshPasskeyUi();
    if (message) {
      var err = $('loginError');
      err.textContent = message;
      err.hidden = false;
    }
  }

  $('logoutBtn').addEventListener('click', function () {
    doLogout();
  });

  function showPortal() {
    $('loginCard').hidden = true;
    $('portal').hidden = false;
    $('profileName').textContent = '@' + session.pseudo;
    $('profilePseudo').textContent = '@' + session.pseudo;
    $('avatarLetter').textContent =
      session.pseudo.charAt(0).toUpperCase();
    $('avatar').hidden = true;
    $('avatarLetter').hidden = false;
    // Profil (nom, photo) en arrière-plan, sans bloquer l'affichage.
    C.fetchApp(session, 'profile').then(function (r) {
      if (!r) return;
      var p = parseJson(r.data);
      if (!p) return;
      if (p.name) $('profileName').textContent = p.name;
      if (p.avatarB64) {
        $('avatar').src = 'data:image/jpeg;base64,' + p.avatarB64;
        $('avatar').hidden = false;
        $('avatarLetter').hidden = true;
      }
    }).catch(function () { /* profil optionnel */ });
    // Appli PC : enregistrer cet appareil dans le registre et
    // vérifier qu'il n'a pas été révoqué (déconnexion locale si
    // oui). Sur le web : rien, le navigateur ne s'enregistre pas.
    if (pcDevice) watchPcBattery(); registerPcDevice();
    refreshPasskeyUi();
    selectTab('galerie');
    return Promise.resolve();
  }

  // Relit le registre, fusionne avec l'instantané connu, écrit
  // le résultat. Point d'entrée unique d'écriture du registre :
  // transform(devices) -> {devices, changed, …}. Si changed est
  // faux, rien n'est envoyé. Retourne le résultat de transform
  // augmenté de {devices, updated, chunks} après écriture.
  function writeRegistry(transform) {
    var snapshot = devicesState ? devicesState.devices : [];
    return C.fetchApp(session, 'appareils').then(function (r) {
      var fresh = D.parseRegistry(r ? r.data : null).devices;
      var merged = D.mergeDevices(snapshot, fresh);
      var result = transform(merged);
      result.devices = result.devices || merged;
      if (!result.changed) {
        devicesState = { devices: result.devices,
          updated: r ? r.updated : 0, chunks: r ? r.chunks : 0 };
        result.updated = devicesState.updated;
        return result;
      }
      var now = Date.now();
      return C.uploadApp(session, 'appareils',
          D.serializeRegistry(result.devices), now, undefined,
          r ? r.chunks : 0)
        .then(function (res) {
          devicesState = { devices: result.devices,
            updated: res.updated, chunks: res.chunks };
          result.updated = res.updated;
          return result;
        });
    });
  }

  // Cet appareil PC a été déconnecté depuis un autre appareil :
  // on acquitte la révocation localement (pour pouvoir se
  // reconnecter ensuite en connaissance de cause : la prochaine
  // connexion manuelle réinscrira l'appareil), puis déconnexion
  // locale immédiate.
  function pcRevoked(revokedAt) {
    pcRevokedAck = Math.max(pcRevokedAck, revokedAt || 0);
    if (pc && typeof pc.ackRevocation === 'function') {
      try { pc.ackRevocation(pcRevokedAck); } catch (e) { /* local */ }
    }
    doLogout('Cet appareil a été déconnecté depuis un autre ' +
      'appareil (onglet Appareils). Si c\'était toi, reconnecte-toi ' +
      'avec ton mot de passe : cet appareil sera de nouveau ' +
      'enregistré. Sinon, change ton mot de passe dans Pixel ' +
      'Services.');
  }

  // Enregistrement de l'appli PC après connexion + surveillance
  // de la révocation pendant que l'appli reste ouverte (toutes
  // les 5 minutes). Un échec réseau ne déconnecte jamais : seule
  // une révocation explicite lue dans le registre le fait.
  // Batterie de ce PC (Electron/Chrome : navigator.getBattery,
  // absent sur iPhone Safari) transmise avec l'enregistrement,
  // puis à chaque changement de niveau et toutes les 5 min.
  var pcBattery = null;
  function pcDeviceInfo() {
    var info = {};
    Object.keys(pcDevice).forEach(function (k) {
      info[k] = pcDevice[k];
    });
    if (pcBattery) {
      info.batteryLevel = pcBattery.level;
      info.batteryCharging = pcBattery.charging;
    }
    return info;
  }
  function watchPcBattery() {
    if (!pcDevice || !navigator.getBattery) return;
    navigator.getBattery().then(function (b) {
      function read() {
        pcBattery = {
          level: Math.round(b.level * 100),
          charging: b.charging === true
        };
      }
      read();
      registerPcDevice();
      b.addEventListener('levelchange', function () {
        read(); if (session) registerPcDevice();
      });
      b.addEventListener('chargingchange', function () {
        read(); if (session) registerPcDevice();
      });
    }).catch(function () { /* batterie illisible : sans */ });
  }

  function registerPcDevice() {
    var mine = session;
    writeRegistry(function (devices) {
      return D.upsertDevice(devices, pcDeviceInfo(), Date.now(),
        pcRevokedAck);
    }).then(function (result) {
      if (session !== mine) return;
      if (result.status === 'revoked') {
        pcRevoked(result.entry && result.entry.revokedAt);
        return;
      }
      // Onglet Appareils déjà ouvert avant la fin de
      // l'enregistrement : le rafraîchir pour y voir ce PC.
      if (loaded.appareils) renderDevices($('tab-appareils'));
      if (revokeTimer) clearInterval(revokeTimer);
      revokeTimer = setInterval(function () {
        checkPcRevocation(); registerPcDevice();
      }, 5 * 60 * 1000);
    }).catch(function () {
      // Registre injoignable : la session continue, l'appareil
      // s'enregistrera à la prochaine connexion. On surveille
      // quand même la révocation.
      if (session !== mine) return;
      if (revokeTimer) clearInterval(revokeTimer);
      revokeTimer = setInterval(function () {
        checkPcRevocation(); registerPcDevice();
      }, 5 * 60 * 1000);
    });
  }

  function checkPcRevocation() {
    if (!session || !pcDevice) return;
    var mine = session;
    C.fetchApp(session, 'appareils').then(function (r) {
      if (session !== mine || !r) return;
      var devices = D.parseRegistry(r.data).devices;
      var entry = D.findDevice(devices, pcDevice.id);
      if (entry && entry.revoked &&
          entry.revokedAt > pcRevokedAck) {
        pcRevoked(entry.revokedAt);
      }
    }).catch(function () { /* réseau : on réessaiera */ });
  }

  // ---------- menu hamburger + onglets ----------
  // Menu ☰ : toutes les applis une par une, puis Sécurité.
  // Sécurité ouvre une page à deux carrés (Clé d'accès /
  // Appareils) ; Appareils charge le registre existant.
  var TAB_TITLES = { galerie: 'Galerie', calendrier: 'Calendrier',
    contacts: 'Contacts', notes: 'Notes', messages: 'Messages',
    documents: 'Documents', tableur: 'Tableur',
    presentations: 'Présentations', store: 'Favoris Store',
    securite: 'Sécurité', appareils: 'Mes appareils' };

  function setDrawer(open) {
    $('drawer').classList.toggle('open', open);
    $('scrim').hidden = !open;
    $('menuBtn').setAttribute('aria-expanded',
      open ? 'true' : 'false');
  }
  $('menuBtn').addEventListener('click', function () {
    setDrawer(!$('drawer').classList.contains('open'));
  });
  $('scrim').addEventListener('click', function () {
    setDrawer(false);
  });

  function showSecuriteHome() {
    $('securiteHome').hidden = false;
    $('securiteCle').hidden = true;
    $('securiteAppareils').hidden = true;
    $('sectionTitle').textContent = 'Sécurité';
  }

  function selectTab(tab) {
    var buttons = $('tabs').querySelectorAll('.tab');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].classList.toggle('active',
        buttons[i].getAttribute('data-tab') === tab);
    }
    TABS.forEach(function (t) {
      $('tab-' + t).hidden = t !== tab;
    });
    $('tab-securite').hidden = tab !== 'securite';
    if (tab === 'securite') showSecuriteHome();
    else $('sectionTitle').textContent = TAB_TITLES[tab] || tab;
    setDrawer(false);
    if (tab !== 'securite' && !loaded[tab]) loadTab(tab);
  }

  $('tabs').addEventListener('click', function (ev) {
    var btn = ev.target.closest
      ? ev.target.closest('[data-tab]') : null;
    var tab = btn ? btn.getAttribute('data-tab')
      : ev.target.getAttribute('data-tab');
    if (!tab) return;
    selectTab(tab);
  });

  $('squareCle').addEventListener('click', function () {
    $('securiteHome').hidden = true;
    $('securiteCle').hidden = false;
    $('securiteAppareils').hidden = true;
    $('sectionTitle').textContent = "Clé d'accès";
    refreshPasskeyUi();
  });
  $('squareAppareils').addEventListener('click', function () {
    $('securiteHome').hidden = true;
    $('securiteCle').hidden = true;
    $('securiteAppareils').hidden = false;
    $('tab-appareils').hidden = false;
    $('sectionTitle').textContent = 'Mes appareils';
    if (!loaded.appareils) loadTab('appareils');
  });
  document.querySelectorAll('[data-back="securite"]')
    .forEach(function (b) {
      b.addEventListener('click', showSecuriteHome);
    });

  function loadTab(tab) {
    loaded[tab] = true;
    var panel = $('tab-' + tab);
    loading(panel);
    var loaders = {
      galerie: loadGallery, calendrier: loadCalendar,
      contacts: loadContacts, notes: loadNotes,
      messages: loadMessages, store: loadStore,
      appareils: loadDevices,
      documents: loadOffice('documents'),
      tableur: loadOffice('tableur'),
      presentations: loadOffice('presentations')
    };
    return loaders[tab](panel).catch(function (e) {
      loaded[tab] = false;
      failed(panel, e);
    });
  }

  // ---------- galerie ----------
  function loadGallery(panel) {
    var photos = [], latest = 0;
    var jobs = C.PHOTO_DRIVES.map(function (drive) {
      return C.fetchApp(session, drive).then(function (r) {
        if (!r) return;
        latest = Math.max(latest, r.updated || 0);
        var root = parseJson(r.data);
        var arr = root && root.photos;
        if (Array.isArray(arr)) photos = photos.concat(arr);
      });
    });
    return Promise.all(jobs).then(function () {
      panel.textContent = '';
      syncInfo(panel, latest, 'Galerie');
      if (!photos.length) {
        empty(panel, 'Aucune photo sauvegardée pour le moment. ' +
          'Active la sauvegarde dans Pixel Gallery sur ton ' +
          'téléphone, tes photos apparaîtront ici (copies ' +
          'réduites, chiffrées).');
        return;
      }
      var grid = el('div', 'gallery');
      photos.forEach(function (photo) {
        if (!photo || !photo.data) return;
        var fig = el('figure');
        var img = el('img');
        img.src = 'data:image/jpeg;base64,' + photo.data;
        img.alt = photo.name || 'Photo';
        img.loading = 'lazy';
        fig.appendChild(img);
        fig.appendChild(el('figcaption', null,
          photo.name || 'Photo'));
        fig.addEventListener('click', function () {
          $('lightboxImg').src = img.src;
          $('lightboxName').textContent = photo.name || '';
          $('lightbox').hidden = false;
        });
        grid.appendChild(fig);
      });
      panel.appendChild(grid);
    });
  }
  $('lightboxClose').addEventListener('click', function () {
    $('lightbox').hidden = true;
    $('lightboxImg').src = '';
  });
  $('lightbox').addEventListener('click', function (ev) {
    if (ev.target === $('lightbox')) $('lightboxClose').click();
  });

  // ---------- calendrier ----------
  function loadCalendar(panel) {
    return C.fetchApp(session, 'calendar').then(function (r) {
      panel.textContent = '';
      if (!r) {
        empty(panel, 'Aucun calendrier synchronisé pour le moment. ' +
          'Ouvre Pixel Calendar sur ton téléphone avec ton compte ' +
          'Pixel connecté, tes événements apparaîtront ici.');
        return;
      }
      syncInfo(panel, r.updated, 'Calendrier');
      var root = parseJson(r.data);
      var events = Array.isArray(root) ? root
        : (root && Array.isArray(root.events) ? root.events : []);
      var deleted = (root && root.deleted) || {};
      events = events.filter(function (e) {
        return e && !deleted[e.id];
      }).sort(function (a, b) {
        return String(a.date).localeCompare(String(b.date)) ||
          (a.start || 0) - (b.start || 0);
      });
      if (!events.length) {
        empty(panel, 'Aucun événement dans ton calendrier ' +
          'synchronisé.');
        return;
      }
      events.forEach(function (e) {
        var card = el('div', 'card event');
        var when = el('div', 'when');
        var d = e.date ? new Date(e.date + 'T00:00:00') : null;
        when.textContent = d && !isNaN(d)
          ? d.toLocaleDateString('fr-FR', { weekday: 'short',
              day: 'numeric', month: 'short', year: 'numeric' })
          : (e.date || '');
        if (!e.allDay && typeof e.start === 'number') {
          var hh = Math.floor(e.start / 60), mm = e.start % 60;
          when.textContent += ' · ' + hh + 'h' +
            ('0' + mm).slice(-2);
          if (typeof e.end === 'number' && e.end > e.start) {
            var eh = Math.floor(e.end / 60), em = e.end % 60;
            when.textContent += '–' + eh + 'h' + ('0' + em).slice(-2);
          }
        } else if (e.allDay) {
          when.textContent += ' · journée';
        }
        card.appendChild(when);
        var dot = el('span', 'dot');
        if (typeof e.color === 'number') {
          dot.style.background = '#' +
            ('000000' + (e.color & 0xffffff).toString(16)).slice(-6);
        } else {
          dot.style.background = 'var(--blue)';
        }
        card.appendChild(dot);
        var body = el('div');
        body.appendChild(el('h3', null, e.title || '(sans titre)'));
        if (e.desc) body.appendChild(el('p', null, e.desc));
        card.appendChild(body);
        panel.appendChild(card);
      });
    });
  }

  // ---------- contacts ----------
  function loadContacts(panel) {
    return C.fetchApp(session, 'contacts').then(function (r) {
      panel.textContent = '';
      var root = r && parseJson(r.data);
      var contacts = Array.isArray(root) ? root
        : (root && Array.isArray(root.contacts) ? root.contacts : []);
      if (!contacts.length) {
        empty(panel, 'Aucun contact synchronisé pour le moment. ' +
          'Ouvre Pixel Contacts sur ton téléphone avec ton compte ' +
          'Pixel connecté, tes contacts apparaîtront ici.');
        return;
      }
      syncInfo(panel, r.updated, 'Contacts');
      contacts.slice().sort(function (a, b) {
        return String(a.name || '').localeCompare(
          String(b.name || ''), 'fr');
      }).forEach(function (c) {
        var card = el('div', 'card');
        card.appendChild(el('h3', null, c.name || '(sans nom)'));
        var lines = [c.phone, c.email, c.pseudo ? '@' + c.pseudo : '']
          .filter(Boolean);
        if (lines.length) {
          card.appendChild(el('p', null, lines.join(' · ')));
        }
        panel.appendChild(card);
      });
    });
  }

  // ---------- notes ----------
  function loadNotes(panel) {
    return C.fetchApp(session, 'notes').then(function (r) {
      panel.textContent = '';
      if (!r) {
        empty(panel, 'Aucune note synchronisée pour le moment. ' +
          'Ouvre Pixel Notes sur ton téléphone avec ton compte ' +
          'Pixel connecté, tes notes apparaîtront ici.');
        return;
      }
      syncInfo(panel, r.updated, 'Notes');
      var root = parseJson(r.data);
      var notes = Array.isArray(root) ? root
        : (root && Array.isArray(root.notes) ? root.notes : []);
      var deleted = (root && root.deleted) || {};
      notes = notes.filter(function (n) {
        return n && !deleted[String(n.id)];
      }).sort(function (a, b) {
        return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
          (b.modified || 0) - (a.modified || 0);
      });
      if (!notes.length) {
        empty(panel, 'Aucune note dans ta sauvegarde synchronisée.');
        return;
      }
      notes.forEach(function (n) {
        var card = el('div', 'card noteCard');
        card.appendChild(el('h3', null,
          (n.pinned ? '📌 ' : '') + (n.title || '(sans titre)')));
        if (n.body) card.appendChild(el('p', null, n.body));
        (n.items || []).forEach(function (item) {
          card.appendChild(el('p',
            'check' + (item.checked ? ' done' : ''),
            (item.checked ? '☑ ' : '☐ ') + (item.text || '')));
        });
        if (n.modified) {
          card.appendChild(el('p', 'syncInfo',
            'Modifiée le ' + fmtDate(n.modified)));
        }
        panel.appendChild(card);
      });
    });
  }

  // ---------- messages ----------
  function loadMessages(panel) {
    return C.fetchApp(session, 'messages').then(function (r) {
      panel.textContent = '';
      if (!r) {
        empty(panel, 'Aucun historique de messages synchronisé ' +
          'pour le moment. Ouvre Pixel Messages sur ton téléphone ' +
          'avec ton compte Pixel connecté, tes discussions Wi-Fi ' +
          'apparaîtront ici.');
        return;
      }
      syncInfo(panel, r.updated, 'Historique');
      var root = parseJson(r.data);
      var convs = (root && root.convs) || [];
      var threads = (root && root.threads) || {};
      if (!convs.length) {
        empty(panel, 'Aucune discussion dans ton historique ' +
          'synchronisé.');
        return;
      }
      convs.slice().sort(function (a, b) {
        return (b.lastDate || 0) - (a.lastDate || 0);
      }).forEach(function (conv) {
        var card = el('div', 'card conv');
        var head = el('div', 'convHead');
        head.appendChild(el('span', 'who', '@' + conv.pseudo));
        head.appendChild(el('span', 'when',
          fmtDate(conv.lastDate)));
        card.appendChild(head);
        if (conv.lastBody) {
          card.appendChild(el('p', 'last', conv.lastBody));
        }
        var thread = el('div', 'thread');
        thread.hidden = true;
        card.appendChild(thread);
        card.addEventListener('click', function () {
          if (!thread.hidden) { thread.hidden = true; return; }
          if (!thread.childNodes.length) {
            var msgs = threads[conv.pseudo] || [];
            if (!msgs.length) {
              thread.appendChild(el('p', 'note',
                'Aucun message sauvegardé dans cette discussion.'));
            }
            msgs.forEach(function (m) {
              var bubble = el('div',
                'bubble' + (m.mine ? ' mine' : ''));
              var text = m.body || '';
              if (m.kind === 'photo' && !text) text = '📷 Photo';
              if (m.kind === 'voice' && !text) {
                text = '🎤 Message vocal' +
                  (m.dur ? ' · ' + m.dur + ' s' : '');
              }
              bubble.appendChild(document.createTextNode(text));
              var meta = fmtDate(m.date);
              if (m.mine) {
                meta += m.seen ? ' · Vu'
                  : m.delivered ? ' · Reçu'
                  : m.pending ? ' · Envoi…' : ' · Envoyé';
              }
              bubble.appendChild(el('span', 'meta', meta));
              thread.appendChild(bubble);
            });
          }
          thread.hidden = false;
        });
        panel.appendChild(card);
      });
      panel.appendChild(el('p', 'syncInfo',
        'Clique une discussion pour la lire. Les photos et vocaux ' +
        'des discussions restent sur ton téléphone ; ici, tu vois ' +
        'l\'historique texte sauvegardé.'));
    });
  }

  // ---------- favoris Store ----------
  function loadStore(panel) {
    return C.fetchApp(session, 'store').then(function (r) {
      panel.textContent = '';
      if (!r) {
        empty(panel, 'Aucune donnée Store synchronisée pour le ' +
          'moment. Ouvre Pixel Store sur ton téléphone avec ton ' +
          'compte Pixel connecté, tes favoris apparaîtront ici.');
        return;
      }
      syncInfo(panel, r.updated, 'Store');
      var root = parseJson(r.data) || {};
      var favs = Array.isArray(root.favorites) ? root.favorites : [];
      var recents = Array.isArray(root.recent_searches)
        ? root.recent_searches : [];
      var card = el('div', 'card');
      card.appendChild(el('h3', null,
        'Favoris (' + favs.length + ')'));
      if (favs.length) {
        var chips = el('div', 'chips');
        favs.forEach(function (f) {
          chips.appendChild(el('span', 'chip', String(f)));
        });
        card.appendChild(chips);
      } else {
        card.appendChild(el('p', 'note',
          'Aucun favori pour le moment.'));
      }
      panel.appendChild(card);
      if (recents.length) {
        var card2 = el('div', 'card');
        card2.appendChild(el('h3', null, 'Recherches récentes'));
        var chips2 = el('div', 'chips');
        recents.forEach(function (s) {
          chips2.appendChild(el('span', 'chip', String(s)));
        });
        card2.appendChild(chips2);
        panel.appendChild(card2);
      }
      if (typeof root.theme_dark === 'boolean') {
        panel.appendChild(el('p', 'syncInfo',
          'Thème du Store : ' + (root.theme_dark ? 'sombre' : 'clair') +
          '.'));
      }
    });
  }

  // ---------- appareils ----------
  // Registre chiffré dans l'espace isolé "appareils". Lecture +
  // révocation (Déconnecter) : relecture serveur, fusion par id
  // avec l'instantané affiché, puis écriture rechiffrée — on
  // n'écrase jamais un appareil enregistré entre-temps.
  var devicesState = null; // {devices, updated, chunks}

  var PLATFORM_LABELS = {
    android: 'Android', windows: 'Windows', win32: 'Windows',
    ios: 'iPhone / iPad', iphone: 'iPhone', macos: 'macOS',
    darwin: 'macOS', linux: 'Linux', web: 'Navigateur web'
  };
  function platformLabel(p) {
    var key = String(p || '').trim().toLowerCase();
    return PLATFORM_LABELS[key] || (p ? String(p) : 'Plateforme inconnue');
  }

  function loadDevices(panel) {
    return C.fetchApp(session, 'appareils').then(function (r) {
      var devices = D.parseRegistry(r ? r.data : null).devices;
      // Fusion avec l'instantané connu : un appareil vu à
      // l'instant (ex. cet appli PC juste enregistrée) ne doit
      // pas disparaître si la relecture est en retard.
      if (devicesState) {
        devices = D.mergeDevices(devicesState.devices, devices);
      }
      devicesState = { devices: devices,
        updated: r ? r.updated : 0, chunks: r ? r.chunks : 0 };
      renderDevices(panel);
    });
  }

  function renderDevices(panel, notice) {
    panel.textContent = '';
    var devices = devicesState ? devicesState.devices : [];
    panel.appendChild(el('p', 'syncInfo',
      (devicesState && devicesState.updated
        ? 'Registre synchronisé le ' +
          fmtDate(devicesState.updated) + '. '
        : '') +
      'Appareils connectés à ton compte Pixel. Déconnecter un ' +
      'appareil le révoque dans le registre chiffré : il se ' +
      'déconnectera à sa prochaine ouverture ou synchronisation. ' +
      'Ce n\'est pas instantané si l\'appareil est éteint, hors ' +
      'ligne ou si l\'appli reste fermée, et ça ne change pas ton ' +
      'mot de passe (quelqu\'un qui le connaît peut se ' +
      'reconnecter : dans ce cas, change-le dans Pixel ' +
      'Services).'));
    if (!pcDevice) {
      panel.appendChild(el('p', 'syncInfo',
        'Ce navigateur n\'apparaît pas dans la liste : le portail ' +
        'web ne stocke rien, il ne peut donc pas garder un ' +
        'identifiant d\'appareil stable. Le téléphone et l\'appli ' +
        'PC Mon Pixel, eux, s\'enregistrent.'));
    }
    var bar = el('div', 'officeBar');
    var reload = el('button', 'btn alt', 'Actualiser');
    reload.type = 'button';
    reload.addEventListener('click', function () {
      loading(panel);
      loadDevices(panel).catch(function (e) { failed(panel, e); });
    });
    bar.appendChild(reload);
    panel.appendChild(bar);
    if (notice) {
      panel.appendChild(el('p', notice.cls || 'success',
        notice.text));
    }
    if (!devices.length) {
      empty(panel, 'Aucun appareil enregistré pour le moment. ' +
        'Ton téléphone apparaîtra ici quand Pixel Services ' +
        'enregistrera cet appareil (les anciennes versions de ' +
        'Pixel Services ne le font pas encore : mets-la à jour ' +
        'puis ouvre-la avec ton compte connecté). L\'appli PC ' +
        'Mon Pixel s\'enregistre dès la connexion.');
      return;
    }
    devices.slice().sort(function (a, b) {
      return (a.revoked ? 1 : 0) - (b.revoked ? 1 : 0) ||
        (b.lastSeen || 0) - (a.lastSeen || 0);
    }).forEach(function (d) {
      var isMine = pcDevice && d.id === pcDevice.id;
      var card = el('div',
        'card device' + (d.revoked ? ' revoked' : ''));
      var main = el('div', 'officeItemMain');
      var title = d.name || d.model ||
        ('Appareil ' + String(d.id).slice(0, 8));
      var head = el('h3', null, title);
      if (isMine) {
        head.appendChild(el('span', 'badge', 'Cet appareil'));
      }
      if (d.revoked) {
        head.appendChild(el('span', 'badge revokedBadge',
          'Déconnecté'));
      }
      main.appendChild(head);
      var sub = platformLabel(d.platform);
      if (d.model && d.model !== title) sub += ' · ' + d.model;
      main.appendChild(el('p', 'note', sub));
      var battLine = D.batteryLabel(d, Date.now());
      if (typeof d.batteryLevel === 'number' &&
          !D.isOnline(d, Date.now()) && d.batteryAt) {
        battLine += ' · ' + fmtDate(d.batteryAt);
      }
      main.appendChild(el('p', 'note batteryLine', battLine));
      main.appendChild(el('p', 'note',
        'Première activité : ' +
        (d.firstSeen ? fmtDate(d.firstSeen) : 'inconnue') +
        ' · Dernière activité : ' +
        (d.lastSeen ? fmtDate(d.lastSeen) : 'inconnue')));
      if (d.revoked) {
        main.appendChild(el('p', 'note',
          'Déconnecté le ' +
          (d.revokedAt ? fmtDate(d.revokedAt) : '(date inconnue)') +
          ' : il se déconnectera à sa prochaine ouverture ou ' +
          'synchronisation, s\'il ne l\'a pas déjà fait.'));
      }
      card.appendChild(main);
      if (!d.revoked) {
        var btn = el('button', 'btn alt danger', 'Déconnecter');
        btn.type = 'button';
        btn.addEventListener('click', function () {
          revokeDeviceUi(panel, d, btn);
        });
        card.appendChild(btn);
      }
      panel.appendChild(card);
    });
  }

  function revokeDeviceUi(panel, device, btn) {
    var isMine = pcDevice && device.id === pcDevice.id;
    var name = device.name || device.model ||
      ('Appareil ' + String(device.id).slice(0, 8));
    var text = 'Déconnecter « ' + name + ' » (' +
      platformLabel(device.platform) + ') de ton compte Pixel ?\n\n' +
      'La déconnexion prendra effet à la prochaine ouverture ou ' +
      'synchronisation de cet appareil : ce n\'est pas instantané ' +
      's\'il est éteint, hors ligne ou si l\'appli reste fermée. ' +
      'Ton mot de passe ne change pas.';
    if (isMine) {
      text += '\n\nC\'est cet appareil : tu seras déconnecté ici ' +
        'tout de suite après.';
    }
    if (!window.confirm(text)) return;
    btn.disabled = true;
    btn.textContent = 'Déconnexion…';
    writeRegistry(function (devices) {
      return D.revokeDevice(devices, device.id, Date.now());
    }).then(function (result) {
      if (!result.changed) {
        renderDevices(panel, { cls: 'note',
          text: '« ' + name + ' » était déjà déconnecté (ou ' +
            'n\'est plus dans le registre) : rien à faire.' });
        return;
      }
      if (isMine) {
        // Révocation de soi-même depuis l'appli PC : acquitter
        // puis déconnexion locale, comme une révocation reçue.
        var entry = D.findDevice(result.devices, device.id);
        pcRevoked(entry && entry.revokedAt);
        return;
      }
      renderDevices(panel, { cls: 'success',
        text: '« ' + name + ' » déconnecté ✓ Il se déconnectera ' +
          'à sa prochaine ouverture ou synchronisation (pas ' +
          'instantané s\'il est éteint ou hors ligne).' });
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = 'Déconnecter';
      renderDevices(panel, { cls: 'error',
        text: 'Échec de la déconnexion : ' +
          (e && e.message ? e.message : e) +
          ' L\'appareil n\'a pas été déconnecté, réessaie.' });
    });
  }

  // ---------- Documents / Tableur / Présentations (modifiables) --
  // Seuls onglets modifiables sur le web. Écriture rechiffrée dans
  // le navigateur (crypto.js uploadApp, espaces isolés), conflits
  // dernier-écrivain : on vérifie la version serveur avant chaque
  // enregistrement et on avertit avant d'écraser.
  var O = window.PixelOffice;
  var OFFICE = {
    documents: { label: 'Documents', singular: 'document',
      nouveau: 'Nouveau document',
      empty: 'Aucun document pour le moment. Crée-en un ici, ou ' +
        'depuis Pixel Documents sur ton téléphone : il apparaîtra ' +
        'des deux côtés après synchronisation.' },
    tableur: { label: 'Tableur', singular: 'tableur',
      nouveau: 'Nouveau tableur',
      empty: 'Aucun tableur pour le moment. Crée-en un ici, ou ' +
        'depuis Pixel Tableur sur ton téléphone : il apparaîtra ' +
        'des deux côtés après synchronisation.' },
    presentations: { label: 'Présentations',
      singular: 'présentation', nouveau: 'Nouvelle présentation',
      empty: 'Aucune présentation pour le moment. Crée-en une ' +
        'ici, ou depuis Pixel Présentations sur ton téléphone : ' +
        'elle apparaîtra des deux côtés après synchronisation.' }
  };
  var office = {}; // kind -> {state, serverUpdated, chunks, warned}

  function loadOffice(kind) {
    return function (panel) {
      return C.fetchApp(session, kind).then(function (r) {
        var state;
        try {
          state = O.parseSpace(kind, r ? r.data : null);
        } catch (e) {
          panel.textContent = '';
          empty(panel, 'Données ' + OFFICE[kind].label +
            ' illisibles ici (' + e.message + '). Rien n\'a été ' +
            'modifié : ouvre l\'appli sur ton téléphone pour ' +
            'vérifier.');
          return;
        }
        office[kind] = { state: state,
          serverUpdated: r ? r.updated : 0,
          chunks: r ? r.chunks : 0, warned: false };
        renderOfficeList(panel, kind);
      });
    };
  }

  function officeNote(panel, kind) {
    var o = office[kind];
    var txt = o.serverUpdated
      ? OFFICE[kind].label + ' synchronisé le ' +
        fmtDate(o.serverUpdated) + '. '
      : 'Rien de synchronisé pour le moment. ';
    txt += 'Modifiable ici : l\'enregistrement rechiffre dans ton ' +
      'navigateur (ton mot de passe n\'est jamais envoyé) et se ' +
      'synchronisera sur ton téléphone. En cas de modification ' +
      'des deux côtés, la dernière enregistrée gagne.';
    panel.appendChild(el('p', 'syncInfo', txt));
  }

  function renderOfficeList(panel, kind) {
    panel.textContent = '';
    officeNote(panel, kind);
    var bar = el('div', 'officeBar');
    var add = el('button', 'btn', '+ ' + OFFICE[kind].nouveau);
    add.type = 'button';
    add.addEventListener('click', function () {
      var item = { id: O.newId(), title: OFFICE[kind].nouveau,
                   updated: 0 };
      if (kind === 'documents') { item.html = ''; item.body = ''; }
      if (kind === 'tableur') item.cells = {};
      if (kind === 'presentations') {
        item.slides = [{ title: '', text: '' }];
      }
      renderOfficeEditor(panel, kind, item, true);
    });
    bar.appendChild(add);
    var reload = el('button', 'btn alt', 'Recharger');
    reload.type = 'button';
    reload.addEventListener('click', function () {
      loading(panel);
      loadOffice(kind)(panel).catch(function (e) {
        failed(panel, e);
      });
    });
    bar.appendChild(reload);
    panel.appendChild(bar);
    var items = office[kind].state.items.slice().sort(
      function (a, b) { return (b.updated || 0) - (a.updated || 0); });
    if (!items.length) {
      empty(panel, OFFICE[kind].empty);
      return;
    }
    items.forEach(function (item) {
      var card = el('div', 'card officeItem');
      var main = el('div', 'officeItemMain');
      main.appendChild(el('h3', null, item.title || '(sans titre)'));
      var sub = item.updated
        ? 'Modifié le ' + fmtDate(item.updated) : '';
      if (kind === 'presentations') {
        sub += (sub ? ' · ' : '') + (item.slides || []).length +
          ' diapo(s)';
      }
      if (sub) main.appendChild(el('p', 'note', sub));
      card.appendChild(main);
      var open = el('button', 'btn alt', 'Ouvrir');
      open.type = 'button';
      open.addEventListener('click', function () {
        renderOfficeEditor(panel, kind,
          JSON.parse(JSON.stringify(item)), false);
      });
      card.appendChild(open);
      var del = el('button', 'btn alt danger', 'Supprimer');
      del.type = 'button';
      del.addEventListener('click', function () {
        deleteOfficeItem(panel, kind, item);
      });
      card.appendChild(del);
      panel.appendChild(card);
    });
  }

  function cloneState(kind) {
    return JSON.parse(JSON.stringify(office[kind].state));
  }

  // Enregistre un état candidat. Vérifie d'abord la version
  // serveur : si elle a changé depuis le chargement (modification
  // sur le téléphone entre-temps), avertissement explicite avant
  // d'écraser. Premier enregistrement de la session : même
  // avertissement dernier-écrivain. Retourne une promesse booléen.
  function saveOffice(panel, kind, candidate, status, opts) {
    opts = opts || {};
    var o = office[kind];
    status.className = 'note';
    status.textContent = 'Vérification de la version serveur…';
    return C.fetchApp(session, kind).then(function (r) {
      var remoteUpdated = r ? r.updated : 0;
      var remoteChunks = r ? r.chunks : 0;
      var conflict = remoteUpdated > o.serverUpdated;
      if (conflict && !opts.confirmed) {
        if (!window.confirm('Attention : ' + OFFICE[kind].label +
            ' a été modifié sur le serveur depuis l\'ouverture ' +
            'de cette page (sans doute sur ton téléphone, le ' +
            fmtDate(remoteUpdated) + '). Enregistrer ici ' +
            'écrasera cette version : la dernière enregistrée ' +
            'gagne. Écraser quand même ?')) {
          status.className = 'error';
          status.textContent = 'Enregistrement annulé pour ne ' +
            'pas écraser la version du téléphone. Tes ' +
            'modifications sont toujours affichées ici ; ' +
            '« Recharger » dans la liste récupère la version ' +
            'du serveur.';
          return false;
        }
      } else if (!o.warned && !opts.confirmed) {
        if (!window.confirm('Enregistrer ' +
            OFFICE[kind].label + ' depuis le web ? Le contenu ' +
            'sera rechiffré dans ton navigateur puis envoyé à ' +
            'ton espace de synchronisation. Si tu modifies en ' +
            'même temps sur ton téléphone, la dernière version ' +
            'enregistrée gagne et l\'autre est perdue.')) {
          status.textContent = 'Enregistrement annulé. Tes ' +
            'modifications sont toujours affichées ici.';
          return false;
        }
      }
      o.warned = true;
      status.textContent = 'Chiffrement et envoi…';
      var now = Date.now();
      return C.uploadApp(session, kind,
          O.serializeSpace(candidate), now, undefined,
          remoteChunks)
        .then(function (res) {
          o.state = candidate;
          o.serverUpdated = res.updated;
          o.chunks = res.chunks;
          status.className = 'success';
          status.textContent = 'Enregistré le ' + fmtDate(now) +
            ' ✓ Chiffré et envoyé : il se synchronisera sur ' +
            'ton téléphone.';
          return true;
        });
    }).catch(function (e) {
      status.className = 'error';
      status.textContent = 'Échec de l\'enregistrement : ' +
        (e && e.message ? e.message : e) +
        ' Tes modifications sont toujours affichées ici, ' +
        'réessaie quand la connexion va mieux.';
      return false;
    });
  }

  function deleteOfficeItem(panel, kind, item) {
    if (!window.confirm('Supprimer « ' +
        (item.title || '(sans titre)') + ' » ? La suppression ' +
        'sera synchronisée sur ton téléphone (dernière version ' +
        'enregistrée gagne en cas de conflit).')) return;
    var candidate = cloneState(kind);
    candidate.items = candidate.items.filter(function (it) {
      return it.id !== item.id;
    });
    candidate.deleted[item.id] = Date.now();
    var status = el('p', 'note');
    panel.appendChild(status);
    saveOffice(panel, kind, candidate, status,
      { confirmed: true }).then(function (ok) {
        if (ok) {
          renderOfficeList(panel, kind);
          panel.insertBefore(el('p', 'success',
            'Supprimé et synchronisé ✓'), panel.firstChild);
        }
      });
  }

  function renderOfficeEditor(panel, kind, draft, isNew) {
    panel.textContent = '';
    var dirty = isNew;
    var bar = el('div', 'officeBar');
    var back = el('button', 'btn alt', '← Liste');
    back.type = 'button';
    back.addEventListener('click', function () {
      if (dirty && !window.confirm('Modifications non ' +
          'enregistrées : quitter sans enregistrer ?')) return;
      renderOfficeList(panel, kind);
    });
    bar.appendChild(back);
    var save = el('button', 'btn', 'Enregistrer');
    save.type = 'button';
    bar.appendChild(save);
    if (!isNew) {
      var del = el('button', 'btn alt danger', 'Supprimer');
      del.type = 'button';
      del.addEventListener('click', function () {
        deleteOfficeItem(panel, kind, draft);
      });
      bar.appendChild(del);
    }
    var dirtyTag = el('span', 'note', '');
    bar.appendChild(dirtyTag);
    panel.appendChild(bar);
    function markDirty() {
      dirty = true;
      dirtyTag.textContent = 'Modifications non enregistrées';
    }
    if (dirty) markDirty();

    var title = el('input', 'officeTitle');
    title.type = 'text';
    title.value = draft.title || '';
    title.placeholder = 'Titre';
    title.setAttribute('aria-label', 'Titre');
    title.addEventListener('input', function () {
      draft.title = title.value;
      markDirty();
    });
    panel.appendChild(title);

    var collect = null;
    if (kind === 'documents') {
      collect = buildDocEditor(panel, draft, markDirty);
    } else if (kind === 'tableur') {
      collect = buildSheetEditor(panel, draft, markDirty);
    } else {
      collect = buildSlidesEditor(panel, draft, markDirty);
    }

    var status = el('p', 'note');
    panel.appendChild(status);
    panel.appendChild(el('p', 'syncInfo',
      'Enregistrement chiffré dans ton navigateur, mot de passe ' +
      'jamais envoyé ni stocké. Conflit téléphone/web : la ' +
      'dernière version enregistrée gagne.'));

    save.addEventListener('click', function () {
      collect();
      draft.title = title.value.trim() || '(sans titre)';
      var candidate = cloneState(kind);
      var clean = JSON.parse(JSON.stringify(draft));
      Object.keys(clean).forEach(function (k) {
        if (k.charAt(0) === '_') delete clean[k];
      });
      clean.updated = Date.now();
      var found = false;
      candidate.items = candidate.items.map(function (it) {
        if (it.id === clean.id) { found = true; return clean; }
        return it;
      });
      if (!found) candidate.items.push(clean);
      delete candidate.deleted[clean.id];
      save.disabled = true;
      saveOffice(panel, kind, candidate, status).then(
        function (ok) {
          save.disabled = false;
          if (ok) {
            dirty = false;
            dirtyTag.textContent = '';
            draft.updated = clean.updated;
          }
        });
    });
  }

  // ----- éditeur documents : texte riche simple -----
  var DOC_TAGS = { B: 1, STRONG: 1, I: 1, EM: 1, U: 1, H1: 1,
    H2: 1, H3: 1, P: 1, BR: 1, UL: 1, OL: 1, LI: 1, DIV: 1,
    SPAN: 1, BLOCKQUOTE: 1 };
  function sanitizeHtml(html) {
    var doc = new DOMParser().parseFromString(
      String(html || ''), 'text/html');
    (function walk(node) {
      var child = node.firstChild;
      while (child) {
        var next = child.nextSibling;
        if (child.nodeType === 1) {
          if (!DOC_TAGS[child.tagName]) {
            // Balise inconnue/dangereuse : on garde le texte,
            // jamais le balisage (script, img, liens…).
            var text = document.createTextNode(
              child.textContent || '');
            node.replaceChild(text, child);
          } else {
            while (child.attributes.length) {
              child.removeAttribute(child.attributes[0].name);
            }
            walk(child);
          }
        } else if (child.nodeType !== 3) {
          node.removeChild(child);
        }
        child = next;
      }
    })(doc.body);
    return doc.body.innerHTML;
  }
  function plainToHtml(text) {
    return String(text || '').split(/\n{2,}/).map(function (p) {
      var d = el('div', null, p);
      return '<p>' + d.innerHTML.replace(/\n/g, '<br>') + '</p>';
    }).join('') || '<p></p>';
  }
  function buildDocEditor(panel, draft, markDirty) {
    var tools = el('div', 'officeBar docTools');
    [['Gras', 'bold'], ['Italique', 'italic'],
     ['Souligné', 'underline']].forEach(function (t) {
      var b = el('button', 'btn alt', t[0]);
      b.type = 'button';
      b.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        document.execCommand(t[1], false, null);
        markDirty();
      });
      tools.appendChild(b);
    });
    [['Titre', 'H2'], ['Paragraphe', 'P']].forEach(function (t) {
      var b = el('button', 'btn alt', t[0]);
      b.type = 'button';
      b.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        document.execCommand('formatBlock', false, t[1]);
        markDirty();
      });
      tools.appendChild(b);
    });
    var list = el('button', 'btn alt', 'Liste');
    list.type = 'button';
    list.addEventListener('mousedown', function (ev) {
      ev.preventDefault();
      document.execCommand('insertUnorderedList', false, null);
      markDirty();
    });
    tools.appendChild(list);
    panel.appendChild(tools);
    var body = el('div', 'card docBody');
    body.contentEditable = 'true';
    body.setAttribute('aria-label', 'Texte du document');
    body.innerHTML = draft.html
      ? sanitizeHtml(draft.html) : plainToHtml(draft.body);
    body.addEventListener('input', markDirty);
    panel.appendChild(body);
    return function collect() {
      draft.html = sanitizeHtml(body.innerHTML);
      draft.body = body.innerText.replace(/\n{3,}/g, '\n\n').trim();
    };
  }

  // ----- éditeur tableur : grille + formules -----
  function buildSheetEditor(panel, draft, markDirty) {
    draft.cells = draft.cells || {};
    var cols = 10, rows = 20;
    Object.keys(draft.cells).forEach(function (ref) {
      var p = O.parseRef(ref);
      if (p) {
        cols = Math.max(cols, p.col);
        rows = Math.max(rows, p.row);
      }
    });
    var formulaBar = el('p', 'note formulaBar',
      'Clique une cellule. Formules : =A1+B2, =SOMME(A1:B5), ' +
      '=MOYENNE(A1;A2) (SUM/AVERAGE acceptés aussi).');
    panel.appendChild(formulaBar);
    var wrap = el('div', 'sheetWrap');
    panel.appendChild(wrap);
    var inputs = {}; // ref -> input
    function refresh(exceptRef) {
      Object.keys(inputs).forEach(function (ref) {
        if (ref === exceptRef) return;
        inputs[ref].value =
          O.formatValue(O.evalCell(draft.cells, ref));
      });
    }
    function render() {
      wrap.textContent = '';
      inputs = {};
      var table = el('table', 'sheet');
      var head = el('tr');
      head.appendChild(el('th', null, ''));
      for (var c = 1; c <= cols; c++) {
        head.appendChild(el('th', null, O.colName(c)));
      }
      table.appendChild(head);
      for (var r = 1; r <= rows; r++) {
        var tr = el('tr');
        tr.appendChild(el('th', null, String(r)));
        for (var c2 = 1; c2 <= cols; c2++) {
          var ref = O.colName(c2) + r;
          var td = el('td');
          var input = el('input', 'cell');
          input.type = 'text';
          input.dataset.ref = ref;
          input.setAttribute('aria-label', 'Cellule ' + ref);
          input.value =
            O.formatValue(O.evalCell(draft.cells, ref));
          (function (input, ref) {
            input.addEventListener('focus', function () {
              input.value = draft.cells[ref] || '';
              formulaBar.textContent = ref + ' : ' +
                (draft.cells[ref] || '(vide)');
            });
            input.addEventListener('input', markDirty);
            input.addEventListener('blur', function () {
              var v = input.value.trim();
              if (v) draft.cells[ref] = v;
              else delete draft.cells[ref];
              input.value =
                O.formatValue(O.evalCell(draft.cells, ref));
              refresh(ref);
            });
            input.addEventListener('keydown', function (ev) {
              if (ev.key === 'Enter') input.blur();
            });
          })(input, ref);
          inputs[ref] = input;
          td.appendChild(input);
          tr.appendChild(td);
        }
        table.appendChild(tr);
      }
      wrap.appendChild(table);
    }
    render();
    var bar = el('div', 'officeBar');
    var addRow = el('button', 'btn alt', '+ 10 lignes');
    addRow.type = 'button';
    addRow.addEventListener('click', function () {
      rows += 10; render();
    });
    bar.appendChild(addRow);
    var addCol = el('button', 'btn alt', '+ 5 colonnes');
    addCol.type = 'button';
    addCol.addEventListener('click', function () {
      cols += 5; render();
    });
    bar.appendChild(addCol);
    panel.appendChild(bar);
    return function collect() { /* cellules déjà dans draft */ };
  }

  // ----- éditeur présentations : diapos titre + texte -----
  function buildSlidesEditor(panel, draft, markDirty) {
    draft.slides = draft.slides && draft.slides.length
      ? draft.slides : [{ title: '', text: '' }];
    var wrap = el('div', 'slides');
    panel.appendChild(wrap);
    function render() {
      wrap.textContent = '';
      draft.slides.forEach(function (slide, i) {
        var card = el('div', 'card slide');
        var head = el('div', 'officeBar');
        head.appendChild(el('strong', null, 'Diapo ' + (i + 1)));
        [['↑', -1], ['↓', 1]].forEach(function (mv) {
          var b = el('button', 'btn alt', mv[0]);
          b.type = 'button';
          b.setAttribute('aria-label',
            mv[1] < 0 ? 'Monter la diapo' : 'Descendre la diapo');
          b.addEventListener('click', function () {
            var j = i + mv[1];
            if (j < 0 || j >= draft.slides.length) return;
            var tmp = draft.slides[i];
            draft.slides[i] = draft.slides[j];
            draft.slides[j] = tmp;
            markDirty();
            render();
          });
          head.appendChild(b);
        });
        var del = el('button', 'btn alt danger',
          'Supprimer la diapo');
        del.type = 'button';
        del.addEventListener('click', function () {
          draft.slides.splice(i, 1);
          if (!draft.slides.length) {
            draft.slides.push({ title: '', text: '' });
          }
          markDirty();
          render();
        });
        head.appendChild(del);
        card.appendChild(head);
        var t = el('input', 'slideTitle');
        t.type = 'text';
        t.placeholder = 'Titre de la diapo';
        t.value = slide.title || '';
        t.addEventListener('input', function () {
          slide.title = t.value;
          markDirty();
        });
        card.appendChild(t);
        var txt = el('textarea', 'slideText');
        txt.rows = 5;
        txt.placeholder = 'Texte de la diapo';
        txt.value = slide.text || '';
        txt.addEventListener('input', function () {
          slide.text = txt.value;
          markDirty();
        });
        card.appendChild(txt);
        wrap.appendChild(card);
      });
    }
    render();
    var add = el('button', 'btn alt', '+ Ajouter une diapo');
    add.type = 'button';
    add.addEventListener('click', function () {
      draft.slides.push({ title: '', text: '' });
      markDirty();
      render();
    });
    panel.appendChild(add);
    return function collect() { /* diapos déjà dans draft */ };
  }
  refreshPasskeyUi();
})();
