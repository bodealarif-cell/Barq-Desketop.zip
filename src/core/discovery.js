'use strict';
const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');
const { DISCOVERY_PORT, cleanLabel } = require('./protocol');

/** عناوين البث لكل واجهة شبكة IPv4 فعّالة + البث العام. */
function broadcastTargets() {
  const out = new Set(['255.255.255.255']);
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((name) => {
    (ifs[name] || []).forEach((ni) => {
      if ((ni.family !== 'IPv4' && ni.family !== 4) || ni.internal) return;
      const ip = ni.address.split('.').map(Number);
      const mask = ni.netmask.split('.').map(Number);
      out.add(ip.map((b, i) => (b | (~mask[i] & 255))).join('.'));
    });
  });
  return Array.from(out);
}

/** عناوين هذا الجهاز على الشبكة (للعرض). */
function localAddresses() {
  const res = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((name) => {
    (ifs[name] || []).forEach((ni) => {
      if ((ni.family === 'IPv4' || ni.family === 4) && !ni.internal && !ni.address.startsWith('169.254.')) res.push(ni.address);
    });
  });
  // عناوين الشبكات المنزلية/الجوال أولاً (192.168 ثم 10 ثم 172.16-31)
  const rank = (a) => (a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3);
  return res.sort((a, b) => rank(a) - rank(b));
}

/**
 * اكتشاف الأجهزة على نفس الشبكة بدون إنترنت.
 * الجهاز المستعد للاستقبال (listeningPort > 0) يرد على PROBE ويعلن عن نفسه كل ثانيتين.
 */
class Discovery extends EventEmitter {
  constructor({ id, name, platform = 'windows', port = DISCOVERY_PORT }) {
    super();
    this.id = id;
    this.name = cleanLabel(name);
    this.platform = platform;
    this.port = port;
    this.listeningPort = 0;
    this.sock = null;
    this.timer = null;
  }

  setName(name) { this.name = cleanLabel(name); }

  start() {
    return new Promise((resolve) => {
      const open = (bindPort) => {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('message', (msg, rinfo) => this._handle(msg.toString('utf8'), rinfo));
        sock.on('error', () => { /* شبكة غير متاحة: نتجاهل */ });
        sock.once('error', (e) => {
          if (bindPort !== 0 && e && e.code === 'EADDRINUSE') {
            try { sock.close(); } catch (_) { /* ignore */ }
            open(0); // المنفذ مشغول: نرسل ونستقبل الردود المباشرة فقط
          }
        });
        sock.bind(bindPort, () => {
          try { sock.setBroadcast(true); } catch (_) { /* ignore */ }
          this.sock = sock;
          this.timer = setInterval(() => this._announce(), 2000);
          if (this.timer.unref) this.timer.unref();
          resolve();
        });
      };
      open(this.port);
    });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.sock) { try { this.sock.close(); } catch (_) { /* ignore */ } }
    this.sock = null;
  }

  _hereMessage() { return `BARQ1|HERE|${this.id}|${this.name}|${this.platform}|${this.listeningPort}`; }

  _send(text, host, port) {
    if (!this.sock) return;
    const data = Buffer.from(text, 'utf8');
    try { this.sock.send(data, 0, data.length, port, host, () => {}); } catch (_) { /* ignore */ }
  }

  _announce() {
    if (this.listeningPort <= 0) return;
    const msg = this._hereMessage();
    broadcastTargets().forEach((h) => this._send(msg, h, this.port));
  }

  /** يبث "من هناك؟" على كل الشبكات المتصلة. */
  probe() {
    const msg = `BARQ1|PROBE|${this.id}`;
    broadcastTargets().forEach((h) => this._send(msg, h, this.port));
  }

  probeTo(host, port) { this._send(`BARQ1|PROBE|${this.id}`, host, port); }

  _handle(text, rinfo) {
    const parts = text.split('|');
    if (parts.length < 3 || parts[0] !== 'BARQ1') return;
    const id = parts[2];
    if (!id || id === this.id || id.length > 64) return;
    if (parts[1] === 'PROBE') {
      if (this.listeningPort > 0) this._send(this._hereMessage(), rinfo.address, rinfo.port);
    } else if (parts[1] === 'HERE') {
      if (parts.length < 6) return;
      const port = parseInt(parts[5], 10);
      if (!(port >= 1 && port <= 65535)) return;
      this.emit('peer', {
        id, name: cleanLabel(parts[3]), platform: String(parts[4]).slice(0, 12),
        host: rinfo.address, port
      });
    }
  }
}

/** قائمة الأجهزة المرئية الآن؛ يسقط الجهاز إذا لم يُسمع منه خلال [ttlMs]. */
class PeerBook {
  constructor(ttlMs = 7000) { this.ttl = ttlMs; this.map = new Map(); }
  seen(p) {
    const prev = this.map.get(p.id);
    this.map.set(p.id, { peer: p, t: Date.now() });
    return !prev || prev.peer.host !== p.host || prev.peer.port !== p.port || prev.peer.name !== p.name;
  }
  prune() {
    const now = Date.now();
    let changed = false;
    this.map.forEach((v, k) => { if (now - v.t > this.ttl) { this.map.delete(k); changed = true; } });
    return changed;
  }
  get(id) { const v = this.map.get(id); return v ? v.peer : null; }
  list() {
    return Array.from(this.map.values()).map((v) => v.peer)
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }
}

module.exports = { Discovery, PeerBook, broadcastTargets, localAddresses };
