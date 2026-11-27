'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = (channel, cb) => ipcRenderer.on(channel, (_e, payload) => cb(payload));
contextBridge.exposeInMainWorld('barq', {
  getState: () => ipcRenderer.invoke('state:get'),
  refresh: () => ipcRenderer.invoke('peers:refresh'),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  statFiles: (paths) => ipcRenderer.invoke('files:stat', paths),
  send: (req) => ipcRenderer.invoke('send', req),
  cancel: () => ipcRenderer.invoke('cancel'),
  dismissTransfer: () => ipcRenderer.invoke('transfer:dismiss'),
  setName: (name) => ipcRenderer.invoke('name:set', name),
  respondOffer: (r) => ipcRenderer.invoke('offer:respond', r),
  listReceived: () => ipcRenderer.invoke('received:list'),
  openFile: (p) => ipcRenderer.invoke('received:open', p),
  reveal: (p) => ipcRenderer.invoke('received:reveal', p),
  openFolder: () => ipcRenderer.invoke('folder:open'),
  onPeers: (cb) => on('peers', cb),
  onSelf: (cb) => on('self', cb),
  onTransfer: (cb) => on('transfer', cb),
  onOffer: (cb) => on('offer', cb),
  onOfferClosed: (cb) => on('offer-closed', cb),
  onReceived: (cb) => on('received', cb)
});
