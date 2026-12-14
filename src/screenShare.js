// Salas de compartilhar tela no estilo do Discord. Fica fora do React de proposito: trocar de aba no app nao pode
// derrubar a sala nem as transmissoes. As telas so leem o estado (useScreenShare) e chamam as acoes.
//
// Como funciona:
// - Cada sala tem um id ("padrao" para a Sala da galera). Ao entrar, se alguem na rede ja tem a sala aberta, voce
//   conecta nele; se nao, este PC vira o host (o processo principal abre o hub, electron/screenshare.cjs).
// - Todos falam com o hub por WebSocket: membros, chat, quem esta ao vivo e a sinalizacao do video.
// - Quem compartilha a tela manda o video direto para cada pessoa que clicou em Assistir (WebRTC).
// - Se o host sai, o mais antigo assume e todo mundo reconecta sozinho.

import { useSyncExternalStore } from "react";
import { applyDrawOp, cleanDrawOp, expireDrawings, drawTtl, MAX_AUDIO_CHARS } from "./drawOps.js";
import { adminTtlMs } from "./adminMode.js";
import { getAPI, postAPI } from "./apiClient.js";

// Qualidade igual a do Discord: resolucao + quadros por segundo.
// Bitrate = TETO por pessoa assistindo. Na 2.18.0 ele caiu ~30-40% (1080p30 3,5 Mbps, 1080p60 ~5 Mbps) e jogo, que
// muda a tela inteira o tempo todo, passou a travar: com pouco bitrate o codificador derruba os quadros por segundo.
// Voltou para os valores de antes. Isso nao entope a internet: o WebRTC mede a conexao e manda menos que o teto
// quando ela nao aguenta, e a qualidade automatica (ADAPT_LEVELS) desce sozinha com perda de pacotes.
export const RESOLUTIONS = [
  { id: "720", label: "720p", width: 1280, height: 720, bitrate: 2_500_000 },
  { id: "1080", label: "1080p", width: 1920, height: 1080, bitrate: 5_000_000 },
  { id: "1440", label: "1440p", width: 2560, height: 1440, bitrate: 9_000_000 },
  { id: "source", label: "Original", width: 3840, height: 2160, bitrate: 14_000_000 }
];
export const FRAME_RATES = [15, 30, 60];
export const AUDIO_MODES = {
  none: { id: "none", label: "Sem som" },
  app: { id: "app", label: "Som do app" },
  system: { id: "system", label: "Som do PC" }
};

export function streamPreset(resolution = "1080", fps = 30) {
  const res = RESOLUTIONS.find((item) => item.id === resolution) || RESOLUTIONS[1];
  const rate = FRAME_RATES.includes(Number(fps)) ? Number(fps) : 30;
  const bitrate = Math.round(res.bitrate * Math.pow(rate / 30, 0.7));
  return { ...res, resolution: res.id, fps: rate, bitrate, label: `${res.label} · ${rate} fps` };
}

export const DEFAULT_ROOM = { id: "padrao", name: "Sala da galera" };
export const MAX_WATCHERS = 6;
export const REACTIONS = ["🔥", "😂", "👏", "😮", "💀", "❤️", "🤡", "👀"];
export const MAX_ATTACHMENT_BYTES = 7.5 * 1024 * 1024;
export const MAX_VOICE_SECONDS = 300;
const PORT = 47920;
const WS_PATH = "/vozlab/ws";
const HOST_PREFS_KEY = "vozlab.screen.host";
const CLIENT_KEY = "vozlab.screen.clientId";
const RECENTS_KEY = "vozlab.screen.recentHosts";
const VOLUMES_KEY = "vozlab.screen.volumes";
const DISCOVERY_WAIT_MS = 2600;
const CONNECT_TIMEOUT_MS = 6000;
const CHAT_LIMIT = 200;

const api = () => window.micfudiddo?.screen;

const lobbyState = {
  phase: "lobby", // lobby | joining | room
  joiningText: "",
  room: null, // { id, name, hasPassword, since, host, port, isHost }
  me: "",
  members: [],
  chat: [],
  unread: 0,
  share: null, // { stream, sourceId, sourceName, isScreen, resolution, fps, audioMode, hasAudio, audioSources, label }
  watchers: [], // ids de quem esta assistindo a minha tela
  streams: {}, // memberId -> { status, stream, stats, hasAudio }
  focus: "",
  reconnecting: false,
  reactions: [],
  pings: [], // { id, stream, x, y, from, name, at } — "olha aqui" em cima de uma tela
  drawings: [], // { key, stream, from, kind: stroke|text|image, ... , at } — desenhos/textos/imagens em cima de uma tela
  pingNotice: null, // { stream, text, at } — a apontada nao apareceu na tela de verdade de quem transmite (e por que)
  error: ""
};

let state = { ...lobbyState, rooms: [] };
const listeners = new Set();
let socket = null; // WebSocket com o hub
let session = null; // { roomId, name, password, since, host, port, intentional }
let mySince = 0;
const outgoing = new Map(); // quem assiste a minha tela: memberId -> { pc, videoSender, audioSender, pendingIce }
const incoming = new Map(); // telas que eu assisto: memberId -> { pc, pendingIce, bytes, clientId }
const wantToWatch = new Set(); // clientIds que eu estava assistindo (volta sozinho depois de uma reconexao)
const watchRetries = new Map(); // clientId -> tentativas seguidas de reabrir uma tela que caiu (Radmin oscilando)
const MAX_WATCH_RETRIES = 3;
const WATCH_QUALITY_KEY = "vozlab.watchQuality";
export const LOW_QUALITY_LEVEL = 2; // "Qualidade leve": comeca dois degraus abaixo e nunca passa disso

// Quem assiste com conexao ruim pode pedir "qualidade leve" para aquela tela (fica salvo por pessoa).
export function getWatchQuality(clientId) {
  return readJson(WATCH_QUALITY_KEY, {})[clientId] === "low" ? "low" : "auto";
}

export function setWatchQuality(memberId, mode) {
  const member = memberById(memberId);
  if (!member) return;
  const saved = readJson(WATCH_QUALITY_KEY, {});
  if (mode === "low") saved[member.clientId] = "low";
  else delete saved[member.clientId];
  try { localStorage.setItem(WATCH_QUALITY_KEY, JSON.stringify(saved)); } catch {}
  if (incoming.has(memberId)) signal(memberId, { kind: "quality", mode: mode === "low" ? "low" : "auto" });
  patchStream(memberId, { quality: mode === "low" ? "low" : "auto" });
}
let statsTimer = null;
let removeRoomsListener = null;
let discoveryUsers = 0;
let lastStatusSignature = "";
let chatVisible = false;
let localProfile = { name: "", status: "", bio: "", readme: "", avatar: "", avatarPosition: 50, avatarCrop: null, banner: null, theme: null, color: "violet", stats: null, showStats: false };
let preparedMedia = { avatarKey: "", avatar: "", bannerKey: "", banner: "" };

// ---------- estado ----------
function reportStatus() {
  const inRoom = state.phase === "room" || state.phase === "joining";
  const status = {
    mode: inRoom ? "room" : "idle",
    live: Boolean(state.share),
    watching: Object.keys(state.streams || {}).length,
    roomName: state.room?.name || "",
    members: state.members.length
  };
  const signature = JSON.stringify(status);
  if (signature === lastStatusSignature) return;
  lastStatusSignature = signature;
  api()?.setStatus?.(status);
}

function setState(patch) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((listener) => listener());
  reportStatus();
}

function patchStream(memberId, patch) {
  setState((current) => {
    if (!current.streams[memberId] && !patch) return {};
    const streams = { ...current.streams };
    if (patch === null) delete streams[memberId];
    else streams[memberId] = { ...(streams[memberId] || {}), ...patch };
    return { streams };
  });
}

export function getScreenShareState() {
  return state;
}

export function subscribeScreenShare(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useScreenShare() {
  return useSyncExternalStore(subscribeScreenShare, getScreenShareState, getScreenShareState);
}

export function isScreenShareAvailable() {
  return Boolean(api()) && typeof RTCPeerConnection !== "undefined" && typeof WebSocket !== "undefined";
}

// ---------- preferencias ----------
function readJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function clientId() {
  let id = "";
  try { id = localStorage.getItem(CLIENT_KEY) || ""; } catch {}
  if (!/^[a-f0-9-]{20,64}$/i.test(id)) {
    id = crypto.randomUUID();
    try { localStorage.setItem(CLIENT_KEY, id); } catch {}
  }
  return id;
}

function profileName() {
  if (localProfile.name.trim()) return localProfile.name.trim();
  try { return (localStorage.getItem("micfudiddo.profileName") || "").trim() || "Amigo"; } catch { return "Amigo"; }
}

export function readHostPrefs() {
  const saved = readJson(HOST_PREFS_KEY, {});
  const oldQuality = { leve: ["720", 30], normal: ["1080", 30], fluida: ["1080", 60] }[saved.quality];
  return {
    resolution: RESOLUTIONS.some((item) => item.id === saved.resolution) ? saved.resolution : oldQuality?.[0] || "1080",
    fps: FRAME_RATES.includes(Number(saved.fps)) ? Number(saved.fps) : oldQuality?.[1] || 30,
    audioMode: AUDIO_MODES[saved.audioMode] ? saved.audioMode : "system",
    lastSourceId: typeof saved.lastSourceId === "string" ? saved.lastSourceId : "",
    guideSeen: saved.guideSeen === true
  };
}

export function saveHostPrefs(patch) {
  writeJson(HOST_PREFS_KEY, { ...readHostPrefs(), ...patch });
}

export function readRecentHosts() {
  const list = readJson(RECENTS_KEY, []);
  return Array.isArray(list) ? list.filter((item) => item && typeof item.host === "string").slice(0, 6) : [];
}

function rememberHost(host, name) {
  if (!host || host === "127.0.0.1") return;
  const list = readRecentHosts().filter((item) => item.host !== host);
  list.unshift({ host, name: String(name || "").slice(0, 40), at: Date.now() });
  writeJson(RECENTS_KEY, list.slice(0, 6));
}

export function forgetRecentHost(host) {
  writeJson(RECENTS_KEY, readRecentHosts().filter((item) => item.host !== host));
}

export function readVolume(key) {
  const all = readJson(VOLUMES_KEY, {});
  const value = Number(all?.[key]);
  return Number.isFinite(value) ? Math.min(10, Math.max(0, value)) : 1; // ate 1000%
}

export function saveVolume(key, value) {
  const all = readJson(VOLUMES_KEY, {});
  writeJson(VOLUMES_KEY, { ...(all && typeof all === "object" ? all : {}), [key]: Math.min(10, Math.max(0, Number(value) || 0)) });
}

// ---------- descoberta de salas ----------
export function startDiscovery() {
  discoveryUsers += 1;
  if (discoveryUsers > 1 || !api()?.discoverStart) return;
  removeRoomsListener = api().onRooms?.((rooms) => {
    setState({ rooms: Array.isArray(rooms) ? rooms : [] });
    checkDuplicateHost();
  });
  api().discoverStart();
}

export function stopDiscovery() {
  discoveryUsers = Math.max(0, discoveryUsers - 1);
  if (discoveryUsers > 0) return;
  removeRoomsListener?.();
  removeRoomsListener = null;
  api()?.discoverStop?.();
  setState({ rooms: [] });
}

export function probeRoom(host) {
  return api()?.probe?.(host) || Promise.resolve({ online: false, reason: "Indisponível." });
}

export async function listScreenSources(options = {}) {
  return (await api()?.sources?.(options)) || [];
}

export async function listAddresses() {
  return (await api()?.addresses?.()) || [];
}

function findRemoteRoom(roomId) {
  return state.rooms.find((room) => room.roomId === roomId && !room.own) || null;
}

function waitForRoom(roomId, ms) {
  const found = findRemoteRoom(roomId);
  if (found) return Promise.resolve(found);
  return new Promise((resolve) => {
    const stop = subscribeScreenShare(() => {
      const room = findRemoteRoom(roomId);
      if (room) { clearTimeout(timer); stop(); resolve(room); }
    });
    const timer = setTimeout(() => { stop(); resolve(null); }, ms);
  });
}

// ---------- conexao com o hub ----------
function send(message) {
  if (socket?.readyState === 1) {
    try { socket.send(JSON.stringify(message)); } catch {}
  }
}

function signal(to, data) {
  send({ t: "signal", to, data });
}

function memberById(id) {
  return state.members.find((member) => member.id === id) || null;
}

function openSocket(host, port, password) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws;
    try {
      ws = new WebSocket(`ws://${host}:${port}${WS_PATH}`);
    } catch {
      reject(new Error("Não consegui conectar nesse IP."));
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      reject(new Error("A sala não respondeu. Confira se vocês estão na mesma rede do Radmin."));
    }, CONNECT_TIMEOUT_MS);
    const who = session?.identity || { name: profileName(), clientId: clientId() };
    ws.onopen = () => ws.send(JSON.stringify({
      t: "hello", name: who.name, clientId: who.clientId, password: password || "",
      profile: publicProfile()
    }));
    ws.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (!settled) {
        if (message.t === "welcome") {
          settled = true;
          clearTimeout(timer);
          resolve({ ws, welcome: message });
        } else if (message.t === "error") {
          settled = true;
          clearTimeout(timer);
          reject(Object.assign(new Error(message.reason || "Não deu para entrar."), { code: message.code }));
        }
        return;
      }
      if (socket === ws) handleMessage(message);
    };
    ws.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("Não consegui conectar na sala."));
    };
    ws.onclose = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error("A sala fechou a conexão."));
        return;
      }
      if (socket === ws) handleDisconnect();
    };
  });
}

async function connectTo(host, port = PORT) {
  const { ws, welcome } = await openSocket(host, port, session?.password);
  const previous = socket;
  socket = ws;
  if (previous && previous !== ws) { try { previous.close(); } catch {} }
  const isHost = welcome.members.find((member) => member.id === welcome.you)?.isHost === true;
  session = { ...session, host, port, since: welcome.room.since };
  if (!isHost) rememberHost(host, welcome.room.name);
  closeAllPeers();
  setState((current) => ({
    phase: "room",
    joiningText: "",
    reconnecting: false,
    error: "",
    room: { id: welcome.room.id, name: welcome.room.name, hasPassword: welcome.room.hasPassword, since: welcome.room.since, host, port, isHost },
    me: welcome.you,
    members: welcome.members,
    chat: mergeChat(current.room?.id === welcome.room.id ? current.chat : [], welcome.chat || []),
    streams: {},
    focus: "",
    watchers: []
  }));
  if (state.share) announceShare();
  rewatchAfterReconnect();
}

function mergeChat(existing, incomingList) {
  const seen = new Set(existing.map((message) => message.id));
  const merged = [...existing, ...incomingList.filter((message) => !seen.has(message.id))];
  return merged.slice(-CHAT_LIMIT);
}

function isMine(message) {
  return message.from === state.me;
}

function handleMessage(message) {
  switch (message.t) {
    case "join":
      setState((current) => ({ members: [...current.members.filter((member) => member.id !== message.member.id), message.member] }));
      if (!message.member.isHost) systemNotice(`${message.member.name} entrou na sala.`);
      return;
    case "leave": {
      const member = memberById(message.id);
      closeOutgoing(message.id, { notify: false });
      closeIncoming(message.id);
      setState((current) => ({
        members: current.members.filter((item) => item.id !== message.id),
        focus: current.focus === message.id ? "" : current.focus
      }));
      if (member && !message.replaced) systemNotice(message.kicked ? `${member.name} foi tirado da sala.` : `${member.name} saiu da sala.`);
      return;
    }
    case "member": {
      const before = memberById(message.member.id);
      setState((current) => ({ members: current.members.map((item) => (item.id === message.member.id ? message.member : item)) }));
      if (!message.member.live && before?.live) {
        closeIncoming(message.member.id);
      }
      if (message.member.live && !before?.live && message.member.id !== state.me) {
        systemNotice(`${message.member.name} está ao vivo: ${message.member.live.title}`);
        api()?.notify?.(notice(message.member, `${message.member.name} está ao vivo`, `Compartilhando ${message.member.live.title || "a tela"} na ${state.room?.name || "sala"}.`));
        if (wantToWatch.has(message.member.clientId)) watch(message.member.id);
      }
      return;
    }
    case "chat":
      setState((current) => ({
        chat: mergeChat(current.chat, [message.message]),
        unread: !chatVisible && !isMine(message.message) ? current.unread + 1 : current.unread
      }));
      if (!isMine(message.message)) {
        const text = message.message.text || "mandou um anexo";
        const mentioned = mentionsName(message.message.text, myName());
        const repliedToMe = message.message.replyTo && state.chat.some((item) => item.id === message.message.replyTo.id && (item.from === state.me || item.clientId === myClientId()));
        const author = memberById(message.message.from);
        api()?.notify?.(notice(author, mentioned ? `${message.message.name} marcou você` : repliedToMe ? `${message.message.name} respondeu você` : message.message.name, text));
      }
      return;
    case "chatEdit":
      setState((current) => ({ chat: current.chat.map((item) => (item.id === message.id ? { ...item, text: message.text, edited: true } : item)) }));
      return;
    case "chatDelete":
      setState((current) => ({ chat: current.chat.filter((item) => item.id !== message.id) }));
      return;
    case "signal":
      handleSignal(message.from, message.data);
      return;
    case "react":
      addReaction(message.from, message.emoji);
      return;
    case "kicked":
      session = { ...session, intentional: true };
      leaveRoom(message.reason || "Você foi tirado da sala.");
      return;
    case "closing":
      session = { ...session, closing: { nextId: message.nextId, nextAddress: message.nextAddress } };
      return;
    case "moveto":
      session = { ...session, moveTo: { address: message.address, port: message.port || PORT } };
      return;
    default:
  }
}

function systemNotice(text) {
  setState((current) => ({ chat: mergeChat(current.chat, [{ id: `sys-${Date.now()}-${Math.random()}`, system: true, text, at: Date.now() }]) }));
}

// A conexao com o hub caiu. Decide quem assume a sala e reconecta todo mundo sozinho.
async function handleDisconnect() {
  const current = session;
  socket = null;
  closeAllPeers();
  if (!current || current.intentional || state.phase === "lobby") return;
  const members = state.members;
  const me = state.me;
  const wasHost = state.room?.isHost;
  setState({ reconnecting: true, streams: {}, watchers: [] });

  try {
    if (current.moveTo) {
      if (wasHost) await api()?.hostStop?.({ announce: false });
      session = { ...current, moveTo: null };
      await retryConnect(current.moveTo.address, current.moveTo.port);
      return;
    }
    let next = null;
    if (current.closing?.nextId) {
      next = { id: current.closing.nextId, address: current.closing.nextAddress };
    } else {
      // O host sumiu sem avisar: o mais antigo que sobrou assume.
      const candidate = members.filter((member) => !member.isHost).sort((a, b) => a.joinedAt - b.joinedAt)[0];
      if (candidate) next = { id: candidate.id, address: candidate.address };
    }
    session = { ...current, closing: null };
    if (!next || next.id === me) {
      await becomeHost({ roomId: state.room.id, name: state.room.name, password: current.password, since: state.room.since });
      return;
    }
    await sleep(1200); // da tempo para quem assume abrir a sala
    try {
      await retryConnect(next.address, PORT);
    } catch {
      // Quem devia assumir nao abriu: procura de novo ou abre aqui.
      const found = await waitForRoom(state.room.id, DISCOVERY_WAIT_MS);
      if (found) await retryConnect(found.host, found.port);
      else await becomeHost({ roomId: state.room.id, name: state.room.name, password: current.password, since: state.room.since });
    }
  } catch (error) {
    if (state.phase !== "lobby") leaveRoom(error.message || "A conexão com a sala caiu.");
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function retryConnect(host, port, attempts = 5) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    if (!session || session.intentional) return;
    try {
      await connectTo(host, port);
      return;
    } catch (error) {
      lastError = error;
      if (error.code === "password" || error.code === "full") throw error;
      await sleep(1000);
    }
  }
  throw lastError || new Error("Não consegui voltar para a sala.");
}

async function becomeHost({ roomId, name, password, since }) {
  mySince = since || Date.now();
  const opened = await api().hostStart({ roomId, name, password, hostName: session?.identity?.name || profileName(), since: mySince });
  if (!opened?.ok) throw new Error(opened?.reason || "Não consegui abrir a sala.");
  await connectTo("127.0.0.1", opened.port || PORT);
}

// Duas pessoas abriram a mesma sala ao mesmo tempo: a mais nova manda todo mundo para a mais antiga.
function checkDuplicateHost() {
  if (state.phase !== "room" || !state.room?.isHost) return;
  const other = findRemoteRoom(state.room.id);
  if (!other) return;
  const mine = state.room.since || mySince;
  const otherWins = other.since < mine || (other.since === mine && other.host < (state.members.find((m) => m.id === state.me)?.address || ""));
  if (!otherWins) return;
  send({ t: "moveto", address: other.host, port: other.port || PORT });
  session = { ...session, moveTo: { address: other.host, port: other.port || PORT } };
  setTimeout(() => api()?.hostStop?.({ announce: false }), 400);
}

// Entra numa sala. Se ninguem tem a sala aberta na rede, este PC vira o host.
export async function enterRoom({ roomId = DEFAULT_ROOM.id, name = DEFAULT_ROOM.name, password = "", host = "", port = PORT } = {}) {
  if (!isScreenShareAvailable()) throw new Error("As salas só funcionam no app instalado.");
  if (state.phase !== "lobby") {
    if (state.room?.id === roomId) return;
    await leaveRoom();
  }
  // Nome e id ficam fixos durante a sala: as reconexoes se apresentam do mesmo jeito.
  session = { roomId, name, password, host, port, intentional: false, identity: { name: profileName(), clientId: clientId() } };
  setState({ phase: "joining", joiningText: host ? "Conectando..." : "Procurando a sala na rede...", error: "" });
  startDiscovery();
  try {
    if (host) {
      await connectTo(host, port);
      return;
    }
    const own = state.rooms.find((room) => room.roomId === roomId && room.own);
    if (own) {
      await connectTo("127.0.0.1", own.port || PORT);
      return;
    }
    const remote = await waitForRoom(roomId, DISCOVERY_WAIT_MS);
    if (session?.intentional) return;
    if (remote) {
      setState({ joiningText: `Entrando na sala de ${remote.hostName || remote.host}...` });
      await connectTo(remote.host, remote.port || PORT);
      return;
    }
    setState({ joiningText: "Ninguém aqui ainda: abrindo a sala no seu PC..." });
    await api()?.hostStop?.({ announce: false });
    await becomeHost({ roomId, name, password, since: Date.now() });
  } catch (error) {
    if (session && !session.intentional) {
      session = null;
      socket = null;
      setState({ ...lobbyState, rooms: state.rooms, error: error.message || "Não deu para entrar na sala.", needsPassword: error.code === "password" ? { roomId, name, host, port } : null });
    }
  } finally {
    stopDiscovery();
  }
}

export function createRoomId(name) {
  const base = String(name || "sala").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "sala";
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  return `${base}-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function leaveRoom(reason = "") {
  const wasHost = state.room?.isHost;
  if (session) session = { ...session, intentional: true };
  if (state.share) await stopShare({ silent: true });
  closeAllPeers();
  wantToWatch.clear();
  const ws = socket;
  socket = null;
  if (wasHost) await api()?.hostStop?.({ announce: true });
  try { ws?.close(); } catch {}
  session = null;
  setState({ ...lobbyState, rooms: state.rooms, error: reason });
}

export function sendChat(text, { replyTo = null } = {}) {
  const clean = String(text || "").trim();
  if (!clean) return;
  const reply = replyTo?.id
    ? { id: String(replyTo.id), name: String(replyTo.name || "").slice(0, 40), text: String(replyTo.text || (replyTo.attachment ? "anexo" : "")).slice(0, 120) }
    : null;
  send({ t: "chat", text: clean.slice(0, 500), ...(reply ? { replyTo: reply } : {}) });
}

// Editar a propria mensagem (o hub so aceita de quem mandou).
export function editChat(id, text) {
  const clean = String(text || "").trim().slice(0, 500);
  if (id) send({ t: "edit", id: String(id), text: clean });
}

export function deleteChat(id) {
  if (id) send({ t: "delete", id: String(id) });
}

export function myClientId() {
  return session?.identity?.clientId || clientId();
}

export function myName() {
  return session?.identity?.name || profileName();
}

// "@Nome" no texto: avisa a pessoa marcada.
export function mentionsName(text, name) {
  const who = String(name || "").trim().toLocaleLowerCase("pt-BR");
  if (!who) return false;
  return String(text || "").toLocaleLowerCase("pt-BR").includes(`@${who}`);
}

export function setChatVisible(visible) {
  chatVisible = Boolean(visible);
  if (chatVisible && state.unread) setState({ unread: 0 });
}

export function kickMember(memberId) {
  if (state.room?.isHost) send({ t: "kick", id: memberId });
}

export function setFocus(memberId) {
  setState({ focus: memberId || "" });
}

export function clearScreenShareError() {
  if (state.error || state.needsPassword) setState({ error: "", needsPassword: null });
}


// ---------- perfil ----------
function publicProfile() {
  return {
    avatar: preparedMedia.avatar,
    avatarPosition: localProfile.avatarPosition,
    avatarCrop: localProfile.avatarCrop || null,
    banner: preparedMedia.banner ? { data: preparedMedia.banner, crop: localProfile.banner?.crop || null } : null,
    theme: localProfile.theme || null,
    status: localProfile.status,
    bio: localProfile.bio,
    readme: localProfile.readme,
    color: localProfile.color,
    stats: localProfile.showStats && localProfile.stats ? localProfile.stats : null
  };
}

async function fileToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Não consegui ler o arquivo."));
    reader.readAsDataURL(blob);
  });
}

function fileUrl(filePath) {
  if (/^(file|data|blob|https?):/i.test(String(filePath))) return String(filePath);
  return "file:///" + String(filePath).replace(/\\/g, "/");
}

const AUDIO_TYPES = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", webm: "audio/webm", flac: "audio/flac", aac: "audio/aac", m4a: "audio/mp4", opus: "audio/ogg" };

async function readSoundFile(filePath, maxBytes) {
  const response = await fetch(fileUrl(filePath));
  if (!response.ok) throw new Error("Não achei o arquivo desse som.");
  const blob = await response.blob();
  if (blob.size > maxBytes) throw new Error(`Esse som é grande demais (máximo ${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB).`);
  const ext = String(filePath).split(".").pop().toLowerCase();
  const type = blob.type && blob.type.startsWith("audio/") ? blob.type : AUDIO_TYPES[ext] || "audio/mpeg";
  return fileToDataUrl(new Blob([blob], { type }));
}

// A foto e a faixa vao para os amigos como data URL. Imagens paradas grandes sao reduzidas; GIF vai inteiro se couber
// (senao vai so o primeiro quadro). Isso tambem conserta fotos antigas gigantes que a sala recusava.
async function prepareMedia(src, { maxSide, maxGifBytes, maxStaticBytes }) {
  if (!src) return "";
  try {
    const response = await fetch(fileUrl(src));
    const blob = await response.blob();
    const isGif = blob.type === "image/gif" || /\.gif($|\?)/i.test(src) || String(src).startsWith("data:image/gif");
    if (isGif && blob.size <= maxGifBytes) return fileToDataUrl(new Blob([blob], { type: "image/gif" }));
    if (!isGif && blob.size <= maxStaticBytes && /^image\/(jpeg|png|webp)$/.test(blob.type)) return fileToDataUrl(blob);
    const url = URL.createObjectURL(blob);
    try {
      const image = await loadImage(url);
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.88);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return "";
  }
}

// Chamado pelo app sempre que voce muda o perfil. Na sala, os outros veem na hora.
export async function setLocalProfile(profile) {
  const before = JSON.stringify(publicProfile());
  localProfile = { ...localProfile, ...profile };
  const avatarKey = String(localProfile.avatar || "");
  if (avatarKey !== preparedMedia.avatarKey) {
    preparedMedia.avatarKey = avatarKey;
    const prepared = await prepareMedia(avatarKey, { maxSide: 512, maxGifBytes: 1000 * 1024, maxStaticBytes: 300 * 1024 });
    if (preparedMedia.avatarKey === avatarKey) preparedMedia.avatar = prepared;
  }
  const bannerKey = String(localProfile.banner?.src || "");
  if (bannerKey !== preparedMedia.bannerKey) {
    preparedMedia.bannerKey = bannerKey;
    const prepared = await prepareMedia(bannerKey, { maxSide: 1280, maxGifBytes: 2500 * 1024, maxStaticBytes: 600 * 1024 });
    if (preparedMedia.bannerKey === bannerKey) preparedMedia.banner = prepared;
  }
  const after = JSON.stringify(publicProfile());
  if (before !== after && state.phase === "room") send({ t: "profile", profile: publicProfile() });
}

// ---------- reacoes ----------
export function react(emoji) {
  if (REACTIONS.includes(emoji)) send({ t: "react", emoji });
}

function addReaction(from, emoji) {
  if (!REACTIONS.includes(emoji)) return;
  const id = `${Date.now()}-${Math.random()}`;
  const member = memberById(from);
  const reaction = { id, emoji, name: member?.name || "", x: 8 + Math.random() * 84 };
  setState((current) => ({ reactions: [...current.reactions.slice(-24), reaction] }));
  setTimeout(() => setState((current) => ({ reactions: current.reactions.filter((item) => item.id !== id) })), 2800);
}

// ---------- anexos do chat ----------
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Não consegui abrir essa imagem."));
    image.src = src;
  });
}

async function prepareImage(file) {
  if (!file?.type?.startsWith("image/")) throw new Error("Escolha uma imagem (PNG, JPG, WEBP ou GIF).");
  if (file.type === "image/gif") {
    if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("GIF grande demais (máximo 7,5 MB).");
    const data = await fileToDataUrl(file);
    const image = await loadImage(data);
    return { data, width: image.naturalWidth, height: image.naturalHeight };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    const scale = Math.min(1, 1920 / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(image, 0, 0, width, height);
    // PNG pequeno continua PNG (prints ficam nitidos); o resto vira JPEG leve.
    let data = file.type === "image/png" && file.size < 1.5 * 1024 * 1024 ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.86);
    if (data.length * 0.75 > MAX_ATTACHMENT_BYTES) data = canvas.toDataURL("image/jpeg", 0.7);
    return { data, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function sendImage(file, text = "") {
  if (state.phase !== "room") throw new Error("Entre numa sala primeiro.");
  const { data, width, height } = await prepareImage(file);
  send({ t: "chat", text: String(text || "").slice(0, 500), attachment: { kind: "image", name: file.name || "imagem", data, width, height } });
}

// Som do soundboard no chat: o backend converte para um MP3 leve de ate 5 minutos (WAVs grandes cabem).
export async function sendSound(sound, call) {
  if (state.phase !== "room") throw new Error("Entre numa sala primeiro.");
  if (!sound?.path) throw new Error("Esse som não tem arquivo.");
  let filePath = sound.path;
  let duration = Number(sound.duration) || 0;
  let trimmed = false;
  if (call && sound.id) {
    try {
      const prepared = await call("/api/sounds/chat-export", { id: sound.id });
      if (prepared?.path) {
        filePath = prepared.path;
        duration = Number(prepared.duration) || duration;
        trimmed = Boolean(prepared.trimmed);
      }
    } catch {
      // backend antigo ou falha na conversao: tenta mandar o arquivo original
    }
  }
  const data = await readSoundFile(filePath, MAX_ATTACHMENT_BYTES);
  send({ t: "chat", text: "", attachment: { kind: "sound", name: sound.name || "som", data, duration: Math.min(duration, MAX_VOICE_SECONDS) } });
  return { trimmed };
}

function audioDuration(src) {
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.preload = "metadata";
    const done = (value) => { audio.src = ""; resolve(value); };
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration)) done(audio.duration);
      else {
        // webm gravado no navegador nao traz a duracao: pula para o fim para descobrir.
        audio.currentTime = 1e7;
        audio.ontimeupdate = () => { audio.ontimeupdate = null; done(audio.duration || 0); };
      }
    };
    audio.onerror = () => done(0);
    setTimeout(() => done(0), 4000);
    audio.src = src;
  });
}

// Audio gravado na hora (mensagem de voz) ou arquivo de audio do PC: ate 5 minutos.
export async function sendAudioBlob(blob, { name = "audio", voice = false, duration = 0, text = "" } = {}) {
  if (state.phase !== "room") throw new Error("Entre numa sala primeiro.");
  if (!blob?.type?.startsWith("audio/") && !voice) throw new Error("Escolha um arquivo de áudio.");
  if (blob.size > MAX_ATTACHMENT_BYTES) throw new Error("Áudio grande demais (máximo 7,5 MB). Use MP3, OGG ou M4A.");
  const data = await fileToDataUrl(blob.type ? blob : new Blob([blob], { type: "audio/webm" }));
  const seconds = duration || (await audioDuration(data));
  if (seconds > MAX_VOICE_SECONDS + 1) throw new Error("Áudio longo demais (máximo 5 minutos).");
  send({ t: "chat", text: String(text || "").slice(0, 500), attachment: { kind: "sound", name, data, duration: seconds, voice } });
}

// Audio ou VIDEO do PC para o chat: o servidor de audio converte para MP3 (ate 5 min). Sem o caminho do arquivo
// (ou com o servidor antigo), audio vai do jeito que esta; video precisa da conversao.
export async function sendMediaFile(file, call, text = "", { asAudio = false } = {}) {
  if (state.phase !== "room") throw new Error("Entre numa sala primeiro.");
  const isVideo = file?.type?.startsWith("video/") || /\.(mp4|mkv|mov|webm|avi|wmv|flv|m4v)$/i.test(file?.name || "");
  const name = String(file?.name || "audio").replace(/\.[^.]+$/, "");
  const path = window.micfudiddo?.filePath?.(file) || "";
  // Video vai como VIDEO (toca no chat); o servidor de audio comprime para caber (ate 3 min).
  if (isVideo && !asAudio) {
    if (!path || !call) throw new Error("Não consegui ler esse vídeo.");
    const prepared = await call("/api/chat/convert-video", { path });
    const response = await fetch(fileUrl(prepared.path));
    if (!response.ok) throw new Error("Não consegui preparar esse vídeo.");
    const blob = await response.blob();
    if (blob.size > MAX_ATTACHMENT_BYTES) throw new Error("Esse vídeo ficou grande demais para o chat.");
    const data = await fileToDataUrl(new Blob([blob], { type: "video/mp4" }));
    send({ t: "chat", text: String(text || "").slice(0, 500), attachment: { kind: "video", name, data, duration: Number(prepared.duration) || 0 } });
    return { trimmed: Boolean(prepared.trimmed), video: true };
  }
  if (path && call) {
    try {
      const prepared = await call("/api/chat/convert-file", { path });
      if (prepared?.path) {
        const data = await readSoundFile(prepared.path, MAX_ATTACHMENT_BYTES);
        const seconds = Number(prepared.duration) || (await audioDuration(data));
        send({ t: "chat", text: String(text || "").slice(0, 500), attachment: { kind: "sound", name, data, duration: Math.min(seconds, MAX_VOICE_SECONDS) } });
        return { trimmed: Boolean(prepared.trimmed) };
      }
    } catch (error) {
      if (isVideo) throw new Error(`Não consegui tirar o áudio desse vídeo: ${error.message}`);
    }
  }
  if (isVideo) throw new Error("Não consegui tirar o áudio desse vídeo.");
  await sendAudioBlob(file, { name, text });
  return { trimmed: false };
}

export async function saveSoundToDisk(attachment) {
  if (!attachment?.data) throw new Error("Esse som não está mais disponível.");
  return api().saveSound({ name: attachment.name, data: attachment.data });
}

export async function saveImageToDisk(attachment) {
  if (!attachment?.data) throw new Error("Essa imagem não está mais disponível.");
  return api().saveImage({ name: attachment.name, data: attachment.data });
}

// ---------- WebRTC ----------
// Som da transmissao em estereo e com mais qualidade (o padrao do navegador e mono ~32 kbps, feito para voz).
// useinbandfec: cada pacote leva um "resumo" do anterior, entao um pacote perdido (Radmin ruim) nao vira estalo.
const OPUS_PARAMS = { stereo: "1", "sprop-stereo": "1", maxaveragebitrate: "128000", useinbandfec: "1" };
export function tuneOpus(sdp) {
  if (typeof sdp !== "string") return sdp;
  const eol = sdp.includes("\r\n") ? "\r\n" : "\n";
  const match = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i);
  if (!match) return sdp;
  const pt = match[1];
  const fmtp = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  const merge = (current = "") => {
    const params = new Map();
    for (const part of current.split(";")) {
      const [key, ...rest] = part.trim().split("=");
      if (key) params.set(key, rest.join("="));
    }
    for (const [key, value] of Object.entries(OPUS_PARAMS)) params.set(key, value);
    return [...params].map(([key, value]) => (value === "" ? key : `${key}=${value}`)).join(";");
  };
  if (fmtp.test(sdp)) return sdp.replace(fmtp, (_line, current) => `a=fmtp:${pt} ${merge(current)}`);
  return sdp.replace(match[0], `${match[0]}${eol}a=fmtp:${pt} ${merge()}`);
}

function preferH264(transceiver) {
  try {
    const codecs = RTCRtpReceiver.getCapabilities?.("video")?.codecs;
    if (!codecs?.length || !transceiver.setCodecPreferences) return;
    const rank = (codec) => (/h264/i.test(codec.mimeType) ? 0 : /vp8/i.test(codec.mimeType) ? 1 : 2);
    transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
  } catch {}
}

async function addRemoteIce(peer, candidate) {
  if (!candidate) return;
  if (!peer.pc.remoteDescription) {
    peer.pendingIce.push(candidate);
    return;
  }
  try { await peer.pc.addIceCandidate(candidate); } catch {}
}

async function flushIce(peer) {
  const list = peer.pendingIce.splice(0);
  for (const candidate of list) {
    try { await peer.pc.addIceCandidate(candidate); } catch {}
  }
}

function handleSignal(from, data) {
  if (!data || typeof data.kind !== "string") return;
  if (data.kind === "offer") answerWatcher(from, data);
  else if (data.kind === "answer") {
    const peer = incoming.get(from);
    if (!peer) return;
    peer.pc.setRemoteDescription({ type: "answer", sdp: tuneOpus(data.sdp) }).then(() => flushIce(peer)).catch(() => closeIncoming(from, "Não deu para abrir essa tela."));
  } else if (data.kind === "ice") {
    const peer = data.to === "watcher" ? incoming.get(from) : outgoing.get(from);
    if (peer) addRemoteIce(peer, data.candidate);
  } else if (data.kind === "stop") closeOutgoing(from, { notify: false });
  else if (data.kind === "ended") closeIncoming(from);
  else if (data.kind === "busy") closeIncoming(from, data.reason || "Essa tela está cheia.");
  else if (data.kind === "ping") addPing(from, data);
  else if (data.kind === "ping-ack") pingAcked(from, data);
  else if (data.kind === "draw") receiveDraw(from, data);
  else if (data.kind === "sb-list-req") answerRemoteSoundList(from);
  else if (data.kind === "sb-list") receiveRemoteSoundList(from, data);
  else if (data.kind === "sb-play") receiveRemotePlay(from, data);
  else if (data.kind === "sb-stop") receiveRemoteStop(from);
  else if (data.kind === "share-stats") receiveShareStats(from, data);
  else if (data.kind === "quality") {
    const peer = outgoing.get(from);
    if (peer) setPeerFloor(peer, data.mode === "low" ? LOW_QUALITY_LEVEL : 0);
  }
}

function setPeerFloor(peer, floor) {
  peer.minLevel = floor;
  const level = Math.max(floor, floor ? peer.level || 0 : 0);
  if (level !== peer.level || !floor) {
    peer.level = level;
    peer.badFor = 0;
    peer.goodFor = 0;
    if (state.share) applyEncoding(peer.videoSender, streamPreset(state.share.resolution, state.share.fps), level);
  }
}

// ---------- "olha aqui": ping em cima de uma tela ----------
// Vai pelo canal de sinal (funciona mesmo se o host da sala estiver numa versao antiga). Todo mundo recebe; so
// aparece para quem esta vendo aquela tela (ou para quem esta transmitindo).
export const PING_MS = 2400;
export const MARK_MS = 4500; // area marcada fica mais tempo que o ping
let lastPingAt = 0;
let lastPingNotice = 0;

function clamp01(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : null;
}

// Ponto (x, y) ou area: x, y = centro e area.w/area.h = tamanho (0..1). Versoes antigas ignoram w/h e mostram um
// ping no centro da area.
function areaSize(area) {
  const w = clamp01(area?.w);
  const h = clamp01(area?.h);
  return w && h ? { w, h } : null;
}

export function sendPing(streamId, x, y, area = null) {
  if (state.phase !== "room" || !streamId) return false;
  const px = clamp01(x);
  const py = clamp01(y);
  if (px == null || py == null) return false;
  const now = Date.now();
  if (now - lastPingAt < 350) return false; // sem spam
  lastPingAt = now;
  const size = areaSize(area);
  addPing(state.me, { stream: streamId, x: px, y: py, ...size });
  // Apontando na propria tela (ex.: o app no monitor 2 e a transmissao do monitor 1): mostra na tela de verdade tambem,
  // igual aos desenhos.
  if (streamId === state.me && state.share && pingOverlayEnabled()) {
    api()?.pingOverlay?.({ sourceId: state.share.sourceId, x: px, y: py, ...size, name: myName() || "Você", color: memberColor(memberById(state.me)) });
  }
  for (const member of state.members) {
    if (member.id !== state.me) signal(member.id, { kind: "ping", stream: streamId, x: px, y: py, ...size });
  }
  // Quem transmite responde dizendo se a marca apareceu na tela dele. Sem resposta = versao antiga (ate a 2.14.2).
  if (streamId !== state.me) expectPingAck(streamId);
  return true;
}

function expectPingAck(streamId) {
  clearTimeout(pendingAcks.get(streamId));
  pendingAcks.set(streamId, setTimeout(() => {
    pendingAcks.delete(streamId);
    // Avisa da versao antiga so uma vez por pessoa (nao a cada marca).
    if (oldVersionWarned.has(streamId)) return;
    oldVersionWarned.add(streamId);
    const owner = memberById(streamId);
    showPingNotice(streamId, `Não deu para saber se a marca apareceu na tela de ${owner?.name || "quem transmite"}. Talvez a versão do VozLab dele esteja desatualizada.`);
  }, PING_ACK_MS));
}

const PING_ACK_MS = 4000;
const pendingAcks = new Map();
const oldVersionWarned = new Set();
const lastFailNotice = new Map();
let pingNoticeTimer = null;

// Texto para quem apontou quando a marca nao apareceu na tela de verdade de quem transmite.
export function pingFailureText(reason, name = "Ele") {
  switch (reason) {
    case "off": return `${name} desligou "Mostrar apontadas na minha tela". Só aparece aqui no app.`;
    case "window-minimized": return `A janela que ${name} transmite está minimizada. A marca não apareceu na tela dele.`;
    case "window-gone": return `A janela que ${name} transmite foi fechada. A marca não apareceu na tela dele.`;
    case "no-display": return `Não deu para achar o monitor que ${name} transmite. A marca não apareceu na tela dele.`;
    case "exclusive-fullscreen": return `${name} está num jogo em tela cheia exclusiva, e aí o Windows não deixa nada aparecer por cima do jogo. Peça para ele colocar o jogo em "Janela sem bordas" (Borderless) nas opções de vídeo.`;
    case "no-app": return `${name} está usando o VozLab pelo navegador. A marca só aparece no app instalado.`;
    default: return `A marca não apareceu na tela de ${name}.`;
  }
}

function showPingNotice(stream, text) {
  clearTimeout(pingNoticeTimer);
  setState({ pingNotice: { stream, text, at: Date.now() } });
  pingNoticeTimer = setTimeout(() => setState({ pingNotice: null }), 5000);
}

// Desenhos so existem a partir da 2.16: quem transmite numa versao mais antiga recebe o Alt + clique mas ignora os
// desenhos. Sem resposta ao desenho em 4 s, avisa (no maximo uma vez por minuto) que ele precisa atualizar.
const pendingDrawAcks = new Map();
const lastDrawWarn = new Map();
function expectDrawAck(streamId) {
  clearTimeout(pendingDrawAcks.get(streamId));
  pendingDrawAcks.set(streamId, setTimeout(() => {
    pendingDrawAcks.delete(streamId);
    if (Date.now() - (lastDrawWarn.get(streamId) || 0) < 60000) return;
    lastDrawWarn.set(streamId, Date.now());
    const owner = memberById(streamId);
    showPingNotice(streamId, `${owner?.name || "Quem transmite"} não recebeu os desenhos: ele precisa atualizar o VozLab (2.16 ou mais nova). O Alt + clique funciona porque já existia antes.`);
  }, PING_ACK_MS));
}

function pingAcked(from, data) {
  if (String(data?.stream || "") !== from) return; // so quem transmite responde pela propria tela
  // Resposta de desenho (2.17.4+) ou sem marca (2.16-2.17.3, que tambem respondiam desenhos).
  if (data.for === "draw" || !data.for) {
    clearTimeout(pendingDrawAcks.get(from));
    pendingDrawAcks.delete(from);
  }
  if (data.for !== "draw") {
    clearTimeout(pendingAcks.get(from));
    pendingAcks.delete(from);
  }
  if (data.ok) {
    if (state.pingNotice?.stream === from) setState({ pingNotice: null });
    return;
  }
  // O mesmo motivo repetido nao volta a aparecer por 1 minuto (nao fica avisando a cada marca).
  const key = `${from}:${data.reason || ""}`;
  if (Date.now() - (lastFailNotice.get(key) || 0) < 60000) return;
  lastFailNotice.set(key, Date.now());
  const owner = memberById(from);
  showPingNotice(from, pingFailureText(String(data.reason || ""), owner?.name || "Quem transmite"));
}

function addPing(from, data) {
  const x = clamp01(data?.x);
  const y = clamp01(data?.y);
  const stream = String(data?.stream || "");
  if (x == null || y == null || !stream) return;
  const member = memberById(from);
  const at = Date.now();
  const size = areaSize(data);
  const ms = size ? MARK_MS : PING_MS;
  const ping = { id: `${from}-${at}-${Math.random().toString(36).slice(2, 7)}`, stream, x, y, ...size, from, name: member?.name || "Alguém", at, ms };
  setState((current) => ({ pings: [...(current.pings || []).filter((item) => at - item.at < (item.ms || PING_MS)), ping].slice(-12) }));
  setTimeout(() => setState((current) => ({ pings: (current.pings || []).filter((item) => item.id !== ping.id) })), ms);
  if (stream === state.me && from !== state.me) {
    // Na tela de verdade de quem transmite (por cima do jogo), se ele deixou ligado. Tela inteira ou janela.
    // Responde para quem apontou se apareceu ou nao (e por que), para ninguem ficar no escuro.
    // A notificacao do Windows so vem quando a marca NAO apareceu na tela (se apareceu, ela ja avisa sozinha).
    const ack = (result) => {
      signal(from, { kind: "ping-ack", stream, ok: Boolean(result?.ok), reason: result?.reason || "" });
      if (!result?.ok && at - lastPingNotice > 8000) {
        lastPingNotice = at;
        api()?.notify?.(notice(member, `${ping.name} ${size ? "marcou uma área" : "apontou"} na sua tela`, "Abra a sala para ver onde."));
      }
    };
    if (!pingOverlayEnabled()) ack({ ok: false, reason: "off" });
    else if (!api()?.pingOverlay || !state.share) ack({ ok: false, reason: "no-app" });
    else {
      Promise.resolve(api().pingOverlay({ sourceId: state.share.sourceId, x, y, ...size, name: ping.name, color: memberColor(member) }))
        .then((result) => ack(result === true ? { ok: true } : result))
        .catch(() => ack({ ok: false, reason: "error" }));
    }
  }
}

// ---------- desenhar / escrever / imagem em cima de uma tela ----------
let drawExpireTimer = null;
function scheduleDrawExpire() {
  clearTimeout(drawExpireTimer);
  if (!state.drawings?.length) return;
  const next = Math.min(...state.drawings.map((item) => item.at + drawTtl(item))) - Date.now();
  if (!Number.isFinite(next)) return; // so tem coisa "para sempre" (modo administrador)
  drawExpireTimer = setTimeout(() => {
    setState((current) => ({ drawings: expireDrawings(current.drawings) }));
    scheduleDrawExpire();
  }, Math.max(200, next + 50));
}

function applyDraw(stream, from, op) {
  setState((current) => ({ drawings: applyDrawOp(current.drawings, { stream, from, op }) }));
  scheduleDrawExpire();
}

// Manda uma operacao de desenho (op: stroke, text, image, move, remove, clear) para todo mundo da sala.
export function sendDraw(streamId, rawOp) {
  if (state.phase !== "room" || !streamId) return false;
  // Modo administrador: o tempo na tela vai junto (quem transmite precisa da versao 2.18.0+ para respeitar).
  const ttl = rawOp && rawOp.ttl === undefined ? adminTtlMs(rawOp.op) : undefined;
  const op = cleanDrawOp(ttl === undefined ? rawOp : { ...rawOp, ttl });
  if (!op) return false;
  applyDraw(streamId, state.me, op);
  if (streamId === state.me) showOnMyScreen(state.me, op); // quem transmite desenhando na propria tela
  for (const member of state.members) {
    if (member.id !== state.me) signal(member.id, { kind: "draw", stream: streamId, ...op });
  }
  // Na primeira coisa nova, espera a resposta de quem transmite (mesmo esquema do apontar).
  if (streamId !== state.me && (op.op === "text" || op.op === "image" || (op.op === "stroke" && !drawAckAsked.has(op.id)))) {
    drawAckAsked.add(op.id);
    expectDrawAck(streamId);
  }
  return true;
}
const drawAckAsked = new Set();

function receiveDraw(from, data) {
  const stream = String(data?.stream || "");
  const op = cleanDrawOp(data);
  if (!stream || !op || from === state.me) return;
  applyDraw(stream, from, op);
  if (stream !== state.me) return;
  const result = showOnMyScreen(from, op);
  if (op.op === "text" || op.op === "image" || (op.op === "stroke" && !drawAcked.has(`${from}:${op.id}`))) {
    drawAcked.add(`${from}:${op.id}`);
    Promise.resolve(result).then((value) => signal(from, { kind: "ping-ack", for: "draw", stream, ok: Boolean(value?.ok), reason: value?.reason || "" }));
  }
}
const drawAcked = new Set();

// Desenha na tela de verdade de quem transmite (camada por cima dos apps), se ele deixou ligado.
function showOnMyScreen(from, op) {
  if (!pingOverlayEnabled()) return { ok: false, reason: "off" };
  if (!api()?.drawOverlay || !state.share) return { ok: false, reason: "no-app" };
  const member = memberById(from);
  const who = op.op === "clear" && from === state.me ? "*" : from; // quem transmite limpando = limpa tudo
  return Promise.resolve(api().drawOverlay({ sourceId: state.share.sourceId, from: who, color: memberColor(member), op }))
    .catch(() => ({ ok: false, reason: "error" }));
}

// Quem transmite: limpa tudo que desenharam na sua tela (no app de todo mundo e na sua tela de verdade).
export function clearMyScreenDrawings() {
  if (!state.share) return false;
  return sendDraw(state.me, { op: "clear" });
}

// ---------- tocar sons pelo soundboard de outra pessoa (so se ela deixar) ----------
// So vale enquanto VOCE esta transmitindo a tela e com o lapis ligado ("Desenhos na minha tela"): desligar o lapis
// tambem bloqueia os sons.
function remoteSoundsOpen() {
  return Boolean(state.share) && pingOverlayEnabled();
}
const remotePlayAt = new Map();

async function answerRemoteSoundList(from) {
  if (!remoteSoundsOpen()) { signal(from, { kind: "sb-list", off: true }); return; }
  try {
    const data = await getAPI("/api/state");
    const blocked = new Set(Array.isArray(data?.settings?.blockedSounds) ? data.settings.blockedSounds : []);
    const sounds = (data?.sounds || []).filter((sound) => !blocked.has(sound.id)).slice(0, 400)
      .map((sound) => ({ id: String(sound.id).slice(0, 64), name: String(sound.name || "").slice(0, 60) }));
    signal(from, { kind: "sb-list", sounds });
  } catch {
    signal(from, { kind: "sb-list", error: true });
  }
}

function receiveRemoteSoundList(from, data) {
  const entry = data?.off ? { off: true } : data?.error ? { error: true }
    : { sounds: (Array.isArray(data?.sounds) ? data.sounds : []).slice(0, 400).map((sound) => ({ id: String(sound?.id || "").slice(0, 64), name: String(sound?.name || "").slice(0, 60) })).filter((sound) => sound.id) };
  setState((current) => ({ remoteSounds: { ...(current.remoteSounds || {}), [from]: entry } }));
}

async function receiveRemotePlay(from, data) {
  if (!remoteSoundsOpen()) { signal(from, { kind: "sb-list", off: true }); return; }
  const now = Date.now();
  if (now - (remotePlayAt.get(from) || 0) < 700) return; // no maximo ~1 som por segundo de cada pessoa
  remotePlayAt.set(from, now);
  const id = String(data?.id || "").slice(0, 64);
  if (!id) return;
  try {
    await postAPI("/api/sounds/play", { id });
  } catch {}
}

async function receiveRemoteStop(from) {
  if (!remoteSoundsOpen()) return;
  try { await postAPI("/api/sounds/stop", {}); } catch {}
}

export function requestRemoteSounds(memberId) {
  if (!memberId || memberId === state.me) return;
  setState((current) => ({ remoteSounds: { ...(current.remoteSounds || {}), [memberId]: { loading: true } } }));
  signal(memberId, { kind: "sb-list-req" });
}
export function playRemoteSound(memberId, sound) {
  if (memberId && sound?.id) signal(memberId, { kind: "sb-play", id: sound.id, name: sound.name });
}
export function stopRemoteSounds(memberId) {
  if (memberId) signal(memberId, { kind: "sb-stop" });
}

// Um som do MEU soundboard tocando no PC de quem transmite (pela camada da tela; o Limpar dele para).
export async function sendSoundToScreen(streamId, sound, call, vol = 0.8) {
  if (!sound?.path) throw new Error("Esse som não tem arquivo.");
  let filePath = sound.path;
  try {
    const prepared = await call("/api/sounds/chat-export", { id: sound.id });
    if (prepared?.path) filePath = prepared.path;
  } catch {}
  const src = await readSoundFile(filePath, Math.floor(MAX_AUDIO_CHARS * 0.74));
  if (!sendDraw(streamId, { op: "sound", id: Math.random().toString(36).slice(2, 10), x: 0.5, y: 0.5, src, vol, name: sound.name || "" })) {
    throw new Error("Não deu para mandar o som.");
  }
}

// Mostrar as apontadas na tela de verdade (ligado por padrao; o menu da sua tela desliga).
const PING_OVERLAY_KEY = "vozlab.pingOverlay";
export function pingOverlayEnabled() {
  try { return localStorage.getItem(PING_OVERLAY_KEY) !== "off"; } catch { return true; }
}
export function setPingOverlayEnabled(on) {
  try { localStorage.setItem(PING_OVERLAY_KEY, on ? "on" : "off"); } catch {}
  setState({});
  if (!on) api()?.drawOverlay?.({ hide: true }); // desligou: some na hora o que ja estava na tela
}

const MEMBER_COLORS = ["#7c5cff", "#ff6b9d", "#2ec4b6", "#ff9f1c", "#4d96ff", "#e056fd", "#6ab04c", "#f0932b"];
function memberColor(member) {
  let hash = 0;
  for (const char of String(member?.id || "")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return MEMBER_COLORS[hash % MEMBER_COLORS.length];
}

// Notificacao bonitinha: titulo, texto e a foto de quem mandou (quando for PNG/JPG).
function notice(member, title, body) {
  const avatar = member?.profile?.avatar;
  return { title, body, icon: typeof avatar === "string" && /^data:image\/(png|jpe?g|webp)/.test(avatar) ? avatar : "" };
}

// Quem assiste: pede a tela de alguem que esta ao vivo.
export async function watch(memberId) {
  const member = memberById(memberId);
  if (!member?.live || memberId === state.me || incoming.has(memberId)) return;
  wantToWatch.add(member.clientId);
  const pc = new RTCPeerConnection({ iceServers: [] });
  const videoTransceiver = pc.addTransceiver("video", { direction: "recvonly" });
  const audioTransceiver = pc.addTransceiver("audio", { direction: "recvonly" });
  preferH264(videoTransceiver);
  // Uma folga pequena (150 ms) no video recebido, como o Discord: um pacote atrasado (jogo pesado, Wi-Fi, Radmin)
  // vira um atraso imperceptivel em vez de uma travada.
  for (const receiver of [videoTransceiver.receiver, audioTransceiver.receiver]) {
    try { if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 150; } catch {}
  }
  const stream = new MediaStream();
  const peer = { pc, pendingIce: [], bytes: { value: 0, at: 0, lost: 0, received: 0, freezes: 0 }, clientId: member.clientId };
  incoming.set(memberId, peer);
  patchStream(memberId, { status: "connecting", stream, stats: null, hasAudio: false, quality: getWatchQuality(member.clientId) });
  pc.ontrack = (event) => {
    if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
    if (event.track.kind === "audio") patchStream(memberId, { hasAudio: true });
  };
  pc.onicecandidate = (event) => { if (event.candidate) signal(memberId, { kind: "ice", to: "sharer", candidate: event.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => {
    if (incoming.get(memberId) !== peer) return;
    if (pc.connectionState === "connected") {
      watchRetries.delete(member.clientId);
      patchStream(memberId, { status: "live", unstable: false });
    }
    // Oscilou (pacotes parados por alguns segundos): avisa, mas o WebRTC costuma voltar sozinho.
    if (pc.connectionState === "disconnected") patchStream(memberId, { unstable: true });
    if (pc.connectionState === "failed") retryWatch(memberId, member.clientId);
  };
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    signal(memberId, { kind: "offer", sdp: tuneOpus(pc.localDescription.sdp), quality: getWatchQuality(member.clientId) });
  } catch {
    closeIncoming(memberId, "Não deu para abrir essa tela.");
  }
  if (!state.focus) setFocus(memberId);
  ensureStats();
}

// A conexao com a tela caiu de vez (Radmin caiu por um instante, Wi-Fi...): tenta abrir de novo sozinho algumas
// vezes antes de mostrar o erro.
function retryWatch(memberId, clientId) {
  const tries = (watchRetries.get(clientId) || 0) + 1;
  const wasFocus = state.focus === memberId;
  if (tries > MAX_WATCH_RETRIES) {
    watchRetries.delete(clientId);
    closeIncoming(memberId, "A conexão com essa tela caiu e não voltou. Confira o Radmin e clique em Assistir de novo.");
    return;
  }
  watchRetries.set(clientId, tries);
  const peer = incoming.get(memberId);
  incoming.delete(memberId);
  try { peer?.pc.close(); } catch {}
  patchStream(memberId, { status: "reconnecting", stream: null, stats: null });
  setTimeout(() => {
    const member = memberById(memberId);
    if (!member?.live || !wantToWatch.has(clientId) || incoming.has(memberId)) {
      if (!incoming.has(memberId)) patchStream(memberId, null);
      return;
    }
    watch(memberId).then(() => { if (wasFocus) setFocus(memberId); });
  }, 1200 * tries);
}

export function unwatch(memberId) {
  const member = memberById(memberId);
  if (member) {
    wantToWatch.delete(member.clientId);
    watchRetries.delete(member.clientId);
  }
  if (incoming.has(memberId)) signal(memberId, { kind: "stop" });
  closeIncoming(memberId);
}

function closeIncoming(memberId, error = "") {
  const peer = incoming.get(memberId);
  incoming.delete(memberId);
  if (peer) {
    try { peer.pc.close(); } catch {}
    state.streams[memberId]?.stream?.getTracks().forEach((track) => track.stop());
  }
  if (error) patchStream(memberId, { status: "error", error, stream: null });
  else if (state.streams[memberId]) patchStream(memberId, null);
  if (state.focus === memberId && !error) {
    const nextFocus = Object.keys(state.streams).find((id) => id !== memberId) || "";
    setState({ focus: nextFocus });
  }
}

function rewatchAfterReconnect() {
  for (const member of state.members) {
    if (member.live && member.id !== state.me && wantToWatch.has(member.clientId)) watch(member.id);
  }
}

// Quem compartilha: responde quem pediu para assistir.
async function answerWatcher(from, data) {
  const share = state.share;
  if (!share) {
    signal(from, { kind: "ended" });
    return;
  }
  closeOutgoing(from, { notify: false });
  if (outgoing.size >= MAX_WATCHERS) {
    signal(from, { kind: "busy", reason: `Essa tela já tem ${MAX_WATCHERS} pessoas assistindo.` });
    return;
  }
  const pc = new RTCPeerConnection({ iceServers: [] });
  const minLevel = data.quality === "low" ? LOW_QUALITY_LEVEL : 0;
  const peer = { pc, videoSender: null, audioSender: null, pendingIce: [], level: minLevel, minLevel, badFor: 0, goodFor: 0 };
  outgoing.set(from, peer);
  pc.onicecandidate = (event) => { if (event.candidate) signal(from, { kind: "ice", to: "watcher", candidate: event.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => {
    if (outgoing.get(from) !== peer) return;
    if (pc.connectionState === "failed" || pc.connectionState === "closed") closeOutgoing(from, { notify: false });
    syncWatchers();
  };
  try {
    await pc.setRemoteDescription({ type: "offer", sdp: tuneOpus(data.sdp) });
    await flushIce(peer);
    const video = share.stream.getVideoTracks()[0] || null;
    const audio = share.stream.getAudioTracks()[0] || null;
    for (const transceiver of pc.getTransceivers()) {
      const kind = transceiver.receiver?.track?.kind;
      if (kind === "video") {
        await transceiver.sender.replaceTrack(video);
        transceiver.direction = "sendonly";
        // Video e som no MESMO grupo (msid): so assim quem assiste sincroniza a boca com a imagem. Sem isso cada um
        // tocava no seu tempo e o som chegava antes/depois da tela.
        try { transceiver.sender.setStreams?.(share.stream); } catch {}
        peer.videoSender = transceiver.sender;
      } else if (kind === "audio") {
        // Mesmo sem som agora, o canal fica pronto: ligar o som depois nao precisa reconectar.
        await transceiver.sender.replaceTrack(audio);
        transceiver.direction = "sendonly";
        try { transceiver.sender.setStreams?.(share.stream); } catch {}
        peer.audioSender = transceiver.sender;
      }
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    signal(from, { kind: "answer", sdp: tuneOpus(pc.localDescription.sdp) });
    await applyEncoding(peer.videoSender, streamPreset(share.resolution, share.fps), peer.level);
    await applyAudioEncoding(peer.audioSender);
  } catch {
    closeOutgoing(from);
    return;
  }
  syncWatchers();
}

function closeOutgoing(memberId, { notify = true } = {}) {
  const peer = outgoing.get(memberId);
  if (!peer) return;
  outgoing.delete(memberId);
  if (notify) signal(memberId, { kind: "ended" });
  try { peer.pc.close(); } catch {}
  syncWatchers();
}

function syncWatchers() {
  const ids = [...outgoing.entries()].filter(([, peer]) => peer.pc.connectionState === "connected").map(([id]) => id);
  if (ids.join() !== state.watchers.join()) {
    const shareChanged = watcherShare(ids.length) !== watcherShare(state.watchers.length);
    setState({ watchers: ids });
    if (shareChanged && state.share) {
      const preset = streamPreset(state.share.resolution, state.share.fps);
      for (const peer of outgoing.values()) applyEncoding(peer.videoSender, preset, peer.level);
    }
    // Todo mundo na sala ve quem esta assistindo cada tela (igual ao Discord).
    if (state.share) announceShare();
  }
}

function closeAllPeers() {
  for (const id of [...outgoing.keys()]) closeOutgoing(id, { notify: false });
  for (const id of [...incoming.keys()]) {
    const peer = incoming.get(id);
    incoming.delete(id);
    try { peer.pc.close(); } catch {}
  }
}

// Degraus da qualidade automatica (conexao ruim): menos dados por segundo, depois menos resolucao, depois menos FPS.
export const ADAPT_LEVELS = [
  { bitrate: 1, scale: 1, fps: 1 },
  { bitrate: 0.6, scale: 1, fps: 1 },
  { bitrate: 0.4, scale: 1.5, fps: 0.75 },
  { bitrate: 0.25, scale: 2, fps: 0.5 }
];

// Cada pessoa assistindo recebe uma copia propria do video (vai direto do seu PC, sem servidor no meio), entao o
// upload soma. Com mais gente o teto de cada um cai um pouco para nao estourar a internet de quem transmite.
export function watcherShare(watchers = 1) {
  if (watchers >= 5) return 0.65;
  if (watchers >= 3) return 0.8;
  return 1;
}

export function adaptedEncoding(preset, level = 0, watchers = 1) {
  const step = ADAPT_LEVELS[Math.max(0, Math.min(ADAPT_LEVELS.length - 1, level))];
  return {
    maxBitrate: Math.round(preset.bitrate * step.bitrate * watcherShare(watchers)),
    scaleResolutionDownBy: step.scale,
    maxFramerate: Math.max(15, Math.round(preset.fps * step.fps))
  };
}

async function applyEncoding(sender, preset = streamPreset(), level = 0) {
  if (!sender) return;
  try {
    const params = sender.getParameters();
    params.encodings = params.encodings?.length ? params.encodings : [{}];
    Object.assign(params.encodings[0], adaptedEncoding(preset, level, outgoing.size));
    params.degradationPreference = preset.fps >= 60 ? "maintain-framerate" : "balanced";
    await sender.setParameters(params);
  } catch {}
}

// O som passa na frente do video quando a rede aperta: imagem pior e aceitavel, som picotando nao.
async function applyAudioEncoding(sender) {
  if (!sender) return;
  try {
    const params = sender.getParameters();
    params.encodings = params.encodings?.length ? params.encodings : [{}];
    params.encodings[0].maxBitrate = 128000;
    params.encodings[0].priority = "high";
    params.encodings[0].networkPriority = "high";
    await sender.setParameters(params);
  } catch {}
}

// Decide o proximo degrau olhando perda de pacotes e ping de quem assiste. Desce rapido (3 s ruins) e sobe devagar
// (10 s bons), para nao ficar sobe-e-desce.
export function nextAdaptLevel(peer, { lost = 0, rttMs = 0 } = {}) {
  const bad = lost >= 0.06 || rttMs >= 350;
  const good = lost < 0.02 && rttMs < 200;
  peer.badFor = bad ? (peer.badFor || 0) + 1 : 0;
  peer.goodFor = good ? (peer.goodFor || 0) + 1 : 0;
  const floor = peer.minLevel || 0;
  let level = Math.max(floor, peer.level || 0);
  if (peer.badFor >= 3 && level < ADAPT_LEVELS.length - 1) {
    level += 1;
    peer.badFor = 0;
  } else if (peer.goodFor >= 10 && level > floor) {
    level -= 1;
    peer.goodFor = 0;
  }
  return level;
}

async function adaptWatcher(peer, memberId = "") {
  if (!peer.videoSender || peer.pc.connectionState !== "connected" || !state.share) return;
  const report = await peer.pc.getStats();
  let lost = 0;
  let rttMs = 0;
  let sent = null;
  let upKbps = 0;
  report.forEach((item) => {
    if (item.type === "outbound-rtp" && item.kind === "video") {
      const kind = encoderKind(item);
      if (kind) peer.encoder = kind;
      sent = item;
    }
    if (item.type === "remote-inbound-rtp" && item.kind === "video") {
      lost = Math.max(lost, Number(item.fractionLost) || 0);
      if (item.roundTripTime != null) rttMs = Math.max(rttMs, item.roundTripTime * 1000);
    }
    if (item.type === "candidate-pair" && (item.nominated || item.selected) && item.state === "succeeded") {
      if (item.currentRoundTripTime != null) rttMs = Math.max(rttMs, item.currentRoundTripTime * 1000);
      if (item.availableOutgoingBitrate) upKbps = Math.round(item.availableOutgoingBitrate / 1000);
    }
  });
  const level = nextAdaptLevel(peer, { lost, rttMs });
  if (level !== peer.level) {
    peer.level = level;
    await applyEncoding(peer.videoSender, streamPreset(state.share.resolution, state.share.fps), level);
  }
  // O que segura o video deste lado: "cpu" (o PC nao da conta de codificar), "bandwidth" (a internet de envio) ou nada.
  peer.limit = ["cpu", "bandwidth"].includes(sent?.qualityLimitationReason) ? sent.qualityLimitationReason : "";
  // Conta para quem assiste como o video sai daqui, para ele saber se o problema e a rede, este PC ou o PC dele.
  // A cada 2 s e bem pequeno; versoes antigas ignoram.
  peer.statsTick = (peer.statsTick || 0) + 1;
  if (memberId && peer.statsTick % 2 === 0) {
    signal(memberId, {
      kind: "share-stats",
      fps: Math.round(sent?.framesPerSecond || 0),
      target: state.share.fps,
      limit: peer.limit,
      upKbps,
      level: peer.level || 0,
      enc: peer.encoder || ""
    });
  }
}

// Quem assiste: guarda o que quem transmite contou (ver adaptWatcher).
function receiveShareStats(from, data) {
  const peer = incoming.get(from);
  if (!peer) return;
  const num = (value, max) => Math.max(0, Math.min(max, Math.round(Number(value) || 0)));
  peer.src = {
    fps: num(data?.fps, 240),
    target: num(data?.target, 240),
    limit: ["cpu", "bandwidth"].includes(data?.limit) ? data.limit : "",
    upKbps: num(data?.upKbps, 1_000_000),
    level: num(data?.level, ADAPT_LEVELS.length - 1),
    enc: data?.enc === "cpu" || data?.enc === "gpu" ? data.enc : "",
    at: Date.now()
  };
}

// Por que a tela de alguem esta travando? Junta o que este PC mede (perda, ping, quadros que chegam e que sao
// mostrados) com o que o PC de quem transmite contou (src). Devolve "net" (internet/Radmin entre voces), "sharer"
// (o PC de quem transmite), "me" (este PC) ou "ok".
export function diagnoseShare(stats) {
  if (!stats) return "ok";
  const src = stats.src || null;
  const netBad = stats.lossPct >= 3 || (stats.pingMs != null && stats.pingMs >= 250);
  if (netBad || src?.limit === "bandwidth" || (src?.level || 0) > 0) return "net";
  if (src?.limit === "cpu") return "sharer";
  // Chegam quadros, mas este PC nao mostra todos (decodificar/desenhar).
  if (stats.dropPct >= 15) return "me";
  if (src && src.fps >= 15 && stats.fps < src.fps * 0.6) return "me";
  if (stats.froze) return "net";
  return "ok";
}

export function diagnoseText(cause, stats, name = "quem transmite") {
  const src = stats?.src || null;
  const up = src?.upKbps ? ` A internet de envio do ${name} aguenta ~${(src.upKbps / 1000).toFixed(1).replace(".", ",")} Mbps agora.` : "";
  switch (cause) {
    case "net": {
      const parts = [];
      if (stats?.lossPct >= 1) parts.push(`${stats.lossPct}% dos pacotes se perdem`);
      if (stats?.pingMs != null && stats.pingMs >= 150) parts.push(`ping ${stats.pingMs} ms`);
      if (src?.limit === "bandwidth") parts.push(`a internet de envio do ${name} está no limite`);
      return `Travando pela INTERNET (ou Radmin) entre vocês${parts.length ? `: ${parts.join(", ")}` : ""}. Não é o app nem o PC.${up}`;
    }
    case "sharer":
      return `A internet está boa, mas o PC do ${name} não está dando conta de codificar o vídeo (processador${src?.enc === "cpu" ? ", sem usar a placa de vídeo" : ""}). Baixar a resolução ou os fps da transmissão ajuda.`;
    case "me":
      return `A internet e o PC do ${name} estão bem: é este PC que não está dando conta de mostrar o vídeo (${stats?.fps || 0} fps aqui${src?.fps ? ` de ${src.fps} enviados` : ""}).`;
    default:
      return `Tudo certo: internet e PCs dando conta.${up}`;
  }
}

const MIN_CAPTURE_FPS = 5;
// Previa da propria tela: quem transmite ja esta vendo a tela de verdade, entao a previa so precisa mostrar que esta
// funcionando. Antes era a captura inteira (1080p/1440p a 60 fps) desenhada na janela do VozLab, que continua
// desenhando mesmo atras do jogo: mais trabalho para a placa de video no meio da partida.
export const OWN_PREVIEW = { width: 960, height: 540, fps: 10 };

// Mesmo formato da tela (senao as marcacoes na previa caem no lugar errado), so que menor e com menos quadros.
export function previewConstraints({ width = 0, height = 0 } = {}) {
  const frameRate = { max: OWN_PREVIEW.fps };
  if (!(width > 0 && height > 0)) return { width: { max: OWN_PREVIEW.width }, height: { max: OWN_PREVIEW.height }, frameRate };
  const scale = Math.min(1, OWN_PREVIEW.width / width, OWN_PREVIEW.height / height);
  return { width: { ideal: Math.round(width * scale) }, height: { ideal: Math.round(height * scale) }, frameRate };
}

export async function makeOwnPreview(track) {
  if (!track?.clone) return null;
  const preview = track.clone();
  try {
    await preview.applyConstraints(previewConstraints(track.getSettings?.() || {}));
  } catch {}
  return new MediaStream([preview]);
}

// Quem esta codificando o video: placa de video (leve) ou processador (pesa no jogo). Vem do getStats de quem envia.
export function encoderKind(rtp) {
  if (!rtp) return "";
  if (rtp.powerEfficientEncoder === true) return "gpu";
  const name = String(rtp.encoderImplementation || "");
  if (!name || /unknown/i.test(name)) return "";
  if (/openh264|libvpx|libaom|dav1d|software/i.test(name)) return "cpu";
  if (/mediafoundation|nvenc|amf|qsv|external|accelerat|hardware|d3d/i.test(name)) return "gpu";
  return rtp.powerEfficientEncoder === false ? "cpu" : "";
}

async function captureVideo(sourceId, preset) {
  const video = {
    mandatory: {
      chromeMediaSource: "desktop",
      chromeMediaSourceId: sourceId,
      maxWidth: preset.width,
      maxHeight: preset.height,
      maxFrameRate: preset.fps,
      // Minimo baixo: com a tela parada o Chromium repetia o mesmo quadro 15x por segundo so para cumprir o minimo, e
      // cada repeticao era codificada de novo para cada pessoa assistindo. 5 por segundo basta para quem entra agora.
      minFrameRate: Math.min(MIN_CAPTURE_FPS, preset.fps)
    }
  };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
  } catch {
    throw new Error("Não consegui capturar essa tela. Escolha outra ou tente de novo.");
  }
  const track = stream.getVideoTracks()[0];
  if (track) track.contentHint = preset.fps >= 60 ? "motion" : "detail";
  return stream;
}

// Recebe o PCM do VozLabAudioTap (processo principal) e vira uma faixa de audio para o WebRTC.
const TAP_WORKLET = `
class VozLabTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 48000 * 2;
    this.buf = new Float32Array(this.size);
    this.r = 0; this.w = 0; this.n = 0; this.primed = false;
    this.port.onmessage = (event) => {
      const samples = new Int16Array(event.data);
      for (let i = 0; i < samples.length; i++) {
        this.buf[this.w] = samples[i] / 32768;
        this.w = (this.w + 1) % this.size;
        if (this.n < this.size) this.n++; else this.r = (this.r + 1) % this.size;
      }
      // Guarda no maximo 120 ms (antes 250 ms): o som nao fica atras da imagem.
      const tooMuch = 48000 * 2 * 0.12;
      if (this.n > tooMuch) {
        let drop = this.n - Math.round(48000 * 2 * 0.04);
        drop -= drop % 2;
        this.r = (this.r + drop) % this.size;
        this.n -= drop;
      }
    };
  }
  process(_inputs, outputs) {
    const left = outputs[0][0];
    const right = outputs[0][1] || left;
    if (!this.primed) {
      if (this.n >= 48000 * 2 * 0.04) this.primed = true;
      else { left.fill(0); right.fill(0); return true; }
    }
    for (let i = 0; i < left.length; i++) {
      if (this.n >= 2) {
        left[i] = this.buf[this.r]; this.r = (this.r + 1) % this.size;
        right[i] = this.buf[this.r]; this.r = (this.r + 1) % this.size;
        this.n -= 2;
      } else {
        left[i] = 0; right[i] = 0; this.primed = false;
      }
    }
    return true;
  }
}
registerProcessor("vozlab-tap", VozLabTap);
`;

let tapSession = null;

function stopTapAudio() {
  const session = tapSession;
  tapSession = null;
  if (!session) return;
  session.removeData?.();
  session.removeEvent?.();
  try { session.track?.stop(); } catch {}
  try { session.ctx.close(); } catch {}
  api()?.audioStop?.();
}

async function startTapAudio(mode, sourceId) {
  stopTapAudio();
  if (!api()?.audioStart) return { track: null, reason: "O som separado só funciona no app instalado." };
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
  const moduleUrl = URL.createObjectURL(new Blob([TAP_WORKLET], { type: "application/javascript" }));
  try {
    await ctx.audioWorklet.addModule(moduleUrl);
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
  const node = new AudioWorkletNode(ctx, "vozlab-tap", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
  const dest = ctx.createMediaStreamDestination();
  node.connect(dest);
  const session = { ctx, node, track: dest.stream.getAudioTracks()[0], leftover: null };
  let settle;
  const outcome = new Promise((resolve) => { settle = resolve; });
  session.removeData = api().onAudioData((chunk) => {
    let bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (session.leftover) {
      const joined = new Uint8Array(session.leftover.length + bytes.length);
      joined.set(session.leftover);
      joined.set(bytes, session.leftover.length);
      bytes = joined;
      session.leftover = null;
    }
    const even = bytes.length - (bytes.length % 2);
    if (even < bytes.length) session.leftover = bytes.slice(even);
    if (!even) return;
    const copy = bytes.slice(0, even).buffer;
    node.port.postMessage(copy, [copy]);
  });
  session.removeEvent = api().onAudioEvent((message) => {
    if (!message) return;
    if (message.type === "ready") settle({ ok: true });
    else if (message.type === "error") settle({ ok: false, reason: message.message || "Não deu para pegar o som." });
    else if (message.type === "sources") {
      session.sources = message.names || [];
      if (state.share && tapSession === session) setState({ share: { ...state.share, audioSources: session.sources } });
    }
    else if (message.type === "exit" && tapSession === session) {
      settle({ ok: false, reason: "O ajudante de som fechou." });
      if (state.share?.hasAudio) systemNotice("O som da sua transmissão parou. Troque a tela para tentar de novo.");
    }
  });
  tapSession = session;
  const started = await api().audioStart({ mode, sourceId });
  if (!started?.ok) {
    stopTapAudio();
    return { track: null, reason: started?.reason || "Não deu para pegar o som." };
  }
  const result = await Promise.race([outcome, sleep(4000).then(() => ({ ok: true }))]);
  if (!result.ok) {
    stopTapAudio();
    return { track: null, reason: result.reason };
  }
  return { track: session.track };
}

function announceShare() {
  const share = state.share;
  send({ t: "state", live: share ? { title: share.sourceName, quality: share.label, audio: share.hasAudio, viewers: state.watchers.slice(0, MAX_WATCHERS) } : null });
}

function watchTrackEnd(stream) {
  stream.getVideoTracks()[0]?.addEventListener("ended", () => {
    if (state.share?.stream === stream) stopShare({ reason: "A janela que você estava compartilhando foi fechada." });
  });
}

// Compartilhar a tela na sala (ou trocar a tela/qualidade/som sem derrubar quem esta assistindo).
// audioMode: "none" | "app" (so o app da janela) | "system" (PC inteiro). Discord e VozLab nunca vao junto.
export async function startShare({ sourceId, sourceName, isScreen = true, resolution = "1080", fps = 30, audioMode = "none" }) {
  if (state.phase !== "room") throw new Error("Entre numa sala primeiro.");
  const preset = streamPreset(resolution, fps);
  const mode = audioMode === "app" && isScreen ? "system" : AUDIO_MODES[audioMode] ? audioMode : "none";
  const videoStream = await captureVideo(sourceId, preset);
  if (state.phase !== "room") {
    videoStream.getTracks().forEach((track) => track.stop());
    return;
  }
  let audio = null;
  let audioProblem = "";
  if (mode !== "none") {
    const tap = await startTapAudio(mode, sourceId);
    audio = tap.track;
    audioProblem = tap.reason || "";
  } else {
    stopTapAudio();
  }
  const video = videoStream.getVideoTracks()[0] || null;
  const stream = new MediaStream([video, ...(audio ? [audio] : [])].filter(Boolean));
  const preview = await makeOwnPreview(video);
  const old = state.share?.stream;
  const oldPreview = state.share?.preview;
  for (const peer of outgoing.values()) {
    try { await peer.videoSender?.replaceTrack(video); } catch {}
    try { await peer.audioSender?.replaceTrack(audio); } catch {}
    await applyEncoding(peer.videoSender, preset, peer.level);
  }
  watchTrackEnd(stream);
  old?.getVideoTracks().forEach((track) => track.stop());
  oldPreview?.getTracks().forEach((track) => track.stop());
  saveHostPrefs({ resolution: preset.resolution, fps: preset.fps, audioMode: mode === "system" && audioMode === "app" ? "app" : mode, lastSourceId: sourceId });
  setState({
    share: {
      stream, preview, sourceId, sourceName, isScreen, resolution: preset.resolution, fps: preset.fps, label: preset.label,
      audioMode: mode, hasAudio: Boolean(audio), audioSources: audio ? tapSession?.sources || [] : []
    }
  });
  announceShare();
  if (audioProblem) systemNotice(`${audioProblem} Compartilhando só a imagem.`);
  ensureStats();
}

export async function stopShare({ silent = false, reason = "" } = {}) {
  const share = state.share;
  if (!share) return;
  for (const id of [...outgoing.keys()]) closeOutgoing(id, { notify: true });
  stopTapAudio();
  share.stream.getTracks().forEach((track) => track.stop());
  share.preview?.getTracks().forEach((track) => track.stop());
  api()?.drawOverlay?.({ hide: true });
  setState((current) => ({ share: null, watchers: [], drawings: (current.drawings || []).filter((item) => item.stream !== state.me), ...(reason ? { error: reason } : {}) }));
  if (!silent) announceShare();
}

// ---------- estatisticas ----------
async function readStats(pc, bytes) {
  const report = await pc.getStats();
  let rtp = null;
  let pair = null;
  report.forEach((item) => {
    if (item.type === "inbound-rtp" && item.kind === "video") rtp = item;
    if (item.type === "candidate-pair" && (item.nominated || item.selected) && item.state === "succeeded") pair = item;
  });
  if (!rtp) return null;
  const now = performance.now();
  const kbps = bytes.at && rtp.bytesReceived >= bytes.value ? Math.round(((rtp.bytesReceived - bytes.value) * 8) / (now - bytes.at)) : 0;
  const lostNow = Math.max(0, (rtp.packetsLost || 0) - (bytes.lost || 0));
  const receivedNow = Math.max(0, (rtp.packetsReceived || 0) - (bytes.received || 0));
  const froze = bytes.at ? (rtp.freezeCount || 0) > (bytes.freezes || 0) : false;
  // Quadros que chegaram mas este PC jogou fora (nao deu tempo de decodificar/mostrar).
  const decodedNow = Math.max(0, (rtp.framesDecoded || 0) - (bytes.decoded || 0));
  const droppedNow = Math.max(0, (rtp.framesDropped || 0) - (bytes.dropped || 0));
  const dropPct = bytes.at && decodedNow + droppedNow >= 10 ? Math.round((droppedNow / (decodedNow + droppedNow)) * 100) : 0;
  bytes.decoded = rtp.framesDecoded || 0;
  bytes.dropped = rtp.framesDropped || 0;
  bytes.value = rtp.bytesReceived;
  bytes.at = now;
  bytes.lost = rtp.packetsLost || 0;
  bytes.received = rtp.packetsReceived || 0;
  bytes.freezes = rtp.freezeCount || 0;
  const lossPct = lostNow + receivedNow ? Math.round((lostNow / (lostNow + receivedNow)) * 1000) / 10 : 0;
  const pingMs = pair?.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null;
  return {
    fps: Math.round(rtp.framesPerSecond || 0),
    width: rtp.frameWidth || 0,
    height: rtp.frameHeight || 0,
    kbps,
    pingMs,
    lossPct,
    dropPct,
    froze,
    quality: connectionQuality({ lossPct, pingMs, froze })
  };
}

// "good" | "ok" | "bad": vira as barrinhas de sinal no canto da tela.
export function connectionQuality({ lossPct = 0, pingMs = null, froze = false } = {}) {
  if (lossPct >= 6 || (pingMs != null && pingMs >= 350) || froze) return "bad";
  if (lossPct >= 1.5 || (pingMs != null && pingMs >= 150)) return "ok";
  return "good";
}

function ensureStats() {
  if (statsTimer) return;
  statsTimer = setInterval(async () => {
    if (state.phase === "lobby") {
      clearInterval(statsTimer);
      statsTimer = null;
      return;
    }
    for (const [id, peer] of incoming) {
      try {
        const stats = await readStats(peer.pc, peer.bytes);
        if (stats) {
          if (peer.src && Date.now() - peer.src.at < 6000) stats.src = peer.src;
          // So troca o aviso depois de 3 leituras iguais (3 s), para nao ficar piscando.
          const now = diagnoseShare(stats);
          peer.causeRun = now === peer.causeNext ? (peer.causeRun || 0) + 1 : 1;
          peer.causeNext = now;
          if (peer.causeRun >= 3) peer.cause = now;
          stats.cause = peer.cause || "ok";
        }
        if (stats && incoming.get(id) === peer) patchStream(id, peer.pc.connectionState === "connected" ? { stats, status: "live" } : { stats });
      } catch {}
    }
    for (const [id, peer] of outgoing) {
      try { await adaptWatcher(peer, id); } catch {}
    }
    if (state.share) {
      const reduced = [...outgoing.values()].some((peer) => peer.level > (peer.minLevel || 0)); // "leve" pedido por quem assiste nao conta
      if (Boolean(state.share.reduced) !== reduced) setState({ share: { ...state.share, reduced } });
      const limits = [...outgoing.values()].map((peer) => peer.limit).filter(Boolean);
      const limit = limits.includes("cpu") ? "cpu" : limits[0] || "";
      if ((state.share.limit || "") !== limit) setState({ share: { ...state.share, limit } });
      const kinds = [...outgoing.values()].map((peer) => peer.encoder).filter(Boolean);
      const encoder = kinds.includes("cpu") ? "cpu" : kinds[0] || "";
      if (encoder && state.share.encoder !== encoder) {
        setState({ share: { ...state.share, encoder } });
        if (encoder === "cpu") console.warn("[VozLab] O video da transmissao esta sendo codificado pelo processador.");
      }
    }
    syncWatchers();
  }, 1000);
}

// ---------- atalho global e menu da bandeja ----------
async function toggleShareFromShortcut() {
  try {
    if (state.share) {
      await stopShare();
      api()?.notify?.("Você parou de compartilhar a tela.");
      return;
    }
    if (state.phase === "lobby") await enterRoom(DEFAULT_ROOM);
    if (state.phase !== "room") return;
    const prefs = readHostPrefs();
    const sources = await listScreenSources();
    const source = sources.find((item) => item.id === prefs.lastSourceId) || sources.find((item) => item.isScreen) || sources[0];
    if (!source) throw new Error("Não achei nenhuma tela para compartilhar.");
    await startShare({ sourceId: source.id, sourceName: source.name, isScreen: source.isScreen, resolution: prefs.resolution, fps: prefs.fps, audioMode: source.isScreen && prefs.audioMode === "app" ? "system" : prefs.audioMode });
    api()?.notify?.(`Ao vivo na ${state.room?.name}: ${source.name}.`);
  } catch (error) {
    setState({ error: error.message });
    api()?.notify?.(error.message);
  }
}

function runCommand(command) {
  if (!command?.type) return;
  if (command.type === "toggle") toggleShareFromShortcut();
  else if (command.type === "stop-share") stopShare();
  else if (command.type === "leave") leaveRoom();
}

let bridgeInstalled = false;
export function installScreenShareBridge() {
  if (bridgeInstalled || !api()?.onCommand) return () => {};
  bridgeInstalled = true;
  const remove = api().onCommand(runCommand);
  api().takeCommand?.().then(runCommand).catch(() => {});
  return () => {
    bridgeInstalled = false;
    remove?.();
  };
}
