// Modo administrador: escondido, so para quem sabe o codigo. Fica salvo so neste PC (localStorage), sem servidor.
// Liga clicando 7 vezes em "Versão instalada" nas configurações,
// e digitando o codigo. O codigo nunca fica escrito no app: so o SHA-256 dele (o repositorio e publico).
// Da para trocar o codigo no painel do modo administrador.
import { useSyncExternalStore } from "react";

const KEY = "vozlab.admin";
// SHA-256 de "fudiddo1000" (codigo de fabrica; troque no painel).
export const DEFAULT_CODE_HASH = "aaefeda8274d8facece418a1c3623cc870ef2f2cc2c282e1a73a336861941e3f";

// Tempo na tela (segundos). 0 = para sempre; null = o padrao do app (5 s desenho, 5 s imagem).
export const TTL_CHOICES = [
  [null, "Padrão"],
  [10, "10 s"],
  [30, "30 s"],
  [60, "1 min"],
  [300, "5 min"],
  [0, "Para sempre"]
];
export const MAX_TTL_SECONDS = 3600; // o lado de quem recebe aceita ate 1 hora (ou para sempre)

// Efeitos de imagem na tela do amigo (os ids sao os de IMAGE_FX em drawOps.js).
export const FX_CHOICES = [
  ["", "Normal", "🖼️", "A imagem onde você soltar, como sempre."],
  ["bounce", "DVD", "📀", "Quica pelas bordas da tela trocando de cor, igual à TV sem sinal."],
  ["tile", "Replicar", "🧱", "Enche a tela inteira com a imagem, um quadrinho de cada vez."],
  ["split", "Multiplicar", "🪞", "Tampa a tela e vai se dividindo: 1, 4, 16, 64 cópias."],
  ["blink", "Pisca-pisca", "👻", "Aparece num canto, some, aparece em outro."],
  ["rain", "Chuva", "🌧️", "Um monte de cópias caindo e girando."],
  ["cover", "Tela cheia", "🖥️", "Cobre a tela toda."],
  ["spin", "Girar", "🌀", "Fica girando onde você soltar."],
  ["shake", "Tremer", "📳", "Fica tremendo onde você soltar."],
  ["pulse", "Pulsar", "💓", "Cresce e diminui sem parar."],
  ["dance", "Dançar", "💃", "A imagem dança no lugar, rebolando pra lá e pra cá."]
];

// Lugares prontos para a imagem cair na tela do amigo ("" = no meio, como sempre).
export const SPOTS = [
  { id: "tl", label: "↖", x: 0.14, y: 0.16 }, { id: "tc", label: "↑", x: 0.5, y: 0.16 }, { id: "tr", label: "↗", x: 0.86, y: 0.16 },
  { id: "ml", label: "←", x: 0.14, y: 0.5 }, { id: "", label: "•", x: 0.5, y: 0.5 }, { id: "mr", label: "→", x: 0.86, y: 0.5 },
  { id: "bl", label: "↙", x: 0.14, y: 0.84 }, { id: "bc", label: "↓", x: 0.5, y: 0.84 }, { id: "br", label: "↘", x: 0.86, y: 0.84 },
  { id: "random", label: "🎲", x: null, y: null },
  { id: "corners", label: "🔄", x: null, y: null }
];
export const SIZE_CHOICES = [[0.12, "Pequena"], [0.25, "Normal"], [0.45, "Grande"], [0.8, "Enorme"]];

let cornerTurn = 0;
let savedTurn = 0;
export const MAX_SAVED_SPOTS = 24;

// Lugar valido: "" (meio), um dos SPOTS, "saved:<id>", "saved-cycle" (um salvo de cada vez) ou "saved-all" (todos juntos).
function validSpot(value, saved) {
  const id = String(value || "");
  if (SPOTS.some((spot) => spot.id === id)) return id;
  if (id === "saved-cycle" || id === "saved-all") return id;
  if (id.startsWith("saved:") && saved.some((spot) => `saved:${spot.id}` === id)) return id;
  return "";
}

function cleanSaved(list) {
  const unit = (value) => { const n = Number(value); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null; };
  return (Array.isArray(list) ? list : []).map((spot) => {
    const x = unit(spot?.x); const y = unit(spot?.y); const w = unit(spot?.w); const h = unit(spot?.h);
    const id = /^[a-z0-9]{1,12}$/.test(String(spot?.id || "")) ? spot.id : null;
    if (!id || x == null || y == null || !w || !h) return null;
    return { id, name: String(spot.name || "Lugar").slice(0, 24), x, y, w: Math.max(0.02, w), h: Math.max(0.02, h) };
  }).filter(Boolean).slice(0, MAX_SAVED_SPOTS);
}

// Onde as proximas imagens caem: lista de { x, y, w, h? } (0..1 da tela; sem h = proporcao da imagem).
// index >= 0 = varias imagens de uma vez. "saved-all" devolve um lugar por lugar salvo (a mesma imagem em todos).
export function adminImagePlacements(index = -1) {
  const admin = read();
  if (!admin.on) return null;
  const w = admin.imageSize;
  const half = Math.min(0.45, w / 2);
  const fit = (value) => Math.min(1 - half * 0.6, Math.max(half * 0.6, value));
  const saved = admin.savedSpots;
  const fromSaved = (spot) => ({ x: spot.x, y: spot.y, w: spot.w, h: spot.h });
  if (admin.imageSpot === "saved-all" && saved.length) {
    return index >= 0 ? [fromSaved(saved[index % saved.length])] : saved.map(fromSaved);
  }
  if (admin.imageSpot === "saved-cycle" && saved.length) return [fromSaved(saved[savedTurn++ % saved.length])];
  if (admin.imageSpot.startsWith("saved:")) {
    const spot = saved.find((item) => `saved:${item.id}` === admin.imageSpot);
    if (spot) return [fromSaved(spot)];
  }
  if (admin.imageSpot === "random" || (index >= 0 && !admin.imageSpot)) {
    return [{ x: fit(0.1 + Math.random() * 0.8), y: fit(0.1 + Math.random() * 0.8), w }];
  }
  if (admin.imageSpot === "corners") {
    const corners = SPOTS.filter((spot) => ["tl", "tr", "br", "bl"].includes(spot.id));
    const spot = corners[cornerTurn++ % corners.length];
    return [{ x: fit(spot.x), y: fit(spot.y), w }];
  }
  const spot = SPOTS.find((item) => item.id === admin.imageSpot) || SPOTS[4];
  return [{ x: fit(spot.x), y: fit(spot.y), w }];
}

// Guarda o lugar e o tamanho de uma imagem que ja esta na tela (feito direto na sala).
export function saveAdminSpot({ x, y, w, h }, name = "") {
  const admin = read();
  const id = Math.random().toString(36).slice(2, 8);
  const spots = cleanSaved([...admin.savedSpots, { id, name: name || `Lugar ${admin.savedSpots.length + 1}`, x, y, w, h }]);
  write({ savedSpots: spots, imageSpot: `saved:${id}` });
  return spots.some((spot) => spot.id === id);
}

export function removeAdminSpot(id) {
  const admin = read();
  const savedSpots = admin.savedSpots.filter((spot) => spot.id !== id);
  write({ savedSpots, imageSpot: validSpot(admin.imageSpot, savedSpots) });
}

export function renameAdminSpot(id, name) {
  write({ savedSpots: read().savedSpots.map((spot) => (spot.id === id ? { ...spot, name: String(name || spot.name).slice(0, 24) } : spot)) });
}

export function setAdminPref(patch) {
  const allowed = {};
  if ("imageSpot" in patch) allowed.imageSpot = validSpot(patch.imageSpot, read().savedSpots);
  if ("imageSize" in patch && Number.isFinite(Number(patch.imageSize))) allowed.imageSize = Math.min(1, Math.max(0.05, Number(patch.imageSize)));
  if ("imageFx" in patch) allowed.imageFx = FX_CHOICES.some(([id]) => id === patch.imageFx) ? patch.imageFx : "";
  if ("multiImage" in patch) allowed.multiImage = Boolean(patch.multiImage);
  if ("freeResize" in patch) allowed.freeResize = Boolean(patch.freeResize);
  if ("trollMusic" in patch) allowed.trollMusic = Boolean(patch.trollMusic);
  if ("trollText" in patch) allowed.trollText = String(patch.trollText || "").slice(0, 80);
  write(allowed);
}

// Efeito da imagem a mandar agora ("" = normal).
export function adminImageFx() {
  const admin = read();
  return admin.on ? admin.imageFx : "";
}

// Trollagens prontas (ids iguais aos de TROLLS em drawOps.js). text = usa o texto do campo.
export const TROLL_CHOICES = [
  ["party", "Festa", "🪩", "Bichos dançando, globo de luz, confete e batida (com som)."],
  ["invasion", "Invasão", "🐸", "Um monte de bicho atravessando a tela pulando."],
  ["hacked", "Hackeado", "💻", "Tela de hacker: letras verdes caindo, terminal e caveiras (de zoeira).", true],
  ["crack", "Tela quebrada", "💥", "Vidro rachado onde você mirar, com barulho de quebra."],
  ["bomb", "Bomba", "💣", "Contagem 3, 2, 1 e... explosão."],
  ["boo", "Susto", "👻", "Fantasma gigante pulando na tela."],
  ["spider", "Aranha", "🕷️", "Uma aranha desce do teto e fica balançando."],
  ["fly", "Mosca", "🪰", "Uma mosca zumbindo pela tela toda."],
  ["laughrain", "Chuva de risada", "😂", "Chove 😂 🤣 💀 na tela."],
  ["marquee", "Letreiro", "📢", "Uma faixa gigante passando com o seu texto.", true],
  ["fakeerror", "Erro falso", "⚠️", "Janelinhas de erro engraçadas pipocando.", true]
];

// Limites com o modo administrador ligado (normal -> admin).
export const ADMIN_LIMITS = {
  volumePercent: 1000, // volume maximo dos sons, TTS e som do PC: 200% -> 1000%
  soundVolume: 10, // volume de cada som no soundboard: 150% -> 1000%
  gainBoost: 1000 // Gain Boost (saturacao) do VoiceLab: 200x -> 1000x
};

const listeners = new Set();
let cache = null;

function read() {
  if (cache) return cache;
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch {}
  cache = {
    on: raw.on === true,
    codeHash: /^[0-9a-f]{64}$/.test(raw.codeHash || "") ? raw.codeHash : DEFAULT_CODE_HASH,
    imageTtl: cleanTtl(raw.imageTtl),
    drawTtl: cleanTtl(raw.drawTtl),
    imageFx: FX_CHOICES.some(([id]) => id === raw.imageFx) ? raw.imageFx : "",
    multiImage: raw.multiImage !== false,
    savedSpots: cleanSaved(raw.savedSpots),
    freeResize: raw.freeResize !== false,
    trollMusic: raw.trollMusic !== false,
    trollText: String(raw.trollText || "").slice(0, 80),
    imageSize: Number.isFinite(Number(raw.imageSize)) ? Math.min(1, Math.max(0.05, Number(raw.imageSize))) : 0.25
  };
  cache.imageSpot = validSpot(raw.imageSpot, cache.savedSpots);
  return cache;
}

function write(patch) {
  cache = { ...read(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch {}
  listeners.forEach((listener) => listener());
}

// Segundos validos: null (padrao), 0 (para sempre) ou 1..3600.
export function cleanTtl(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Math.round(Number(value));
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.min(MAX_TTL_SECONDS, number);
}

export async function hashCode(code) {
  const text = String(code || "").trim().toLowerCase();
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function getAdmin() {
  return read();
}

export function isAdmin() {
  return read().on;
}

// Tenta ligar com o codigo. Devolve true se deu certo.
export async function unlockAdmin(code) {
  if (!String(code || "").trim()) return false;
  const hash = await hashCode(code);
  if (hash !== read().codeHash) return false;
  write({ on: true });
  return true;
}

export function lockAdmin() {
  write({ on: false });
}

export async function changeAdminCode(code) {
  const text = String(code || "").trim();
  if (text.length < 4) return false;
  write({ codeHash: await hashCode(text) });
  return true;
}

export function setAdminTtl(kind, seconds) {
  write({ [kind === "image" ? "imageTtl" : "drawTtl"]: cleanTtl(seconds) });
}

// Tempo (ms) que vai junto com um desenho/imagem quando o modo admin esta ligado; undefined = padrao.
export function adminTtlMs(kind) {
  const admin = read();
  if (!admin.on) return undefined;
  if (kind === "sound" || kind === "laser") return undefined; // som acaba sozinho
  const seconds = kind === "image" || kind === "troll" ? admin.imageTtl : admin.drawTtl;
  if (seconds === null) return undefined;
  return seconds * 1000;
}

function subscribe(listener) {
  listeners.add(listener);
  const onStorage = (event) => { if (event.key === KEY) { cache = null; listener(); } };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useAdmin() {
  return useSyncExternalStore(subscribe, getAdmin, getAdmin);
}


// Vozes secretas (so aparecem no painel do modo administrador). Mesmo formato dos presets normais.
const secret = (id, label, emoji, description, gain, pitch, effects, gradient) => ({
  id: `admin_${id}`, label, emoji, description, gain, pitch, effects, gradient, category: "Admin"
});
export const ADMIN_VOICES = [
  secret("estourado", "Estourado 1000x", "💥", "Ganho na saturação no talo: estoura tudo.", 3, 0,
    { distortion_enabled: true, distortion_drive: 1000, compressor_enabled: true, compressor_amount: 1 }, "linear-gradient(135deg,#ff3d00,#ffb300)"),
  secret("esquilo", "Esquilo turbo", "🐿️", "Agudo máximo com coro, voz de desenho animado acelerado.", 1.4, 24,
    { chorus_enabled: true, chorus_mix: 0.5 }, "linear-gradient(135deg,#ffb300,#ff6f00)"),
  secret("gigante", "Gigante das trevas", "👹", "Grave máximo, demônio e caverna.", 2.2, -24,
    { demon_enabled: true, demon_drive: 40, reverb_enabled: true, reverb_mix: 0.6 }, "linear-gradient(135deg,#3a0000,#8b0000)"),
  secret("robo", "Robô quebrado", "🤖", "Robô com defeito: picota, glitcha e perde bits.", 2, -3,
    { robot_enabled: true, robot_rate_hz: 300, glitch_enabled: true, glitch_mix: 0.8, glitch_rate_hz: 30, bitcrush_enabled: true, bitcrush_bits: 4 }, "linear-gradient(135deg,#00bcd4,#263238)"),
  secret("fantasma", "Fantasma no rádio", "📻", "Sussurro do além numa rádio chiando.", 2.4, -2,
    { ghost_enabled: true, ghost_mix: 0.8, radio_enabled: true, radio_mix: 1, radio_static_enabled: true, radio_static_mix: 0.5 }, "linear-gradient(135deg,#455a64,#90a4ae)"),
  secret("alien", "Alienígena bugado", "👽", "ET com a transmissão falhando.", 1.8, 7,
    { alien_enabled: true, alien_rate_hz: 120, alien_glitch_enabled: true, alien_glitch_mix: 0.9 }, "linear-gradient(135deg,#00e676,#1b5e20)"),
  secret("megafone", "Megafone do caos", "📢", "Megafone estourado com eco de estádio.", 2.5, 0,
    { megaphone_enabled: true, megaphone_drive: 40, echo_enabled: true, echo_mix: 0.6, distortion_enabled: true, distortion_drive: 300 }, "linear-gradient(135deg,#d500f9,#651fff)"),
  secret("dupla", "Dupla personalidade", "🎭", "Você e uma versão grave sua falando junto, meio atrasada.", 1.6, 5,
    { double_voice_enabled: true, double_voice_mix: 1, double_voice_delay_ms: 120, double_voice_pitch_semitones: -17, wobble_enabled: true, wobble_mix: 0.4, wobble_rate_hz: 3 }, "linear-gradient(135deg,#f50057,#2979ff)")
];
