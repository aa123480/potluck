'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('widget', {
  getEnv: () => ipcRenderer.invoke('env:get'),
  onEnv: on('env:update'),

  getData: () => ipcRenderer.invoke('data:get'),
  onData: on('data:update'),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  onSettings: on('settings:update'),

  getLimits: () => ipcRenderer.invoke('limits:get'),
  refreshLimits: () => ipcRenderer.invoke('limits:refresh'),
  onLimits: on('limits:update'),

  setExpanded: (expanded) => ipcRenderer.invoke('win:expand', expanded),
  onLayout: on('win:layout'),
  hide: () => ipcRenderer.invoke('win:hide'),
  quit: () => ipcRenderer.invoke('app:quit'),

  getPotluck: () => ipcRenderer.invoke('potluck:get'),
  onPotluck: on('potluck:update'),
  onInvite: on('potluck:invite'),
  parseInvite: (text) => ipcRenderer.invoke('potluck:parse', text),
  chooseFolder: () => ipcRenderer.invoke('potluck:chooseFolder'),
  potluck: (call, ...args) => ipcRenderer.invoke('potluck:call', call, ...args),
  readPack: (root) => ipcRenderer.invoke('potluck:readPack', root),
  copy: (text) => ipcRenderer.invoke('copy', text),

  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  openFolder: (p) => ipcRenderer.invoke('open:folder', p),
});
