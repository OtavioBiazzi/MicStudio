import test from "node:test";
import assert from "node:assert/strict";
import { cleanDrawOp, applyDrawOp, expireDrawings, simplifyPoints, DRAW_MS, IMAGE_MS } from "../src/drawOps.js";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

test("cleanDrawOp keeps good ops and refuses bad ones", () => {
  assert.deepEqual(cleanDrawOp({ op: "stroke", id: "a1", pts: [0.1, 0.2, 2, -1] }), { op: "stroke", id: "a1", pts: [0.1, 0.2, 1, 0] });
  assert.equal(cleanDrawOp({ op: "stroke", id: "a1", pts: [0.1, "x"] }), null);
  assert.equal(cleanDrawOp({ op: "stroke", id: "../x", pts: [0, 0] }), null);
  assert.deepEqual(cleanDrawOp({ op: "text", id: "t", x: 0.5, y: 0.5, text: "  oi\nali  " }), { op: "text", id: "t", x: 0.5, y: 0.5, text: "oi ali" });
  assert.equal(cleanDrawOp({ op: "text", id: "t", x: 0.5, y: 0.5, text: "   " }), null);
  assert.ok(cleanDrawOp({ op: "image", id: "i", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: PNG }));
  assert.equal(cleanDrawOp({ op: "image", id: "i", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: "https://evil/x.png" }), null);
  assert.equal(cleanDrawOp({ op: "image", id: "i", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: "data:text/html;base64,AAAA" }), null);
  assert.equal(cleanDrawOp({ op: "explode", id: "i" }), null);
  assert.deepEqual(cleanDrawOp({ op: "clear", id: "whatever" }), { op: "clear" });
});

test("each person only moves or removes their own items", () => {
  let items = [];
  items = applyDrawOp(items, { stream: "S", from: "A", op: cleanDrawOp({ op: "image", id: "i", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: PNG }), at: 1 });
  items = applyDrawOp(items, { stream: "S", from: "B", op: { op: "move", id: "i", x: 0.1, y: 0.1 }, at: 2 });
  assert.equal(items[0].x, 0.5);
  items = applyDrawOp(items, { stream: "S", from: "A", op: { op: "move", id: "i", x: 0.1, y: 0.2, w: 0.4, h: 0.4 }, at: 3 });
  assert.deepEqual([items[0].x, items[0].y, items[0].w, items[0].at], [0.1, 0.2, 0.4, 3]);
  items = applyDrawOp(items, { stream: "S", from: "B", op: { op: "remove", id: "i" } });
  assert.equal(items.length, 1);
});

test("a live stroke replaces itself as it grows", () => {
  let items = [];
  items = applyDrawOp(items, { stream: "S", from: "A", op: { op: "stroke", id: "s", pts: [0, 0, 0.1, 0.1] } });
  items = applyDrawOp(items, { stream: "S", from: "A", op: { op: "stroke", id: "s", pts: [0, 0, 0.1, 0.1, 0.2, 0.2] } });
  assert.equal(items.length, 1);
  assert.equal(items[0].pts.length, 6);
});

test("clear: a viewer clears their own, the sharer clears everything on their screen", () => {
  const add = (list, from, id, stream = "S") => applyDrawOp(list, { stream, from, op: { op: "text", id, x: 0.5, y: 0.5, text: id } });
  let items = add(add(add([], "A", "a"), "B", "b"), "A", "other", "T");
  const viewerClear = applyDrawOp(items, { stream: "S", from: "A", op: { op: "clear" } });
  assert.deepEqual(viewerClear.map((item) => item.key), ["B:b", "A:other"]);
  const sharerClear = applyDrawOp(items, { stream: "S", from: "S", op: { op: "clear" } });
  assert.deepEqual(sharerClear.map((item) => item.key), ["A:other"]);
});

test("images and drawings vanish 5 s after the last change", () => {
  const items = [
    { key: "A:i", kind: "image", at: 0 },
    { key: "A:s", kind: "stroke", at: 1000 }
  ];
  assert.equal(IMAGE_MS, 5000);
  assert.deepEqual(expireDrawings(items, 4999).map((item) => item.key), ["A:i", "A:s"]);
  assert.deepEqual(expireDrawings(items, IMAGE_MS + 1).map((item) => item.key), ["A:s"]);
  assert.deepEqual(expireDrawings(items, 1000 + DRAW_MS + 1), []);
});

test("simplifyPoints drops points that are too close but keeps the last one", () => {
  const out = simplifyPoints([0, 0, 0.0005, 0.0005, 0.001, 0.001, 0.5, 0.5]);
  assert.deepEqual(out, [0, 0, 0.5, 0.5]);
});

test("arrow, laser and sticker ops", () => {
  assert.deepEqual(cleanDrawOp({ op: "arrow", id: "a", pts: [0.1, 0.1, 0.9, 0.9] }), { op: "arrow", id: "a", pts: [0.1, 0.1, 0.9, 0.9] });
  assert.equal(cleanDrawOp({ op: "arrow", id: "a", pts: [0.1, 0.1, 0.9] }), null);
  assert.deepEqual(cleanDrawOp({ op: "laser", id: "laser", x: 0.3, y: 0.4 }), { op: "laser", id: "laser", x: 0.3, y: 0.4 });
  assert.ok(cleanDrawOp({ op: "sticker", id: "s", x: 0.3, y: 0.4, emoji: "🔥" }));
  assert.equal(cleanDrawOp({ op: "sticker", id: "s", x: 0.3, y: 0.4, emoji: "<img>" }), null);
  // seta nao se arrasta depois; figurinha sim
  let items = applyDrawOp([], { stream: "S", from: "A", op: { op: "arrow", id: "a", pts: [0, 0, 1, 1] } });
  items = applyDrawOp(items, { stream: "S", from: "A", op: { op: "sticker", id: "s", x: 0.5, y: 0.5, emoji: "🔥" } });
  items = applyDrawOp(items, { stream: "S", from: "A", op: { op: "move", id: "s", x: 0.1, y: 0.1 } });
  items = applyDrawOp(items, { stream: "S", from: "A", op: { op: "move", id: "a", x: 0.1, y: 0.1 } });
  assert.equal(items.find((item) => item.kind === "sticker").x, 0.1);
  assert.equal(items.find((item) => item.kind === "arrow").x, undefined);
  // laser some rapido
  assert.deepEqual(expireDrawings([{ key: "A:laser", kind: "laser", at: 0 }], 1300), []);
});

test("tempo pedido e efeito de imagem: validados e respeitados", async () => {
  const { drawTtl, cleanTtl, IMAGE_FX } = await import("../src/drawOps.js");
  const forever = cleanDrawOp({ op: "image", id: "i", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: PNG, ttl: 0, fx: "bounce" });
  assert.equal(forever.ttl, 0);
  assert.equal(forever.fx, "bounce");
  assert.equal(drawTtl({ kind: "image", ttl: 0 }), Infinity);
  assert.equal(cleanDrawOp({ op: "image", id: "i", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: PNG, fx: "<script>" }).fx, undefined);
  assert.equal(cleanDrawOp({ op: "text", id: "t", x: 0.5, y: 0.5, text: "oi", ttl: 10 }).ttl, 1000); // minimo 1 s
  assert.equal(cleanDrawOp({ op: "text", id: "t", x: 0.5, y: 0.5, text: "oi", ttl: 1e12 }).ttl, 3600 * 1000);
  assert.equal(cleanDrawOp({ op: "text", id: "t", x: 0.5, y: 0.5, text: "oi", ttl: -5 }).ttl, undefined);
  assert.equal(cleanDrawOp({ op: "laser", id: "l", x: 0.5, y: 0.5, ttl: 0 }).ttl, undefined); // laser nunca fica
  assert.equal(cleanTtl("abc"), undefined);
  assert.ok(IMAGE_FX.includes("split"));
  // Na lista: "para sempre" nao expira, 30 s expira depois de 30 s.
  let items = [];
  items = applyDrawOp(items, { stream: "S", from: "A", op: forever, at: 0 });
  items = applyDrawOp(items, { stream: "S", from: "A", op: cleanDrawOp({ op: "text", id: "t", x: 0.5, y: 0.5, text: "oi", ttl: 30000 }), at: 0 });
  assert.equal(expireDrawings(items, 10 * 60 * 1000).length, 1);
  assert.equal(expireDrawings(items, 20000).length, 2);
  // Mover mantem o tempo pedido.
  items = applyDrawOp(items, { stream: "S", from: "A", op: { op: "move", id: "i", x: 0.2, y: 0.2 }, at: 5 });
  assert.equal(items.find((item) => item.key === "A:i").ttl, 0);
});

test("trollagem, som e GIF: validados", async () => {
  const { TROLLS, MAX_GIF_CHARS, drawTtl, TROLL_MS } = await import("../src/drawOps.js");
  const troll = cleanDrawOp({ op: "troll", id: "t", x: 0.5, y: 0.5, troll: "party", music: "yes", text: "oi\u0000" });
  assert.deepEqual(troll, { op: "troll", id: "t", x: 0.5, y: 0.5, troll: "party", music: false, text: "oi" });
  assert.equal(cleanDrawOp({ op: "troll", id: "t", x: 0.5, y: 0.5, troll: "rm -rf" }), null);
  assert.ok(TROLLS.includes("hacked"));
  let items = applyDrawOp([], { stream: "S", from: "A", op: troll, at: 0 });
  assert.equal(items[0].kind, "troll"); // o campo troll nao pode sobrescrever o tipo
  assert.equal(drawTtl(items[0]), TROLL_MS);
  assert.ok(cleanDrawOp({ op: "sound", id: "s", x: 0.5, y: 0.5, src: "data:audio/mpeg;base64,AAAA", vol: 9 }).vol === 1);
  assert.equal(cleanDrawOp({ op: "sound", id: "s", x: 0.5, y: 0.5, src: "data:text/html;base64,AAAA" }), null);
  const gif = "data:image/gif;base64," + "A".repeat(600 * 1024);
  assert.ok(cleanDrawOp({ op: "image", id: "g", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: gif }));
  assert.equal(cleanDrawOp({ op: "image", id: "p", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: gif.replace("gif", "png") }), null);
  assert.equal(cleanDrawOp({ op: "image", id: "g", x: 0.5, y: 0.5, w: 0.2, h: 0.2, src: "data:image/gif;base64," + "A".repeat(MAX_GIF_CHARS) }), null);
});
