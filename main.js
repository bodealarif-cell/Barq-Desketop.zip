'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage, Notification, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const { Engine } = require('./src/engine');
const { dirInfo } = require('./src/zip');
const sendto = require('./src/sendto');

// نسخة واحدة فقط من البرنامج؛ التشغيل الثاني (مثل "إرسال إلى") يمرّر ملفاته للأولى
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.setAppUserModelId('sa.barq.desktop');

let win = null;          // النافذة الرئيسية
let quickWin = null;     // نافذة الإرسال السريع (من قائمة الزر الأيمن)
let quickPaths = [];
let tray = null;
let engine = null;
let quitting = false;
const launchFiles = sendto.filesFromArgv(process.argv, app.isPackaged);
const startHidden = process.argv.includes('--hidden') || launchFiles.length > 0;
const icon = () => nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png'));

function push(channel, payload) {
  [win, quickWin].forEach((w) => { if (w && !w.isDestroyed()) w.webContents.send(channel, payload); });
}

function secure(w) {
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
}

const prefs = () => engine.getSettings();

// ───────── النوافذ ─────────
function createWindow() {
  win = new BrowserWindow({
    width: 1060, height: 720, minWidth: 900, minHeight: 620,
    backgroundColor: '#0C0D10', title: 'برق', show: false, autoHideMenuBar: true, icon: icon(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.on('focus', () => win.flashFrame(false));
  win.on('close', (e) => {
    if (!quitting && prefs().keepInTray) {
      e.preventDefault();
      win.hide();
      if (tray && !createWindow.told) { createWindow.told = true; balloon('برق يعمل في الخلفية', 'يبقى جاهزاً لاستقبال ملفات جوالك. للإغلاق الكامل: زر يمين على الأيقونة ثم خروج.'); }
    }
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  secure(win);
}

function showMain() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function openQuick(paths) {
  quickPaths = paths;
  if (quickWin && !quickWin.isDestroyed()) { quickWin.webContents.send('quick-files'); quickWin.show(); quickWin.focus(); return; }
  quickWin = new BrowserWindow({
    width: 460, height: 660, resizable: false, maximizable: false, minimizable: true, autoHideMenuBar: true,
    backgroundColor: '#0C0D10', title: 'إرسال عبر برق', icon: icon(), show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  quickWin.once('ready-to-show', () => { quickWin.show(); quickWin.focus(); });
  quickWin.on('closed', () => {
    quickWin = null;
    // التشغيل كان للإرسال السريع فقط ولا يوجد ما يُبقي البرنامج: نغلقه
    if (!quitting && (!win || !win.isVisible()) && !prefs().keepInTray) { quitting = true; app.quit(); }
  });
  quickWin.loadFile(path.join(__dirname, 'renderer', 'quick.html'));
  secure(quickWin);
}

// ───────── الأيقونة بجانب الساعة والإشعارات ─────────
function syncTray() {
  if (prefs().keepInTray && !tray) {
    tray = new Tray(icon().resize({ width: 16, height: 16 }));
    tray.setToolTip('برق');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'فتح برق', click: showMain },
      { type: 'separator' },
      { label: 'خروج', click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on('click', showMain);
  } else if (!prefs().keepInTray && tray) { tray.destroy(); tray = null; }
}

function balloon(title, content) {
  if (tray && tray.displayBalloon) tray.displayBalloon({ title, content, iconType: 'info' });
}

function notify(title, body) {
  if (!prefs().notifications) return;
  if (win && win.isVisible() && win.isFocused()) return;
  if (Notification.isSupported()) {
    const n = new Notification({ title, body, icon: icon() });
    n.on('click', showMain);
    n.show();
  } else balloon(title, body);
}

function applySideEffects() {
  const s = prefs();
  app.setLoginItemSettings({ openAtLogin: !!s.autoStart, args: ['--hidden'] });
  syncTray();
  if (process.platform === 'win32' && app.isPackaged) {
    sendto.ensure({ shell, appData: app.getPath('appData'), target: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, enabled: s.sendTo });
  }
}

// ───────── مساعدات ─────────
function insideDownloads(p) {
  if (typeof p !== 'string') return false;
  return path.resolve(p).startsWith(path.resolve(engine.downloadDir) + path.sep);
}

async function statPaths(paths) {
  const out = [];
  for (const p of Array.isArray(paths) ? paths : []) {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) out.push({ path: p, name: path.basename(p), size: st.size, isDir: false });
      else if (st.isDirectory()) { const i = await dirInfo(p); out.push({ path: p, name: path.basename(p) || p, size: i.size, isDir: true, count: i.count, tooBig: i.tooBig }); }
    } catch (_) { /* تجاهل */ }
  }
  return out;
}

function wireIpc() {
  const h = (ch, fn) => ipcMain.handle(ch, (_e, a) => fn(a));
  h('state:get', () => engine.getState());
  h('peers:refresh', () => engine.refresh());
  h('pair:info', () => engine.pairInfo());
  // شبكة الحاسوب: تشغيل/إيقاف/جلسة جديدة (باسورد جديد كل جلسة)
  h('hotspot:start', async () => { try { return await engine.startHotspot(); } catch (e) { return { error: e.message }; } });
  h('hotspot:stop', async () => { try { return await engine.stopHotspot(); } catch (e) { return { error: e.message }; } });
  h('hotspot:new', async () => { try { return await engine.newHotspotSession(); } catch (e) { return { error: e.message }; } });
  h('peer:manual', async (text) => engine.addManual(String(text)));
  h('files:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'اختر الملفات', properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : statPaths(r.filePaths);
  });
  h('files:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'اختر مجلداً', properties: ['openDirectory'] });
    return r.canceled ? [] : statPaths(r.filePaths);
  });
  h('files:stat', (paths) => statPaths(paths));
  h('send', async (req) => {
    try { await engine.send(String(req.peerId), (req.paths || []).map(String)); return { ok: true }; } catch (e) { return { error: e.message }; }
  });
  h('clipboard:send', async (req) => {
    const text = clipboard.readText();
    if (!text || !text.trim()) return { error: 'الحافظة فارغة أو ليس فيها نص' };
    try { await engine.sendText(String(req.peerId), text); return { ok: true }; } catch (e) { return { error: e.message }; }
  });
  h('cancel', () => engine.cancel());
  h('transfer:dismiss', () => engine.dismissTransfer());
  h('name:set', (name) => engine.setName(String(name)));
  h('offer:respond', (r) => engine.respondOffer(String(r.id), !!r.accept, !!r.trust));
  h('received:list', () => engine.listReceived());
  h('received:open', (p) => (insideDownloads(p) ? shell.openPath(p) : 'مسار غير مسموح'));
  h('received:reveal', (p) => { if (insideDownloads(p)) shell.showItemInFolder(p); });
  h('folder:open', () => shell.openPath(engine.downloadDir));
  // الإعدادات
  h('settings:get', () => ({
    settings: engine.getSettings(), trusted: engine.trustedList(), version: app.getVersion(),
    sendToSupported: process.platform === 'win32' && app.isPackaged, pair: engine.pairInfo()
  }));
  h('settings:set', (r) => {
    try { const s = engine.setSetting(String(r.key), r.value); applySideEffects(); return { settings: s }; } catch (e) { return { error: 'تعذّر الحفظ: ' + e.message }; }
  });
  h('settings:chooseDir', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'مجلد الملفات المستلمة', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    try { return { settings: engine.setSetting('downloadDir', r.filePaths[0]) }; } catch (e) { return { error: 'تعذّر استخدام هذا المجلد: ' + e.message }; }
  });
  h('trusted:remove', (id) => engine.removeTrusted(String(id)));
  // الإرسال السريع
  h('quick:info', async () => { const items = await statPaths(quickPaths); return { items, total: items.reduce((a, f) => a + f.size, 0) }; });
  h('quick:send', async (req) => {
    try { await engine.send(String(req.peerId), quickPaths); return { ok: true }; } catch (e) { return { error: e.message }; }
  });
  h('quick:close', () => { if (quickWin) quickWin.close(); });
}

app.on('second-instance', (_e, argv) => {
  const files = sendto.filesFromArgv(argv, app.isPackaged);
  if (files.length) openQuick(files); else showMain();
});
app.on('window-all-closed', () => { if (quitting || !prefs().keepInTray) app.quit(); });
app.on('before-quit', () => { quitting = true; if (engine) engine.stop(); });

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  engine = new Engine({ configDir: app.getPath('userData'), downloadDir: path.join(app.getPath('downloads'), 'Barq') });
  wireIpc();
  ['peers', 'offer', 'offer-closed', 'transfer', 'received', 'settings', 'joined', 'paired'].forEach((ev) => engine.on(ev, (p) => push(ev, p)));
  let lastPhase = 'idle';
  engine.on('transfer', (t) => {
    if (t.phase !== lastPhase) {
      lastPhase = t.phase;
      if (t.phase === 'done' && t.direction === 'receive') notify('تم الاستلام', `${t.count} ملف من ${t.peerName}`);
      if (t.phase === 'failed') notify('ما كمل النقل', t.error || 'حدث خطأ أثناء النقل');
    }
  });
  engine.on('offer', (o) => {
    // طلب وارد والنافذة مخفية: نظهرها دون سرقة التركيز ونومض الأيقونة
    if (win && !win.isVisible()) win.showInactive(); else if (!win) { createWindow(); win.once('ready-to-show', () => win.showInactive()); }
    if (win && !win.isFocused()) win.flashFrame(true);
    notify(`${o.peerName} يريد أن يرسل لك`, `${o.count} ملف`);
  });
  try { await engine.start(); } catch (e) { dialog.showErrorBox('برق', 'تعذّر تشغيل خدمة الشبكة: ' + e.message); }
  createWindow();
  applySideEffects();
  setInterval(() => push('self', engine.self()), 5000).unref();
  if (launchFiles.length) openQuick(launchFiles);
});
