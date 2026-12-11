// "Olha aqui" na tela de verdade de quem transmite: uma camada transparente, por cima de tudo, que nao pega clique
// nem foco. Mostra a marquinha por ~2,5 s e some. So vale quando a transmissao e de uma tela inteira (a gente sabe
// onde ela esta); de janela, fica so o aviso do Windows.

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

function createPingOverlay({ BrowserWindow, screen, desktopCapturer }) {
  let win = null;
  let hideTimer = null;

  async function displayForSource(sourceId) {
    if (!/^screen:/.test(String(sourceId || ""))) return null;
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find((item) => item.id === sourceId);
      const displays = screen.getAllDisplays();
      if (source?.display_id) return displays.find((display) => String(display.id) === String(source.display_id)) || null;
      return displays.length === 1 ? displays[0] : null;
    } catch {
      return null;
    }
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
    if (px == null || py == null) return false;
    const display = await displayForSource(sourceId);
    if (!display) return false;
    const overlay = ensureWindow(display.bounds);
    const run = () => overlay.webContents.executeJavaScript(`showPing(${px}, ${py}, ${JSON.stringify(String(name || "").slice(0, 40))}, ${JSON.stringify(/^#[0-9a-f]{3,8}$/i.test(color || "") ? color : "#7c5cff")})`).catch(() => {});
    if (overlay.webContents.isLoading()) overlay.webContents.once("did-finish-load", run);
    else run();
    overlay.showInactive();
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (win && !win.isDestroyed()) win.hide(); }, 3000);
    return true;
  }

  function destroy() {
    clearTimeout(hideTimer);
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return { show, destroy };
}

module.exports = { createPingOverlay, excludeFromCapture, OVERLAY_HTML };
