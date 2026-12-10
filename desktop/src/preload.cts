// Puente mínimo entre la ventana y el sistema: elegir y abrir carpetas, arranque con Windows.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('legajo', {
  pickFolder: (current?: string) => ipcRenderer.invoke('legajo:pickFolder', current),
  openPath: (p: string) => ipcRenderer.invoke('legajo:openPath', p),
  getAutoStart: () => ipcRenderer.invoke('legajo:getAutoStart'),
  setAutoStart: (on: boolean) => ipcRenderer.invoke('legajo:setAutoStart', on),
});
