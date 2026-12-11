import test from "node:test";
import assert from "node:assert/strict";
import { PC_AUDIO_MODES, pcAudioMode, pcAudioButtonText, pcAudioSourcesText } from "../src/pcAudio.js";

test("modo do botao: clicar ou segurar, com padrao seguro", () => {
  assert.deepEqual(PC_AUDIO_MODES.map(([value]) => value), ["toggle", "hold"]);
  assert.equal(pcAudioMode("hold"), "hold");
  assert.equal(pcAudioMode("qualquer"), "toggle");
  assert.equal(pcAudioMode(undefined, "hold"), "hold");
});

test("texto do botao mostra se esta indo para o microfone", () => {
  assert.match(pcAudioButtonText(false, "hold"), /Segure/);
  assert.match(pcAudioButtonText(true, "toggle"), /ligado/);
});

test("mostra quais apps estao indo para o microfone", () => {
  assert.equal(pcAudioSourcesText({ active: false, sources: ["chrome"] }), "");
  assert.equal(pcAudioSourcesText({ active: true, sources: ["chrome", "GTA5"] }), "Indo para o mic: chrome, GTA5");
  assert.match(pcAudioSourcesText({ active: true, sources: [] }), /Nenhum app/);
});
