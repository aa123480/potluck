'use strict';

const path = require('path');
const fs = require('fs');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  screen,
  globalShortcut,
  nativeImage,
  nativeTheme,
  shell,
  clipboard,
  dialog,
} = require('electron');
const { Settings } = require('./settings');
const { ClaudeData } = require('./claudeData');
const { Limits } = require('./limits');
const { Potluck, parseInvite } = require('./potluck');
const { watchClaudeApp, isClaudeAppRunning } = require('./claudeApp');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

const WIDTH = 360;
const COMPACT_H = 112;
const EXPANDED_H = 560;
const MARGIN = 16; // gap from the screen edge for the default position
const POLL_MS = 2000;
const ASSETS = path.join(__dirname, '..', '..', 'assets');

// POTLUCK_WIDGET_SNAPSHOT=<folder> renders every view to PNGs (with throwaway settings) and exits.
// It uses its own settings folder, so it can run next to the installed widget.
const SNAPSHOT_DIR = process.env.POTLUCK_WIDGET_SNAPSHOT || '';
if (SNAPSHOT_DIR) app.setPath('userData', path.join(SNAPSHOT_DIR, 'userdata'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId('dev.potluck-widget');

let win = null;
let tray = null;
let settings = null;
let data = null;
let limits = null;
let lastSnapshotJson = '';
let lastSnapshot = null;
let layout = { expanded: false, direction: 'down' };
let potluck = null;
let invite = null; // from a potluck:// link, until the person connects or closes it
let quitting = false;

/** Where Claude Code keeps its files: the folder from Settings, else Claude Code's own setting, else its default. */
const claudeDir = () => settings.get().claudeDir || process.env.CLAUDE_CONFIG_DIR || '';

// ---------- window ----------

function defaultPosition() {
  const wa = screen.getPrimaryDisplay().workArea;
  // macOS: top-right under the menu bar, like a notification. Windows: above the taskbar.
  return IS_MAC
    ? { x: wa.x + wa.width - WIDTH - MARGIN, y: wa.y + MARGIN }
    : { x: wa.x + wa.width - WIDTH - MARGIN, y: wa.y + wa.height - COMPACT_H - MARGIN };
}

/** Keep the compact card fully on some display. */
function clampToScreen(pos) {
  const display = screen.getDisplayNearestPoint({ x: pos.x + WIDTH / 2, y: pos.y + COMPACT_H / 2 });
  const wa = display.workArea;
  return {
    x: Math.min(Math.max(pos.x, wa.x), wa.x + wa.width - WIDTH),
    y: Math.min(Math.max(pos.y, wa.y), wa.y + wa.height - COMPACT_H),
  };
}

function compactPosition() {
  return clampToScreen(settings.get().position || defaultPosition());
}

function applyLayout(expanded) {
  const pos = compactPosition();
  const wa = screen.getDisplayNearestPoint({ x: pos.x + WIDTH / 2, y: pos.y }).workArea;
  let direction = 'down';
  let y = pos.y;
  let h = COMPACT_H;
  if (expanded) {
    h = EXPANDED_H;
    // Grow upward when there isn't room below (e.g. the widget sits above the taskbar).
    if (pos.y + EXPANDED_H > wa.y + wa.height) {
      direction = 'up';
      y = Math.max(wa.y, pos.y + COMPACT_H - EXPANDED_H);
    }
  }
  layout = { expanded, direction };
  win.setBounds({ x: pos.x, y, width: WIDTH, height: h });
  win.webContents.send('win:layout', layout);
}

function createWindow() {
  const st = settings.get();
  const pos = compactPosition();
  win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: WIDTH,
    height: COMPACT_H,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: st.alwaysOnTop,
    show: false,
    icon: path.join(ASSETS, 'icon.png'),
    title: 'Potluck',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#10264a' : '#ffffff',
    roundedCorners: false, // square, like everything on the island
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  applyAlwaysOnTop();
  win.setOpacity(st.opacity || 1);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  win.once('ready-to-show', () => {
    applyLayout(!!st.expanded);
    // In "only while Claude is open" mode, the Claude app watcher decides when to show it.
    if (st.withClaudeApp !== 'follow' || SNAPSHOT_DIR) win.showInactive();
  });

  // Remember where the card was dragged to.
  win.on('moved', () => {
    const b = win.getBounds();
    const y = layout.expanded && layout.direction === 'up' ? b.y + EXPANDED_H - COMPACT_H : b.y;
    settings.set({ position: { x: b.x, y } });
  });

  // Some apps grab "topmost" when they activate; take it back.
  win.on('blur', reassertOnTop);
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  // Links open in the real browser, never inside the widget.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
}

function applyAlwaysOnTop() {
  if (!win || win.isDestroyed()) return;
  const on = settings.get().alwaysOnTop;
  // 'screen-saver' keeps it above normal and most "always on top" windows, like a mini player.
  win.setAlwaysOnTop(on, on ? 'screen-saver' : 'normal');
  // macOS: also float over full-screen apps and every Space. Done once per change, since
  // repeating it can pull focus away from the app you're using.
  if (IS_MAC && win.__allSpaces !== on) {
    win.setVisibleOnAllWorkspaces(on, { visibleOnFullScreen: on });
    win.__allSpaces = on;
  }
}

/** Windows lets other apps grab "topmost"; quietly take it back. Not needed on macOS. */
function reassertOnTop() {
  if (!IS_MAC) applyAlwaysOnTop();
}

function envInfo() {
  return {
    platform: process.platform,
    hotkeyLabel: hotkeyLabel(settings.get().hotkey || ''),
  };
}

function sendEnv() {
  if (win && !win.isDestroyed()) win.webContents.send('env:update', envInfo());
}

function hotkeyLabel(acc) {
  if (!acc) return '';
  const parts = acc.split('+');
  if (IS_MAC) {
    const map = { CommandOrControl: '⌘', Command: '⌘', Cmd: '⌘', Control: '⌃', Ctrl: '⌃', Shift: '⇧', Alt: '⌥', Option: '⌥', Space: 'Space' };
    return parts.map((p) => map[p] || p).join('');
  }
  const map = { CommandOrControl: 'Ctrl', Command: 'Ctrl', Control: 'Ctrl' };
  return parts.map((p) => map[p] || p).join('+');
}

function showWidget(focus = false) {
  if (!win) return;
  if (focus) {
    win.show();
    win.focus();
  } else win.showInactive();
  applyAlwaysOnTop();
}

function toggleWidget() {
  if (win.isVisible()) win.hide();
  else showWidget();
  updateTrayMenu();
}

// ---------- tray / menu bar ----------

function createTray() {
  let img;
  if (IS_MAC) {
    // Template images are drawn in black and recolored by macOS for light/dark menu bars.
    img = nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png'));
    img.setTemplateImage(true);
  } else {
    img = nativeImage.createFromPath(path.join(ASSETS, 'tray.png'));
  }
  tray = new Tray(img);
  tray.setToolTip('Potluck');
  // macOS shows the menu on click; on Windows a click toggles and right-click shows the menu.
  if (!IS_MAC) tray.on('click', toggleWidget);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const st = settings.get();
  const opacity = (v) => ({
    label: `${Math.round(v * 100)}%`,
    type: 'radio',
    checked: Math.abs((st.opacity || 1) - v) < 0.01,
    click: () => updateSettings({ opacity: v }),
  });
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: win && win.isVisible() ? 'Hide Widget' : 'Show Widget', click: toggleWidget },
      { type: 'separator' },
      {
        label: 'Always on Top',
        type: 'checkbox',
        checked: st.alwaysOnTop,
        click: (m) => updateSettings({ alwaysOnTop: m.checked }),
      },
      {
        label: 'Show When Claude Opens',
        type: 'checkbox',
        checked: st.withClaudeApp !== 'off',
        click: (m) => updateSettings({ withClaudeApp: m.checked ? 'show' : 'off' }),
      },
      {
        label: 'Open at Login',
        type: 'checkbox',
        checked: st.launchAtLogin,
        click: (m) => updateSettings({ launchAtLogin: m.checked }),
      },
      { label: 'Opacity', submenu: [1, 0.9, 0.8, 0.7, 0.6].map(opacity) },
      {
        label: 'Reset Position',
        click: () => {
          settings.set({ position: null });
          applyLayout(layout.expanded);
          showWidget();
        },
      },
      { type: 'separator' },
      { label: 'Quit Potluck', accelerator: IS_MAC ? 'Cmd+Q' : undefined, click: () => app.quit() },
    ]),
  );
}

// ---------- settings ----------

function updateSettings(patch) {
  const before = settings.get();
  const st = settings.set(patch);
  if ('alwaysOnTop' in patch) applyAlwaysOnTop();
  if ('opacity' in patch) win.setOpacity(Math.min(1, Math.max(0.3, Number(st.opacity) || 1)));
  if ('launchAtLogin' in patch) applyLoginItem();
  if ('hotkey' in patch && patch.hotkey !== before.hotkey) registerHotkey();
  if ('appearance' in patch) nativeTheme.themeSource = st.appearance || 'system'; // triggers 'updated'
  if ('withClaudeApp' in patch) {
    isClaudeAppRunning().then((running) => running !== null && onClaudeApp(running, { first: true }));
  }
  if ('claudeDir' in patch && patch.claudeDir !== before.claudeDir) {
    data.setClaudeDir(claudeDir());
    lastSnapshotJson = '';
  }
  if ('blockTokenBudget' in patch) lastSnapshotJson = '';
  if ('atLimit' in patch || 'shareUsage' in patch) sendPotluckSettings();
  if ('accountUsage' in patch || 'claudeDir' in patch) startLimits();
  updateTrayMenu();
  if (win && !win.isDestroyed()) win.webContents.send('settings:update', st);
  poll();
  return st;
}

function applyLoginItem() {
  const st = settings.get();
  const opts = { openAtLogin: !!st.launchAtLogin };
  if (IS_WIN) {
    opts.path = process.execPath;
    // In development the app folder has to be passed to electron.exe.
    opts.args = app.isPackaged ? [] : [app.getAppPath()];
  }
  if (IS_MAC) opts.openAsHidden = true;
  app.setLoginItemSettings(opts);
}

function registerHotkey() {
  globalShortcut.unregisterAll();
  const key = settings.get().hotkey;
  if (!key) return;
  try {
    // Show or hide the widget from anywhere.
    globalShortcut.register(key, toggleWidget);
  } catch (e) {
    console.error('Could not register hotkey', key, e);
  }
  sendEnv();
}

// ---------- follow the Claude desktop app ----------

// withClaudeApp: 'show'   – pop up whenever you open the Claude app
//                'follow' – show while the Claude app is open, hide when it closes
//                'off'    – ignore the Claude app
function onClaudeApp(running, { first }) {
  if (!win || win.isDestroyed()) return;
  const mode = settings.get().withClaudeApp || 'show';
  if (mode === 'off') return;
  if (running) {
    // 'show' only reacts to Claude opening, not to it already running when the widget starts
    if (!first || mode === 'follow') showWidget();
  } else if (mode === 'follow') {
    win.hide();
  }
  updateTrayMenu();
}

// ---------- plan usage limits ----------

function startLimits() {
  if (!limits) return;
  if (settings.get().accountUsage && !process.env.POTLUCK_WIDGET_NO_ACCOUNT) limits.start();
  else limits.disable();
}

function sendLimits(state) {
  potluck.call('setLimits', state);
  if (win && !win.isDestroyed()) win.webContents.send('limits:update', state);
}

// ---------- Potluck ----------

function sendPotluckSettings() {
  const { atLimit, shareUsage } = settings.get();
  potluck.call('setSettings', { atLimit, shareUsage });
}

/** Tell the page, and come forward when something needs the person's eye. */
function onPotluck(next) {
  const news = (s) => new Set(s.teams.flatMap((t) => [
    ...(t.departure ? [`out:${t.root}`] : []),
    ...t.incoming.filter((h) => h.status === 'waiting').map((h) => `in:${t.root}:${h.id}`),
  ]));
  const before = news(lastPotluck);
  lastPotluck = next;
  if (!win || win.isDestroyed()) return;
  win.webContents.send('potluck:update', next);
  if ([...news(next)].some((n) => !before.has(n))) showWidget();
}
let lastPotluck = { teams: [] };

function openInvite(text) {
  const found = parseInvite(text);
  if (!found) return;
  invite = found;
  showWidget(true);
  win.webContents.send('potluck:invite', invite);
}
const linkIn = (argv) => argv.find((a) => /^potluck:/i.test(a));

// ---------- data polling ----------

function poll() {
  if (!win || win.isDestroyed()) return;
  try {
    const snap = data.refresh({ blockTokenBudget: Number(settings.get().blockTokenBudget) || 0 });
    const { generatedAt, ...rest } = snap;
    const json = JSON.stringify(rest);
    if (json !== lastSnapshotJson) {
      lastSnapshotJson = json;
      lastSnapshot = snap;
      win.webContents.send('data:update', snap);
    }
  } catch (e) {
    console.error('Refresh failed:', e);
  }
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle('env:get', () => envInfo());
  ipcMain.handle('data:get', () => {
    if (!lastSnapshot) poll();
    return lastSnapshot;
  });
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:set', (_e, patch) => updateSettings(patch || {}));
  ipcMain.handle('limits:get', () => (limits ? limits.state : { status: 'off' }));
  ipcMain.handle('limits:refresh', () => startLimits());

  ipcMain.handle('win:expand', (_e, expanded) => {
    settings.set({ expanded: !!expanded });
    applyLayout(!!expanded);
    return layout;
  });
  ipcMain.handle('win:hide', () => {
    win.hide();
    updateTrayMenu();
  });
  ipcMain.handle('app:quit', () => app.quit());

  ipcMain.handle('potluck:get', () => ({ state: potluck.state, invite }));
  ipcMain.handle('potluck:parse', (_e, text) => parseInvite(text));
  ipcMain.handle('potluck:chooseFolder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose your project folder', properties: ['openDirectory'] });
    return r.canceled ? '' : r.filePaths[0];
  });
  ipcMain.handle('potluck:call', async (_e, call, ...args) => {
    if (!['send', 'cancel', 'pickUp', 'finish', 'join'].includes(call)) return { error: 'Unknown action.' };
    const answer = await potluck.call(call, ...args);
    if (call === 'join' && !answer.error) invite = null;
    if (call === 'pickUp' && !answer.error) clipboard.writeText(answer.result.prompt);
    return answer;
  });
  ipcMain.handle('potluck:readPack', async (_e, root) => {
    const { result, error } = await potluck.call('packFile', root);
    return error || (await shell.openPath(result));
  });
  ipcMain.handle('copy', (_e, text) => clipboard.writeText(String(text)));

  ipcMain.handle('open:external', (_e, url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(url);
  });
  ipcMain.handle('open:folder', (_e, p) => {
    if (p) shell.openPath(String(p));
  });
}

// ---------- dev: snapshots ----------

async function snapshot(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => {
    await wait(900);
    fs.writeFileSync(path.join(dir, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  if (process.env.POTLUCK_WIDGET_SNAPSHOT_THEME) nativeTheme.themeSource = process.env.POTLUCK_WIDGET_SNAPSHOT_THEME;
  await wait(1500);
  await shot('compact');
  for (const tab of ['island', 'tasks', 'usage', 'settings']) {
    await js(`(async () => { if (!state.expanded) await setExpanded(true); setTab('${tab}'); })()`);
    await shot(tab);
  }
  quitting = true;
  app.quit();
}

// ---------- lifecycle ----------

app.on('second-instance', (_e, argv) => {
  showWidget(true);
  openInvite(linkIn(argv));
});
app.on('open-url', (e, url) => {
  e.preventDefault();
  app.whenReady().then(() => (win ? openInvite(url) : (invite = parseInvite(url))));
});
app.on('before-quit', () => {
  quitting = true;
});
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (potluck) potluck.stop();
});
app.on('window-all-closed', (e) => e.preventDefault());

app.whenReady().then(() => {
  // A menu-bar style app on macOS: no Dock icon.
  if (IS_MAC && app.dock) app.dock.hide();

  settings = new Settings();
  nativeTheme.themeSource = settings.get().appearance || 'system';
  // The login-renewal run (and older versions' Ask) use this folder; keep it out of the list.
  const workDir = path.join(app.getPath('userData'), 'ask-workspace');
  data = new ClaudeData({ claudeDir: claudeDir(), ignoreCwds: [workDir] });
  limits = new Limits({ getClaudeDir: claudeDir, onChange: sendLimits, workDir });

  potluck = new Potluck({ onChange: onPotluck, getClaudeDir: claudeDir });
  sendPotluckSettings();
  invite = invite || parseInvite(linkIn(process.argv));
  if (app.isPackaged && !SNAPSHOT_DIR) app.setAsDefaultProtocolClient('potluck');

  registerIpc();
  createWindow();
  createTray();
  registerHotkey();
  if (settings.get().launchAtLogin) applyLoginItem();
  if (!SNAPSHOT_DIR) watchClaudeApp(onClaudeApp);
  startLimits();

  poll();
  setInterval(poll, POLL_MS);
  setInterval(reassertOnTop, 15000);
  if (SNAPSHOT_DIR) win.webContents.once('did-finish-load', () => snapshot(SNAPSHOT_DIR));

  // Keep the card on screen when monitors change.
  const reflow = () => applyLayout(layout.expanded);
  screen.on('display-removed', reflow);
  screen.on('display-metrics-changed', reflow);
});
