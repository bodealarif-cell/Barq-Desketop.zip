'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const P = require('./core/protocol');
const { Discovery, PeerBook, localAddresses } = require('./core/discovery');
const { Receiver, SendSession } = require('./core/transfer');
const { zipFolder } = require('./zip');
const { parseTarget, buildPairUri, encodeAddress } = require('./pairing');
const { Hotspot } = require('./hotspot');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** هل يقبل [host]:[port] اتصال TCP؟ */
function tcpReachable(host, port, ms) {
  const net = require('net');
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(); resolve(false); }, ms);
    s.once('connect', () => { clearTimeout(t); s.destroy(); resolve(true); });
    s.once('error', () => { clearTimeout(t); resolve(false); });
  });
}

/** اسم غير مستخدم داخل [dir]: file.ext ثم file (1).ext ... */
function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  let p = path.join(dir, name);
  for (let i = 1; fs.existsSync(p) || fs.existsSync(p + '.part'); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

class Config {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    fs.mkdirSync(dir, { recursive: true });
    let data = {};
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { /* أول تشغيل */ }
    this.data = Object.assign({ id: crypto.randomBytes(8).toString('hex'), name: '', trusted: {} }, data);
    this.data.settings = Object.assign(
      { downloadDir: '', autoStart: false, keepInTray: true, notifications: true, sendTo: true },
      this.data.settings || {}
    );
    if (!this.data.name) this.data.name = P.cleanLabel(os.hostname());
    this.save();
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch (_) { /* ignore */ } }
}

/**
 * محرك برق للحاسوب: يعلن عن الجهاز، يكتشف الجوالات، يستقبل (بموافقة)، ويرسل.
 * الأحداث: 'peers' | 'offer' | 'offer-closed' | 'transfer' | 'received'
 */
class Engine extends EventEmitter {
  constructor({ configDir, downloadDir, platform = 'windows', discoveryPort, transferPort }) {
    super();
    this.config = new Config(configDir);
    this.defaultDownloadDir = downloadDir;
    this.platform = platform;
    this.transferPortPref = transferPort;
    this.peerBook = new PeerBook();
    this.discovery = new Discovery({
      id: this.config.data.id, name: this.config.data.name, platform, port: discoveryPort
    });
    this.receiver = new Receiver(this._receiverHandler());
    this.port = 0;
    this.offers = new Map();
    this.session = null;
    this.t = this._idleTransfer();
    this.samples = [];
    this.timer = null;
    this.hotspot = new Hotspot({ platform: process.platform });
  }

  /** مجلد الاستلام: المختار في الإعدادات أو الافتراضي (التنزيلات\Barq). */
  get downloadDir() { return this.config.data.settings.downloadDir || this.defaultDownloadDir; }

  // ───────── دورة الحياة ─────────
  async start() {
    fs.mkdirSync(this.downloadDir, { recursive: true });
    this.port = await this.receiver.start(this.transferPortPref);
    this.discovery.listeningPort = this.port;
    this.discovery.on('peer', (p) => {
      if (!this.peerBook.seen(p)) return;
      this._notePeer(p);
      this.emit('peers', this.peers());
    });
    await this.discovery.start();
    this.discovery.probe();
    // لو شبكة الحاسوب كانت شغّالة من جلسة قديمة، نعرف اسمها وباسوردها عشان الرمز يبقى صالح
    this.hotspot.status().catch(() => {});
    this.prune = setInterval(() => {
      if (this.peerBook.prune()) this.emit('peers', this.peers());
    }, 2000);
    if (this.prune.unref) this.prune.unref();
  }

  stop() {
    clearInterval(this.prune); clearInterval(this.timer);
    this.discovery.stop(); this.receiver.stop();
    if (this.session) this.session.cancel();
  }

  // ───────── الحالة ─────────
  peers() { return this.peerBook.list(); }
  self() { return { id: this.config.data.id, name: this.config.data.name, addresses: localAddresses(), port: this.port }; }
  refresh() { this.discovery.probe(); }
  setName(name) {
    this.config.data.name = P.cleanLabel(name); this.config.save();
    this.discovery.setName(this.config.data.name);
    return this.config.data.name;
  }
  getState() {
    return {
      self: this.self(), peers: this.peers(), transfer: this._publicTransfer(),
      downloadDir: this.downloadDir, offers: Array.from(this.offers.values()).map((o) => o.public)
    };
  }

  // ───────── التقدم والسرعة ─────────
  _idleTransfer() { return { phase: 'idle' }; }

  _beginTransfer(init) {
    this.t = Object.assign({ phase: 'active', done: 0, total: -1, speed: 0, index: 0, count: 0, fileName: '', startedAt: Date.now() }, init);
    this.samples = [{ t: Date.now(), b: 0 }];
    clearInterval(this.timer);
    this.timer = setInterval(() => this._emitTransfer(), 120);
    this._emitTransfer();
  }

  _count(n) {
    this.t.done += n;
    const now = Date.now();
    this.samples.push({ t: now, b: this.t.done });
    while (this.samples.length > 2 && now - this.samples[0].t > 2000) this.samples.shift();
  }

  _speed() {
    const a = this.samples[0]; const b = this.samples[this.samples.length - 1];
    const dt = (b.t - a.t) / 1000;
    return dt > 0.2 ? (b.b - a.b) / dt : 0;
  }

  _publicTransfer() {
    if (this.t.phase === 'active') this.t.speed = this._speed();
    return Object.assign({}, this.t);
  }

  _emitTransfer() { this.emit('transfer', this._publicTransfer()); }

  _finishTransfer(patch) {
    clearInterval(this.timer); this.timer = null;
    const elapsed = (Date.now() - this.t.startedAt) / 1000;
    this.t = Object.assign({}, this.t, patch, { speed: 0, avgSpeed: elapsed > 0 ? this.t.done / elapsed : 0, elapsed });
    this.emit('transfer', this._publicTransfer());
  }

  dismissTransfer() { if (this.t.phase !== 'active') { this.t = this._idleTransfer(); this.emit('transfer', this._publicTransfer()); } }

  // ───────── الإرسال ─────────
  /** paths: ملفات أو مجلدات (المجلد يُرسل كملف ZIP). extraCleanup: مجلدات مؤقتة تُحذف بعد النقل. */
  async send(peerId, paths, extraCleanup = []) {
    if (this.t.phase === 'active' || this.t.phase === 'preparing') throw new Error('هناك نقل جارٍ الآن');
    const peer = this.peerBook.get(peerId) || this.peers().find((p) => p.id === peerId);
    if (!peer) throw new Error('الجهاز لم يعد ظاهراً على الشبكة');
    const temps = extraCleanup.slice();
    const cleanup = () => temps.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* ignore */ } });
    const files = [];
    try {
      for (const p of paths) {
        const st = fs.statSync(p);
        if (st.isFile()) files.push({ path: p, name: path.basename(p), size: st.size });
        else if (st.isDirectory()) {
          const name = path.basename(p) || 'folder';
          this.t = { phase: 'preparing', direction: 'send', peerName: peer.name, fileName: name };
          this.emit('transfer', this._publicTransfer());
          const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'barq-zip-'));
          temps.push(tdir);
          const out = path.join(tdir, name + '.zip');
          await zipFolder(p, out);
          files.push({ path: out, name: name + '.zip', size: fs.statSync(out).size });
        }
      }
      if (!files.length) throw new Error('لم تُختر ملفات صالحة');
    } catch (e) {
      cleanup();
      this.t = this._idleTransfer();
      this.emit('transfer', this._publicTransfer());
      throw e;
    }
    const total = files.reduce((a, f) => a + f.size, 0);
    this._beginTransfer({ direction: 'send', peerName: peer.name, peerId, count: files.length, total, files: files.map((f) => ({ name: f.name, size: f.size })) });
    this.session = new SendSession({
      peer, files, self: { id: this.config.data.id, name: this.config.data.name, platform: this.platform },
      onFile: (i, c, name) => { this.t.index = i; this.t.fileName = name; },
      onBytes: (n) => this._count(n)
    });
    const session = this.session;
    session.run().then(
      () => this._finishTransfer({ phase: 'done' }),
      (e) => this._finishTransfer({ phase: e.name === 'TransferCancelled' ? 'cancelled' : 'failed', error: e.message })
    ).then(() => { cleanup(); if (this.session === session) this.session = null; });
  }

  /** يرسل نصاً (الحافظة مثلاً) كملف .txt. */
  async sendText(peerId, text) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barq-txt-'));
    const f = path.join(dir, 'نص من برق.txt');
    fs.writeFileSync(f, String(text), 'utf8');
    try { await this.send(peerId, [f], [dir]); } catch (e) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ } throw e; }
  }

  cancel() {
    if (this.session) this.session.cancel();
    else this.receiver.cancelActive();
  }

  // ───────── الاستقبال ─────────
  _receiverHandler() {
    return {
      decide: (offer) => this._decide(offer),
      openSink: async (offer, i, f) => {
        fs.mkdirSync(this.downloadDir, { recursive: true });
        const finalPath = uniquePath(this.downloadDir, f.name);
        const partPath = finalPath + '.part';
        const stream = fs.createWriteStream(partPath, { highWaterMark: 1 << 20 });
        return {
          stream,
          finish: async (ok) => {
            try {
              if (ok) { fs.renameSync(partPath, finalPath); this.emit('received'); } else fs.unlinkSync(partPath);
            } catch (_) { /* ignore */ }
          }
        };
      },
      onFile: (offer, i, count, name) => { this.t.index = i; this.t.fileName = name; },
      onBytes: (offer, n) => this._count(n),
      onDone: (offer, err) => {
        this._finishTransfer(err ? { phase: 'failed', error: err.message } : { phase: 'done' });
        this.emit('received');
      }
    };
  }

  _decide(offer) {
    this._noteSession(offer);
    const trusted = this.config.data.trusted[offer.peerId];
    const begin = () => this._beginTransfer({
      direction: 'receive', peerName: offer.peerName, peerId: offer.peerId, count: offer.files.length,
      total: offer.totalBytes, files: offer.files.map((f) => ({ name: f.name, size: f.size }))
    });
    if (trusted) { begin(); return Promise.resolve(true); }
    return new Promise((resolve) => {
      const id = crypto.randomBytes(6).toString('hex');
      const pub = {
        id, peerId: offer.peerId, peerName: offer.peerName, platform: offer.platform,
        total: offer.totalBytes, count: offer.files.length,
        files: offer.files.slice(0, 6).map((f) => ({ name: f.name, size: f.size })), more: Math.max(0, offer.files.length - 6)
      };
      const timeout = setTimeout(() => finish(false, false), 60000);
      const finish = (accept, trust) => {
        if (!this.offers.has(id)) return;
        clearTimeout(timeout); this.offers.delete(id);
        if (accept && trust) { this.config.data.trusted[offer.peerId] = offer.peerName; this.config.save(); }
        if (accept) begin();
        this.emit('offer-closed', id);
        resolve(accept);
      };
      this.offers.set(id, { public: pub, finish });
      this.emit('offer', pub);
    });
  }

  respondOffer(id, accept, trust = false) { const o = this.offers.get(id); if (o) o.finish(!!accept, !!trust); }

  // ───────── الاتصال المباشر والاقتران ─────────
  /** بيانات رمز QR وكود الاتصال لهذا الحاسوب — ومعاها شبكة الحاسوب لو شغّالة. */
  pairInfo() {
    const addrs = localAddresses();
    const hs = this.hotspot.state;
    const active = !!(hs.active && hs.ssid && hs.pass);
    return {
      id: this.config.data.id, name: this.config.data.name, port: this.port, addresses: addrs,
      uri: addrs.length
        ? buildPairUri({ id: this.config.data.id, addresses: addrs, port: this.port, ssid: active ? hs.ssid : '', pass: active ? hs.pass : '' })
        : '',
      code: addrs.length ? encodeAddress(addrs[0]) : '',
      wifi: {
        supported: this.hotspot.supported, active, ssid: active ? hs.ssid : '', pass: active ? hs.pass : '',
        joined: this.hotspot.joined, joinedPeer: hs.joinedPeerName || '',
        paired: this.hotspot.paired, error: hs.error || ''
      }
    };
  }

  // ───────── شبكة الحاسوب (هوت سبوت) ─────────
  /** يشغّل شبكة الحاسوب بباسورد عشوائي جديد، ويستنى عنوان الشبكة يظهر قبل ما يبني الرمز. */
  async startHotspot() {
    const before = localAddresses();
    const r = await this.hotspot.start();
    if (r.ok) await this._waitForNewAddress(before, 8000);
    return this.pairInfo();
  }

  async stopHotspot() { await this.hotspot.stop(); return this.pairInfo(); }

  /** جلسة جديدة: اسم شبكة وباسورد جديدين (الجوال اللي دخل خلاص بيفضل متصل بالشبكة الحالية). */
  async newHotspotSession() {
    const before = localAddresses();
    const r = await this.hotspot.restart();
    if (r.ok) await this._waitForNewAddress(before, 8000);
    return this.pairInfo();
  }

  /** يستنى عنوان الشبكة الجديد (عنوان الهوت سبوت عادة 192.168.137.1) قبل بناء الرمز. */
  async _waitForNewAddress(before, ms) {
    const deadline = Date.now() + ms;
    for (;;) {
      const now = localAddresses();
      const fresh = now.filter((a) => before.indexOf(a) < 0);
      if (fresh.length) return fresh[0];
      if (now.some((a) => a.startsWith('192.168.137.'))) return '192.168.137.1';
      if (Date.now() > deadline) return '';
      await sleep(300);
    }
  }

  /** جهاز برق ظهر على الشبكة: «دخل الشبكة» فقط — الرمز يفضل ظاهر لحد ما يجي اقتران حقيقي. */
  _notePeer(peer) {
    if (!this.hotspot.markJoined(peer && peer.id)) return;
    if (peer && peer.name) this.hotspot.state.joinedPeerName = peer.name;
    this.emit('joined', { peerId: (peer && peer.id) || '', peerName: (peer && peer.name) || '' });
  }

  /** جلسة برق حقيقية من الجوال (بروتوكول برق) — ده دليل الاقتران. */
  _noteSession(offer) {
    if (!this.hotspot.markPaired(offer && offer.peerId)) return;
    this.emit('paired', { peerId: (offer && offer.peerId) || '', peerName: (offer && offer.peerName) || '' });
  }

  /** اتصال يدوي بجهاز آخر بكوده أو عنوانه (للحواسيب أو حين يفشل الاكتشاف التلقائي). */
  async addManual(text) {
    const target = parseTarget(text);
    if (!target) return { error: 'الكود أو العنوان غير صحيح. اكتب الكود كما يظهر على الجهاز الآخر، أو عنوان IP.' };
    const { host, port } = target;
    const real = () => this.peers().find((p) => p.host === host && !p.id.startsWith('manual-'));
    this.discovery.probeTo(host, this.discovery.port);
    for (let i = 0; i < 12; i++) { await sleep(150); const p = real(); if (p) return { peer: p }; }
    if (!(await tcpReachable(host, port, 1500))) {
      return { error: 'ما رد الجهاز. تأكد أن برق مفتوح عليه، وأنهما على نفس الشبكة، وأن جدار الحماية يسمح لبرق.' };
    }
    const peer = { id: `manual-${host}:${port}`, name: host, platform: 'device', host, port };
    this.peerBook.pin(peer);
    this.emit('peers', this.peers());
    return { peer };
  }

  // ───────── الإعدادات والأجهزة الموثوقة ─────────
  getSettings() { return Object.assign({}, this.config.data.settings, { downloadDir: this.downloadDir }); }

  setSetting(key, value) {
    const st = this.config.data.settings;
    if (['autoStart', 'keepInTray', 'notifications', 'sendTo'].includes(key)) st[key] = !!value;
    else if (key === 'downloadDir') {
      const dir = String(value || '');
      if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); }
      st.downloadDir = dir;
    } else throw new Error('إعداد غير معروف');
    this.config.save();
    this.emit('settings', this.getSettings());
    if (key === 'downloadDir') this.emit('received');
    return this.getSettings();
  }

  trustedList() { return Object.keys(this.config.data.trusted).map((id) => ({ id, name: this.config.data.trusted[id] })); }

  removeTrusted(id) {
    delete this.config.data.trusted[id];
    this.config.save();
    return this.trustedList();
  }

  // ───────── الملفات المستلمة ─────────
  listReceived() {
    try {
      return fs.readdirSync(this.downloadDir)
        .filter((n) => !n.endsWith('.part'))
        .map((n) => { const p = path.join(this.downloadDir, n); const st = fs.statSync(p); return st.isFile() ? { name: n, path: p, size: st.size, mtime: st.mtimeMs } : null; })
        .filter(Boolean).sort((a, b) => b.mtime - a.mtime);
    } catch (_) { return []; }
  }
}

module.exports = { Engine, uniquePath };
