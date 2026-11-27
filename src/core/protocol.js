'use strict';
/**
 * بروتوكول برق للشبكة المحلية (الإصدار 1) — متطابق مع نسخة الجوال (Kotlin).
 *
 * الاكتشاف: UDP على 8989، رسائل نصية مفصولة بـ "|":
 *   BARQ1|PROBE|<id>
 *   BARQ1|HERE|<id>|<name>|<platform>|<tcpPort>
 *
 * النقل: TCP (الافتراضي 8990):
 *   المرسل  ← int32 MAGIC, byte VERSION, UTF id, UTF name, UTF platform, int32 count,
 *             ثم لكل ملف: UTF name, int64 size (-1 = غير معروف)
 *   المستقبل← byte (1 قبول / 0 رفض / 2 مشغول)
 *   المرسل  ← بيانات الملفات بالترتيب (حجم معروف: بايتات خام؛ غير معروف: قطع int32 تنتهي بصفر)
 *   المستقبل← byte 7 عند اكتمال الاستلام
 * النصوص بصيغة Java modified UTF-8 (طول 2 بايت ثم المحتوى) ليتوافق مع DataOutputStream.writeUTF.
 */
const DISCOVERY_PORT = 8989;
const TRANSFER_PORT = 8990;
const MAGIC = 0x42415251;
const VERSION = 1;
const MAX_FILES = 10000;
const REPLY = { REJECT: 0, ACCEPT: 1, BUSY: 2 };
const ACK = 7;

function cleanLabel(raw, max = 40) {
  const s = String(raw).replace(/[\u0000-\u001f\u007f-\u009f|]/g, '').trim().slice(0, max);
  return s || 'جهاز';
}

const RESERVED = new Set(['CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9']);

/** اسم ملف آمن على ويندوز وأندرويد: بلا مسارات ولا محارف ممنوعة ولا أسماء محجوزة. */
function safeFileName(raw) {
  let n = String(raw);
  n = n.slice(n.lastIndexOf('/') + 1);
  n = n.slice(n.lastIndexOf('\\') + 1);
  n = n.replace(/[\u0000-\u001f\u007f-\u009f<>:"|?*]/g, '').trim().replace(/^\.+|\.+$/g, '');
  if (n.length > 150) {
    const dot = n.lastIndexOf('.');
    const ext = dot >= 0 ? n.slice(dot + 1) : '';
    n = (ext && ext.length <= 10) ? n.slice(0, 140) + '.' + ext : n.slice(0, 150);
  }
  if (!n.trim()) n = 'file';
  if (RESERVED.has(n.split('.')[0].toUpperCase())) n = '_' + n;
  return n;
}

/** Java DataOutputStream.writeUTF: modified UTF-8 (U+0000 → C0 80، والأزواج البديلة كل نصف 3 بايت). */
function encodeUTF(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 1 && c <= 0x7f) bytes.push(c);
    else if (c <= 0x7ff) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  if (bytes.length > 65535) throw new Error('UTF string too long');
  const out = Buffer.alloc(2 + bytes.length);
  out.writeUInt16BE(bytes.length, 0);
  Buffer.from(bytes).copy(out, 2);
  return out;
}

function decodeUTF(buf) {
  let s = '';
  let i = 0;
  while (i < buf.length) {
    const a = buf[i++];
    if (a < 0x80) s += String.fromCharCode(a);
    else if ((a & 0xe0) === 0xc0) {
      if (i >= buf.length) throw new Error('Bad UTF');
      s += String.fromCharCode(((a & 0x1f) << 6) | (buf[i++] & 0x3f));
    } else if ((a & 0xf0) === 0xe0) {
      if (i + 1 >= buf.length) throw new Error('Bad UTF');
      const b = buf[i++]; const c = buf[i++];
      s += String.fromCharCode(((a & 0x0f) << 12) | ((b & 0x3f) << 6) | (c & 0x3f));
    } else throw new Error('Bad UTF');
  }
  return s;
}

class TransferRejected extends Error {
  constructor(code) {
    super(code === REPLY.BUSY ? 'الجهاز الآخر مشغول بنقل آخر' : 'رفض الجهاز الآخر الاستقبال');
    this.code = code;
    this.name = 'TransferRejected';
  }
}
class TransferCancelled extends Error {
  constructor() { super('تم إلغاء النقل'); this.name = 'TransferCancelled'; }
}

module.exports = {
  DISCOVERY_PORT, TRANSFER_PORT, MAGIC, VERSION, MAX_FILES, REPLY, ACK,
  cleanLabel, safeFileName, encodeUTF, decodeUTF, TransferRejected, TransferCancelled
};
