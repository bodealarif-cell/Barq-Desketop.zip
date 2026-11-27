'use strict';
const { app, BrowserWindow } = require('electron');
const path = require('path'); const fs = require('fs');
app.disableHardwareAcceleration();
fs.mkdirSync('/tmp/shots', { recursive: true });
const peers = [
  { id: 'p1', name: 'Pixel أحمد', platform: 'android', host: '192.168.1.23', port: 8990 },
  { id: 'p2', name: 'Galaxy سارة', platform: 'android', host: '192.168.1.40', port: 8990 }
];
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1060, height: 720, show: true, backgroundColor: '#0C0D10', webPreferences: { preload: path.join(__dirname, 'demo-preload.js'), contextIsolation: true, sandbox: true } });
  const errors = [];
  win.webContents.on('console-message', (e, level, msg) => { if (level >= 2) errors.push(msg); });
  win.webContents.on('render-process-gone', () => errors.push('render-process-gone'));
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  const js = (c) => win.webContents.executeJavaScript(c);
  const emit = (ev, payload) => win.webContents.send('demo', { ev, payload });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (n) => { await wait(1000); fs.writeFileSync(`/tmp/shots/${n}.png`, (await win.webContents.capturePage()).toPNG()); };
  const click = (sel) => js(`document.querySelector('${sel}').click()`);

  await wait(500); await shot('01-empty');
  emit('peers', peers); await wait(300);
  await shot('02-peers-pick');                                   // جهازان، لا اختيار
  await click('[data-act=selectPeer][data-id=p1]'); await wait(200);
  await shot('03-selected-dropzone');
  await click('[data-act=pick]'); await wait(300);
  await shot('04-queue');
  emit('transfer', { phase: 'active', direction: 'send', peerName: 'Pixel أحمد', count: 3, index: 2, fileName: 'فيديو الرحلة.mp4', total: 419960000, done: 263000000, speed: 38_500_000 });
  await shot('05-sending');
  emit('transfer', { phase: 'active', direction: 'receive', peerName: 'Galaxy سارة', count: 2, index: 0, fileName: 'IMG_2041.jpg', total: -1, done: 1_200_000, speed: 2_000_000 });
  await shot('06-receiving-unknown');
  emit('transfer', { phase: 'done', direction: 'send', peerName: 'Pixel أحمد', count: 3, done: 419960000, avgSpeed: 41_000_000 });
  await shot('07-done');
  emit('transfer', { phase: 'failed', direction: 'send', peerName: 'Pixel أحمد', count: 3, done: 1000, error: 'رفض الجهاز الآخر الاستقبال' });
  await shot('08-failed');
  emit('transfer', { phase: 'idle' }); await wait(200);
  emit('offer', { id: 'o1', peerId: 'p2', peerName: 'Galaxy سارة', platform: 'android', count: 9, total: 188_000_000, files: [{ name: 'محاضرة 3.mp4', size: 188e6 }, { name: 'ملاحظات.pdf', size: 1e6 }, { name: 'WhatsApp.apk', size: 6e7 }], more: 6 });
  await wait(200); await click('[data-act=toggleTrust]'); await shot('09-offer');
  emit('offer-closed', 'o1'); await wait(200);
  await click('[data-act=tab][data-tab=received]'); await shot('10-received');
  await click('[data-act=editName]'); await shot('11-edit-name');
  const overflow = await js(`(() => { const r = []; document.querySelectorAll('#main *').forEach(e => { if (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflow === 'visible' && e.children.length === 0 && e.clientWidth > 0) r.push(e.className + ':' + e.textContent.slice(0, 20)); }); return r.slice(0, 5); })()`);
  fs.writeFileSync('/tmp/shots/report.json', JSON.stringify({ errors, overflow }));
  app.quit();
});
