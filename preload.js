'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = (channel, cb) => ipcRenderer.on(channel, (_e, payload) => cb(payload));
const call = (ch) => (arg) => ipcRenderer.invoke(ch, arg);
contextBridge.exposeInMainWorld('barq', {
  getState: call('state:get'), refresh: call('peers:refresh'), pairInfo: call('pair:info'), addManual: call('peer:manual'),
  hotspotStart: call('hotspot:start'), hotspotStop: call('hotspot:stop'), hotspotNew: call('hotspot:new'),
  pickFiles: call('files:pick'), pickFolder: call('files:pickFolder'), statFiles: call('files:stat'),
  send: call('send'), sendClipboard: call('clipboard:send'), cancel: call('cancel'), dismissTransfer: call('transfer:dismiss'),
  setName: call('name:set'), respondOffer: call('offer:respond'),
  listReceived: call('received:list'), openFile: call('received:open'), reveal: call('received:reveal'), openFolder: call('folder:open'),
  getSettings: call('settings:get'), setSetting: (key, value) => ipcRenderer.invoke('settings:set', { key, value }),
  chooseDir: call('settings:chooseDir'), removeTrusted: call('trusted:remove'),
  quickInfo: call('quick:info'), quickSend: call('quick:send'), quickClose: call('quick:close'),
  onPeers: (cb) => on('peers', cb), onSelf: (cb) => on('self', cb), onTransfer: (cb) => on('transfer', cb),
  onOffer: (cb) => on('offer', cb), onOfferClosed: (cb) => on('offer-closed', cb), onReceived: (cb) => on('received', cb),
  onSettings: (cb) => on('settings', cb), onQuickFiles: (cb) => on('quick-files', cb), onJoined: (cb) => on('joined', cb), onPaired: (cb) => on('paired', cb)
});
