'use strict';
// واجهة تجريبية بدل المحرك الحقيقي، لتصوير كل حالات الواجهة
const { contextBridge, ipcRenderer } = require('electron');
const cbs = {};
const on = (ev, cb) => { cbs[ev] = cb; };
ipcRenderer.on('demo', (_e, m) => { if (cbs[m.ev]) cbs[m.ev](m.payload); });
const peers = [
  { id: 'p1', name: 'Pixel أحمد', platform: 'android', host: '192.168.1.23', port: 8990 },
  { id: 'p2', name: 'Galaxy سارة', platform: 'android', host: '192.168.1.40', port: 8990 }
];
const files = [
  { path: 'C:\\a\\تقرير المشروع.pdf', name: 'تقرير المشروع.pdf', size: 4_820_000 },
  { path: 'C:\\a\\IMG_2041.jpg', name: 'IMG_2041.jpg', size: 3_140_000 },
  { path: 'C:\\a\\فيديو الرحلة.mp4', name: 'فيديو الرحلة.mp4', size: 412_000_000 }
];
const received = [
  { name: 'WhatsApp 2.24.apk', path: 'C:\\d\\WhatsApp.apk', size: 62_000_000, mtime: Date.now() - 3600e3 },
  { name: 'صورة العائلة.jpg', path: 'C:\\d\\f.jpg', size: 2_900_000, mtime: Date.now() - 86400e3 },
  { name: 'محاضرة 3.mp4', path: 'C:\\d\\m.mp4', size: 188_000_000, mtime: Date.now() - 3 * 86400e3 }
];
contextBridge.exposeInMainWorld('barq', {
  getState: async () => ({ self: { id: 's', name: 'حاسوب المكتب', addresses: ['192.168.1.10'], port: 8990 }, peers: [], transfer: { phase: 'idle' }, offers: [] }),
  refresh: async () => {}, pickFiles: async () => files, statFiles: async () => files, send: async () => ({ ok: true }),
  cancel: async () => {}, dismissTransfer: async () => {}, setName: async (n) => n, respondOffer: async () => {},
  listReceived: async () => received, openFile: async () => {}, reveal: async () => {}, openFolder: async () => {},
  onPeers: (cb) => on('peers', cb), onSelf: (cb) => on('self', cb), onTransfer: (cb) => on('transfer', cb),
  onOffer: (cb) => on('offer', cb), onOfferClosed: (cb) => on('offer-closed', cb), onReceived: (cb) => on('received', cb)
});
