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
.a{position:absolute;box-sizing:border-box;border:4px solid var(--c);border-radius:8px;background:color-mix(in srgb,var(--c) 14%,transparent);box-shadow:0 0 22px var(--c),inset 0 0 12px var(--c);animation:a 4.5s ease forwards}
.a em{position:absolute;left:-4px;top:-32px;padding:4px 10px;border-radius:8px;background:var(--c);color:#fff;font:800 14px "Segoe UI",sans-serif;font-style:normal;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.5)}
@keyframes a{0%{opacity:0;transform:scale(1.05)}8%,85%{opacity:1;transform:none}100%{opacity:0}}
svg{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible}
polyline{fill:none;stroke-width:5px;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke;filter:drop-shadow(0 0 2px rgba(0,0,0,.8))}
.t{position:absolute;transform:translate(-50%,-50%);padding:4px 10px;border-radius:8px;background:rgba(10,10,16,.72);border:2px solid var(--c);color:#fff;font:800 2.2vh "Segoe UI",sans-serif;white-space:pre-wrap;max-width:40%;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,.5)}
.im{position:absolute;transform:translate(-50%,-50%);object-fit:contain;border-radius:6px;box-shadow:0 0 0 3px var(--c),0 6px 20px rgba(0,0,0,.6)}
.fade{transition:opacity .6s;opacity:0}
.st{position:absolute;transform:translate(-50%,-50%);font-size:6vh;line-height:1;filter:drop-shadow(0 4px 10px rgba(0,0,0,.6));animation:pop .25s ease-out}
.lz{position:absolute;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:#ff2d2d;box-shadow:0 0 0 3px rgba(255,255,255,.85),0 0 18px 6px #ff2d2d;transition:left .05s linear,top .05s linear}
.ah{position:absolute;width:0;height:0;border-left:22px solid var(--c);border-top:13px solid transparent;border-bottom:13px solid transparent;margin:-13px 0 0 -18px;transform-origin:18px 13px;filter:drop-shadow(0 0 2px rgba(0,0,0,.8))}
@keyframes pop{from{transform:translate(-50%,-50%) scale(.3)}to{transform:translate(-50%,-50%) scale(1)}}
@keyframes r{from{transform:scale(.3);opacity:1}to{transform:scale(1.7);opacity:0}}
@keyframes f{0%,80%{opacity:1}100%{opacity:0}}
</style></head><body><script>
window.showArea=function(x,y,w,h,name,color){var d=document.createElement("div");d.className="a";d.style.left=((x-w/2)*100)+"%";d.style.top=((y-h/2)*100)+"%";d.style.width=(w*100)+"%";d.style.height=(h*100)+"%";d.style.setProperty("--c",color||"#7c5cff");d.innerHTML="<em></em>";d.querySelector("em").textContent=name||"";if(y-h/2<0.04)d.querySelector("em").style.top="4px";document.body.appendChild(d);setTimeout(function(){d.remove()},4700)};
var items={},svg=null,DRAW_MS=5000,IMAGE_MS=5000,LASER_MS=1200;
function layer(){if(!svg){svg=document.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("viewBox","0 0 1 1");svg.setAttribute("preserveAspectRatio","none");document.body.appendChild(svg)}return svg}
function drop(k){var it=items[k];if(!it)return;clearTimeout(it.t);it.el.remove();if(it.head)it.head.remove();delete items[k]}
function touch(k){var it=items[k];if(!it)return;clearTimeout(it.t);it.t=setTimeout(function(){it.el.classList.add("fade");if(it.head)it.head.classList.add("fade");setTimeout(function(){if(items[k]===it)drop(k)},700)},it.kind==="image"?IMAGE_MS:it.kind==="laser"?LASER_MS:DRAW_MS)}
function place(el,x,y,w,h){el.style.left=(x*100)+"%";el.style.top=(y*100)+"%";if(w){el.style.width=(w*100)+"%";el.style.height=(h*100)+"%"}}
window.hideAll=function(){Object.keys(items).forEach(drop);document.querySelectorAll(".p,.a").forEach(function(e){e.remove()})};
window.drawOp=function(from,color,op){var k=from+":"+(op.id||"");color=color||"#7c5cff";
if(op.op==="clear"){Object.keys(items).forEach(function(key){if(from==="*"||key.indexOf(from+":")===0)drop(key)});return}
if(op.op==="remove"){drop(k);return}
var it=items[k];
if(op.op==="move"){if(it&&/^(text|image|sticker)$/.test(it.kind)){place(it.el,op.x,op.y,it.kind==="image"?op.w||0:0,op.h||0);touch(k)}return}
if(it&&it.kind!==op.op)drop(k),it=null;
if(op.op==="stroke"){if(!it){var pl=document.createElementNS("http://www.w3.org/2000/svg","polyline");pl.setAttribute("stroke",color);layer().appendChild(pl);it=items[k]={el:pl,kind:"stroke"}}it.el.setAttribute("points",op.pts.join(" "))}
else if(op.op==="arrow"){if(!it){var ln=document.createElementNS("http://www.w3.org/2000/svg","polyline");ln.setAttribute("stroke",color);layer().appendChild(ln);var hd=document.createElement("div");hd.className="ah";hd.style.setProperty("--c",color);document.body.appendChild(hd);it=items[k]={el:ln,head:hd,kind:"arrow"}}var p=op.pts;it.el.setAttribute("points",p.join(" "));place(it.head,p[2],p[3]);it.head.style.transform="rotate("+Math.atan2((p[3]-p[1])*innerHeight,(p[2]-p[0])*innerWidth)+"rad)";it.head.classList.remove("fade")}
else if(op.op==="laser"){if(!it){var lz=document.createElement("div");lz.className="lz";document.body.appendChild(lz);it=items[k]={el:lz,kind:"laser"}}place(it.el,op.x,op.y)}
else if(op.op==="sticker"){if(!it){var st=document.createElement("div");st.className="st";document.body.appendChild(st);it=items[k]={el:st,kind:"sticker"}}it.el.textContent=op.emoji;place(it.el,op.x,op.y)}
else if(op.op==="text"){if(!it){var d=document.createElement("div");d.className="t";d.style.setProperty("--c",color);document.body.appendChild(d);it=items[k]={el:d,kind:"text"}}it.el.textContent=op.text;place(it.el,op.x,op.y)}
else if(op.op==="image"){if(!it){var im=document.createElement("img");im.className="im";im.style.setProperty("--c",color);document.body.appendChild(im);it=items[k]={el:im,kind:"image"}}if(it.el.getAttribute("src")!==op.src)it.el.setAttribute("src",op.src);place(it.el,op.x,op.y,op.w,op.h)}
else return;
it.el.classList.remove("fade");touch(k)};
window.showPing=function(x,y,name,color){var d=document.createElement("div");d.className="p";d.style.left=(x*100)+"%";d.style.top=(y*100)+"%";d.style.setProperty("--c",color||"#7c5cff");d.innerHTML="<i></i><i></i><em></em>";d.querySelector("em").textContent=name||"";document.body.appendChild(d);setTimeout(function(){d.remove()},2700)};
</script></body></html>`;

const DRAW_HIDE_MS = 6000; // um pouco mais que os 5 s que cada desenho fica

function sameBounds(a, b) {
  return Boolean(a && b) && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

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

// fullscreenState(): pergunta ao Windows se um jogo esta em tela cheia exclusiva ({ ok, exclusive }). Nesse modo nada
// aparece por cima do jogo (nem a camada), entao a marca "deu certo" mas ninguem ve: avisa quem marcou.
function createPingOverlay({ BrowserWindow, screen, desktopCapturer, windowRect = null, fullscreenState = null }) {
  let win = null;
  let hideTimer = null;
  let hideAt = 0;
  let wanted = null;
  let lastBounds = null;
  let lastBoundsAt = 0;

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

  // Pergunta no maximo a cada 2 s (desenhar manda varias operacoes por segundo).
  let exclusiveAt = 0;
  let exclusiveNow = false;
  async function exclusiveFullscreen() {
    if (typeof fullscreenState !== "function") return false;
    if (Date.now() - exclusiveAt < 2000) return exclusiveNow;
    exclusiveAt = Date.now();
    try { const state = await fullscreenState(); exclusiveNow = Boolean(state?.ok && state.exclusive); } catch { exclusiveNow = false; }
    return exclusiveNow;
  }
  // A camada aparece do mesmo jeito (se o jogo sair da tela cheia ela ja esta la); so a resposta muda.
  async function result() {
    return (await exclusiveFullscreen()) ? { ok: false, reason: "exclusive-fullscreen" } : { ok: true };
  }

  // Jogo mudou a resolucao do monitor (comum em tela cheia): esquece onde a camada estava e mede de novo.
  try { screen.on?.("display-metrics-changed", () => { lastBounds = null; }); } catch {}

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
      // Dois monitores com escalas diferentes (ex.: 100% e 125%): ao aparecer no outro monitor o Windows manda
      // WM_DPICHANGED e reescala a janela, e a camada ficava maior/menor que a tela (imagem fora de proporcao).
      // Sempre que o tamanho mudar sem a gente pedir, volta para o tamanho certo.
      const enforce = () => { if (wanted && win && !win.isDestroyed() && !sameBounds(win.getBounds(), wanted)) win.setBounds(wanted); };
      win.on("resize", enforce);
      win.on("move", enforce);
      win.on("show", enforce);
    }
    wanted = bounds;
    win.setBounds(bounds);
    return win;
  }

  // Depois de aparecer: confere de novo (a mudanca de escala chega depois do show).
  function settle() {
    if (!win || win.isDestroyed() || !wanted) return;
    if (!sameBounds(win.getBounds(), wanted)) win.setBounds(wanted);
    setTimeout(() => { if (win && !win.isDestroyed() && wanted && !sameBounds(win.getBounds(), wanted)) win.setBounds(wanted); }, 120);
  }

  async function show({ sourceId, x, y, w, h, name, color }) {
    const px = clamp01(x);
    const py = clamp01(y);
    const pw = clamp01(w);
    const ph = clamp01(h);
    const area = pw && ph;
    if (px == null || py == null) return { ok: false, reason: "bad-point" };
    const target = await boundsForSource(sourceId);
    if (!target.bounds) return { ok: false, reason: target.reason };
    const overlay = ensureWindow(target.bounds);
    const label = JSON.stringify(String(name || "").slice(0, 40));
    const tint = JSON.stringify(/^#[0-9a-f]{3,8}$/i.test(color || "") ? color : "#7c5cff");
    const call = area ? `showArea(${px}, ${py}, ${pw}, ${ph}, ${label}, ${tint})` : `showPing(${px}, ${py}, ${label}, ${tint})`;
    const run = () => overlay.webContents.executeJavaScript(call).catch(() => {});
    if (overlay.webContents.isLoading()) overlay.webContents.once("did-finish-load", run);
    else run();
    overlay.showInactive();
    settle();
    clearTimeout(hideTimer);
    // Esconde so quando a ultima marca acabou (uma area depois de um ping nao pode sumir antes da hora).
    const until = Date.now() + (area ? 5000 : 3000);
    hideAt = Math.max(hideAt, until);
    hideTimer = setTimeout(() => { hideAt = 0; if (win && !win.isDestroyed()) win.hide(); }, hideAt - Date.now());
    return result();
  }

  // Desenho/texto/imagem de alguem na tela. op ja vem limpo do app (cleanDrawOp); aqui so confere o basico de novo.
  async function draw({ sourceId, from, color, op, hide } = {}) {
    if (hide) {
      if (win && !win.isDestroyed()) { win.webContents.executeJavaScript("hideAll()").catch(() => {}); win.hide(); }
      clearTimeout(hideTimer);
      hideAt = 0;
      return { ok: true };
    }
    if (!op || typeof op !== "object" || !/^(stroke|arrow|laser|sticker|text|image|move|remove|clear)$/.test(String(op.op))) return { ok: false, reason: "bad-op" };
    if (op.op === "image" && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(String(op.src || ""))) return { ok: false, reason: "bad-op" };
    // Mover acontece varias vezes por segundo: reaproveita onde a camada esta (1 s) em vez de perguntar de novo.
    let bounds = lastBounds;
    if (!bounds || !win || win.isDestroyed() || Date.now() - lastBoundsAt > 1000 || !/^(move|stroke|arrow|laser)$/.test(op.op)) {
      const target = await boundsForSource(sourceId);
      if (!target.bounds) return { ok: false, reason: target.reason };
      bounds = target.bounds;
      lastBounds = bounds;
      lastBoundsAt = Date.now();
    }
    const overlay = ensureWindow(bounds);
    const tint = /^#[0-9a-f]{3,8}$/i.test(color || "") ? color : "#7c5cff";
    const call = `drawOp(${JSON.stringify(String(from || "").slice(0, 64))}, ${JSON.stringify(tint)}, ${JSON.stringify(op)})`;
    const run = () => overlay.webContents.executeJavaScript(call).catch(() => {});
    if (overlay.webContents.isLoading()) overlay.webContents.once("did-finish-load", run);
    else run();
    overlay.showInactive();
    settle();
    clearTimeout(hideTimer);
    hideAt = Math.max(hideAt, Date.now() + DRAW_HIDE_MS);
    hideTimer = setTimeout(() => { hideAt = 0; if (win && !win.isDestroyed()) win.hide(); }, hideAt - Date.now());
    return result();
  }

  function destroy() {
    clearTimeout(hideTimer);
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return { show, draw, destroy };
}

module.exports = { createPingOverlay, excludeFromCapture, hwndFromSourceId, OVERLAY_HTML };
