'use strict';
/**
 * الاقتران والاتصال المباشر:
 *  - رمز QR (للجوال): barq://c?v=1&i=<id>&h=<ip1,ip2>&p=<port>
 *    وإذا كانت شبكة الحاسوب شغّالة: v=2&...&w=<اسم الشبكة>&k=<الباسورد>
 *    (الصيغة 1 القديمة تفضل مقروءة عند الجوال، والصيغة 2 هي اللي بتخلي الجوال يدخل الشبكة لوحده)
 *  - كود الاتصال (لحاسوب آخر): 8 رموز "ABCD-EFGH" مشتقة من عنوان الشبكة (IPv4) + رمز تحقق
 *    يكشف أخطاء الكتابة. يكفي أن يكتب الطرف الآخر الكود (أو عنوان IP مباشرة) ليتصل.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32 بلا حروف ملتبسة
const { TRANSFER_PORT } = require('./core/protocol');

function isIPv4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  return !!m && m.slice(1).every((x) => Number(x) <= 255);
}

function checkChar(digits) {
  let sum = 0;
  digits.forEach((d, i) => { sum += d * (i + 3); });
  return sum % 32;
}

/** 192.168.1.23 → "XXXX-XXXX" */
function encodeAddress(ip) {
  if (!isIPv4(ip)) throw new Error('عنوان غير صالح');
  const p = ip.split('.').map(Number);
  let n = ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
  const digits = [];
  for (let i = 0; i < 7; i++) { digits.unshift(n % 32); n = Math.floor(n / 32); }
  digits.push(checkChar(digits));
  const s = digits.map((d) => ALPHABET[d]).join('');
  return s.slice(0, 4) + '-' + s.slice(4);
}

/** يعيد عنوان IPv4 أو null إن كان الكود خاطئاً. */
function decodeCode(text) {
  const s = String(text).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  if (s.length !== 8) return null;
  const digits = [];
  for (const ch of s) { const v = ALPHABET.indexOf(ch); if (v < 0) return null; digits.push(v); }
  const data = digits.slice(0, 7);
  if (checkChar(data) !== digits[7]) return null;
  let n = 0;
  data.forEach((d) => { n = n * 32 + d; });
  if (n > 0xFFFFFFFF) return null;
  return [Math.floor(n / 16777216) % 256, Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].join('.');
}

/**
 * يبني رابط الاقتران. الصيغة 2 تُستعمل فقط لو فيه شبكة (اسم + باسورد صالح)،
 * وغير كده تفضل الصيغة 1 زي ما هي — أي إصدار قديم من الجوال يقرأها عادي.
 */
function buildPairUri({ id, addresses, port, ssid = '', pass = '' }) {
  const name = String(ssid || '').trim().slice(0, 32);
  const secret = String(pass || '').slice(0, 63);
  const hasWifi = name.length > 0 && secret.length >= 8;
  const q = ['v=' + (hasWifi ? 2 : 1), 'i=' + encodeURIComponent(id), 'h=' + addresses.slice(0, 3).join(','), 'p=' + port];
  if (hasWifi) q.push('w=' + encodeURIComponent(name), 'k=' + encodeURIComponent(secret));
  return 'barq://c?' + q.join('&');
}

function parsePairUri(text) {
  const m = /^barq:\/\/c\?(.+)$/.exec(String(text).trim());
  if (!m) return null;
  const q = {};
  m[1].split('&').forEach((kv) => { const i = kv.indexOf('='); if (i > 0) q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
  const hosts = String(q.h || '').split(',').filter(isIPv4);
  const port = parseInt(q.p, 10);
  if (!hosts.length || !(port >= 1 && port <= 65535)) return null;
  const out = { id: q.i || '', hosts, port };
  // الصيغة 2: شبكة الحاسوب (اختيارية)
  const ssid = String(q.w || '').trim().slice(0, 32);
  const pass = String(q.k || '').slice(0, 63);
  if (ssid) { out.ssid = ssid; out.pass = pass; }
  return out;
}

/** يقبل: كوداً، أو IP، أو IP:port، أو رابط QR. يرجع { host, port } أو null. */
function parseTarget(text) {
  const t = String(text).trim();
  if (!t) return null;
  const uri = parsePairUri(t);
  if (uri) return { host: uri.hosts[0], port: uri.port };
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(t);
  if (m && isIPv4(m[1])) {
    const port = m[2] ? parseInt(m[2], 10) : TRANSFER_PORT;
    return port >= 1 && port <= 65535 ? { host: m[1], port } : null;
  }
  const ip = decodeCode(t);
  return ip ? { host: ip, port: TRANSFER_PORT } : null;
}

module.exports = { encodeAddress, decodeCode, buildPairUri, parsePairUri, parseTarget, isIPv4 };
