// Desenhos, textos e imagens em cima de uma tela transmitida. Tudo em coordenadas 0..1 da imagem transmitida, para
// cair no mesmo lugar no app de quem assiste e na tela de verdade de quem transmite.
// Este arquivo so limpa/valida as operacoes e aplica na lista de itens (sem React, sem rede): da para testar sozinho.

export const DRAW_MS = 5000; // desenho, texto, seta e figurinha somem 5 s depois da ultima mudanca (nao atrapalhar)
export const IMAGE_MS = 5000; // imagem some 5 s depois de solta (arrastando, ela fica)
export const LASER_MS = 1200; // o laser some logo que o mouse para
export const STICKERS = ["😂", "🔥", "💀", "👀", "😱", "👍", "❤️", "🤡", "💯", "🎯"];

// Efeitos de imagem (modo administrador). Quem transmite precisa da 2.18.0+ para ver; antes disso vira imagem normal.
export const IMAGE_FX = ["bounce", "tile", "split", "blink", "rain", "cover", "spin", "shake", "pulse", "dance"];
// Efeitos que ficam no lugar onde a imagem esta (da para arrastar); os outros usam a tela toda.
export const FX_IN_PLACE = new Set(["spin", "shake", "pulse", "dance"]);
// Trollagens prontas (desenhadas na camada de quem transmite; algumas tocam som la).
export const TROLLS = ["party", "invasion", "crack", "spider", "fly", "laughrain", "boo", "bomb", "marquee", "fakeerror", "hacked"];
export const MAX_AUDIO_CHARS = 3 * 1024 * 1024; // som do soundboard tocado no PC de quem transmite
export const SOUND_MS = 60 * 1000;
const AUDIO_PREFIX = /^data:audio\/(mpeg|mp3|ogg|wav|x-wav|wave|webm|mp4|x-m4a|aac|flac);base64,[A-Za-z0-9+/=]+$/;
export const TROLL_MS = 8000; // sem tempo pedido, uma trollagem dura 8 s
export const MAX_TTL_MS = 3600 * 1000; // tempo pedido (modo administrador): ate 1 hora, ou 0 = para sempre
const TIMED = new Set(["stroke", "arrow", "sticker", "text", "image", "troll", "sound"]);

export function drawTtl(item) {
  if (item?.kind !== "laser" && Number.isFinite(item?.ttl)) return item.ttl === 0 ? Infinity : item.ttl;
  if (item?.kind === "image") return IMAGE_MS;
  if (item?.kind === "troll") return TROLL_MS;
  if (item?.kind === "sound") return SOUND_MS;
  if (item?.kind === "laser") return LASER_MS;
  return DRAW_MS;
}

// Itens que da para arrastar depois de colocados.
export const MOVABLE = new Set(["text", "image", "sticker"]);
export const MAX_STROKE_POINTS = 400;
export const MAX_TEXT = 120;
export const MAX_IMAGE_CHARS = 400 * 1024;
export const MAX_GIF_CHARS = 2600 * 1024; // GIF animado vai inteiro (nao da para encolher sem perder a animacao)
export const MAX_ITEMS_PER_STREAM = 60;
const IMAGE_PREFIX = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function unit(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1, Math.max(0, Math.round(number * 10000) / 10000)) : null;
}

function size(value, min = 0.01) {
  const number = unit(value);
  return number != null && number >= min ? number : null;
}

// Tempo pedido por quem desenhou (ms): 0 = para sempre, 1 s..1 h; qualquer outra coisa = o padrao.
export function cleanTtl(value) {
  if (value === null || value === undefined || value === "") return undefined;
  const number = Math.round(Number(value));
  if (!Number.isFinite(number) || number < 0) return undefined;
  if (number === 0) return 0;
  return Math.min(MAX_TTL_MS, Math.max(1000, number));
}

function withTtl(op, raw) {
  if (!op || !TIMED.has(op.op)) return op;
  const ttl = cleanTtl(raw.ttl);
  return ttl === undefined ? op : { ...op, ttl };
}

function cleanId(value) {
  const id = String(value || "");
  return /^[A-Za-z0-9_-]{1,32}$/.test(id) ? id : null;
}

// Operacao vinda da rede (ou nossa) -> versao segura, ou null se nao presta.
export function cleanDrawOp(raw) {
  return withTtl(cleanBaseOp(raw), raw);
}

function cleanBaseOp(raw) {
  if (!raw || typeof raw !== "object") return null;
  const op = String(raw.op || "");
  if (op === "clear") return { op };
  const id = cleanId(raw.id);
  if (!id) return null;
  if (op === "remove") return { op, id };
  if (op === "stroke") {
    const source = Array.isArray(raw.pts) ? raw.pts.slice(0, MAX_STROKE_POINTS * 2) : [];
    const pts = [];
    for (let i = 0; i + 1 < source.length; i += 2) {
      const x = unit(source[i]);
      const y = unit(source[i + 1]);
      if (x == null || y == null) return null;
      pts.push(x, y);
    }
    return pts.length >= 2 ? { op, id, pts } : null;
  }
  if (op === "arrow") {
    const pts = Array.isArray(raw.pts) && raw.pts.length === 4 ? raw.pts.map(unit) : [];
    return pts.length === 4 && pts.every((value) => value != null) ? { op, id, pts } : null;
  }
  const x = unit(raw.x);
  const y = unit(raw.y);
  if (x == null || y == null) return null;
  if (op === "move") {
    const out = { op, id, x, y };
    const w = size(raw.w);
    const h = size(raw.h);
    if (w && h) Object.assign(out, { w, h });
    return out;
  }
  if (op === "laser") return { op, id, x, y };
  if (op === "troll") {
    const troll = String(raw.troll || "");
    if (!TROLLS.includes(troll)) return null;
    const out = { op, id, x, y, troll, music: raw.music === true };
    const text = String(raw.text || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80);
    if (text) out.text = text;
    return out;
  }
  if (op === "sound") {
    const src = String(raw.src || "");
    if (src.length > MAX_AUDIO_CHARS || !AUDIO_PREFIX.test(src)) return null;
    const vol = Number(raw.vol);
    return { op, id, x, y, src, vol: Number.isFinite(vol) ? Math.min(1, Math.max(0.05, vol)) : 0.8, name: String(raw.name || "").slice(0, 40) };
  }
  if (op === "sticker") {
    const emoji = String(raw.emoji || "");
    return STICKERS.includes(emoji) ? { op, id, x, y, emoji } : null;
  }
  if (op === "text") {
    const text = String(raw.text || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_TEXT);
    return text ? { op, id, x, y, text } : null;
  }
  if (op === "image") {
    const src = String(raw.src || "");
    const w = size(raw.w);
    const h = size(raw.h);
    const limit = src.startsWith("data:image/gif") ? MAX_GIF_CHARS : MAX_IMAGE_CHARS;
    if (!w || !h || src.length > limit || !IMAGE_PREFIX.test(src)) return null;
    const out = { op, id, x, y, w, h, src };
    if (IMAGE_FX.includes(raw.fx)) out.fx = raw.fx;
    return out;
  }
  return null;
}

// Aplica uma operacao de `from` na lista de itens da tela `stream`. Cada um so mexe nos proprios itens; quem transmite
// pode limpar tudo da propria tela.
export function applyDrawOp(items, { stream, from, op, at = Date.now() }) {
  const list = Array.isArray(items) ? items : [];
  if (!op) return list;
  const mine = (item) => item.stream === stream && item.from === from;
  if (op.op === "clear") {
    return list.filter((item) => item.stream !== stream || (from !== stream && item.from !== from));
  }
  const key = `${from}:${op.id}`;
  if (op.op === "remove") return list.filter((item) => !(mine(item) && item.key === key));
  if (op.op === "move") {
    return list.map((item) => (mine(item) && item.key === key && MOVABLE.has(item.kind)
      ? { ...item, x: op.x, y: op.y, ...(op.w && op.h && item.kind === "image" ? { w: op.w, h: op.h } : {}), at }
      : item));
  }
  const { op: kind, id: _id, ...fields } = op;
  const item = { key, stream, from, kind, ...fields, at };
  const others = list.filter((existing) => existing.key !== key || existing.stream !== stream);
  const sameStream = others.filter((existing) => existing.stream === stream);
  const trimmed = sameStream.length >= MAX_ITEMS_PER_STREAM
    ? others.filter((existing) => existing !== sameStream[0])
    : others;
  return [...trimmed, item];
}

export function expireDrawings(items, now = Date.now()) {
  const list = Array.isArray(items) ? items : [];
  const kept = list.filter((item) => now - item.at < drawTtl(item));
  return kept.length === list.length ? list : kept;
}

// Tira pontos colados (menos de ~0,2% da tela) para o traco caber numa mensagem pequena.
export function simplifyPoints(pts, minStep = 0.002) {
  const out = [];
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const n = out.length;
    if (n >= 2 && Math.hypot(pts[i] - out[n - 2], pts[i + 1] - out[n - 1]) < minStep && i + 2 < pts.length) continue;
    out.push(pts[i], pts[i + 1]);
  }
  if (out.length > MAX_STROKE_POINTS * 2) return simplifyPoints(out, minStep * 2);
  return out;
}
