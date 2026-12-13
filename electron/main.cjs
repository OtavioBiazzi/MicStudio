const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, Notification, shell, Tray, clipboard } = require("electron");
const path = require("path");
const { spawn } = require("child_process");
const { backendFailure, waitUntilReady } = require("./backend-status.cjs");
const { createIntroOpener, createSessionGate } = require("./onboarding.cjs");
const updaterLib = require("./updater.cjs");
const { createPingOverlay } = require("./ping-overlay.cjs");
// Notificacoes do Windows aparecem como "VozLab" (com o icone), e nao "electron.app.VozLab".
if (process.platform === "win32") app.setAppUserModelId("com.micfudiddo.studio");
const { runHotkeyNatively, createRepeatGuard } = require("./hotkey-native.cjs");
const hotkeyRepeatGuard = createRepeatGuard();
const screenShare = require("./screenshare.cjs");
// Compartilhar tela: sem isto o Chromium esconde o IP local do WebRTC atras de um nome ".local" que nao resolve
// pelo Radmin/Hamachi, e a conexao entre os amigos nao fecha.
// - CalculateNativeWinOcclusion / UseEcoQoSForBackgroundProcess: com um jogo em primeiro plano, o Windows marcava a
//   janela do VozLab (no outro monitor) como "de fundo": o Chromium baixava a prioridade e o modo de eficiencia do
//   Windows (EcoQoS) segurava a decodificacao, e a tela do amigo travava. O Discord tambem nao deixa isso acontecer.
// Tudo numa linha so: chamar appendSwitch("disable-features") duas vezes faz a segunda apagar a primeira.
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess");
// Fora de sala o Chromium pode "descansar" a interface minimizada/na bandeja (timers e desenho mais lentos), o que
// deixa o app leve em segundo plano. Antes isso era desligado para o app inteiro, sempre; agora so as janelas que
// precisam ficam acordadas: a principal enquanto estiver numa sala (setBackgroundThrottling em "screen:status") e as
// janelas fixas de tela do amigo (backgroundThrottling: false). O audio roda no backend e nao e afetado.

const ROOT = __dirname.endsWith("electron") ? path.join(__dirname, "..") : process.cwd();
const API = "http://127.0.0.1:38717";
const isDev = !app.isPackaged;
// A pasta de dados do Electron (localStorage: favoritos, vozes customizadas, tema...) continua a mesma de antes do
// renome para VozLab Studio. Sem isto, mudar o nome do produto criaria uma pasta nova e "perderia" esses dados.
app.setPath("userData", path.join(app.getPath("appData"), "micfudiddo-studio"));
let mainWindow;
let ttsWidgetWindow;
let tray;
let backend;
let quitting = false;
let sessionEndRestoreStarted = false;
let shortcutTimer;
let shortcutRefreshPending = false;
let registeredSoundShortcuts = new Map();
let registeredGlobalShortcuts = new Map();
let shortcutConflicts = new Map();
let rendererRecoveryAttempts = 0;
let uiSleepTimer = null;
let screenRoom = null; // sala aberta enquanto voce transmite a tela
let screenShareActive = false;
const popoutWindows = new Map(); // janelas fixas das telas da sala // transmitindo ou assistindo: a janela nao pode dormir
const UI_SLEEP_DELAY_MS = 20000;
const claimUpdateCheck = createSessionGate();
let openIntroVideo;
let backendStartPromise;
let backendRetryPromise;
let backendStatus = { phase: "starting", message: "Preparando o servidor de audio", startedAt: Date.now() };

function setBackendStatus(patch) {
  backendStatus = { ...backendStatus, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("backend:status", backendStatus);
  }
}

function getIconPath() {
  if (isDev) {
    return path.join(ROOT, "assets", "vozlab.ico");
  }
  // In packaged app, try multiple locations
  const candidates = [
    path.join(__dirname, "..", "assets", "vozlab.ico"),
    path.join(process.resourcesPath, "assets", "vozlab.ico"),
    path.join(ROOT, "assets", "vozlab.ico"),
  ];
  const fs = require("fs");
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0]; // fallback
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}


function pythonPath() {
  return path.join(ROOT, ".venv", "Scripts", "python.exe");
}

const net = require("net");
const http = require("http");

function checkPortOccupied(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
      .once('error', (err) => {
        if (err.code === 'EADDRINUSE') {
          resolve(true);
        } else {
          resolve(false);
        }
      })
      .once('listening', () => {
        server.close();
        resolve(false);
      })
      .listen(port, "127.0.0.1");
  });
}

function pingHealth(port, requireReady = true) {
  return new Promise((resolve) => {
    const req = http.request({
      host: "127.0.0.1",
      port: port,
      path: "/api/health",
      method: "GET",
      timeout: 1000
    }, (res) => {
      let body = "";
      res.on("data", (chunk) => body += chunk);
      res.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          resolve(Boolean(parsed && parsed.ok === true && (!requireReady || parsed.ready !== false)));
        } catch (_) {
          resolve(false);
        }
      });
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForBackendHealth(port, timeoutMs = 30000) {
  return waitUntilReady(() => pingHealth(port), {
    timeoutMs,
    cancelled: () => quitting || backendStatus.phase === "error",
  });
}

async function waitForPortRelease(port, timeoutMs = 5000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (!(await checkPortOccupied(port))) return true;
    await sleep(200);
  }
  return false;
}

function readLogExcerpt(logFile) {
  const fs = require("fs");
  try {
    if (fs.existsSync(logFile)) {
      const lines = fs.readFileSync(logFile, "utf8").split("\n");
      return lines.slice(-20).join("\n");
    }
  } catch (_) {}
  return "";
}

async function startBackend() {
  if (backendStartPromise) return backendStartPromise;
  backendStartPromise = launchBackend().finally(() => { backendStartPromise = null; });
  return backendStartPromise;
}

async function launchBackend() {
  if (backend) return;
  setBackendStatus({ phase: "starting", message: "Preparando o servidor de audio", detail: "", code: null, repairRequired: false, startedAt: Date.now() });
  
  const port = 38717;
  const occupied = await checkPortOccupied(port);
  if (occupied) {
    const healthy = await pingHealth(port, false);
    if (healthy) {
      console.log("Backend órfão detectado. Encerrando antes de iniciar uma instância própria...");
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 1800);
        await fetch(`${API}/api/shutdown`, { method: "POST", signal: controller.signal }).catch(() => {});
        clearTimeout(timeoutId);
      } catch (_) {}
      if (!(await waitForPortRelease(port))) {
        setBackendStatus({ phase: "error", code: "PORT_BUSY", message: "Uma instancia antiga do servidor de audio nao respondeu ao encerramento. Feche essa instancia e tente novamente." });
        return false;
      }
    } else {
      setBackendStatus({ phase: "error", code: "PORT_BUSY", message: `A porta ${port} esta em uso por outro programa. Feche esse programa e tente novamente.` });
      return false;
    }
  }

  // Configurar logs do backend em arquivo
  const fs = require("fs");
  const logDir = path.join(app.getPath("userData"), "logs");
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  const logFile = path.join(logDir, "backend.log");
  if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) {
    fs.renameSync(logFile, path.join(logDir, "backend.previous.log"));
  }
  const logStream = fs.createWriteStream(logFile, { flags: "a" });
  logStream.write(`\n--- sessão ${new Date().toISOString()} ---\n`);
  const backendArgs = ["--port", "38717", "--parent-pid", String(process.pid)];
  const backendExecutable = isDev
    ? pythonPath()
    : path.join(process.resourcesPath, "backend", "MicFudiddoBackend.exe");
  logStream.write(`[electron] iniciando backend: ${backendExecutable}\n`);
  if (!fs.existsSync(backendExecutable)) {
    const error = Object.assign(new Error("Executavel ausente"), { code: "ENOENT" });
    logStream.end(`[electron] ${error.message}: ${backendExecutable}\n`);
    setBackendStatus(backendFailure(error, backendExecutable));
    return false;
  }

  // O backend usa o ajudante de som para gravar o PC sem o proprio VozLab (e com o Discord, que fica em outra saida).
  // VOZLAB_NODE_PATH: o download do YouTube usa o proprio Electron como Node para resolver os desafios de JavaScript.
  const tapEnv = { VOZLAB_AUDIOTAP: audioTapPath(), VOZLAB_ELECTRON_PID: String(process.pid), VOZLAB_NODE_PATH: process.execPath };
  if (isDev) {
    backend = spawn(backendExecutable, ["-m", "micfudiddo.backend", ...backendArgs], {
      cwd: ROOT,
      windowsHide: true,
      env: { ...process.env, ...tapEnv }
    });
  } else {
    backend = spawn(backendExecutable, backendArgs, {
      windowsHide: true,
      cwd: app.getPath("userData"),
      env: { ...process.env, MICFUDIDDO_LOG_DIR: logDir, ...tapEnv },
    });
  }
  
  if (backend) {
    const child = backend;
    backend.stdout.pipe(logStream, { end: false });
    backend.stderr.pipe(logStream, { end: false });
    backend.on("spawn", () => {
      logStream.write(`[electron] processo criado: pid=${backend?.pid || "desconhecido"}\n`);
    });
    backend.on("error", (err) => {
      logStream.write(`[electron] falha ao criar processo: ${err?.stack || err}\n`);
      console.error("Erro ao iniciar o backend:", err);
      if (backend === child) {
        backend = null;
        setBackendStatus(backendFailure(err, backendExecutable));
      }
    });
    backend.on("exit", (code) => {
      logStream.write(`[electron] backend encerrado: codigo=${code}\n`);
      if (backend === child) {
        backend = null;
        if (!quitting) {
          const runtimeLog = readLogExcerpt(path.join(logDir, "backend-runtime.log"));
          const detail = `Codigo ${code}\n${runtimeLog || readLogExcerpt(logFile)}`;
          setBackendStatus(backendFailure(new Error(detail), backendExecutable));
        }
      }
    });
    child.once("close", () => logStream.end());
  }

  const healthy = await waitForBackendHealth(port, isDev ? 15000 : 30000);
  if (healthy) {
    setBackendStatus({ phase: "ready", message: "Servidor de audio pronto" });
  } else if (backendStatus.phase !== "error" && !quitting) {
    const processAlive = Boolean(backend && backend.exitCode === null && !backend.killed);
    const serverResponding = await pingHealth(port, false);
    logStream.write(
      `[electron] preparacao continua em segundo plano: processoAtivo=${processAlive} servidorRespondendo=${serverResponding}\n`
    );
    console.warn("Backend ainda preparando; a interface continuará aguardando em segundo plano.");
    setBackendStatus({ phase: "slow", message: "O servidor esta demorando mais que o esperado. Voce pode tentar novamente ou consultar os logs." });
  }
  return healthy;
}
async function stopBackend() {
  stopSoundHotkeys();
  const child = backend;
  backend = null;
  await restoreMicrophoneBeforeSessionEnd();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2200);
    await fetch(`${API}/api/shutdown`, { method: "POST", signal: controller.signal }).catch(() => {});
    clearTimeout(timeoutId);
  } catch (_) {}
  if (child?.pid && child.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      sleep(1800)
    ]);
  }
  if (child?.pid && child.exitCode === null) {
    await new Promise((resolve) => {
      const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      killer.once("exit", resolve);
      killer.once("error", resolve);
    });
  }
}

async function restoreMicrophoneBeforeSessionEnd() {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    const response = await fetch(`${API}/api/microphone/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: controller.signal
    }).catch(() => null);
    clearTimeout(timeoutId);
    return Boolean(response?.ok);
  } catch (_) {}
  return false;
}

function setLaunchAtStartup(enabled) {
  if (isDev) return false;
  app.setLoginItemSettings({
    openAtLogin: Boolean(enabled),
    openAsHidden: false,
    args: []
  });
  return app.getLoginItemSettings().openAtLogin;
}

async function syncLaunchAtStartupFromBackend() {
  if (isDev) return;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${API}/api/runtime`);
      if (response.ok) {
        const state = await response.json();
        setLaunchAtStartup(Boolean(state?.settings?.launchAtStartup));
        return;
      }
    } catch (_) {}
    await sleep(500);
  }
}


async function refreshSoundHotkeys() {
  if (shortcutRefreshPending || quitting) return;
  shortcutRefreshPending = true;
  try {
    const res = await fetch(`${API}/api/hotkeys`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return;
    const data = await res.json();
    
    // Clear old global shortcut conflicts before re-evaluation
    shortcutConflicts.clear();
    
    // 1. Refresh Sound Hotkeys
    const nextSounds = new Map();
    for (const sound of data.sounds || []) {
      const accelerator = normalizeAccelerator(sound.shortcut);
      if (!accelerator) continue;
      nextSounds.set(accelerator, sound.id);
    }

    for (const accelerator of registeredSoundShortcuts.keys()) {
      globalShortcut.unregister(accelerator);
      registeredSoundShortcuts.delete(accelerator);
    }

    // Sound shortcuts are now registered and handled natively on the Python backend to avoid blocking keys.

    // 2. Refresh Global App Hotkeys
    const settings = data.settings || {};
    const nextGlobals = new Map();
    const GLOBAL_SHORTCUT_MAP = {
      shortcutMuteMic: "mute_mic",
      shortcutToggleBypass: "toggle_bypass",
      shortcutToggleSoundboard: "toggle_soundboard",
      shortcutToggleVoiceChanger: "toggle_voicechanger",
      shortcutRecordVoice: "record_voice",
      shortcutRecordPC: "record_pc",
      shortcutRecordCombo: "record_combo",
      shortcutClip: "clip",
      shortcutFocusTtsWidget: "focus_tts_widget",
      shortcutToggleScreenShare: "toggle_screen_share",
      shortcutStopSounds: "stop_sounds"
    };

    const GLOBAL_SHORTCUT_LABELS = {
      shortcutMuteMic: "Mudar Mute Mic",
      shortcutToggleBypass: "Modo Bypass",
      shortcutToggleSoundboard: "Mute Soundboard",
      shortcutToggleVoiceChanger: "Ativar Voice Changer",
      shortcutRecordVoice: "Gravar Própria Voz",
      shortcutRecordPC: "Gravar Áudio PC",
      shortcutRecordCombo: "Gravar Combo",
      shortcutClip: "Salvar Clipe Retroativo",
      shortcutFocusTtsWidget: "Focar Digitação (Widget TTS)",
      shortcutToggleScreenShare: "Compartilhar/parar tela na sala",
      shortcutStopSounds: "Parar todos os sons"
    };

    for (const [settingsKey, actionName] of Object.entries(GLOBAL_SHORTCUT_MAP)) {
      const shortcutValue = settings[settingsKey];
      const accelerator = normalizeAccelerator(shortcutValue);
      if (!accelerator) continue;

      // Skip registration if functionality is disabled
      if (actionName === "clip" && !settings.clipEnabled) {
        continue;
      }

      // Check if hotkey combination is safe
      if (!isSafeGlobalShortcut(accelerator)) {
        shortcutConflicts.set(accelerator, `Bloqueado: requer Ctrl/Alt/Shift ou F1-F12`);
        continue;
      }

      nextGlobals.set(accelerator, actionName);
    }

    for (const accelerator of registeredGlobalShortcuts.keys()) {
      if (nextGlobals.get(accelerator) !== registeredGlobalShortcuts.get(accelerator)) {
        globalShortcut.unregister(accelerator);
        registeredGlobalShortcuts.delete(accelerator);
      }
    }

    for (const [accelerator, actionName] of nextGlobals.entries()) {
      if (registeredGlobalShortcuts.has(accelerator)) {
        shortcutConflicts.delete(accelerator);
        continue;
      }
      try {
        const ok = globalShortcut.register(accelerator, () => {
          if (actionName === "toggle_screen_share") {
            sendScreenCommand({ type: "toggle" });
          } else if (actionName === "focus_tts_widget") {
            if (!ttsWidgetWindow || ttsWidgetWindow.isDestroyed()) {
              createTtsWidgetWindow();
              ttsWidgetWindow.webContents.on("did-finish-load", () => {
                setTimeout(() => {
                  focusTtsWidgetWindow();
                }, 400);
              });
            } else {
              focusTtsWidgetWindow();
            }
          } else {
            dispatchHotkey(actionName);
          }
        });
        if (ok) {
          registeredGlobalShortcuts.set(accelerator, actionName);
          shortcutConflicts.delete(accelerator);
        } else {
          const settingsKey = Object.keys(GLOBAL_SHORTCUT_MAP).find(k => GLOBAL_SHORTCUT_MAP[k] === actionName);
          shortcutConflicts.set(accelerator, GLOBAL_SHORTCUT_LABELS[settingsKey] || actionName);
        }
      } catch (_) {
        shortcutConflicts.set(accelerator, "Erro de Registro");
      }
    }
  } catch (_) {} finally {
    shortcutRefreshPending = false;
  }
}

function startSoundHotkeys() {
  stopSoundHotkeys();
  shortcutTimer = setInterval(refreshSoundHotkeys, 10000);
  refreshSoundHotkeys();
}

function stopSoundHotkeys() {
  if (shortcutTimer) {
    clearInterval(shortcutTimer);
    shortcutTimer = null;
  }
  for (const accelerator of registeredSoundShortcuts.keys()) {
    globalShortcut.unregister(accelerator);
  }
  registeredSoundShortcuts = new Map();

  for (const accelerator of registeredGlobalShortcuts.keys()) {
    globalShortcut.unregister(accelerator);
  }
  registeredGlobalShortcuts = new Map();
}

function normalizeAccelerator(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, "")
    .replace(/controle/ig, "Ctrl")
    .replace(/control/ig, "Ctrl")
    .replace(/ctrl/ig, "Ctrl")
    .replace(/shift/ig, "Shift")
    .replace(/alt/ig, "Alt");
}

function isSafeGlobalShortcut(accelerator) {
  if (!accelerator) return false;
  const lower = accelerator.toLowerCase();
  
  // If it contains any modifier, it's safe
  const hasModifier = lower.includes("ctrl") || lower.includes("control") || lower.includes("shift") || lower.includes("alt") || lower.includes("win") || lower.includes("super") || lower.includes("meta") || lower.includes("cmd") || lower.includes("command");
  if (hasModifier) return true;
  
  // If it's a function key (F1 - F24), it's safe
  const isFunctionKey = /^f(1[0-9]|2[0-4]|[1-9])$/i.test(accelerator);
  if (isFunctionKey) return true;
  
  // If it's a media or special navigation/action key, it's safe
  const isSpecialKey = /media|volume|mute|play|pause|next|prev|stop|insert|delete|home|end|pageup|pagedown|escape|esc|num|printscreen|scrolllock|pause/i.test(accelerator);
  if (isSpecialKey) return true;
  
  return false;
}

async function readAppSettings() {
  try {
    const res = await fetch(`${API}/api/state`);
    const data = await res.json();
    return data.settings || {};
  } catch (_) {
    return {};
  }
}

async function closeOrHideWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  scheduleUiSleep();
}

// Na bandeja a interface (Chromium) e o que mais gasta memoria. Depois de alguns segundos escondida,
// a janela e destruida; o audio, os atalhos e a bandeja continuam no ar e a janela volta sob demanda.
async function scheduleUiSleep() {
  clearTimeout(uiSleepTimer);
  const settings = await readAppSettings();
  if (settings.freeMemoryInTray === false) return;
  uiSleepTimer = setTimeout(() => {
    if (screenShareActive) return; // destruir a janela cortaria a transmissao
    if (quitting || !mainWindow || mainWindow.isDestroyed() || mainWindow.isVisible()) return;
    const sleeping = mainWindow;
    mainWindow = null;
    sleeping.destroy();
  }, UI_SLEEP_DELAY_MS);
}

function showMainWindow() {
  clearTimeout(uiSleepTimer);
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ show: false, wake: true });
    mainWindow.once("ready-to-show", () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.show();
      mainWindow.focus();
    });
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function notifyHotkey(body) {
  try {
    if (Notification.isSupported()) new Notification({ title: "VozLab Studio", body, silent: true }).show();
  } catch (_) {}
}

async function dispatchHotkey(action) {
  if (!hotkeyRepeatGuard(action)) return; // repeticao automatica do teclado com a tecla segurada
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("hotkey:trigger", action);
    return;
  }
  // Interface liberada: as acoes simples vao direto ao backend, sem reabrir nada.
  try {
    const message = await runHotkeyNatively(action, { api: API });
    if (message) {
      notifyHotkey(message);
      return;
    }
  } catch (error) {
    console.error("Falha ao executar atalho sem interface:", error);
    return;
  }
  // As demais precisam da interface: acorda a janela escondida e repassa a acao.
  if (quitting) return;
  createWindow({ show: false, wake: true });
  mainWindow.webContents.once("did-finish-load", () => {
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("hotkey:trigger", action);
    }, 2500);
  });
  scheduleUiSleep();
}

function askCloseChoice() {
  if (!mainWindow) return;
  mainWindow.webContents.send("window:close-choice-requested");
}

async function quitAppFully() {
  quitting = true;
  await stopBackend();
  app.quit();
}

// Janela sem borda maximizada num monitor com tamanho/escala diferente (ex.: segundo monitor) as vezes fica com o
// desenho "fora do lugar": a pagina pensa que a janela tem outro tamanho e aparece cortada/empurrada.
// Depois de maximizar, mover ou trocar de monitor, confere o tamanho que a pagina ve; se nao bate, reencaixa.
function watchWindowLayout(win) {
  let timer = null;
  let lastFix = 0;
  const check = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return;
      let seen = null;
      try {
        seen = await win.webContents.executeJavaScript("[innerWidth, innerHeight, document.scrollingElement ? document.scrollingElement.scrollLeft + document.scrollingElement.scrollTop : 0]", true);
      } catch { return; }
      if (!Array.isArray(seen)) return;
      // O app nunca fica com zoom: se algo ampliou a pagina, volta para 100%.
      if (Math.abs((win.webContents.getZoomFactor() || 1) - 1) > 0.01) win.webContents.setZoomFactor(1);
      const zoom = win.webContents.getZoomFactor() || 1;
      const [width, height] = win.getContentSize();
      const off = Math.abs(seen[0] * zoom - width) > 24 || Math.abs(seen[1] * zoom - height) > 24;
      if (!off || Date.now() - lastFix < 4000) return;
      lastFix = Date.now();
      console.log(`[janela] reencaixando: pagina ${seen[0]}x${seen[1]} x janela ${width}x${height}`);
      if (win.isMaximized()) {
        win.unmaximize();
        setTimeout(() => { if (!win.isDestroyed()) win.maximize(); }, 60);
      } else {
        const bounds = win.getBounds();
        win.setBounds({ ...bounds, width: bounds.width + 1 });
        setTimeout(() => { if (!win.isDestroyed()) win.setBounds(bounds); }, 60);
      }
    }, 400);
  };
  for (const name of ["maximize", "unmaximize", "moved", "resized", "restore", "show", "leave-full-screen", "leave-html-full-screen"]) win.on(name, check);
  const { screen } = require("electron");
  const onDisplay = () => check();
  screen.on("display-metrics-changed", onDisplay);
  screen.on("display-added", onDisplay);
  screen.on("display-removed", onDisplay);
  win.once("closed", () => {
    screen.removeListener("display-metrics-changed", onDisplay);
    screen.removeListener("display-added", onDisplay);
    screen.removeListener("display-removed", onDisplay);
  });
  win.webContents.on("did-finish-load", () => {
    win.webContents.setZoomFactor(1);
    win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
    check();
  });
  // Ctrl + / Ctrl - / Ctrl 0 e Ctrl + rodinha: sem zoom na janela (deixava tudo grande e cortado).
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && (input.control || input.meta) && ["+", "=", "-", "_", "0"].includes(input.key)) event.preventDefault();
  });
  win.webContents.on("zoom-changed", () => win.webContents.setZoomFactor(1));
  // Diagnostico: se a pagina sair do lugar, anota as medidas em window-layout.log (pasta de dados do app).
  const diag = setInterval(async () => {
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isFocused()) return;
    try {
      const info = await win.webContents.executeJavaScript(`(() => {
        const pick = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), e.scrollLeft, e.scrollTop]; };
        const vv = window.visualViewport || {};
        return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, vv: [vv.scale, vv.offsetLeft, vv.offsetTop, vv.width, vv.height],
          html: pick("html"), body: pick("body"), root: pick("#root"), frame: pick(".appFrame"), appBody: pick(".appBody"),
          sidebar: pick(".sidebar"), main: pick(".mainContent"), page: (document.querySelector(".mainContent > .page") || {}).className || "",
          sbVar: getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width") };
      })()`, true);
      const sb = info.sidebar || [0, 0, 0];
      const odd = sb[0] !== 0 || (sb[2] && sb[2] < 150) || (info.vv[0] && Math.abs(info.vv[0] - 1) > 0.01) ||
        [info.html, info.body, info.root, info.frame, info.appBody].some((v) => v && (v[0] || v[4] || v[5]));
      if (!odd) return;
      const line = `${new Date().toISOString()} janela=${win.getContentSize().join("x")} max=${win.isMaximized()} zoom=${win.webContents.getZoomFactor()} ${JSON.stringify(info)}\n`;
      require("fs").appendFile(path.join(app.getPath("userData"), "window-layout.log"), line, () => {});
    } catch {}
  }, 15000);
  win.once("closed", () => clearInterval(diag));
}

function createWindow({ show = true, wake = false } = {}) {
  mainWindow = new BrowserWindow({
    show,
    width: 1280,
    height: 860,
    minWidth: 1060,
    minHeight: 740,
    title: "VozLab Studio",
    backgroundColor: "#07111d",
    icon: getIconPath(),
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      webSecurity: false
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // Janela fixa de uma tela da sala (botao direito > Abrir em janela fixa): fica sempre por cima.
    if (url === "about:blank" && String(frameName || "").startsWith("vozlab-popout")) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 960,
          height: 560,
          minWidth: 320,
          minHeight: 180,
          alwaysOnTop: true,
          autoHideMenuBar: true,
          backgroundColor: "#000000",
          title: "VozLab - tela",
          icon: getIconPath()
        }
      };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on("did-create-window", (child, details) => {
    const name = String(details?.frameName || "");
    if (!name.startsWith("vozlab-popout")) return;
    popoutWindows.set(name, child);
    child.setMenuBarVisibility(false);
    child.webContents.setBackgroundThrottling(false); // tela do amigo: nunca desacelera, nem com um jogo na frente
    child.setAlwaysOnTop(true, "screen-saver"); // por cima ate de jogo em janela sem borda
    child.on("closed", () => { if (popoutWindows.get(name) === child) popoutWindows.delete(name); });
  });
  mainWindow.setMenuBarVisibility(false);
  watchWindowLayout(mainWindow);
  mainWindow.webContents.on("console-message", (event, level, message, line, sourceId) => {
    console.log(`[RENDERER CONSOLE] ${message} (${sourceId}:${line})`);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    if (quitting || !mainWindow || mainWindow.isDestroyed()) return;
    console.error("Renderer encerrado inesperadamente:", details);
    if (rendererRecoveryAttempts < 2) {
      rendererRecoveryAttempts += 1;
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
      }, 800);
    } else {
      dialog.showErrorBox(
        "Interface Reiniciada",
        "A interface falhou repetidamente. O servidor de áudio será encerrado para proteger o computador."
      );
      quitAppFully();
    }
  });
  mainWindow.webContents.on("did-finish-load", () => {
    setTimeout(() => { rendererRecoveryAttempts = 0; }, 30000);
    if (!isDev) {
      openIntroVideo ||= createIntroOpener(
        path.join(app.getPath("userData"), "intro-video.json"),
        (url) => shell.openExternal(url)
      );
      openIntroVideo().catch((error) => console.error("Falha ao abrir apresentacao:", error));
    }
  });


  if (isDev) {
    mainWindow.loadURL(`http://127.0.0.1:5177${wake ? "/?wake=1" : ""}`);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "studio-dist", "index.html"), wake ? { query: { wake: "1" } } : undefined);
  }
  mainWindow.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      askCloseChoice();
    }
  });
  mainWindow.on("query-session-end", (event) => {
    if (sessionEndRestoreStarted) return;
    event.preventDefault();
    sessionEndRestoreStarted = true;
    restoreMicrophoneBeforeSessionEnd().finally(async () => {
      quitting = true;
      await stopBackend();
      app.quit();
    });
  });
  mainWindow.on("session-end", () => {
    restoreMicrophoneBeforeSessionEnd();
  });
}

function createTray() {
  tray = new Tray(getIconPath());
  tray.setToolTip("VozLab Studio");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Mostrar", click: () => showMainWindow() },
    {
      label: "Fechar",
      click: async () => {
        quitting = true;
        await stopBackend();
        app.quit();
      }
    }
  ]));
  tray.on("double-click", () => showMainWindow());
  tray.on("click", () => showMainWindow());
}

ipcMain.handle("dialog:save-mfsound", async (_event, defaultName) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Exportar pacote de som (.mfsound)",
    defaultPath: defaultName || "som.mfsound",
    filters: [
      { name: "VozLab Sound Package", extensions: ["mfsound"] }
    ]
  });
  return result.canceled ? "" : result.filePath;
});

ipcMain.handle("dialog:open-mfsound", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Importar pacote .mfsound",
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: "VozLab Sound Package", extensions: ["mfsound"] }
    ]
  });
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle("dialog:open-audio", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Importar Sons ou Pacotes",
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: "Mídia e Pacotes", extensions: ["mfsound", "wav", "mp3", "flac", "ogg", "aiff", "aif", "m4a", "aac", "opus", "wma", "mp4", "mov", "mkv", "webm"] },
      { name: "Todos os arquivos", extensions: ["*"] }
    ]
  });
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle("dialog:open-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Importar pasta de sons",
    properties: ["openDirectory", "multiSelections"]
  });
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle("dialog:open-image", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Escolher imagem do som",
    properties: ["openFile"],
    filters: [
      { name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp", "gif"] },
      { name: "Todos os arquivos", extensions: ["*"] }
    ]
  });
  return result.canceled ? "" : result.filePaths[0];
});

ipcMain.handle("shell:open-path", async (_event, targetPath) => {
  if (!targetPath) return "no-path";
  return shell.openPath(String(targetPath));
});

ipcMain.handle("shell:show-item-in-folder", async (_event, targetPath) => {
  if (!targetPath) return false;
  shell.showItemInFolder(String(targetPath));
  return true;
});

ipcMain.handle("window:minimize", () => {
  mainWindow?.minimize();
});

ipcMain.handle("window:toggle-maximize", () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
    return false;
  }
  mainWindow.maximize();
  return true;
});

ipcMain.handle("window:close-to-tray", () => {
  return closeOrHideWindow();
});

ipcMain.handle("window:close-choice", () => {
  return askCloseChoice();
});

ipcMain.handle("window:quit-app", () => {
  return quitAppFully();
});

ipcMain.handle("app:set-launch-at-startup", (_event, enabled) => {
  return setLaunchAtStartup(enabled);
});

ipcMain.handle("app:get-launch-at-startup", () => {
  return isDev ? false : app.getLoginItemSettings().openAtLogin;
});

ipcMain.handle("shell:open-external", async (_event, url) => {
  if (url) {
    try {
      await shell.openExternal(url);
      return true;
    } catch (_) {}
  }
  return false;
});

ipcMain.handle("system:open-sound-settings", () => {
  try {
    require("child_process").exec("start ms-settings:sound");
    return true;
  } catch (_) {
    return false;
  }
});

ipcMain.handle("system:open-mmsys", () => {
  try {
    require("child_process").exec("control mmsys.cpl");
    return true;
  } catch (_) {
    return false;
  }
});

ipcMain.handle("shortcuts:get-conflicts", () => {
  return Object.fromEntries(shortcutConflicts);
});

ipcMain.handle("clipboard:write", async (_event, text) => {
  clipboard.writeText(text);
  return true;
});

function focusTtsWidgetWindow() {
  if (!ttsWidgetWindow || ttsWidgetWindow.isDestroyed()) return;
  if (ttsWidgetWindow.isMinimized()) {
    ttsWidgetWindow.restore();
  }
  // Hide and show to force Windows OS focus activation
  ttsWidgetWindow.hide();
  ttsWidgetWindow.show();
  ttsWidgetWindow.focus();
  app.focus({ steal: true });
  ttsWidgetWindow.webContents.send("tts-widget:focus-input");
}

function createTtsWidgetWindow() {
  if (ttsWidgetWindow) {
    focusTtsWidgetWindow();
    return true;
  }
  
  ttsWidgetWindow = new BrowserWindow({
    width: 480,
    height: 90,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    focusable: true,
    resizable: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      webSecurity: false
    }
  });
  
  // Enforce a higher always-on-top level so it stays visible during fullscreen gaming & focus loss
  ttsWidgetWindow.setAlwaysOnTop(true, "screen-saver");
  ttsWidgetWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  
  const url = isDev
    ? "http://127.0.0.1:5177/?widget=tts"
    : `file://${path.join(__dirname, "..", "studio-dist", "index.html")}?widget=tts`;
  
  ttsWidgetWindow.loadURL(url);
  
  ttsWidgetWindow.on("closed", () => {
    ttsWidgetWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("tts-widget:closed");
    }
    // Immediately unregister widget-related hotkeys
    refreshSoundHotkeys().catch(() => {});
  });
  
  // Immediately register widget-related hotkeys
  refreshSoundHotkeys().catch(() => {});
  
  return true;
}

ipcMain.handle("window:open-tts-widget", () => {
  return createTtsWidgetWindow();
});

ipcMain.handle("window:close-tts-widget", () => {
  if (ttsWidgetWindow) {
    ttsWidgetWindow.close();
    ttsWidgetWindow = null;
  }
  // Immediately unregister widget-related hotkeys
  refreshSoundHotkeys().catch(() => {});
  return true;
});

ipcMain.handle("app:get-version", () => {
  return app.getVersion();
});

// Baixa o instalador da versao nova e roda. So fecha o app depois que o instalador abriu de verdade:
// se o Windows/antivirus bloquear, o app continua aberto e mostra o erro (com o plano B de baixar pelo navegador).
const UPDATE_RELEASES_URL = "https://github.com/OtavioBiazzi/MicStudio/releases/latest";

ipcMain.handle("app:update-app", async (_event, downloadUrl) => {
  const fs = require("fs");
  const { spawn } = require("child_process");

  const url = String(downloadUrl || "");
  if (!updaterLib.isAllowedUrl(url)) throw new Error("Link de atualização inválido.");
  // Se a versao nova ja foi baixada em segundo plano, so reinicia e instala.
  if (silentUpdater?.isReady()) {
    relaunchAfterUpdate = true;
    await quitAppFully();
    return true;
  }
  const installerPath = path.join(app.getPath("temp"), `VozLab-Setup-${Date.now()}.exe`);
  try {
    const result = await updaterLib.downloadFile(url, installerPath);
    if (result.size < 1024 * 1024) throw new Error("O instalador baixado está vazio ou corrompido.");
  } catch (error) {
    fs.unlink(installerPath, () => {});
    throw new Error(`${error.message} Se continuar, use "Baixar pelo navegador".`);
  }

  // Abre o instalador e espera ele realmente comecar antes de fechar o app.
  await new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(installerPath, [], { detached: true, stdio: "ignore" });
    } catch (error) {
      reject(error);
      return;
    }
    child.once("spawn", () => { child.unref(); resolve(); });
    child.once("error", (error) => reject(new Error(`O Windows não deixou abrir o instalador (${error.code || error.message}). Use "Baixar pelo navegador" e rode o instalador manualmente.`)));
  });

  quitting = true;
  await stopBackend();
  setTimeout(() => app.quit(), 300);
  return true;
});

ipcMain.handle("app:open-releases", () => shell.openExternal(UPDATE_RELEASES_URL));

// ---------- atualizacao silenciosa ----------
// Nao vale no modo dev nem na versao portatil (ela nao tem instalador para atualizar).
const silentUpdatesSupported = !isDev && !process.env.PORTABLE_EXECUTABLE_DIR;
let silentUpdater = null;
let relaunchAfterUpdate = false;

function getSilentUpdater() {
  if (!silentUpdatesSupported) return null;
  silentUpdater ||= updaterLib.createUpdater({
    dir: path.join(app.getPath("userData"), "updates"),
    currentVersion: app.getVersion(),
    onChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("app:update-state", status);
    }
  });
  return silentUpdater;
}

// Qual e a versao mais nova (sem depender da API do GitHub, que tem limite por internet).
ipcMain.handle("app:update-latest", async () => {
  try {
    return await updaterLib.checkLatestRelease();
  } catch (error) {
    return { error: error.message || String(error) };
  }
});

ipcMain.handle("app:update-state", () => {
  const updater = getSilentUpdater();
  return updater ? updater.status() : { phase: "unsupported" };
});

ipcMain.handle("app:update-prepare", async (_event, options = {}) => {
  const updater = getSilentUpdater();
  if (!updater) return { phase: "unsupported" };
  try {
    return await updater.prepare({ version: options.version, url: options.url, checksumUrl: options.checksumUrl });
  } catch (error) {
    return { ...updater.status(), phase: updater.isReady() ? "ready" : "error", error: error.message || String(error) };
  }
});

ipcMain.handle("app:update-install-now", async () => {
  const updater = getSilentUpdater();
  if (!updater?.isReady()) return false;
  relaunchAfterUpdate = true;
  await quitAppFully();
  return true;
});

function cleanOldVersion() {
  const fs = require("fs");
  const path = require("path");
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return;

  const currentDir = path.resolve(path.dirname(app.getPath("exe")));

  // 1. Limpar pastas antigas de instalação local
  const oldDirsToClean = [
    path.resolve(path.join(localAppData, "MicFudiddo")),
    path.resolve(path.join(localAppData, "MicFudiddoStudio")),
    path.resolve(path.join(localAppData, "micfudiddo-studio")),
    path.resolve(path.join(localAppData, "MicFudiddo Studio")),
    path.resolve(path.join(localAppData, "Programs", "micfudiddo-studio"))
  ];

  for (const oldDir of oldDirsToClean) {
    // Se o app atual estiver rodando de dentro da pasta antiga, nao deleta a si mesmo!
    if (currentDir.toLowerCase().startsWith(oldDir.toLowerCase())) {
      continue;
    }
    if (fs.existsSync(oldDir)) {
      try {
        fs.rmSync(oldDir, { recursive: true, force: true });
      } catch (e) {
        console.error(`Erro ao deletar pasta antiga ${oldDir}:`, e);
      }
    }
  }

  const appData = app.getPath("appData");

  // 2. Limpar pastas antigas do Menu Iniciar
  if (appData) {
    const startMenuProgramsDir = path.join(appData, "Microsoft\\Windows\\Start Menu\\Programs");
    const oldStartMenuFolders = ["MicFudiddo", "MicFudiddo Studio"];
    for (const folderName of oldStartMenuFolders) {
      const oldStartMenuFolder = path.join(startMenuProgramsDir, folderName);
      if (fs.existsSync(oldStartMenuFolder)) {
        try {
          fs.rmSync(oldStartMenuFolder, { recursive: true, force: true });
        } catch (_) {}
      }
    }
  }

  // 3. Limpar atalhos antigos específicos (Desktop e Start Menu)
  try {
    const desktopDir = app.getPath("desktop");
    const oldDesktopShortcuts = ["Mic Fudido.lnk", "MicFudiddo.lnk", "MicFudiddo Studio.lnk", "VozLab Studio.lnk"];
    oldDesktopShortcuts.forEach((lnk) => {
      const lnkPath = path.join(desktopDir, lnk);
      if (fs.existsSync(lnkPath)) {
        try { fs.unlinkSync(lnkPath); } catch (_) {}
      }
    });

    if (appData) {
      const startMenuProgramsDir = path.join(appData, "Microsoft\\Windows\\Start Menu\\Programs");
      const oldStartMenuShortcuts = ["Mic Fudido.lnk", "MicFudiddo.lnk", "MicFudiddo Studio.lnk", "VozLab Studio.lnk"];
      oldStartMenuShortcuts.forEach((lnk) => {
        const lnkPath = path.join(startMenuProgramsDir, lnk);
        if (fs.existsSync(lnkPath)) {
          try { fs.unlinkSync(lnkPath); } catch (_) {}
        }
      });
    }
  } catch (_) {}

  // 4. Recriar/Garantir atalhos válidos da versão atual
  try {
    // Não criar atalhos se estiver rodando em ambiente de desenvolvimento (isDev)
    if (!isDev) {
      const desktopDir = app.getPath("desktop");
      const newDesktopShortcut = path.join(desktopDir, "VozLab.lnk");
      
      const shortcutOptions = {
        target: app.getPath("exe"),
        workingDirectory: path.dirname(app.getPath("exe")),
        description: "VozLab Studio - modificador de voz e soundboard",
        icon: app.getPath("exe"),
        iconIndex: 0
      };

      // Gravar atalho na Área de Trabalho (deleta antes para evitar erro de arquivo existente)
      if (fs.existsSync(newDesktopShortcut)) {
        try { fs.unlinkSync(newDesktopShortcut); } catch (_) {}
      }
      shell.writeShortcutLink(newDesktopShortcut, "create", shortcutOptions);

      // Gravar atalho no Menu Iniciar (deleta antes para evitar erro de arquivo existente)
      if (appData) {
        const startMenuProgramsDir = path.join(appData, "Microsoft\\Windows\\Start Menu\\Programs");
        const newStartMenuShortcut = path.join(startMenuProgramsDir, "VozLab.lnk");
        if (fs.existsSync(newStartMenuShortcut)) {
          try { fs.unlinkSync(newStartMenuShortcut); } catch (_) {}
        }
        shell.writeShortcutLink(newStartMenuShortcut, "create", shortcutOptions);
      }
    }
  } catch (err) {
    console.error("Erro ao criar/atualizar atalhos:", err);
  }
}

app.whenReady().then(async () => {
  cleanOldVersion();
  // Atualizacao baixada numa sessao anterior continua pronta para instalar ao fechar; a ja instalada e apagada.
  getSilentUpdater()?.restore().catch(() => {});
  // O backend leva mais tempo que a janela: dispara primeiro e deixa a interface carregar enquanto ele sobe.
  const backendStarting = startBackend();
  createWindow();
  createTray();
  await backendStarting;
  syncLaunchAtStartupFromBackend().catch((error) => {
    console.error("Falha ao sincronizar inicializacao com o Windows:", error);
  });
  startSoundHotkeys();
}).catch((error) => {
  console.error("Falha fatal durante a inicializacao:", error);
  if (!quitting) {
    quitting = true;
    app.quit();
  }
});
ipcMain.handle("app:claim-update-check", () => claimUpdateCheck());

ipcMain.handle("backend:get-status", async () => {
  if (backendStatus.phase === "slow" && await pingHealth(38717)) {
    setBackendStatus({ phase: "ready", message: "Servidor de audio pronto" });
  }
  return backendStatus;
});
ipcMain.handle("backend:retry", async () => {
  if (!backendRetryPromise) {
    backendRetryPromise = (async () => {
      if (backendStartPromise) await backendStartPromise;
      else {
        if (backend) await stopBackend();
        await startBackend();
      }
      if (backendStatus.phase !== "error" && !quitting) startSoundHotkeys();
      return backendStatus;
    })().finally(() => { backendRetryPromise = null; });
  }
  return backendRetryPromise;
});
ipcMain.handle("backend:open-logs", () => shell.openPath(path.join(app.getPath("userData"), "logs")));

// Final dos registros, para o "pedido para IA" do Problemas de audio.
ipcMain.handle("backend:read-logs", async () => {
  const fs = require("fs");
  const dir = path.join(app.getPath("userData"), "logs");
  const readTail = async (name, maxBytes = 24000) => {
    try {
      const file = path.join(dir, name);
      const stat = await fs.promises.stat(file);
      const handle = await fs.promises.open(file, "r");
      try {
        const length = Math.min(maxBytes, stat.size);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, stat.size - length);
        return buffer.toString("utf8");
      } finally {
        await handle.close();
      }
    } catch (_) {
      return "";
    }
  };
  return { backend: await readTail("backend.log"), runtime: await readTail("backend-runtime.log", 12000) };
});

// ---------- Compartilhar tela (salas) ----------
let screenBeacon = null; // aviso UDP da sala para a rede
let screenDiscovery = null; // escuta das salas da rede
let screenStatus = { mode: "idle", live: false, roomName: "", members: 0 };
let pendingScreenCommand = null; // atalho apertado com a janela dormindo

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

async function closeScreenRoom({ announce = true } = {}) {
  const room = screenRoom;
  screenRoom = null;
  screenBeacon?.stop();
  screenBeacon = null;
  if (room) await room.close({ announce }).catch(() => {});
}

function stopScreenDiscovery() {
  screenDiscovery?.stop();
  screenDiscovery = null;
}

function sendScreenCommand(command) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    sendToRenderer("screen:command", command);
    return;
  }
  pendingScreenCommand = command;
  showMainWindow();
}

function refreshTrayForScreenShare() {
  if (!tray || tray.isDestroyed?.()) return;
  const items = [{ label: "Mostrar", click: () => showMainWindow() }];
  if (screenStatus.mode === "room") {
    const who = screenStatus.members > 1 ? `${screenStatus.members} pessoas` : "só você";
    tray.setToolTip(`VozLab - ${screenStatus.live ? "ao vivo em" : "na sala"} ${screenStatus.roomName} (${who})`);
    items.push({ label: `${screenStatus.roomName} · ${who}`, enabled: false });
    if (screenStatus.live) items.push({ label: "Parar de compartilhar a tela", click: () => sendScreenCommand({ type: "stop-share" }) });
    items.push({ label: "Sair da sala", click: () => sendScreenCommand({ type: "leave" }) });
  } else {
    tray.setToolTip("VozLab Studio");
  }
  items.push({ type: "separator" });
  items.push({
    label: "Fechar",
    click: async () => {
      quitting = true;
      await stopBackend();
      app.quit();
    }
  });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

// Primeiro a lista rapida (sem miniaturas, com icone do app); depois as miniaturas.
ipcMain.handle("screen:sources", async (_event, options = {}) => {
  const withThumbs = options.thumbnails !== false;
  const sources = await desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: withThumbs ? { width: 400, height: 225 } : { width: 0, height: 0 },
    fetchWindowIcons: !withThumbs
  });
  return sources
    .filter((source) => source.name && !/^VozLab/i.test(source.name))
    .map((source) => ({
      id: source.id,
      name: source.name,
      isScreen: source.id.startsWith("screen:"),
      displayId: source.display_id || "",
      thumbnail: withThumbs && source.thumbnail && !source.thumbnail.isEmpty() ? source.thumbnail.toDataURL() : "",
      icon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : ""
    }));
});

ipcMain.handle("screen:addresses", () => screenShare.localAddresses());

// Abre a sala neste PC (quem entra primeiro vira o host).
ipcMain.handle("screen:host-start", async (_event, options = {}) => {
  await closeScreenRoom({ announce: false });
  const hub = screenShare.createRoomHub({
    room: {
      id: options.roomId,
      name: options.name,
      password: options.password,
      hostName: options.hostName,
      since: options.since
    },
    version: app.getVersion()
  });
  try {
    const port = await hub.listen(screenShare.DEFAULT_PORT);
    screenRoom = hub;
    try {
      screenBeacon = screenShare.createBeacon(() => ({ port, ...hub.summary() }));
    } catch (_) {
      screenBeacon = null; // sem aviso na rede: os amigos ainda entram pelo IP
    }
    return { ok: true, port, addresses: screenShare.localAddresses() };
  } catch (error) {
    await hub.close({ announce: false }).catch(() => {});
    const reason = error?.code === "EADDRINUSE" ? "A porta 47920 já está em uso. Feche outro VozLab aberto e tente de novo." : "Não consegui abrir a sala.";
    return { ok: false, reason };
  }
});

ipcMain.handle("screen:host-stop", (_event, options = {}) => closeScreenRoom({ announce: options.announce !== false }));

ipcMain.handle("screen:probe", (_event, host) => screenShare.probeRoom(host));

ipcMain.handle("screen:discover-start", () => {
  if (screenDiscovery) {
    sendToRenderer("screen:rooms", screenDiscovery.rooms());
    return true;
  }
  try {
    screenDiscovery = screenShare.createDiscovery((rooms) => sendToRenderer("screen:rooms", rooms));
    return true;
  } catch (_) {
    screenDiscovery = null;
    return false;
  }
});

ipcMain.handle("screen:discover-stop", () => stopScreenDiscovery());

let streamPriorityOn = false;
function setStreamPriority(on) {
  // Ligado, aplica de novo a cada aviso: processos que o Chromium abriu depois tambem sobem.
  if (!on && !streamPriorityOn) return;
  streamPriorityOn = on;
  const os = require("os");
  const level = on ? os.constants.priority.PRIORITY_ABOVE_NORMAL : os.constants.priority.PRIORITY_NORMAL;
  for (const metric of app.getAppMetrics()) {
    // Browser = processo principal, Tab = interface, GPU = desenho/decodificacao, Utility = audio/rede.
    if (!["Browser", "Tab", "GPU", "Utility"].includes(metric.type)) continue;
    try { os.setPriority(metric.pid, level); } catch (_) {}
  }
}

ipcMain.handle("screen:status", (_event, status = {}) => {
  const mode = status.mode === "room" ? "room" : "idle";
  screenStatus = {
    mode,
    live: Boolean(status.live),
    roomName: String(status.roomName || "").slice(0, 40),
    members: Math.max(0, Number(status.members) || 0)
  };
  screenShareActive = mode !== "idle";
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.setBackgroundThrottling(!screenShareActive);
  // Assistindo ou transmitindo: o app (interface, GPU e audio) roda com prioridade acima do normal, para o jogo em
  // primeiro plano nao roubar o tempo da decodificacao da tela.
  setStreamPriority(mode === "room" && (Boolean(status.live) || Number(status.watching) > 0));
  if (screenShareActive) clearTimeout(uiSleepTimer);
  else if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) scheduleUiSleep();
  refreshTrayForScreenShare();
});

ipcMain.handle("screen:take-command", () => {
  const command = pendingScreenCommand;
  pendingScreenCommand = null;
  return command;
});

// Anexos do chat da sala: decodifica o data URL e grava no disco.
const RECEIVED_EXTENSIONS = {
  "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav",
  "audio/ogg": ".ogg", "audio/webm": ".webm", "audio/flac": ".flac", "audio/x-flac": ".flac", "audio/aac": ".aac",
  "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "video/mp4": ".mp4",
  "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif"
};

function decodeDataUrl(dataUrl) {
  const match = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || ""));
  if (!match) throw new Error("Arquivo inválido.");
  const mime = match[1].toLowerCase();
  const ext = RECEIVED_EXTENSIONS[mime];
  if (!ext) throw new Error("Tipo de arquivo não suportado.");
  return { mime, ext, buffer: Buffer.from(match[2], "base64") };
}

function safeFileBase(name, fallback) {
  const base = String(name || "").replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return base || fallback;
}

ipcMain.handle("screen:save-sound", async (_event, payload = {}) => {
  const fs = require("fs");
  const { ext, buffer } = decodeDataUrl(payload.data);
  // .mp4: video do chat; o soundboard tira so o audio ao importar.
  if (!ext || !/^\.(mp3|wav|ogg|webm|flac|aac|m4a|mp4)$/.test(ext)) throw new Error("Isso não é um som.");
  const dir = path.join(app.getPath("userData"), "sons-recebidos");
  await fs.promises.mkdir(dir, { recursive: true });
  const base = safeFileBase(payload.name, "som recebido");
  let target = path.join(dir, `${base}${ext}`);
  for (let i = 2; fs.existsSync(target) && i < 200; i++) target = path.join(dir, `${base} (${i})${ext}`);
  await fs.promises.writeFile(target, buffer);
  return target;
});

ipcMain.handle("screen:save-image", async (_event, payload = {}) => {
  const fs = require("fs");
  const { ext, buffer } = decodeDataUrl(payload.data);
  if (!/^\.(jpg|png|webp|gif)$/.test(ext)) throw new Error("Isso não é uma imagem.");
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Salvar imagem",
    defaultPath: path.join(app.getPath("pictures"), `${safeFileBase(payload.name, "imagem")}${ext}`),
    filters: [{ name: "Imagem", extensions: [ext.slice(1)] }]
  });
  if (result.canceled || !result.filePath) return "";
  await fs.promises.writeFile(result.filePath, buffer);
  return result.filePath;
});

// ---------- Som do compartilhamento (ajudante nativo) ----------
// O VozLabAudioTap captura o som de um app ou do PC inteiro, sempre sem o Discord e sem o VozLab (eco/voz vazando).
let audioTap = null;

function audioTapPath() {
  return isDev ? path.join(ROOT, "native-dist", "VozLabAudioTap.exe") : path.join(process.resourcesPath, "native", "VozLabAudioTap.exe");
}

function stopAudioTap() {
  const child = audioTap;
  audioTap = null;
  if (child && !child.killed) {
    try { child.kill(); } catch (_) {}
  }
}

ipcMain.handle("screen:audio-start", (_event, options = {}) => {
  const fs = require("fs");
  stopAudioTap();
  const exe = audioTapPath();
  if (!fs.existsSync(exe)) return { ok: false, reason: "O ajudante de som não foi encontrado. Reinstale o VozLab." };
  const args = [];
  if (options.mode === "app") {
    const hwnd = String(options.sourceId || "").split(":")[1];
    if (!/^\d+$/.test(hwnd || "")) return { ok: false, reason: "Essa janela não tem som separado." };
    args.push("--app", hwnd);
  } else {
    args.push("--system");
  }
  args.push("--exclude-pid", String(process.pid));
  if (backend?.pid) args.push("--exclude-pid", String(backend.pid));
  let child;
  try {
    child = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    return { ok: false, reason: "Não consegui abrir o ajudante de som." };
  }
  audioTap = child;
  child.stdout.on("data", (chunk) => {
    if (audioTap === child) sendToRenderer("screen:audio-data", chunk);
  });
  let pending = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text) => {
    pending += text;
    let index;
    while ((index = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, index).trim();
      pending = pending.slice(index + 1);
      if (!line) continue;
      try { if (audioTap === child) sendToRenderer("screen:audio-event", JSON.parse(line)); } catch (_) {}
    }
  });
  child.on("exit", (code) => {
    if (audioTap === child) {
      audioTap = null;
      sendToRenderer("screen:audio-event", { type: "exit", code });
    }
  });
  child.on("error", () => {
    if (audioTap === child) {
      audioTap = null;
      sendToRenderer("screen:audio-event", { type: "error", message: "O ajudante de som parou." });
    }
  });
  return { ok: true };
});

ipcMain.handle("screen:audio-stop", () => stopAudioTap());

// Janela fixa de uma tela da sala: por cima de tudo, tela cheia, encaixar e trocar de monitor.
ipcMain.handle("popout:command", (_event, payload = {}) => {
  const { screen } = require("electron");
  const win = popoutWindows.get(String(payload.name || ""));
  if (!win || win.isDestroyed()) return null;
  const displays = screen.getAllDisplays();
  const current = screen.getDisplayMatching(win.getBounds());
  const area = current.workArea;
  const place = (bounds) => {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    win.setBounds(bounds, false);
  };
  switch (payload.action) {
    case "top":
      win.setAlwaysOnTop(!win.isAlwaysOnTop(), "screen-saver");
      break;
    case "fullscreen":
      win.setFullScreen(!win.isFullScreen());
      break;
    case "left":
      place({ x: area.x, y: area.y, width: Math.round(area.width / 2), height: area.height });
      break;
    case "right":
      place({ x: area.x + Math.round(area.width / 2), y: area.y, width: area.width - Math.round(area.width / 2), height: area.height });
      break;
    case "corner": {
      const width = Math.max(360, Math.round(area.width * 0.26));
      const height = Math.round((width * 9) / 16);
      place({ x: area.x + area.width - width - 16, y: area.y + area.height - height - 16, width, height });
      break;
    }
    case "next-display": {
      if (displays.length < 2) break;
      const index = displays.findIndex((item) => item.id === current.id);
      const next = displays[(index + 1) % displays.length];
      const wasFull = win.isFullScreen();
      place({ x: next.workArea.x, y: next.workArea.y, width: next.workArea.width, height: next.workArea.height });
      if (wasFull) setTimeout(() => { if (!win.isDestroyed()) win.setFullScreen(true); }, 150);
      break;
    }
    case "close":
      win.close();
      return null;
    default:
  }
  return { alwaysOnTop: win.isAlwaysOnTop(), fullscreen: win.isFullScreen(), displays: displays.length };
});

// Foto e faixa do perfil (podem ser GIFs grandes): ficam em arquivo, nao no armazenamento do navegador.
ipcMain.handle("profile:save-media", async (_event, payload = {}) => {
  const fs = require("fs");
  const kind = payload.kind === "banner" ? "banner" : "avatar";
  const { ext, buffer } = decodeDataUrl(payload.data);
  if (!/^\.(jpg|png|webp|gif)$/.test(ext)) throw new Error("Isso não é uma imagem.");
  if (buffer.length > 8 * 1024 * 1024) throw new Error("Imagem grande demais (máximo 8 MB).");
  const dir = path.join(app.getPath("userData"), "perfil");
  await fs.promises.mkdir(dir, { recursive: true });
  for (const name of await fs.promises.readdir(dir)) {
    if (name.startsWith(`${kind}-`)) await fs.promises.unlink(path.join(dir, name)).catch(() => {});
  }
  const target = path.join(dir, `${kind}-${Date.now()}${ext}`);
  await fs.promises.writeFile(target, buffer);
  return target;
});

// Notificacao: aceita texto ou { title, body, icon }. O icone e a foto de quem mandou (se der) ou o do app.
ipcMain.handle("screen:notify", (_event, payload) => {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) return;
  try {
    if (Notification.isSupported()) {
      const { nativeImage } = require("electron");
      const data = payload && typeof payload === "object" ? payload : { body: payload };
      let icon = null;
      if (typeof data.icon === "string" && /^data:image\/(png|jpe?g|webp);base64,/.test(data.icon)) {
        try {
          // Corta no meio em quadrado antes de reduzir: foto que nao e quadrada nao fica esticada.
          const image = nativeImage.createFromDataURL(data.icon);
          const { width, height } = image.getSize();
          const side = Math.min(width, height);
          icon = side > 0
            ? image.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side }).resize({ width: 96, height: 96, quality: "best" })
            : null;
        } catch (_) { icon = null; }
      }
      if (!icon || icon.isEmpty()) icon = getIconPath();
      const note = new Notification({
        title: String(data.title || "VozLab").slice(0, 80),
        body: String(data.body || "").slice(0, 200),
        icon,
        silent: true
      });
      note.on("click", () => showMainWindow());
      note.show();
    }
  } catch (_) {}
});

// "Olha aqui" na tela de verdade de quem transmite (camada transparente que nao pega clique).
let pingOverlay = null;
function getPingOverlay() {
  const { screen } = require("electron");
  pingOverlay ||= createPingOverlay({ BrowserWindow, screen, desktopCapturer, windowRect: async (hwnd) => {
    const response = await fetch(`${API}/api/window/rect`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hwnd }) });
    return response.ok ? response.json() : null;
  }, fullscreenState: async () => {
    const response = await fetch(`${API}/api/screen/fullscreen`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return response.ok ? response.json() : null;
  } });
  return pingOverlay;
}
ipcMain.handle("screen:ping-overlay", async (_event, options = {}) => {
  try { return await getPingOverlay().show(options || {}); } catch (_) { return { ok: false, reason: "error" }; }
});
// Desenhos, textos e imagens de quem assiste, na tela de verdade de quem transmite (mesma camada do apontar).
ipcMain.handle("screen:draw-overlay", async (_event, options = {}) => {
  try { return await getPingOverlay().draw(options || {}); } catch (_) { return { ok: false, reason: "error" }; }
});

app.on("second-instance", () => {
  showMainWindow();
});

app.on("before-quit", async (event) => {
  if (!quitting) {
    event.preventDefault();
    quitting = true;
    await stopBackend();
    app.quit();
  }
});

app.on("window-all-closed", (event) => {
  event.preventDefault();
});

app.on("will-quit", () => {
  // Versao nova baixada: instala agora, em silencio. No desligamento do Windows nao (nao da tempo).
  if (silentUpdater?.isReady() && !sessionEndRestoreStarted) {
    silentUpdater.launchInstaller({ relaunch: relaunchAfterUpdate });
  }
  stopAudioTap();
  closeScreenRoom();
  stopScreenDiscovery();
  stopSoundHotkeys();
});
