'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { Engine } = require('./src/engine');

// نسخة واحدة فقط من البرنامج
if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let engine = null;

function push(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1060, height: 720, minWidth: 900, minHeight: 620,
    backgroundColor: '#0C0D10', title: 'برق', show: false, autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false
    }
  });
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => win.flashFrame(false));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // الواجهة محلية فقط: لا فتح نوافذ ولا انتقال لأي رابط
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => { win = null; });
}

/** يسمح بفتح الملفات من مجلد برق فقط، لا أي مسار تعسفي. */
function insideDownloads(p) {
  if (typeof p !== 'string') return false;
  const root = path.resolve(engine.downloadDir) + path.sep;
  return path.resolve(p).startsWith(root);
}

function statFiles(paths) {
  const out = [];
  (Array.isArray(paths) ? paths : []).forEach((p) => {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) out.push({ path: p, name: path.basename(p), size: st.size });
    } catch (_) { /* تجاهل */ }
  });
  return out;
}

function wireIpc() {
  ipcMain.handle('state:get', () => engine.getState());
  ipcMain.handle('peers:refresh', () => engine.refresh());
  ipcMain.handle('files:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'اختر الملفات', properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : statFiles(r.filePaths);
  });
  ipcMain.handle('files:stat', (_e, paths) => statFiles(paths));
  ipcMain.handle('send', async (_e, req) => {
    try {
      await engine.send(String(req.peerId), (req.paths || []).map(String));
      return { ok: true };
    } catch (e) { return { error: e.message }; }
  });
  ipcMain.handle('cancel', () => engine.cancel());
  ipcMain.handle('transfer:dismiss', () => engine.dismissTransfer());
  ipcMain.handle('name:set', (_e, name) => engine.setName(String(name)));
  ipcMain.handle('offer:respond', (_e, r) => engine.respondOffer(String(r.id), !!r.accept, !!r.trust));
  ipcMain.handle('received:list', () => engine.listReceived());
  ipcMain.handle('received:open', (_e, p) => { if (insideDownloads(p)) return shell.openPath(p); return 'مسار غير مسموح'; });
  ipcMain.handle('received:reveal', (_e, p) => { if (insideDownloads(p)) shell.showItemInFolder(p); });
  ipcMain.handle('folder:open', () => shell.openPath(engine.downloadDir));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (engine) engine.stop(); });

app.setAppUserModelId('sa.barq.desktop');

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  engine = new Engine({
    configDir: app.getPath('userData'),
    downloadDir: path.join(app.getPath('downloads'), 'Barq')
  });
  wireIpc();
  ['peers', 'offer', 'offer-closed', 'transfer', 'received'].forEach((ev) => engine.on(ev, (p) => push(ev, p)));
  // طلب إرسال وارد والنافذة مصغّرة أو خلفية: نُظهرها ونومض أيقونة شريط المهام
  engine.on('offer', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    if (!win.isFocused()) win.flashFrame(true);
  });
  try {
    await engine.start();
  } catch (e) {
    dialog.showErrorBox('برق', 'تعذّر تشغيل خدمة الشبكة: ' + e.message);
  }
  // العناوين قد تتغير عند تبديل الشبكة
  setInterval(() => push('self', engine.self()), 5000).unref();
  createWindow();
});
