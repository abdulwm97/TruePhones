import { contextBridge, ipcRenderer } from 'electron';

export interface TruePhonesAPI {
  isElectron: boolean;
  openTextFile: (
    filters?: Array<{ name: string; extensions: string[] }>
  ) => Promise<{ name: string; content: string } | null>;
  openBinaryFile: (
    filters?: Array<{ name: string; extensions: string[] }>
  ) => Promise<{ name: string; base64: string } | null>;
  saveTextFile: (defaultName: string, content: string) => Promise<boolean>;
  loadState: () => Promise<string | null>;
  saveState: (json: string) => Promise<boolean>;
  resetState: () => Promise<boolean>;
  setLoopbackMute: (mute: boolean) => Promise<void>;
  setMiniBarMode: (enabled: boolean) => Promise<void>;
}

const api: TruePhonesAPI = {
  isElectron: true,
  openTextFile: (filters) => ipcRenderer.invoke('dialog:openTextFile', filters),
  openBinaryFile: (filters) => ipcRenderer.invoke('dialog:openBinaryFile', filters),
  saveTextFile: (defaultName, content) =>
    ipcRenderer.invoke('dialog:saveTextFile', defaultName, content),
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (json) => ipcRenderer.invoke('state:save', json),
  resetState: () => ipcRenderer.invoke('state:reset'),
  setLoopbackMute: (mute) => ipcRenderer.invoke('audio:setLoopbackMute', mute),
  setMiniBarMode: (enabled) => ipcRenderer.invoke('window:setMiniBar', enabled)
};

contextBridge.exposeInMainWorld('truephonesAPI', api);
