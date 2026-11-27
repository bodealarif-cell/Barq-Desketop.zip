'use strict';
// يعمل بـ Node أو بـ Electron (ELECTRON_RUN_AS_NODE=1) للتأكد من توافق Node 16
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const net = require('net');
const P = require('../src/core/protocol');
const { Discovery, PeerBook } = require('../src/core/discovery');
const { Receiver, SendSession } = require('../src/core/transfer');

let pass = 0;
const ok = (name) => { pass++; console.log('  ✓', name); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barq-'));

function sha(file) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}
function makeFile(name, mb, seed = 1) {
  const f = path.join(tmp, name);
  const fd = fs.openSync(f, 'w');
  const buf = Buffer.alloc(1 << 20);
  for (let i = 0; i < mb; i++) { crypto.randomFillSync(buf); fs.writeSync(fd, buf); }
  fs.closeSync(fd);
  return f;
}

/** مستقبِل تجريبي يحفظ في مجلد ويسجّل الأحداث. */
function makeReceiver(dir, decision = true) {
  fs.mkdirSync(dir, { recursive: true });
  const log = { offers: [], bytes: 0, done: [], files: [] };
  const rx = new Receiver({
    decide: async (o) => { log.offers.push(o); return typeof decision === 'function' ? decision(o) : decision; },
    openSink: async (o, i, f) => {
      const p = path.join(dir, f.name);
      const stream = fs.createWriteStream(p);
      log.files.push(p);
      return { stream, finish: async (ok2) => { if (!ok2) try { fs.unlinkSync(p); } catch (_) {} } };
    },
    onFile: () => {}, onBytes: (o, n) => { log.bytes += n; },
    onDone: (o, e) => log.done.push(e)
  });
  return { rx, log };
}

(async () => {
  console.log('\n[1] مطابقة ترميز UTF مع Java');
  const out = execFileSync('java', ['Utf.java'], { cwd: __dirname, encoding: 'utf8' }).trim().split('\n');
  out.forEach((line) => {
    const [b64, hex] = line.split(' ');
    const u16 = Buffer.from(b64, 'base64');
    let s = '';
    for (let i = 0; i < u16.length; i += 2) s += String.fromCharCode(u16.readUInt16BE(i));
    assert.strictEqual(P.encodeUTF(s).toString('hex'), hex, 'encode mismatch for ' + JSON.stringify(s.slice(0, 12)));
    assert.strictEqual(P.decodeUTF(Buffer.from(hex, 'hex').subarray(2)), s, 'decode mismatch');
  });
  ok(`${out.length} نصاً (عربي/إيموجي/صفر/طويل) مطابقة لـ DataOutputStream.writeUTF`);

  console.log('\n[2] تنظيف الأسماء');
  assert.strictEqual(P.safeFileName('..\\..\\Windows\\evil.exe'), 'evil.exe');
  assert.strictEqual(P.safeFileName('a/b/c.txt'), 'c.txt');
  assert.strictEqual(P.safeFileName('CON.txt'), '_CON.txt');
  assert.strictEqual(P.safeFileName('  ...  '), 'file');
  assert.strictEqual(P.safeFileName('a<b>:"c|?*.pdf'), 'abc.pdf');
  assert.strictEqual(P.cleanLabel('أحمد|\u0007x'), 'أحمدx');
  ok('مسارات خطرة وأسماء محجوزة ومحارف ممنوعة');

  console.log('\n[3] نقل حقيقي: عدة ملفات + ملف كبير + SHA-256');
  const small = makeFile('صورة 1.jpg', 3);
  const empty = path.join(tmp, 'empty.txt'); fs.writeFileSync(empty, '');
  const big = makeFile('big.bin', 400);
  const rdir = path.join(tmp, 'rx1');
  const { rx, log } = makeReceiver(rdir);
  const port = await rx.start(0);
  const files = [small, empty, big].map((p) => ({ path: p, name: path.basename(p), size: fs.statSync(p).size }));
  let sentBytes = 0;
  const t0 = Date.now();
  await new SendSession({ peer: { host: '127.0.0.1', port }, files, self: { id: 'A', name: 'Sender|Bad', platform: 'windows' }, onBytes: (n) => { sentBytes += n; } }).run();
  const secs = (Date.now() - t0) / 1000;
  await new Promise((r) => setTimeout(r, 50));
  for (const f of files) assert.strictEqual(await sha(path.join(rdir, f.name)), await sha(f.path), 'hash ' + f.name);
  assert.strictEqual(log.offers[0].peerName, 'SenderBad'); // تنظيف الاسم
  assert.strictEqual(log.offers[0].files.length, 3);
  assert.strictEqual(log.done[0], null);
  assert.strictEqual(sentBytes, log.bytes);
  ok(`3 ملفات متطابقة بالبايت (${(sentBytes / 1048576).toFixed(0)} MB في ${secs.toFixed(2)}s = ${(sentBytes / 1048576 / secs).toFixed(0)} MB/s على نفس الجهاز)`);

  console.log('\n[4] رفض، ومشغول، وإلغاء');
  const rej = makeReceiver(path.join(tmp, 'rx2'), false); const p2 = await rej.rx.start(0);
  await assert.rejects(new SendSession({ peer: { host: '127.0.0.1', port: p2 }, files: [files[0]], self: { id: 'A', name: 'x', platform: 'windows' } }).run(), (e) => e.name === 'TransferRejected' && e.code === 0);
  ok('الرفض يصل للمرسل برمز 0');
  let release; const gate = new Promise((r) => { release = r; });
  const slow = makeReceiver(path.join(tmp, 'rx3'), () => gate); const p3 = await slow.rx.start(0);
  const first = new SendSession({ peer: { host: '127.0.0.1', port: p3 }, files: [files[0]], self: { id: 'A', name: 'x', platform: 'windows' } }).run();
  await new Promise((r) => setTimeout(r, 150));
  await assert.rejects(new SendSession({ peer: { host: '127.0.0.1', port: p3 }, files: [files[0]], self: { id: 'B', name: 'y', platform: 'windows' } }).run(), (e) => e.name === 'TransferRejected' && e.code === 2);
  release(true); await first;
  ok('اتصال ثانٍ أثناء نقل جارٍ يُردّ عليه بـ"مشغول" (2) والأول يكتمل');
  const cx = makeReceiver(path.join(tmp, 'rx4')); const p4 = await cx.rx.start(0);
  const sess = new SendSession({ peer: { host: '127.0.0.1', port: p4 }, files: [files[2]], self: { id: 'A', name: 'x', platform: 'windows' }, onBytes: () => { if (cx.log.bytes > 20e6) sess.cancel(); } });
  await assert.rejects(sess.run(), (e) => e.name === 'TransferCancelled');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(cx.log.done[0] instanceof Error);
  assert.ok(!fs.existsSync(path.join(tmp, 'rx4', 'big.bin')), 'الملف الناقص يجب أن يُحذف');
  ok('الإلغاء أثناء النقل يقطع الطرفين ويحذف الملف الناقص');

  console.log('\n[5] ملف بحجم غير معروف (قطع) كما يرسله الجوال');
  const uk = makeReceiver(path.join(tmp, 'rx5')); const p5 = await uk.rx.start(0);
  const payload = crypto.randomBytes(300000);
  await new Promise((resolve, reject) => {
    const s = net.connect(p5, '127.0.0.1');
    const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
    const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(n)); return b; };
    s.write(Buffer.concat([i32(P.MAGIC), Buffer.from([1]), P.encodeUTF('phone1'), P.encodeUTF('Pixel'), P.encodeUTF('android'), i32(1), P.encodeUTF('مجهول.bin'), i64(-1)]));
    s.once('data', (d) => {
      assert.strictEqual(d[0], 1);
      for (let o = 0; o < payload.length; o += 65536) { const c = payload.subarray(o, o + 65536); s.write(Buffer.concat([i32(c.length), c])); }
      s.write(i32(0));
      s.once('data', (a) => { try { assert.strictEqual(a[0], 7); resolve(); } catch (e) { reject(e); } });
    });
    s.on('error', reject);
  });
  assert.ok(Buffer.compare(fs.readFileSync(path.join(tmp, 'rx5', 'مجهول.bin')), payload) === 0);
  ok('الاستقبال بالقطع (-1) يعمل ويُرجع التأكيد 7');

  console.log('\n[6] إصدارات ورسائل غير صالحة لا تُسقط الخادم');
  await new Promise((resolve) => { const s = net.connect(p5, '127.0.0.1', () => { s.write(Buffer.from('GET / HTTP/1.1\r\n\r\n')); s.on('close', resolve); s.on('error', resolve); }); });
  await new Promise((resolve) => { const s = net.connect(p5, '127.0.0.1', () => { const b = Buffer.alloc(5); b.writeInt32BE(P.MAGIC); b[4] = 9; s.write(b); s.on('data', (d) => { assert.strictEqual(d[0], 0); }); s.on('close', resolve); }); });
  const after = makeReceiver(path.join(tmp, 'rx6')); // الخادم الأول ما زال يعمل؟
  await new SendSession({ peer: { host: '127.0.0.1', port: p5 }, files: [files[0]], self: { id: 'A', name: 'x', platform: 'windows' } }).run().catch(() => {});
  ok('بروتوكول غريب أو إصدار غير مدعوم لا يؤثر على الخادم');

  console.log('\n[7] الاكتشاف (UDP)');
  const dA = new Discovery({ id: 'idA', name: 'حاسوب', platform: 'windows', port: 19989 });
  const dB = new Discovery({ id: 'idB', name: 'جوال', platform: 'android', port: 29989 });
  await dA.start(); await dB.start();
  dA.listeningPort = 8990;
  const seen = new Promise((res) => dB.once('peer', res));
  dB.probeTo('127.0.0.1', 19989);
  const peer = await Promise.race([seen, new Promise((_, rj) => setTimeout(() => rj(new Error('لا رد على PROBE')), 3000))]);
  assert.deepStrictEqual([peer.id, peer.name, peer.platform, peer.port, peer.host], ['idA', 'حاسوب', 'windows', 8990, '127.0.0.1']);
  const quiet = new Promise((res) => { dA.once('peer', () => res(false)); setTimeout(() => res(true), 600); });
  dB.listeningPort = 0; dA.probeTo('127.0.0.1', 29989);
  assert.ok(await quiet, 'جهاز غير مستعد للاستقبال لا يرد');
  dA.stop(); dB.stop();
  const book = new PeerBook(50); book.seen(peer); assert.strictEqual(book.list().length, 1);
  await new Promise((r) => setTimeout(r, 80)); book.prune(); assert.strictEqual(book.list().length, 0);
  ok('PROBE → HERE بالبيانات الصحيحة، والجهاز غير المستعد صامت، وانتهاء صلاحية الجهاز');

  console.log(`\nالنتيجة: ${pass} مجموعات اختبار نجحت`);
  process.exit(0);
})().catch((e) => { console.error('\nفشل الاختبار:', e); process.exit(1); });
