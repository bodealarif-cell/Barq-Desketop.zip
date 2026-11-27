'use strict';
const { once } = require('events');
const { decodeUTF } = require('./protocol');

/** قارئ بايتات فوق Socket: قراءة دقيقة بعدد محدد، وتمرير مباشر لمجرى كتابة مع ضغط عكسي. */
class ByteReader {
  constructor(socket, highWaterMark = 4 * 1024 * 1024) {
    this.socket = socket;
    this.hwm = highWaterMark;
    this.chunks = [];
    this.buffered = 0;
    this.waiter = null;
    this.ended = false;
    this.error = null;
    socket.on('data', (c) => {
      this.chunks.push(c);
      this.buffered += c.length;
      if (this.buffered >= this.hwm) socket.pause();
      this._notify();
    });
    socket.on('end', () => { this.ended = true; this._notify(); });
    socket.on('close', () => { this.ended = true; this._notify(); });
    socket.on('error', (e) => { this.error = e; this._notify(); });
  }

  _notify() { const w = this.waiter; this.waiter = null; if (w) w(); }

  async _need(n) {
    while (this.buffered < n) {
      if (this.error) throw this.error;
      if (this.ended) throw new Error('انقطع الاتصال');
      await new Promise((r) => { this.waiter = r; });
    }
  }

  _afterTake() { if (this.buffered < this.hwm / 2 && this.socket.isPaused()) this.socket.resume(); }

  _take(n) {
    const parts = [];
    let need = n;
    while (need > 0) {
      const c = this.chunks[0];
      if (c.length <= need) { parts.push(c); this.chunks.shift(); need -= c.length; } else {
        parts.push(c.subarray(0, need)); this.chunks[0] = c.subarray(need); need = 0;
      }
    }
    this.buffered -= n;
    this._afterTake();
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }

  async read(n) { if (n === 0) return Buffer.alloc(0); await this._need(n); return this._take(n); }
  async readU8() { return (await this.read(1))[0]; }
  async readI32() { return (await this.read(4)).readInt32BE(0); }
  async readI64() { return Number((await this.read(8)).readBigInt64BE(0)); }
  async readUTF() { const len = (await this.read(2)).readUInt16BE(0); return decodeUTF(await this.read(len)); }

  /** يكتب [n] بايت إلى [writable] مع احترام الضغط العكسي. */
  async pipeTo(writable, n, onBytes) {
    let remaining = n;
    while (remaining > 0) {
      await this._need(1);
      const take = Math.min(remaining, this.buffered, 1 << 20);
      const buf = this._take(take);
      remaining -= take;
      if (!writable.write(buf)) await once(writable, 'drain');
      onBytes(take);
    }
  }
}

/** ينتظر تفريغ المخزن أو انقطاع الاتصال. */
function drainOrClose(socket) {
  return new Promise((resolve, reject) => {
    const onDrain = () => { cleanup(); resolve(); };
    const onClose = () => { cleanup(); reject(new Error('انقطع الاتصال')); };
    const cleanup = () => { socket.off('drain', onDrain); socket.off('close', onClose); socket.off('error', onClose); };
    socket.once('drain', onDrain); socket.once('close', onClose); socket.once('error', onClose);
  });
}

async function writeBuf(socket, buf) {
  if (socket.destroyed) throw new Error('انقطع الاتصال');
  if (!socket.write(buf)) await drainOrClose(socket);
}

module.exports = { ByteReader, writeBuf };
