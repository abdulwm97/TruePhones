interface ElectronBridge {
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
  resetState?: () => Promise<boolean>;
  setLoopbackMute: (mute: boolean) => Promise<void>;
  setMiniBarMode?: (enabled: boolean) => Promise<void>;
}

declare global {
  interface Window {
    truephonesAPI?: ElectronBridge;
  }
}

const STATE_STORAGE_KEY = 'truephones-state-v1';

export async function loadPersistedState(): Promise<string | null> {
  if (window.truephonesAPI?.loadState) {
    return window.truephonesAPI.loadState();
  }
  try {
    return localStorage.getItem(STATE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export async function savePersistedState(json: string): Promise<void> {
  if (window.truephonesAPI?.saveState) {
    await window.truephonesAPI.saveState(json);
    return;
  }
  try {
    localStorage.setItem(STATE_STORAGE_KEY, json);
  } catch {
    // ignore storage quota errors
  }
}

export async function resetPersistedState(): Promise<void> {
  if (window.truephonesAPI?.resetState) {
    await window.truephonesAPI.resetState().catch(() => {});
  }
  try {
    localStorage.removeItem(STATE_STORAGE_KEY);
    localStorage.removeItem('truephones_favorites_v1');
    localStorage.removeItem('truephones_advanced_dsp_v1');
  } catch {
    // ignore storage errors
  }
}

export async function openTextFileDialog(
  accept = '.txt,.json'
): Promise<{ name: string; content: string } | null> {
  if (window.truephonesAPI?.openTextFile) {
    return window.truephonesAPI.openTextFile([
      { name: 'EQ / SOFA Profiles', extensions: ['txt', 'json'] },
      { name: 'All Files', extensions: ['*'] }
    ]);
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      resolve({ name: file.name, content: await file.text() });
    };
    input.click();
  });
}

export async function openBinaryFileDialog(
  accept = '.wav,.json'
): Promise<{ name: string; buffer: ArrayBuffer } | null> {
  if (window.truephonesAPI?.openBinaryFile) {
    const res = await window.truephonesAPI.openBinaryFile([
      { name: 'HRIR / SOFA Files', extensions: ['wav', 'json'] },
      { name: 'All Files', extensions: ['*'] }
    ]);
    if (!res) return null;
    const binStr = atob(res.base64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return { name: res.name, buffer: bytes.buffer };
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      resolve({ name: file.name, buffer: await file.arrayBuffer() });
    };
    input.click();
  });
}

export async function saveTextFileDialog(defaultName: string, content: string): Promise<boolean> {
  if (window.truephonesAPI?.saveTextFile) {
    return window.truephonesAPI.saveTextFile(defaultName, content);
  }
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = defaultName;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

export async function setLoopbackMute(mute: boolean): Promise<void> {
  if (window.truephonesAPI?.setLoopbackMute) {
    await window.truephonesAPI.setLoopbackMute(mute);
  }
}

export async function setMiniBarMode(enabled: boolean): Promise<void> {
  if (window.truephonesAPI?.setMiniBarMode) {
    await window.truephonesAPI.setMiniBarMode(enabled);
  }
}

export function isElectronApp(): boolean {
  return Boolean(window.truephonesAPI?.isElectron);
}
