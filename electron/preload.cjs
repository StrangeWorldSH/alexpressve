const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('__ALEXPRESS_DESKTOP__', {
  platform: process.platform,
  module: process.env.ALEXPRESS_MODULE || 'compradores',
});
