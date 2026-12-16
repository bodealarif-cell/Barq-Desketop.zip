'use strict';
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const { Engine } = require('../src/engine');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barq-eng-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // حاسوب (يستقبل) وجوال-محاكى (يرسل) كمحركين كاملين بمنافذ مختلفة على نفس الجهاز
  const pc = new Engine({ configDir: path.join(tmp, 'pc'), downloadDir: path.join(tmp, 'pc-dl'), discoveryPort: 38989, transferPort: 38990 });
  const ph = new Engine({ configDir: path.join(tmp, 'ph'), downloadDir: path.join(tmp, 'ph-dl'), platform: 'android', discoveryPort: 48989, transferPort: 48990 });
  await pc.start(); await ph.start();
  pc.setName('حاسوب المكتب'); ph.setName('Pixel أحمد');
  // نجعلهما يريان بعضهما (بث UDP بين منفذين مختلفين غير ممكن؛ نحاكي الاكتشاف بـ HERE مباشر)
  ph.peerBook.seen({ id: pc.config.data.id, name: pc.config.data.name, platform: 'windows', host: '127.0.0.1', port: pc.port });
  pc.peerBook.seen({ id: ph.config.data.id, name: ph.config.data.name, platform: 'android', host: '127.0.0.1', port: ph.port });

  const f = path.join(tmp, 'report.pdf'); fs.writeFileSync(f, crypto.randomBytes(5_000_000));
  const f2 = path.join(tmp, 'report.pdf.copy'); fs.copyFileSync(f, f2);

  // 1) موافقة يدوية
  const offers = []; pc.on('offer', (o) => offers.push(o));
  const states = []; ph.on('transfer', (s) => states.push(s));
  await ph.send(pc.config.data.id, [f, f2]);
  await wait(100);
  assert.strictEqual(offers.length, 1); assert.strictEqual(offers[0].peerName, 'Pixel أحمد'); assert.strictEqual(offers[0].count, 2);
  pc.respondOffer(offers[0].id, true, false);
  // ننتظر انتهاء النقل فعلاً بدل وقت ثابت (جهاز بطيء كان بيخلّي الاختبار يفشل أحياناً)
  for (let i = 0; i < 60 && ph.t.phase !== 'done'; i++) await wait(100);
  assert.strictEqual(ph.t.phase, 'done', 'المرسل: ' + JSON.stringify(ph.t));
  assert.strictEqual(pc.t.phase, 'done');
  assert.ok(states.some((s) => (s.phase === 'active' || s.phase === 'done') && s.done > 0), 'تقدم أثناء النقل');
  const got = pc.listReceived(); assert.strictEqual(got.length, 2);
  console.log('  ✓ إرسال بموافقة: ملفان وصلا (' + got.map((g) => g.name).join(' | ') + ')');

  // 2) تكرار الاسم لا يطمس الملف
  ph.dismissTransfer(); pc.dismissTransfer();
  pc.on('offer', (o) => pc.respondOffer(o.id, true, true)); // نقبل ونثق دائماً
  await ph.send(pc.config.data.id, [f]); await wait(900);
  assert.strictEqual(pc.listReceived().length, 3);
  assert.ok(pc.listReceived().some((x) => x.name === 'report (1).pdf'));
  console.log('  ✓ تكرار الاسم يصبح "report (1).pdf" بدون طمس');

  // 3) جهاز موثوق: بلا نافذة موافقة
  ph.dismissTransfer(); pc.dismissTransfer();
  const before = offers.length; let asked = false; pc.removeAllListeners('offer'); pc.on('offer', () => { asked = true; });
  await ph.send(pc.config.data.id, [f]); await wait(900);
  assert.strictEqual(asked, false); assert.strictEqual(pc.listReceived().length, 4);
  console.log('  ✓ الجهاز الموثوق يرسل بلا سؤال');

  // 4) رفض
  pc.config.data.trusted = {}; ph.dismissTransfer(); pc.dismissTransfer();
  pc.removeAllListeners('offer'); pc.on('offer', (o) => pc.respondOffer(o.id, false));
  await ph.send(pc.config.data.id, [f]); await wait(500);
  assert.strictEqual(ph.t.phase, 'failed'); assert.match(ph.t.error, /رفض/);
  assert.strictEqual(pc.listReceived().length, 4);
  console.log('  ✓ الرفض: المرسل يرى "رفض الجهاز الآخر الاستقبال" ولا يُحفظ شيء');

  // 5) لا ملفات .part متبقية
  assert.ok(fs.readdirSync(path.join(tmp, 'pc-dl')).every((n) => !n.endsWith('.part')));
  console.log('  ✓ لا ملفات .part متبقية');

  // 6) مرسل يطلب مسار خطير
  pc.stop(); ph.stop(); console.log('\nنجح اختبار المحرك'); process.exit(0);
})().catch((e) => { console.error('فشل:', e); process.exit(1); });
