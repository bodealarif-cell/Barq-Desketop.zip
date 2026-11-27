'use strict';
const net = require('net');
const fs = require('fs');
const { ByteReader, writeBuf } = require('./bytes');
const P = require('./protocol');

function i32(n) { const b = Buffer.alloc(4); b.writeInt32BE(n, 0); return b; }
function i64(n) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(n), 0); return b; }

function endStream(stream) {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.once('finish', resolve);
    stream.end();
  });
}

/**
 * خادم الاستقبال: يقبل اتصالاً واحداً نشطاً في كل مرة.
 * handler: {
 *   decide(offer) → Promise<boolean>,
 *   openSink(offer, index, file) → Promise<{ stream, finish(ok) }>,
 *   onFile(offer, index, count, name, size), onBytes(offer, n), onDone(offer, error|null)
 * }
 */
class Receiver {
  constructor(handler) {
    this.handler = handler;
    this.server = null;
    this.busy = false;
    this.active = null;
  }

  start(preferredPort = P.TRANSFER_PORT) {
    return new Promise((resolve, reject) => {
      const open = (port) => {
        const server = net.createServer((s) => this._handle(s));
        server.once('error', (e) => {
          if (port !== 0 && e.code === 'EADDRINUSE') open(0); else reject(e);
        });
        server.listen(port, () => { this.server = server; resolve(server.address().port); });
      };
      open(preferredPort);
    });
  }

  stop() {
    if (this.server) { try { this.server.close(); } catch (_) { /* ignore */ } }
    this.server = null;
    this.cancelActive();
  }

  cancelActive() { if (this.active) this.active.destroy(); }

  async _handle(socket) {
    socket.setNoDelay(true);
    socket.setTimeout(15000);
    socket.on('timeout', () => socket.destroy(new Error('انتهت المهلة')));
    socket.on('error', () => { /* يُعالَج عبر ByteReader */ });
    const r = new ByteReader(socket);
    let offer = null;
    let holds = false;
    try {
      if ((await r.readI32()) !== P.MAGIC) { socket.destroy(); return; }
      if ((await r.readU8()) !== P.VERSION) { socket.end(Buffer.from([P.REPLY.REJECT])); return; }
      const id = (await r.readUTF()).slice(0, 64);
      const name = P.cleanLabel(await r.readUTF());
      const platform = (await r.readUTF()).slice(0, 12);
      const count = await r.readI32();
      if (count < 1 || count > P.MAX_FILES) throw new Error('عدد الملفات غير صالح');
      const files = [];
      for (let i = 0; i < count; i++) {
        const fname = P.safeFileName(await r.readUTF());
        const size = await r.readI64();
        if (size < -1) throw new Error('حجم ملف غير صالح');
        files.push({ name: fname, size });
      }
      offer = { peerId: id, peerName: name, platform, host: socket.remoteAddress || '', files };
      offer.totalBytes = files.some((f) => f.size < 0) ? -1 : files.reduce((a, f) => a + f.size, 0);

      if (this.busy) { socket.end(Buffer.from([P.REPLY.BUSY])); return; }
      this.busy = true; holds = true; this.active = socket;

      socket.setTimeout(0); // ننتظر قرار المستخدم
      let accepted = false;
      try { accepted = await this.handler.decide(offer); } catch (_) { accepted = false; }
      await writeBuf(socket, Buffer.from([accepted ? P.REPLY.ACCEPT : P.REPLY.REJECT]));
      if (!accepted) { socket.end(); return; }

      socket.setTimeout(30000);
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        this.handler.onFile(offer, i, files.length, f.name, f.size);
        const sink = await this.handler.openSink(offer, i, f);
        let ok = false;
        const onBytes = (n) => this.handler.onBytes(offer, n);
        try {
          if (f.size >= 0) await r.pipeTo(sink.stream, f.size, onBytes);
          else {
            for (;;) {
              const len = await r.readI32();
              if (len === 0) break;
              if (len < 0 || len > (1 << 20)) throw new Error('قطعة غير صالحة');
              await r.pipeTo(sink.stream, len, onBytes);
            }
          }
          await endStream(sink.stream);
          ok = true;
        } finally {
          if (!ok) { try { sink.stream.destroy(); } catch (_) { /* ignore */ } }
          await sink.finish(ok);
        }
      }
      await writeBuf(socket, Buffer.from([P.ACK]));
      socket.end();
      this.handler.onDone(offer, null);
    } catch (e) {
      if (offer && holds) this.handler.onDone(offer, e);
      socket.destroy();
    } finally {
      if (holds) { this.active = null; this.busy = false; }
    }
  }
}

/** جلسة إرسال واحدة إلى [peer]؛ files: [{ path, name, size }]. */
class SendSession {
  constructor({ peer, files, self, onFile = () => {}, onBytes = () => {} }) {
    this.peer = peer; this.files = files; this.self = self;
    this.onFile = onFile; this.onBytes = onBytes;
    this.socket = null; this.cancelled = false;
  }

  cancel() { this.cancelled = true; if (this.socket) this.socket.destroy(); }

  async run() {
    if (!this.files.length) throw new Error('لا توجد ملفات');
    const socket = net.connect({ host: this.peer.host, port: this.peer.port });
    this.socket = socket;
    socket.setNoDelay(true);
    socket.on('error', () => { /* يُعالَج عبر ByteReader */ });
    socket.on('timeout', () => socket.destroy(new Error('انتهت المهلة')));
    try {
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => { socket.destroy(); reject(new Error('تعذّر الاتصال بالجهاز')); }, 5000);
        socket.once('connect', () => { clearTimeout(t); resolve(); });
        socket.once('error', (e) => { clearTimeout(t); reject(e); });
      });
      const r = new ByteReader(socket);
      const parts = [i32(P.MAGIC), Buffer.from([P.VERSION]),
        P.encodeUTF(this.self.id), P.encodeUTF(P.cleanLabel(this.self.name)), P.encodeUTF(this.self.platform),
        i32(this.files.length)];
      this.files.forEach((f) => { parts.push(P.encodeUTF(P.safeFileName(f.name)), i64(f.size)); });
      await writeBuf(socket, Buffer.concat(parts));

      socket.setTimeout(70000); // ينتظر قرار المستخدم على الجهاز الآخر
      const reply = await r.readU8();
      if (reply !== P.REPLY.ACCEPT) throw new P.TransferRejected(reply);

      socket.setTimeout(30000);
      for (let i = 0; i < this.files.length; i++) {
        const f = this.files[i];
        if (this.cancelled) throw new P.TransferCancelled();
        this.onFile(i, this.files.length, f.name, f.size);
        let sent = 0;
        const rs = fs.createReadStream(f.path, { highWaterMark: 1 << 20 });
        try {
          for await (const chunk of rs) {
            if (this.cancelled) throw new P.TransferCancelled();
            await writeBuf(socket, chunk);
            sent += chunk.length;
            this.onBytes(chunk.length);
          }
        } finally { rs.destroy(); }
        if (sent !== f.size) throw new Error('تغيّر حجم الملف أثناء الإرسال: ' + f.name);
      }
      if ((await r.readU8()) !== P.ACK) throw new Error('لم يؤكد الجهاز الآخر الاستلام');
      socket.end();
    } catch (e) {
      socket.destroy();
      if (this.cancelled) throw new P.TransferCancelled();
      throw e;
    }
  }
}

module.exports = { Receiver, SendSession };
