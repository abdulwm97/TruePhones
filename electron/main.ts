import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

let mainWindow: BrowserWindow | null = null;
let loopbackMuteDefault = false;
let savedNormalBounds: Electron.Rectangle | null = null;

// Allow Web Audio live monitoring to auto-start on launch without manual Play click,
// and stop Chromium WebRTC from altering Windows microphone/loopback input gain.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'WebRtcAllowInputVolumeAdjustment');

function getStateFilePath(): string {
  return path.join(app.getPath('userData'), 'truephones-state.json');
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#0a0d12',
    title: 'TruePhones — Precision Headphone & Spatial Monitoring',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const isDevLocal =
      !app.isPackaged &&
      process.env.NODE_ENV !== 'production' &&
      targetUrl.startsWith('http://localhost:');
    if (!isDevLocal && !targetUrl.startsWith('file://')) {
      event.preventDefault();
    }
  });

  const isDevMode = !app.isPackaged && process.env.NODE_ENV !== 'production';
  const cspHeader = isDevMode
    ? "default-src 'self' http://localhost:5174; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: http://localhost:5174; worker-src 'self' blob: http://localhost:5174; style-src 'self' 'unsafe-inline' http://localhost:5174; img-src 'self' data: blob: http://localhost:5174; media-src 'self' blob:; connect-src 'self' http://localhost:5174 ws://localhost:5174; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    : "default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [cspHeader]
      }
    });
  });

  // Allow live audio input / virtual cable capture & WASAPI display loopback cleanly
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'display-capture') {
      callback(true);
      return;
    }
    callback(false);
  });

  // Route getDisplayMedia() audio requests to Windows WASAPI loopback
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        if (sources.length === 0) {
          callback({});
          return;
        }
        callback({
          video: sources[0],
          audio: loopbackMuteDefault ? 'loopbackWithMute' : 'loopback'
        });
      })
      .catch(() => {
        callback({});
      });
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5174';
  if (!app.isPackaged && process.env.NODE_ENV !== 'production') {
    mainWindow.loadURL(devUrl).catch(() => {
      mainWindow?.loadFile(path.join(__dirname, '../dist/index.html'));
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_BINARY_FILE_BYTES = 64 * 1024 * 1024; // 64 MB
const MAX_SAVE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_STATE_BYTES = 2 * 1024 * 1024; // 2 MB

function sanitizeFilters(
  filters: unknown,
  fallback: Electron.FileFilter[]
): Electron.FileFilter[] {
  if (!Array.isArray(filters)) return fallback;
  const clean: Electron.FileFilter[] = [];
  for (const item of filters) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as Electron.FileFilter).name === 'string' &&
      Array.isArray((item as Electron.FileFilter).extensions)
    ) {
      const exts = (item as Electron.FileFilter).extensions.filter(
        (ext): ext is string => typeof ext === 'string' && /^[a-z0-9*]{1,12}$/i.test(ext)
      );
      if (exts.length > 0) {
        clean.push({ name: (item as Electron.FileFilter).name.slice(0, 64), extensions: exts });
      }
    }
  }
  return clean.length > 0 ? clean : fallback;
}

// IPC: Open AutoEQ / Oratory1990 / JSON text file
ipcMain.handle('dialog:openTextFile', async (_event, filters?: unknown) => {
  if (!mainWindow) return null;
  try {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: sanitizeFilters(filters, [
        { name: 'EQ / SOFA Profiles', extensions: ['txt', 'json'] },
        { name: 'All Files', extensions: ['*'] }
      ])
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_TEXT_FILE_BYTES) return null;
    return {
      name: path.basename(filePath),
      content: fs.readFileSync(filePath, 'utf8')
    };
  } catch {
    return null;
  }
});

// IPC: Open binary file (WAV HRIR / BRIR)
ipcMain.handle('dialog:openBinaryFile', async (_event, filters?: unknown) => {
  if (!mainWindow) return null;
  try {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: sanitizeFilters(filters, [
        { name: 'HRIR Files', extensions: ['wav', 'json'] },
        { name: 'All Files', extensions: ['*'] }
      ])
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_BINARY_FILE_BYTES) return null;
    const buf = fs.readFileSync(filePath);
    return {
      name: path.basename(filePath),
      base64: buf.toString('base64')
    };
  } catch {
    return null;
  }
});

// IPC: Save exported AutoEQ / JSON file
ipcMain.handle('dialog:saveTextFile', async (_event, defaultName: unknown, content: unknown) => {
  if (!mainWindow) return false;
  if (typeof defaultName !== 'string' || typeof content !== 'string') return false;
  if (Buffer.byteLength(content, 'utf8') > MAX_SAVE_FILE_BYTES) return false;
  try {
    const safeName = path.basename(defaultName).slice(0, 128) || 'truephones-export.txt';
    const res = await dialog.showSaveDialog(mainWindow, {
      defaultPath: safeName,
      filters: [
        { name: 'AutoEQ / EqualizerAPO', extensions: ['txt'] },
        { name: 'JSON Profile', extensions: ['json'] }
      ]
    });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, content, 'utf8');
    return true;
  } catch {
    return false;
  }
});

// IPC: Persist user state (with automatic backup & clean recovery on corrupted JSON)
ipcMain.handle('state:load', async () => {
  try {
    const fp = getStateFilePath();
    if (!fs.existsSync(fp)) return null;
    const stat = fs.statSync(fp);
    if (stat.size > MAX_STATE_BYTES) return null;
    const raw = fs.readFileSync(fp, 'utf8');
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Root state value is not a plain object');
      }
      return raw;
    } catch (parseErr) {
      const backupPath = path.join(
        path.dirname(fp),
        `truephones-state.corrupt-${Date.now()}.json`
      );
      try {
        fs.copyFileSync(fp, backupPath);
        fs.unlinkSync(fp);
        console.warn(
          `[TruePhones] Corrupted state backed up to ${backupPath}; resetting to defaults.`,
          parseErr
        );
      } catch (backupErr) {
        console.warn('[TruePhones] Failed to back up corrupted state file:', backupErr);
      }
      return null;
    }
  } catch {
    return null;
  }
});

ipcMain.handle('state:reset', async () => {
  try {
    const fp = getStateFilePath();
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('state:save', async (_event, json: unknown) => {
  if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > MAX_STATE_BYTES) {
    return false;
  }
  try {
    const fp = getStateFilePath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, json, 'utf8');
    return true;
  } catch {
    return false;
  }
});

// IPC: Toggle whether WASAPI loopback mutes Windows default playback output
ipcMain.handle('audio:setLoopbackMute', async (_event, mute: boolean) => {
  loopbackMuteDefault = Boolean(mute);
});

// IPC: Toggle compact floating Mini-Bar window mode
ipcMain.handle('window:setMiniBar', async (_event, enabled: unknown) => {
  if (!mainWindow) return;
  const mini = Boolean(enabled);
  if (mini) {
    if (!savedNormalBounds) {
      savedNormalBounds = mainWindow.getBounds();
    }
    mainWindow.setMinimumSize(680, 68);
    mainWindow.setSize(860, 74, true);
    mainWindow.setAlwaysOnTop(true, 'floating');
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setMinimumSize(1100, 720);
    if (savedNormalBounds) {
      mainWindow.setBounds(savedNormalBounds, true);
      savedNormalBounds = null;
    } else {
      mainWindow.setSize(1400, 900, true);
    }
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
