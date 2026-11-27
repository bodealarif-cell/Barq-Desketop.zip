'use strict';
// اختبار شامل: البرنامج الحقيقي (main.js) + "جوال" محاكى يتكلم نفس البروتوكول
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
app.disableHardwareAcceleration();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'barq-home-'));
app.setPath('userData', path.join(home, 'userData'));
app.setPath('downloads', path.join(home, 'Downloads'));
require('../main.js'); // يشغّل البرنامج الحقيقي
const P = require('../src/core/protocol');
const { Discovery } = require('../src/core/discovery');
const { Receiver, SendSession } = require('../src/core/transfer');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
fs.mkdirSync('/tmp/shots', { recursive: true });
const log = (m) => console.log('  ✓', m);
const fail = (m) => { console.error('  ✗ FAIL:', m); process.exitCode = 1; };

app.whenReady().then(async () => {
  let win; for (let i = 0; i < 50 && !(win = BrowserWindow.getAllWindows()[0]); i++) await wait(100);
  await new Promise((r) => win.webContents.once('did-finish-load', r).constructor === Object ? r() : null).catch(() => {});
  await wait(1200);
  const js = (c) => win.webContents.executeJavaScript(c);
  const shot = async (n) => { await wait(500); fs.writeFileSync(`/tmp/shots/e2e-${n}.png`, (await win.webContents.capturePage()).toPNG()); };
  const until = async (cond, ms = 8000, what = '') => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(cond)) return true; await wait(100); } fail('انتهت المهلة: ' + what); return false; };

  // ───── 1) الجوال يرسل إلى الحاسوب (الحاسوب يستمع على 8990) ─────
  console.log('\n[A] الجوال → الحاسوب');
  const payload = path.join(home, 'photo_from_phone.bin'); fs.writeFileSync(payload, crypto.randomBytes(40_000_000));
  const phoneSend = new SendSession({
    peer: { host: '127.0.0.1', port: P.TRANSFER_PORT },
    files: [{ path: payload, name: 'صورة الرحلة.jpg', size: fs.statSync(payload).size }],
    self: { id: 'phone-e2e', name: 'Pixel أحمد', platform: 'android' }
  });
  const sendP = phoneSend.run().then(() => 'ok', (e) => 'err:' + e.message);
  await until(`document.getElementById('overlay').classList.contains('on')`, 8000, 'ظهور نافذة الموافقة');
  log('ظهرت نافذة موافقة في الواجهة الحقيقية');
  await shot('A1-offer');
  const title = await js(`document.querySelector('.dialog h2').textContent`);
  if (!title.includes('Pixel أحمد')) fail('عنوان الموافقة: ' + title); else log('اسم المرسل في النافذة: ' + title);
  await js(`document.querySelector('[data-act=accept]').click()`);
  const res = await sendP;
  if (res !== 'ok') fail('نتيجة الإرسال: ' + res); else log('الجوال تلقى التأكيد (ACK) بعد القبول');
  await until(`!!document.querySelector('.result h2') && document.querySelector('.result h2').textContent.includes('تم')`, 8000, 'شاشة "تم بحمد الله"');
  await shot('A2-done');
  const dl = path.join(home, 'Downloads', 'Barq', 'صورة الرحلة.jpg');
  if (!fs.existsSync(dl)) fail('الملف لم يُحفظ في Downloads/Barq'); else if (sha(dl) !== sha(payload)) fail('الملف تالف'); else log('الملف محفوظ في Downloads\\Barq وSHA-256 مطابق (40 MB)');
  await js(`document.querySelector('[data-act=dismiss]').click()`); await wait(300);
  await js(`document.querySelector('[data-act=tab][data-tab=received]').click()`); await wait(400);
  const listed = await js(`document.querySelector('#panel').textContent`);
  if (!listed.includes('صورة الرحلة')) fail('الملف لم يظهر في تبويب المستلمة'); else log('الملف ظهر في تبويب "المستلمة"');
  await shot('A3-received');

  // ───── 2) الحاسوب يكتشف الجوال ويرسل إليه ─────
  console.log('\n[B] الحاسوب → الجوال');
  const got = { files: [], bytes: 0, offer: null };
  const rdir = path.join(home, 'phone-downloads'); fs.mkdirSync(rdir);
  const phoneRx = new Receiver({
    decide: async (o) => { got.offer = o; return true; },
    openSink: async (o, i, f) => { const p = path.join(rdir, f.name); got.files.push(p); return { stream: fs.createWriteStream(p), finish: async () => {} }; },
    onFile: () => {}, onBytes: (o, n) => { got.bytes += n; }, onDone: () => {}
  });
  const phonePort = await phoneRx.start(0);
  const phoneDisc = new Discovery({ id: 'phone-e2e', name: 'Pixel أحمد', platform: 'android', port: 28989 });
  await phoneDisc.start(); phoneDisc.listeningPort = phonePort;
  phoneDisc._send(phoneDisc._hereMessage(), '127.0.0.1', P.DISCOVERY_PORT); // الجوال يعلن عن نفسه
  await until(`document.querySelectorAll('.peer').length === 1`, 6000, 'ظهور الجوال في قائمة الأجهزة');
  log('الجوال ظهر في الأجهزة القريبة تلقائياً');
  const desk = path.join(home, 'report.pdf'); fs.writeFileSync(desk, crypto.randomBytes(260_000_000));
  await shot('B1-peer-listed');
  const r = await js(`window.barq.send({ peerId: 'phone-e2e', paths: [${JSON.stringify(desk)}] })`);
  if (!r || r.error) fail('send: ' + JSON.stringify(r));
  await until(`!!document.getElementById('x-num') || !!document.querySelector('.result')`, 6000, 'بدء النقل في الواجهة');
  await shot('B2-sending');
  await until(`!!document.querySelector('.result h2')`, 20000, 'انتهاء الإرسال');
  await shot('B3-done');
  const out = got.files[0];
  if (!out || sha(out) !== sha(desk)) fail('الملف المستلم على الجوال غير مطابق'); else log('الجوال المحاكى استلم 260 MB مطابقة SHA-256 (العرض: ' + got.offer.peerName + ')');
  if (got.offer.peerName !== os.hostname().slice(0, 40) && !got.offer.peerName) fail('اسم الحاسوب مفقود'); else log('اسم الحاسوب الذي رآه الجوال: ' + got.offer.peerName);

  console.log(process.exitCode ? '\nفشل' : '\nنجحت كل اختبارات التشغيل الكامل');
  phoneDisc.stop(); phoneRx.stop();
  app.exit(process.exitCode || 0);
});
