// Mon Pixel — appli PC Windows (Electron).
// Réutilise telles quelles les pages du portail web du compte
// Pixel (app/portal/, copiées depuis ../pixel-compte-site par
// sync-portal.js) : même connexion @ + mot de passe, même
// chiffrement local, mêmes onglets dont Appareils.
// Différence avec le web : cet appareil s'enregistre dans le
// registre des appareils. Son id persistant (device-store.js,
// dossier de données de l'appli) est injecté dans la page par
// preload.js sous window.__PIXEL_PC__ ; app.js fait le reste
// (enregistrement après connexion, vérification de la
// révocation, déconnexion locale si révoqué).
// Le mot de passe n'est ni stocké ni vu par ce processus :
// il reste dans la page, comme sur le web.
'use strict';
const { app, BrowserWindow, ipcMain, shell, session, dialog } = require('electron');
const os = require('os');
const path = require('path');
const deviceStore = require('./device-store');

app.setName('Mon Pixel');

const PLATFORMS = { win32: 'windows', darwin: 'macos',
                    linux: 'linux' };

function deviceInfo() {
  const stored = deviceStore.loadOrCreate(app.getPath('userData'));
  const platform = PLATFORMS[process.platform] || process.platform;
  let model = '';
  if (process.platform === 'win32') {
    model = 'Windows ' + os.release();
  } else {
    model = os.type() + ' ' + os.release();
  }
  return {
    id: stored.id,
    name: os.hostname() || 'Mon PC',
    model: model,
    platform: platform,
    version: app.getVersion(),
    revokedAck: stored.revokedAck
  };
}

// Le preload demande l'identité de l'appareil avant le
// chargement de la page (sendSync : la page doit connaître son
// id dès la connexion), et acquitte une révocation quand app.js
// déconnecte localement cet appareil.
ipcMain.on('pixel-pc:device-info', (event) => {
  event.returnValue = deviceInfo();
});
ipcMain.on('pixel-pc:ack-revocation', (event, revokedAt) => {
  event.returnValue = deviceStore.ackRevocation(
    app.getPath('userData'), revokedAt);
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'Mon Pixel',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#0b1020',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      nodeIntegrationInSubFrames: true
    }
  });
  win.loadFile(path.join(__dirname, 'app', 'shell.html'));

  // Les liens externes (Pixel Services, Pixel Messages…) ouvrent
  // le navigateur du PC ; la fenêtre reste sur le portail local.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-frame-navigate', (event) => {
    const url = event.url || '';
    if (url && !url.startsWith('file://') && !url.startsWith('about:')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  return win;
}

// Une seule instance : relancer l'appli ramène la fenêtre.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    // Micro (appels Messages) + notifications, uniquement pour nos pages locales.
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
      const local = wc.getURL().startsWith('file://');
      cb(local && ['media','notifications','microphone','camera'].includes(permission));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission) =>
      !!wc && wc.getURL().startsWith('file://') &&
      ['media','notifications','microphone','camera'].includes(permission));
    // Téléchargements (photos/fichiers exportés) : boîte Enregistrer sous.
    session.defaultSession.on('will-download', (event, item) => {
      const target = dialog.showSaveDialogSync({
        defaultPath: path.join(app.getPath('downloads'), item.getFilename())});
      if (target) item.setSavePath(target); else item.cancel();
    });
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
