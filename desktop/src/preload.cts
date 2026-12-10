// Puente mínimo entre la ventana y el sistema: elegir y abrir carpetas, arranque con Windows.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('docuord', {
  pickFolder: (current?: string) => ipcRenderer.invoke('docuord:pickFolder', current),
  openPath: (p: string) => ipcRenderer.invoke('docuord:openPath', p),
  getAutoStart: () => ipcRenderer.invoke('docuord:getAutoStart'),
  setAutoStart: (on: boolean) => ipcRenderer.invoke('docuord:setAutoStart', on),
  getShare: () => ipcRenderer.invoke('docuord:getShare'),
  setShare: (action: 'on' | 'off' | 'rotate') => ipcRenderer.invoke('docuord:setShare', action),
});
