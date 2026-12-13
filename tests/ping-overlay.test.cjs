const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createPingOverlay, hwndFromSourceId } = require("../electron/ping-overlay.cjs");

function fakeElectron({ displays, sources = [], dpiScale = 1 }) {
  const windows = [];
  class BrowserWindow {
    constructor(options) {
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.calls = [];
      this.webContents = { isLoading: () => false, executeJavaScript: async (code) => { this.calls.push(code); }, once: () => {} };
      windows.push(this);
    }
    isDestroyed() { return false; }
    setIgnoreMouseEvents() {}
    setContentProtection() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    loadURL() {}
    setBounds(bounds) { this.bounds = bounds; this.setCount = (this.setCount || 0) + 1; }
    getBounds() { return this.bounds; }
    on(event, fn) { (this.handlers ||= {})[event] = fn; }
    showInactive() { if (this.dpiJump) this.bounds = { ...this.bounds, width: Math.round(this.bounds.width * 1.25), height: Math.round(this.bounds.height * 1.25) }; }
    hide() {}
    destroy() {}
  }
  const screen = {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    screenToDipRect: (_win, rect) => ({ x: rect.x / dpiScale, y: rect.y / dpiScale, width: rect.width / dpiScale, height: rect.height / dpiScale })
  };
  const desktopCapturer = { getSources: async () => sources };
  return { BrowserWindow, screen, desktopCapturer, windows };
}

const LEFT = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
const RIGHT = { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 } };

test("reads the HWND from a window source id", () => {
  assert.equal(hwndFromSourceId("window:132456:0"), 132456);
  assert.equal(hwndFromSourceId("screen:0:0"), null);
  assert.equal(hwndFromSourceId(""), null);
});

test("a shared window gets the overlay over the window, in DIP", async () => {
  const fake = fakeElectron({ displays: [LEFT], dpiScale: 1.5 });
  const asked = [];
  const overlay = createPingOverlay({ ...fake, windowRect: async (hwnd) => { asked.push(hwnd); return { ok: true, left: 150, top: 300, right: 1650, bottom: 1200, minimized: false }; } });
  const result = await overlay.show({ sourceId: "window:777:0", x: 0.5, y: 0.5, name: "Ana" });
  overlay.destroy();
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(asked, [777]);
  assert.deepEqual(fake.windows[0].bounds, { x: 100, y: 200, width: 1000, height: 600 });
});

test("a minimized or closed window says why it did not show", async () => {
  const fake = fakeElectron({ displays: [LEFT] });
  let rect = { ok: true, left: -32000, top: -32000, right: -31840, bottom: -31972, minimized: true };
  const overlay = createPingOverlay({ ...fake, windowRect: async () => rect });
  assert.deepEqual(await overlay.show({ sourceId: "window:5:0", x: 0.1, y: 0.1 }), { ok: false, reason: "window-minimized" });
  rect = { ok: false, reason: "window-gone" };
  assert.deepEqual(await overlay.show({ sourceId: "window:5:0", x: 0.1, y: 0.1 }), { ok: false, reason: "window-gone" });
  assert.equal(fake.windows.length, 0);
});

test("full screen share uses display_id, then the screen index when Windows leaves it empty", async () => {
  let fake = fakeElectron({ displays: [LEFT, RIGHT], sources: [{ id: "screen:0:0", display_id: "1" }, { id: "screen:1:0", display_id: "2" }] });
  let overlay = createPingOverlay(fake);
  assert.deepEqual(await overlay.show({ sourceId: "screen:1:0", x: 0.5, y: 0.5 }), { ok: true });
  assert.deepEqual(fake.windows[0].bounds, RIGHT.bounds);
  overlay.destroy();

  fake = fakeElectron({ displays: [LEFT, RIGHT], sources: [{ id: "screen:0:0", display_id: "" }, { id: "screen:1:0", display_id: "" }] });
  overlay = createPingOverlay(fake);
  assert.deepEqual(await overlay.show({ sourceId: "screen:1:0", x: 0.5, y: 0.5 }), { ok: true });
  assert.deepEqual(fake.windows[0].bounds, RIGHT.bounds);
  overlay.destroy();
});

test("a bad point is refused", async () => {
  const fake = fakeElectron({ displays: [LEFT] });
  const overlay = createPingOverlay(fake);
  assert.deepEqual(await overlay.show({ sourceId: "screen:0:0", x: "a", y: 0.5 }), { ok: false, reason: "bad-point" });
});

test("an area mark draws a rectangle, a plain ping draws the dot", async () => {
  const fake = fakeElectron({ displays: [LEFT] });
  const overlay = createPingOverlay(fake);
  await overlay.show({ sourceId: "screen:0:0", x: 0.5, y: 0.4, w: 0.2, h: 0.1, name: "Ana", color: "#ff0000" });
  await overlay.show({ sourceId: "screen:0:0", x: 0.5, y: 0.4, name: "Ana", color: "javascript:alert(1)" });
  overlay.destroy();
  const [area, ping] = fake.windows[0].calls;
  assert.equal(area, 'showArea(0.5, 0.4, 0.2, 0.1, "Ana", "#ff0000")');
  assert.equal(ping, 'showPing(0.5, 0.4, "Ana", "#7c5cff")');
});

test("draw sends the op to the overlay page and hide clears it", async () => {
  const fake = fakeElectron({ displays: [LEFT] });
  const overlay = createPingOverlay(fake);
  const op = { op: "text", id: "t1", x: 0.5, y: 0.5, text: "olha" };
  assert.deepEqual(await overlay.draw({ sourceId: "screen:0:0", from: "A", color: "#ff0000", op }), { ok: true });
  assert.deepEqual(await overlay.draw({ sourceId: "screen:0:0", from: "A", op: { op: "image", id: "i", x: 0, y: 0, w: 0.1, h: 0.1, src: "https://x" } }), { ok: false, reason: "bad-op" });
  assert.deepEqual(await overlay.draw({ hide: true }), { ok: true });
  overlay.destroy();
  assert.deepEqual(fake.windows[0].calls, [`drawOp("A", "#ff0000", ${JSON.stringify(op)})`, "hideAll()"]);
});

test("the overlay snaps back to the screen size when Windows rescales it (mixed DPI)", async () => {
  const fake = fakeElectron({ displays: [LEFT, RIGHT], sources: [{ id: "screen:1:0", display_id: "2" }] });
  const overlay = createPingOverlay(fake);
  const originalShow = fake.BrowserWindow.prototype.showInactive;
  fake.BrowserWindow.prototype.showInactive = function () { this.dpiJump = true; originalShow.call(this); };
  await overlay.show({ sourceId: "screen:1:0", x: 0.5, y: 0.5 });
  overlay.destroy();
  assert.deepEqual(fake.windows[0].bounds, RIGHT.bounds);
});

test("imagem 'para sempre' (modo administrador) nao deixa a camada sumir; Limpar libera", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const fake = fakeElectron({ displays: [LEFT] });
  const overlay = createPingOverlay(fake);
  const src = "data:image/png;base64,iVBORw0KGgo=";
  await overlay.draw({ sourceId: "screen:0:0", from: "A", op: { op: "image", id: "i", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src, ttl: 0, fx: "bounce" } });
  const win = fake.windows[0];
  let hidden = 0;
  win.hide = () => { hidden += 1; };
  await overlay.show({ sourceId: "screen:0:0", x: 0.5, y: 0.5, name: "B" }); // um ping no meio nao pode esconder
  t.mock.timers.tick(60 * 60 * 1000);
  assert.equal(hidden, 0);
  await overlay.draw({ sourceId: "screen:0:0", from: "*", op: { op: "clear" } });
  t.mock.timers.tick(7000);
  assert.equal(hidden, 1);
  // 30 s: fica ate o tempo acabar.
  await overlay.draw({ sourceId: "screen:0:0", from: "A", op: { op: "text", id: "t", x: 0.5, y: 0.5, text: "oi", ttl: 30000 } });
  t.mock.timers.tick(20000);
  assert.equal(hidden, 1);
  t.mock.timers.tick(12000);
  assert.equal(hidden, 2);
  overlay.destroy();
});

test("a game in exclusive full screen hides the overlay, so the answer says why", async () => {
  const fake = fakeElectron({ displays: [LEFT] });
  let exclusive = true;
  let asked = 0;
  const overlay = createPingOverlay({ ...fake, fullscreenState: async () => { asked += 1; return { ok: true, exclusive }; } });
  assert.deepEqual(await overlay.show({ sourceId: "screen:0:0", x: 0.5, y: 0.5 }), { ok: false, reason: "exclusive-fullscreen" });
  assert.deepEqual(await overlay.draw({ sourceId: "screen:0:0", from: "a", op: { op: "stroke", id: "s1", pts: [0.1, 0.1, 0.2, 0.2] } }), { ok: false, reason: "exclusive-fullscreen" });
  assert.equal(asked, 1); // pergunta no maximo a cada 2 s
  assert.equal(fake.windows.length, 1); // a camada aparece do mesmo jeito
  overlay.destroy();

  const fine = createPingOverlay({ ...fakeElectron({ displays: [LEFT] }), fullscreenState: async () => { throw new Error("backend off"); } });
  assert.deepEqual(await fine.show({ sourceId: "screen:0:0", x: 0.5, y: 0.5 }), { ok: true });
  fine.destroy();
});

test("trollagem e som ficam o tempo deles e o Limpar de quem transmite tira tudo", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const fake = fakeElectron({ displays: [LEFT] });
  const overlay = createPingOverlay(fake);
  assert.deepEqual(await overlay.draw({ sourceId: "screen:0:0", from: "A", op: { op: "troll", id: "t", x: 0.5, y: 0.5, troll: "party", music: true } }), { ok: true });
  assert.deepEqual(await overlay.draw({ sourceId: "screen:0:0", from: "A", op: { op: "sound", id: "s", x: 0.5, y: 0.5, src: "https://x" } }), { ok: false, reason: "bad-op" });
  const win = fake.windows[0];
  let hidden = 0;
  win.hide = () => { hidden += 1; };
  t.mock.timers.tick(7000);
  assert.equal(hidden, 0); // 8 s de festa, nao os 6 s de um desenho
  t.mock.timers.tick(3000);
  assert.equal(hidden, 1);
  overlay.destroy();
});
