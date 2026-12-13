import test from "node:test";
import assert from "node:assert/strict";
import { shareRefs, mergeState } from "../src/stateMerge.js";

test("conteudo igual devolve a mesma referencia", () => {
  const prev = { a: 1, controls: { gain: 1, effects: { echo: false } }, players: [{ id: "x", pos: 1 }] };
  const next = JSON.parse(JSON.stringify(prev));
  assert.equal(shareRefs(prev, next), prev);
  assert.equal(mergeState(prev, next), prev);
});

test("so o que mudou ganha objeto novo", () => {
  const prev = { controls: { gain: 1 }, settings: { a: 1 }, players: [{ id: "x", pos: 1 }, { id: "y", pos: 2 }] };
  const next = { controls: { gain: 2 }, settings: { a: 1 }, players: [{ id: "x", pos: 1 }, { id: "y", pos: 3 }] };
  const out = mergeState(prev, next);
  assert.notEqual(out, prev);
  assert.equal(out.settings, prev.settings);
  assert.notEqual(out.controls, prev.controls);
  assert.equal(out.players[0], prev.players[0]);
  assert.deepEqual(out, next);
});

test("so o nivel do microfone mudou: nao redesenha", () => {
  const prev = { level: 0.1, status: "ok" };
  assert.equal(mergeState(prev, { level: 0.5, status: "ok" }), prev);
  assert.notEqual(mergeState(prev, { level: 0.5, status: "novo" }), prev);
});

test("chaves novas, removidas e listas de tamanho diferente contam como mudanca", () => {
  const prev = { a: 1, list: [1, 2] };
  assert.notEqual(mergeState(prev, { a: 1, list: [1, 2], b: 2 }), prev);
  assert.notEqual(mergeState(prev, { a: 1 }), prev);
  assert.deepEqual(mergeState(prev, { a: 1, list: [1] }).list, [1]);
  assert.equal(mergeState(null, prev), prev);
});
