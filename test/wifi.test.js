'use strict';
// شبكة الحاسوب ورمز الصيغة 2 — اختبارات نقية (بلا ملفات أو لغة) تعمل في CI.
const assert = require('assert');
const pr = require('../src/pairing');
const { Hotspot, randomSsid, randomPass, lastJson } = require('../src/hotspot');
let n = 0; const ok = (m) => { n++; console.log('  ✓', m); };

(async () => {
  console.log('\n[1] باسورد واسم شبكة لكل جلسة');
  const ssids = new Set(); const passes = new Set();
  for (let i = 0; i < 300; i++) {
    const s = randomSsid(), p = randomPass();
    assert.match(s, /^Barq-[A-HJ-NP-Z2-9]{4}$/, s);
    assert.match(p, /^[A-HJ-NP-Za-km-z2-9]{12}$/, p);
    assert.ok(!/[0O1lI]/.test(p), 'حروف ملتبسة: ' + p);
    ssids.add(s); passes.add(p);
  }
  assert.ok(ssids.size > 250 && passes.size > 290, 'تنوّع ضعيف: ' + ssids.size + '/' + passes.size);
  ok('300 جلسة: الاسم على شكل Barq-XXXX والباسورد 12 حرفاً بلا حروف ملتبسة، وكلها مختلفة');

  console.log('\n[2] الرمز يحمل الشبكة (صيغة 2)');
  const plain = pr.buildPairUri({ id: 'abcd1234abcd1234', addresses: ['192.168.1.5', '192.168.137.1'], port: 8990 });
  assert.ok(plain.indexOf('v=1') > 0 && plain.indexOf('w=') < 0, plain);
  assert.deepStrictEqual(pr.parsePairUri(plain), { id: 'abcd1234abcd1234', hosts: ['192.168.1.5', '192.168.137.1'], port: 8990 });
  ok('بلا شبكة: نفس الصيغة القديمة v=1 (الجوالات القديمة تقرأها)');

  const ssid = randomSsid(), pass = randomPass();
  const wifi = pr.buildPairUri({ id: 'abcd1234abcd1234', addresses: ['192.168.137.1'], port: 8990, ssid, pass });
  assert.ok(wifi.indexOf('v=2') > 0, wifi);
  assert.deepStrictEqual(pr.parsePairUri(wifi), { id: 'abcd1234abcd1234', hosts: ['192.168.137.1'], port: 8990, ssid, pass });
  assert.deepStrictEqual(pr.parseTarget(wifi), { host: '192.168.137.1', port: 8990 });
  assert.ok(wifi.length < 140, 'طول الرمز ' + wifi.length);
  ok('مع شبكة: v=2 وفيه الاسم والباسورد ويُقرأ كما هو (' + wifi.length + ' حرفاً)');

  const odd = pr.buildPairUri({ id: 'x', addresses: ['10.0.0.2'], port: 8990, ssid: 'Barq 7&x', pass: 'p@ss w/rd&=x' });
  assert.deepStrictEqual(pr.parsePairUri(odd), { id: 'x', hosts: ['10.0.0.2'], port: 8990, ssid: 'Barq 7&x', pass: 'p@ss w/rd&=x' });
  ok('رموز خاصة في الاسم والباسورد (& = / مسافة) بتترمّز وتُقرأ صح');

  assert.ok(pr.buildPairUri({ id: 'x', addresses: ['10.0.0.2'], port: 8990, ssid: 'S', pass: 'short' }).indexOf('v=1') > 0);
  assert.ok(pr.buildPairUri({ id: 'x', addresses: ['10.0.0.2'], port: 8990, ssid: '', pass: pass }).indexOf('v=1') > 0);
  ok('باسورد أقل من 8 أو اسم فاضي: يفضل v=1 بدل رمز مكسور');

  const longSsid = 'S'.repeat(40), longPass = 'p'.repeat(80);
  const capped = pr.parsePairUri(pr.buildPairUri({ id: 'x', addresses: ['10.0.0.2'], port: 8990, ssid: longSsid, pass: longPass }));
  assert.strictEqual(capped.ssid.length, 32);
  assert.strictEqual(capped.pass.length, 63);
  ok('حدود الشبكة: الاسم 32 حرفاً والباسورد 63 (نفس حدود أندرويد وواي فاي)');

  console.log('\n[3] تشغيل الشبكة على غير ويندوز يفشل بهدوء');
  const linux = new Hotspot({ platform: 'linux' });
  assert.strictEqual(linux.supported, false);
  const r = await linux.start();
  assert.strictEqual(r.ok, false);
  assert.ok(r.message && r.message.length > 5, r.message);
  assert.strictEqual(linux.state.active, false);
  ok('على غير ويندوز: رسالة واضحة بلا استثناء');

  const win = new Hotspot({ platform: 'win32', scriptPath: '/nonexistent/barq-hotspot.ps1', execPath: 'definitely-not-a-shell' });
  const r2 = await win.start();
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(win.state.active, false);
  ok('لو PowerShell مش موجود: فشل مفهوم مش انهيار');

  console.log('\n[4] حالتان منفصلتان: دخل الشبكة ≠ اقتران');
  const hs = new Hotspot({ platform: 'linux' });
  assert.strictEqual(hs.joined, false);
  assert.strictEqual(hs.paired, false);
  assert.strictEqual(hs.markJoined('dev1'), false, 'مفيش اقتران والشبكة مقفولة');
  hs.state = { active: true, ssid: 'Barq-AAAA', pass: 'abcdefgh1234', startedAt: Date.now(), joinedAt: 0, joinedPeerId: '', joinedPeerName: '', pairedAt: 0, pairedPeerId: '', error: '' };
  assert.strictEqual(hs.markJoined('dev1'), true);
  assert.strictEqual(hs.markJoined('dev2'), false, 'مايتسجلش مرتين');
  assert.strictEqual(hs.joined, true);
  assert.strictEqual(hs.paired, false, 'ظهور الجهاز لوحده مش اقتران');
  assert.strictEqual(hs.markPaired('dev-other'), false, 'جهاز تاني مايتحسبش اقتران للجهاز اللي دخل');
  assert.strictEqual(hs.markPaired('dev1'), true);
  assert.strictEqual(hs.markPaired('dev1'), false, 'مايتسجلش مرتين');
  assert.strictEqual(hs.paired, true);
  // جلسة برق من غير ظهور مسبق على الاكتشاف = اقتران برضه (الجلسة نفسها دليل أقوى)
  const hs2 = new Hotspot({ platform: 'linux' });
  hs2.state = { active: true, ssid: 'S', pass: 'abcdefgh1234', startedAt: Date.now(), joinedAt: 0, joinedPeerId: '', joinedPeerName: '', pairedAt: 0, pairedPeerId: '', error: '' };
  assert.strictEqual(hs2.markPaired('dev9'), true);
  assert.strictEqual(hs2.joined, true);
  assert.strictEqual(hs2.paired, true);
  ok('«دخل الشبكة» بيتسجل أول ظهور، و«الاقتران» بيتسجل بس من نفس الجهاز ومرة واحدة، وجلسة برق من غير ظهور مسبق بتحسب اقتران');

  assert.deepStrictEqual(lastJson('warning\n{"ok":true,"state":"On"}\n'), { ok: true, state: 'On' });
  assert.strictEqual(lastJson('no json here'), null);
  ok('قراءة رد ويندوز: بياخد آخر سطر JSON ويتجاهل التحذيرات');

  console.log('\n[5] محرك كامل: جهاز يظهر ثم جلسة برق حقيقية');
  const fs = require('fs'); const os = require('os'); const pathMod = require('path');
  const { Engine } = require('../src/engine');
  const tmp = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'barq-wifi-'));
  const pc = new Engine({ configDir: pathMod.join(tmp, 'pc'), downloadDir: pathMod.join(tmp, 'pc-dl'), discoveryPort: 38989, transferPort: 38990 });
  const ph = new Engine({ configDir: pathMod.join(tmp, 'ph'), downloadDir: pathMod.join(tmp, 'ph-dl'), platform: 'android', discoveryPort: 48989, transferPort: 48990 });
  await pc.start(); await ph.start();
  pc.setName('حاسوب المكتب'); ph.setName('Pixel أحمد');
  try {
    // شبكة الحاسوب شغّالة
    pc.hotspot.state = { active: true, ssid: 'Barq-TEST', pass: 'abcdefgh1234', startedAt: Date.now(), joinedAt: 0, joinedPeerId: '', joinedPeerName: '', pairedAt: 0, pairedPeerId: '', error: '' };
    let info = pc.pairInfo();
    assert.strictEqual(info.wifi.active, true);
    assert.ok(info.uri.indexOf('v=2') > 0 && info.uri.indexOf('w=Barq-TEST') > 0 && info.uri.indexOf('k=abcdefgh1234') > 0, info.uri);
    assert.strictEqual(info.wifi.joined, false);
    assert.strictEqual(info.wifi.paired, false);
    ok('الرمز بيطلع بصيغة v2 فيها اسم الشبكة والباسورد');

    const ev = [];
    pc.on('joined', (e) => ev.push(['joined', e.peerId]));
    pc.on('paired', (e) => ev.push(['paired', e.peerId]));
    // الجوال ظهر على الشبكة (اكتشاف برق)
    pc.discovery.emit('peer', { id: ph.config.data.id, name: ph.config.data.name, platform: 'android', host: '127.0.0.1', port: ph.port });
    await new Promise((r) => setTimeout(r, 120));
    assert.deepStrictEqual(ev, [['joined', ph.config.data.id]]);
    info = pc.pairInfo();
    assert.strictEqual(info.wifi.joined, true);
    assert.strictEqual(info.wifi.paired, false, 'لسه مفيش اقتران');
    assert.ok(info.uri.length > 10, 'الرمز يفضل موجود بعد دخول الجهاز');
    ok('ظهور الجهاز: «دخل الشبكة» بس، والرمز لسه ظاهر ومفيش اقتران');

    // جلسة برق حقيقية: الجوال يبعت ملف بالبروتوكول
    ph.peerBook.seen({ id: pc.config.data.id, name: pc.config.data.name, platform: 'windows', host: '127.0.0.1', port: pc.port });
    pc.on('offer', (o) => pc.respondOffer(o.id, true, false));
    const f = pathMod.join(tmp, 'note.txt'); fs.writeFileSync(f, 'hello');
    await ph.send(pc.config.data.id, [f]);
    await new Promise((r) => setTimeout(r, 700));
    assert.deepStrictEqual(ev, [['joined', ph.config.data.id], ['paired', ph.config.data.id]]);
    info = pc.pairInfo();
    assert.strictEqual(info.wifi.paired, true);
    ok('جلسة برق حقيقية من نفس الجهاز: هنا بس «تم الاقتران»');
  } finally { pc.stop(); ph.stop(); }

  console.log('\nكل الاختبارات نجحت: ' + n);
})().catch((e) => { console.error('\nفشل: ' + e.message); process.exit(1); });
