// "Olha aqui" na tela de verdade de quem transmite: uma camada transparente, por cima de tudo, que nao pega clique
// nem foco. Mostra a marquinha por ~2,5 s e some. Vale para tela inteira (a camada cobre o monitor) e para janela
// (a camada cobre so a janela: o backend diz onde ela esta). show() devolve { ok, reason } para avisar quem apontou.

const OVERLAY_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI",sans-serif}
.p{position:absolute;width:0;height:0}
.p i{position:absolute;left:-30px;top:-30px;width:60px;height:60px;border-radius:50%;border:4px solid var(--c);box-shadow:0 0 18px var(--c);animation:r 1.1s ease-out 2 both}
.p i+i{animation-delay:.25s}
.p:after{content:"";position:absolute;left:-7px;top:-7px;width:14px;height:14px;border-radius:50%;background:var(--c);box-shadow:0 0 0 3px #fff,0 0 14px var(--c);animation:f 2.6s ease forwards}
.p em{position:absolute;left:16px;top:14px;padding:4px 10px;border-radius:8px;background:var(--c);color:#fff;font:800 14px "Segoe UI",sans-serif;font-style:normal;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.5);animation:f 2.6s ease forwards}
@keyframes r{from{transform:scale(.3);opacity:1}to{transform:scale(1.7);opacity:0}}
@keyframes f{0%,80%{opacity:1}100%{opacity:0}}
</style></head><body><script>
window.showPing=function(x,y,name,color){var d=document.createElement("div");d.className="p";d.style.left=(x*100)+"%";d.style.top=(y*100)+"%";d.style.setProperty("--c",color||"#7c5cff");d.innerHTML="<i></i><i></i><em></em>";d.querySelector("em").textContent=name||"";document.body.appendChild(d);setTimeout(function(){d.remove()},2700)};
</script></body></html>`;

function clamp01(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : null;
}

function excludeFromCapture(platform = process.platform, release = require("os").release()) {
  if (platform !== "win32") return false;
  const build = Number(String(release).split(".")[2]);
  return Number.isFinite(build) && build >= 19041;
}

// "window:132456:0" -> 132456 (no Windows o numero do meio e o HWND da janela).
function hwndFromSourceId(sourceId) {
  const match = /^window:(\d+):/.exec(String(sourceId || ""));
  return match ? Number(match[1]) : null;
}

function createPingOverlay({ BrowserWindow, screen, desktopCapturer, windowRect = null }) {
  let win = null;
  let hideTimer = null;

  async function displayForSource(sourceId) {
    const displays = screen.getAllDisplays();
    if (displays.length === 1) return displays[0];
    let sources = [];
    try {
      sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
    } catch {}
    const index = sources.findIndex((item) => item.id === sourceId);
    const source = sources[index];
    const byId = source?.display_id && displays.find((display) => String(display.id) === String(source.display_id));
    if (byId) return byId;
    // Plano B (o Windows as vezes nao manda display_id com varios monitores): "screen:N:0" segue a ordem dos monitores.
    const n = Number(/^screen:(\d+):/.exec(String(sourceId))?.[1]);
    if (Number.isInteger(n) && displays[n]) return displays[n];
    if (index >= 0 && displays[index]) return displays[index];
    return screen.getPrimaryDisplay?.() || displays[0] || null;
  }

  // Onde a camada vai: o monitor inteiro, ou so a janela transmitida.
  async function boundsForSource(sourceId) {
    const id = String(sourceId || "");
    if (/^screen:/.test(id)) {
      const display = await displayForSource(id);
      return display ? { bounds: display.bounds } : { reason: "no-display" };
    }
    const hwnd = hwndFromSourceId(id);
    if (!hwnd || typeof windowRect !== "function") return { reason: "unknown-source" };
    let rect = null;
    try { rect = await windowRect(hwnd); } catch {}
    if (!rect?.ok) return { reason: rect?.reason === "window-gone" ? "window-gone" : "window-unknown" };
    if (rect.minimized) return { reason: "window-minimized" };
    const physical = { x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top };
    if (physical.width < 20 || physical.height < 20) return { reason: "window-minimized" };
    // O backend fala em pixels reais; o Electron posiciona janelas em pixels "logicos" (escala do Windows).
    let bounds = physical;
    try { if (typeof screen.screenToDipRect === "function") bounds = screen.screenToDipRect(null, physical); } catch {}
    return { bounds: { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) } };
  }

  function ensureWindow(bounds) {
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({
        ...bounds,
        transparent: true,
        frame: false,
        resizable: false,
        movable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        backgroundColor: "#00000000",
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
      });
      win.setIgnoreMouseEvents(true);
      // Fora da captura: quem assiste ja ve a marquinha no app; sem isso ela iria junto no video (duplicada e atrasada).
      // So no Windows 10 2004+ (WDA_EXCLUDEFROMCAPTURE); antes disso a janela sairia preta na transmissao.
      if (excludeFromCapture()) { try { win.setContentProtection(true); } catch {} }
      win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true);
      win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`);
    } else {
      win.setBounds(bounds);
    }
    return win;
  }

  async function show({ sourceId, x, y, name, color }) {
    const px = clamp01(x);
    const py = clamp01(y);
    if (px == null || py == null) return { ok: false, reason: "bad-point" };
    const target = await boundsForSource(sourceId);
    if (!target.bounds) return { ok: false, reason: target.reason };
    const overlay = ensureWindow(target.bounds);
    const run = () => overlay.webContents.executeJavaScript(`showPing(${px}, ${py}, ${JSON.stringify(String(name || "").slice(0, 40))}, ${JSON.stringify(/^#[0-9a-f]{3,8}$/i.test(color || "") ? color : "#7c5cff")})`).catch(() => {});
    if (overlay.webContents.isLoading()) overlay.webContents.once("did-finish-load", run);
    else run();
    overlay.showInactive();
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (win && !win.isDestroyed()) win.hide(); }, 3000);
    return { ok: true };
  }

  function destroy() {
    clearTimeout(hideTimer);
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return { show, destroy };
}

module.exports = { createPingOverlay, excludeFromCapture, hwndFromSourceId, OVERLAY_HTML };
