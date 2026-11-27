'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const P = require('./core/protocol');
const { Discovery, PeerBook, localAddresses } = require('./core/discovery');
const { Receiver, SendSession } = require('./core/transfer');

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
    this.downloadDir = downloadDir;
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
  }

  // ───────── دورة الحياة ─────────
  async start() {
    fs.mkdirSync(this.downloadDir, { recursive: true });
    this.port = await this.receiver.start(this.transferPortPref);
    this.discovery.listeningPort = this.port;
    this.discovery.on('peer', (p) => { if (this.peerBook.seen(p)) this.emit('peers', this.peers()); });
    await this.discovery.start();
    this.discovery.probe();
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
  async send(peerId, paths) {
    if (this.t.phase === 'active') throw new Error('هناك نقل جارٍ الآن');
    const peer = this.peerBook.get(peerId);
    if (!peer) throw new Error('الجهاز لم يعد ظاهراً على الشبكة');
    const files = [];
    for (const p of paths) {
      const st = fs.statSync(p);
      if (st.isFile()) files.push({ path: p, name: path.basename(p), size: st.size });
    }
    if (!files.length) throw new Error('لم تُختر ملفات صالحة');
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
    ).then(() => { if (this.session === session) this.session = null; });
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
