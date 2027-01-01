import { app, BrowserWindow, screen, ipcMain, dialog, nativeTheme, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { pathToFileURL } from 'url';
import { pinWindowToDesktop, startDesktopGuard, setWindowActivatable, lowerWindowToBottom, reapplyDesktopGuard } from './win32';
import { ConfigStore } from './store';
import { setupTray, refreshTray, TrayActions } from './tray';
import type { StoredConfig, AppSettings } from '../src/types/widget';
import type { SystemStats, WidgetCommand, PhotoPick } from '../src/types/ipc';

// ==========================================
// 1. RAM & Chromium Optimization Flags
// ==========================================
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=96');
app.commandLine.appendSwitch('disable-speech-api');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('disable-sync');
// One process less: the network service runs inside the main process
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');

let widgetWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let store: ConfigStore | null = null;
let overlayActive = false;
let stopGuard: (() => void) | null = null;

// Keep settings in the same folder for the dev build and the installed app
// (the installed app is named "Desktop Widgets", which would otherwise start a fresh config)
app.setPath('userData', path.join(app.getPath('appData'), 'mac-widgets-windows'));
if (process.platform === 'win32') app.setAppUserModelId('com.sreeaditya.desktopwidgets');

// Prevent multiple instances: running it again opens Settings
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// Launching again (e.g. the "Widget Settings" Start-menu shortcut) opens Settings
app.on('second-instance', () => openSettings());

const wantsSettingsOnLaunch = process.argv.includes('--settings');

const rendererEntry = (win: BrowserWindow, hash?: string) => {
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL + (hash ? `#${hash}` : ''));
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'), hash ? { hash } : undefined);
  }
};

const settings = (): AppSettings => store!.getConfig().settings;

// ==========================================
// 2. Widget layer window (full-screen, transparent, click-through)
// ==========================================
function createWidgetWindow(): BrowserWindow {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;

  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    type: 'toolbar', // Removes from standard Alt+Tab
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: true,
    alwaysOnTop: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      webSecurity: false
    }
  });

  // Clicks pass straight through to the desktop until the pointer is over a widget
  win.setIgnoreMouseEvents(true, { forward: true });
  rendererEntry(win);

  win.once('ready-to-show', () => {
    win.showInactive();
    pinWindowToDesktop(win);
    stopGuard?.();
    stopGuard = startDesktopGuard(win, () => ({
      showOnDesktop: settings().showOnDesktop,
      alwaysOnTop: settings().alwaysOnTop,
      overlay: overlayActive,
      isSettingsOpen: !!settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible() && !settingsWindow.isMinimized()
    }), () => {
      // Another app took focus while the gallery / edit mode / a menu was open: close it
      overlayActive = false;
      if (!win.isDestroyed()) win.webContents.send('widget-command', { type: 'dismiss-overlay' } satisfies WidgetCommand);
    }, covered => win.webContents.send('covered', covered));
  });

  // Show Desktop must never hide the widget layer
  win.on('minimize', () => win.restore());
  win.on('hide', () => setTimeout(() => !win.isDestroyed() && win.showInactive(), 50));

  // After typing into a widget, go back to being a non-activating desktop layer
  win.on('blur', () => setWindowActivatable(win, false));

  return win;
}

// ==========================================
// 3. Settings window (macOS System Settings style)
// ==========================================
function openSettings(section?: string) {
  if (widgetWindow && !widgetWindow.isDestroyed()) {
    // The gallery / edit mode floats above apps; close it so it can't cover Settings
    if (overlayActive) {
      overlayActive = false;
      widgetWindow.webContents.send('widget-command', { type: 'dismiss-overlay' } satisfies WidgetCommand);
    }
    lowerWindowToBottom(widgetWindow);
  }
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    settingsWindow.moveTop();
    if (section) settingsWindow.webContents.send('open-section', section);
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 900,
    height: 620,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'Widget Settings',
    icon: appIconPath(),
    titleBarStyle: 'hidden',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e20' : '#f5f5f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  rendererEntry(settingsWindow, section ? `settings/${section}` : 'settings');
  settingsWindow.once('ready-to-show', () => {
    if (widgetWindow && !widgetWindow.isDestroyed()) {
      lowerWindowToBottom(widgetWindow);
    }
    settingsWindow?.show();
    settingsWindow?.focus();
    settingsWindow?.moveTop();
  });
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

// ==========================================
// 4. Helpers
// ==========================================
function sendCommand(cmd: WidgetCommand) {
  if (!widgetWindow || widgetWindow.isDestroyed()) return;
  if ((cmd.type === 'toggle-gallery' || cmd.type === 'edit-mode') && cmd.value !== false) {
    // Make sure the widget layer is visible above apps for the overlay UI
    overlayActive = true;
    // Opened from Settings (or the tray while Settings is up): step Settings aside so
    // the gallery / edit mode is actually visible on the desktop
    if (settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible() && !settingsWindow.isMinimized()) {
      settingsWindow.minimize();
    }
    setWindowActivatable(widgetWindow, true);
    widgetWindow.focus();
  }
  widgetWindow.webContents.send('widget-command', cmd);
}

function applyLoginItem(enabled: boolean) {
  const opts: Electron.Settings = { openAtLogin: enabled };
  if (!app.isPackaged) {
    // Unpackaged: launch electron.exe with this project as the app path
    opts.path = process.execPath;
    opts.args = [app.getAppPath()];
  }
  const current = app.getLoginItemSettings(opts.path ? { path: opts.path, args: opts.args } : undefined).openAtLogin;
  if (current !== enabled) app.setLoginItemSettings(opts);
}

let prevCpuTimes = os.cpus().map(c => c.times);
let lastStats: { at: number; stats: SystemStats } | null = null;

function readSystemStats(): SystemStats {
  if (lastStats && Date.now() - lastStats.at < 1000) return lastStats.stats;

  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  cpus.forEach((c, i) => {
    const p = prevCpuTimes[i] || c.times;
    const t = c.times;
    total += t.user - p.user + (t.nice - p.nice) + (t.sys - p.sys) + (t.irq - p.irq) + (t.idle - p.idle);
    idle += t.idle - p.idle;
  });
  prevCpuTimes = cpus.map(c => c.times);

  const drive = (process.env.SystemDrive || 'C:') + '\\';
  let diskTotal = 0;
  let diskFree = 0;
  try {
    const s = fs.statfsSync(drive);
    diskTotal = s.blocks * s.bsize;
    diskFree = s.bavail * s.bsize;
  } catch {
    /* ignore */
  }

  const stats: SystemStats = {
    cpu: total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : 0,
    memTotal: os.totalmem(),
    memUsed: os.totalmem() - os.freemem(),
    diskTotal,
    diskUsed: diskTotal - diskFree,
    diskLabel: drive.replace('\\', ''),
    uptime: os.uptime(),
    cpuModel: cpus[0]?.model?.trim() || 'CPU'
  };
  lastStats = { at: Date.now(), stats };
  return stats;
}

/**
 * Start-menu entries so Settings can be opened like a normal app:
 *   Start ▸ Desktop Widgets ▸ Desktop Widgets / Widget Settings
 */
function ensureStartMenuShortcuts() {
  if (process.platform !== 'win32') return;
  try {
    const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const make = (file: string, extraArgs: string, description: string) => {
      const baseArgs = app.isPackaged ? '' : `"${app.getAppPath()}"`;
      // 'replace' only works on an existing shortcut; 'create' only on a new one
      return shell.writeShortcutLink(file, fs.existsSync(file) ? 'replace' : 'create', {
        target: process.execPath,
        args: [baseArgs, extraArgs].filter(Boolean).join(' '),
        cwd: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(),
        description,
        icon: process.execPath,
        iconIndex: 0,
        appUserModelId: 'com.sreeaditya.desktopwidgets'
      });
    };

    const devDir = path.join(programs, 'Desktop Widgets');
    if (app.isPackaged) {
      // The installer already adds "Desktop Widgets"; add a direct Settings entry next to it
      // and remove the developer shortcuts that pointed at electron.exe
      if (fs.existsSync(devDir)) fs.rmSync(devDir, { recursive: true, force: true });
      make(path.join(programs, 'Widget Settings.lnk'), '--settings', 'Customise your desktop widgets');
    } else {
      fs.mkdirSync(devDir, { recursive: true });
      make(path.join(devDir, 'Desktop Widgets.lnk'), '', 'macOS-style desktop widgets');
      make(path.join(devDir, 'Widget Settings.lnk'), '--settings', 'Customise your desktop widgets');
    }
  } catch (e) {
    console.error('[Main] Could not create Start menu shortcuts:', e);
  }
}

function appIconPath() {
  return path.join(__dirname, '../dist/icon.png');
}

// ==========================================
// 5. App lifecycle
// ==========================================
app.whenReady().then(() => {
  store = new ConfigStore();
  if (app.isPackaged && !settings().installedSetupDone) {
    store.save({ settings: { ...settings(), autoStart: true, installedSetupDone: true } });
  }
  applyLoginItem(settings().autoStart);

  widgetWindow = createWidgetWindow();
  ensureStartMenuShortcuts();
  if (wantsSettingsOnLaunch) widgetWindow.once('ready-to-show', () => openSettings());

  const trayActions: TrayActions = {
    onAddWidgets: () => sendCommand({ type: 'toggle-gallery', value: true }),
    onEditWidgets: () => sendCommand({ type: 'edit-mode', value: true }),
    onOpenSettings: () => openSettings(),
    isLocked: () => settings().lockAll,
    onToggleLock: locked => {
      store!.save({ settings: { ...settings(), lockAll: locked } });
      broadcastConfig(null);
    }
  };
  setupTray(trayActions, appIconPath());

  function broadcastConfig(sender: Electron.WebContents | null) {
    const cfg = store!.getConfig();
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed() || w.webContents === sender) continue;
      w.webContents.send('config-updated', cfg);
    }
    refreshTray(trayActions);
  }

  // ---- IPC ----
  ipcMain.on('set-ignore-mouse-events', (event, ignore: boolean, options) => {
    BrowserWindow.fromWebContents(event.sender)?.setIgnoreMouseEvents(ignore, options);
  });

  ipcMain.handle('load-config', () => store?.getConfig());

  ipcMain.handle('save-config', (event, newConfig: Partial<StoredConfig>) => {
    const before = settings();
    store!.save(newConfig);
    const after = settings();
    if (before.autoStart !== after.autoStart) applyLoginItem(after.autoStart);
    broadcastConfig(event.sender);
    return true;
  });

  ipcMain.handle('get-system-stats', () => readSystemStats());

  ipcMain.on('set-overlay-active', (_e, active: boolean) => {
    overlayActive = !!active;
  });

  ipcMain.on('request-focus', event => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win !== widgetWindow) return;
    setWindowActivatable(win, true);
    win.focus();
    win.webContents.focus();
  });

  ipcMain.on('open-settings', (_e, section?: string) => openSettings(section));

  ipcMain.on('widget-command', (_e, cmd: WidgetCommand) => sendCommand(cmd));

  ipcMain.on('close-window', event => BrowserWindow.fromWebContents(event.sender)?.close());
  ipcMain.on('minimize-window', event => BrowserWindow.fromWebContents(event.sender)?.minimize());

  ipcMain.handle('open-photo-dialog', async (event, kind: PhotoPick['kind']): Promise<PhotoPick | null> => {
    // Never parent the dialog to the widget layer: when an owned dialog closes, Windows
    // activates its owner and brings the whole full-screen layer in front of every app
    const sender = BrowserWindow.fromWebContents(event.sender);
    const parent = sender && sender !== widgetWindow ? sender : undefined;
    const imageExtensions = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'avif', 'gif'];
    const options: Electron.OpenDialogOptions =
      kind === 'photo'
        ? { title: 'Choose a Photo', properties: ['openFile'], filters: [{ name: 'Images', extensions: imageExtensions }] }
        : { title: 'Choose a Photo Folder', properties: ['openDirectory'] };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);

    if (result.canceled || result.filePaths.length === 0) return null;
    const picked = result.filePaths[0];
    // pathToFileURL escapes spaces, '#' and '%' so the URL works inside CSS url()
    const toUrl = (file: string) => pathToFileURL(file).href;

    if (kind === 'photo') {
      return { kind, label: path.parse(picked).name, images: [toUrl(picked)] };
    }
    try {
      const images = fs
        .readdirSync(picked)
        .filter(f => imageExtensions.includes(path.extname(f).slice(1).toLowerCase()))
        .map(f => toUrl(path.join(picked, f)));
      return { kind, label: path.basename(picked), images };
    } catch (e) {
      console.error('[Main] Failed to read image folder:', e);
      return { kind, label: path.basename(picked), images: [] };
    }
  });

  ipcMain.on('close-app', () => app.quit());

  screen.on('display-metrics-changed', () => {
    if (!widgetWindow) return;
    widgetWindow.setBounds(screen.getPrimaryDisplay().workArea);
    reapplyDesktopGuard();
  });
});

app.on('before-quit', () => {
  stopGuard?.();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
