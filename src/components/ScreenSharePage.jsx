import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Monitor, AppWindow, Broadcast, Copy, ArrowClockwise, X, CornersOut, SignOut, Lock, WifiHigh, WifiSlash, Trash,
  Info, StopCircle, SpeakerHigh, SpeakerSlash, SpeakerSimpleHigh, ArrowsLeftRight, Question, CaretDown, ArrowSquareOut,
  Users, Crown, Hash, PaperPlaneRight, Plus, Eye, EyeSlash, Screencast, ChatsCircle, UsersThree, SignIn,
  Play, Stop, Check, DownloadSimple, MusicNotes, MagnifyingGlass, ImageSquare, PlusCircle, Microphone, FileAudio,
  PictureInPicture, UserCircle, Crosshair, Smiley, ChatCircleDots, Gauge, ArrowBendUpLeft, MagnifyingGlassMinus,
  MagnifyingGlassPlus, PencilSimple, CaretLeft, CaretRight,
  Waveform, PencilSimpleSlash, Eraser, TextT, Scribble, ArrowUpRight, Sticker, Record
} from "@phosphor-icons/react";
import { ProfileCard, ProfilePhoto } from "./ProfileCard";
import { ChatVideoPlayer } from "./ChatVideoPlayer";
import { useDetailMode } from "../detailMode";
import {
  RESOLUTIONS, FRAME_RATES, MAX_VOICE_SECONDS, DEFAULT_ROOM, useScreenShare, isScreenShareAvailable, listScreenSources, listAddresses, enterRoom,
  leaveRoom, createRoomId, startDiscovery, stopDiscovery, probeRoom, readRecentHosts, forgetRecentHost, readHostPrefs,
  saveHostPrefs, startShare, stopShare, watch, unwatch, setFocus, sendChat, setChatVisible, kickMember, readVolume,
  saveVolume, clearScreenShareError, installScreenShareBridge, REACTIONS, react, sendImage, sendSound, saveSoundToDisk,
  saveImageToDisk, sendAudioBlob, sendPing, setWatchQuality, deleteChat, myClientId, myName, mentionsName,
  pingOverlayEnabled, setPingOverlayEnabled, sendMediaFile, editChat, sendDraw, clearMyScreenDrawings, diagnoseText,
  requestRemoteSounds, playRemoteSound, stopRemoteSounds, sendSoundToScreen
} from "../screenShare";
import { getAPI, postAPI } from "../apiClient.js";
import { simplifyPoints, MAX_IMAGE_CHARS, MAX_GIF_CHARS, STICKERS, FX_IN_PLACE } from "../drawOps.js";
import { useAdmin, getAdmin, FX_CHOICES, TTL_CHOICES, setAdminTtl, setAdminPref, adminImagePlacements, saveAdminSpot, removeAdminSpot, SPOTS, SIZE_CHOICES, TROLL_CHOICES } from "../adminMode.js";

const RADMIN_URL = "https://www.radmin-vpn.com/br/";
const AVATAR_COLORS = ["#7c5cff", "#ff6b9d", "#2ec4b6", "#ff9f1c", "#4d96ff", "#e056fd", "#6ab04c", "#f0932b"];

function avatarColor(seed) {
  let hash = 0;
  for (const char of String(seed || "")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function Avatar({ name, seed, size = 32, live = false, profile = null }) {
  if (profile) return <ProfilePhoto image={profile.avatar} position={profile.avatarPosition} crop={profile.avatarCrop} name={name} color={profile.color} size={size} live={live} />;
  return (
    <span className={`rmAvatar ${live ? "live" : ""}`} style={{ width: size, height: size, background: avatarColor(seed || name), fontSize: size * 0.42 }}>
      {String(name || "?").trim().charAt(0).toUpperCase()}
    </span>
  );
}

function copy(text, setToast) {
  const done = () => setToast?.("Copiado!");
  if (window.micfudiddo?.copyText) window.micfudiddo.copyText(text).then(done).catch(() => {});
  else navigator.clipboard?.writeText(text).then(done).catch(() => {});
}

function openRadmin() {
  if (window.micfudiddo?.openExternal) window.micfudiddo.openExternal(RADMIN_URL);
  else window.open(RADMIN_URL, "_blank", "noopener");
}

function VideoView({ stream, muted = true, volume = 1, className = "", onDoubleClick, style }) {
  const ref = useRef(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (video.srcObject !== stream) video.srcObject = stream || null;
    if (stream) video.play?.().catch(() => {});
  }, [stream]);
  useEffect(() => {
    if (ref.current) ref.current.volume = Math.min(1, Math.max(0, volume));
  }, [volume]);
  return <video ref={ref} className={className} style={style} autoPlay playsInline muted={muted} onDoubleClick={onDoubleClick} />;
}

// Converte um clique em coordenadas 0..1 da IMAGEM (o video fica com faixas pretas quando o formato nao bate).
function videoContentBox(video) {
  if (!video) return null;
  const rect = video.getBoundingClientRect();
  const vw = video.videoWidth || rect.width;
  const vh = video.videoHeight || rect.height;
  if (!vw || !vh || !rect.width || !rect.height) return null;
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const width = vw * scale;
  const height = vh * scale;
  return { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height, rect };
}

// Retangulo arrastado (pontos 0..1 da imagem, presos dentro dela) -> centro + tamanho.
function videoArea(tile, a, b) {
  const box = videoContentBox(tile?.querySelector("video.rmVideo"));
  if (!box) return null;
  const nx = (x) => Math.min(1, Math.max(0, (x - box.left) / box.width));
  const ny = (y) => Math.min(1, Math.max(0, (y - box.top) / box.height));
  const x1 = nx(a.x); const x2 = nx(b.x); const y1 = ny(a.y); const y2 = ny(b.y);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  if (w * box.width < 12 || h * box.height < 12) return null;
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2, w, h };
}

function videoPoint(tile, clientX, clientY) {
  const box = videoContentBox(tile?.querySelector("video.rmVideo"));
  if (!box) return null;
  const x = (clientX - box.left) / box.width;
  const y = (clientY - box.top) / box.height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

function PingLayer({ tileRef, pings, view }) {
  const [box, setBox] = useState(null);
  useEffect(() => {
    if (!pings.length) return undefined;
    const measure = () => {
      const tile = tileRef.current;
      const content = videoContentBox(tile?.querySelector("video.rmVideo"));
      if (!tile || !content) { setBox(null); return; }
      const tileRect = tile.getBoundingClientRect();
      setBox({ left: content.left - tileRect.left, top: content.top - tileRect.top, width: content.width, height: content.height });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [pings, tileRef, view]);
  if (!pings.length || !box) return null;
  return (
    <div className="rmPingLayer" style={box}>
      {pings.map((ping) => ping.w ? (
        <span key={ping.id} className="rmMark" style={{ left: `${(ping.x - ping.w / 2) * 100}%`, top: `${(ping.y - ping.h / 2) * 100}%`, width: `${ping.w * 100}%`, height: `${ping.h * 100}%`, "--ping": avatarColor(ping.from) }}>
          <em>{ping.name}</em>
        </span>
      ) : (
        <span key={ping.id} className="rmPing" style={{ left: `${ping.x * 100}%`, top: `${ping.y * 100}%`, "--ping": avatarColor(ping.from) }}>
          <i /><i />
          <em>{ping.name}</em>
        </span>
      ))}
    </div>
  );
}

// Ponto 0..1 da imagem, preso dentro dela (para desenhar ate a borda sem perder o traco).
function videoPointClamped(tile, clientX, clientY) {
  const box = videoContentBox(tile?.querySelector("video.rmVideo"));
  if (!box) return null;
  return {
    x: Math.min(1, Math.max(0, (clientX - box.left) / box.width)),
    y: Math.min(1, Math.max(0, (clientY - box.top) / box.height)),
    box
  };
}

let drawSeq = 0;
function newDrawId() {
  drawSeq += 1;
  return `${Date.now().toString(36)}${drawSeq.toString(36)}`.slice(-16);
}

// Imagem do PC -> data URL pequena (no maximo 640 px e ~400 KB) para mandar pela sala.
async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file);
  // GIF animado vai inteiro (encolher pelo canvas para a animacao). Grande demais: vira imagem parada.
  if (file.type === "image/gif" && file.size * 1.37 < MAX_GIF_CHARS) {
    const src = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
    if (src.startsWith("data:image/gif") && src.length <= MAX_GIF_CHARS) return { src, width: bitmap.width, height: bitmap.height };
  }
  let side = 640;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL("image/webp", 0.82);
    if (src.length <= MAX_IMAGE_CHARS && src.startsWith("data:image/webp")) return { src, width: canvas.width, height: canvas.height };
    side = Math.round(side * 0.7);
  }
  throw new Error("Imagem grande demais.");
}

// Desenhos, textos e imagens em cima da tela (os mesmos que aparecem na tela de verdade de quem transmite).
// No modo desenho, as suas imagens e textos podem ser arrastados (e a rodinha muda o tamanho da imagem).
const RESIZE_CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];

export function DrawLayer({ tileRef, items, view, me, editable, onGrab, onResize, onResizeStart }) {
  const [box, setBox] = useState(null);
  const has = items.length > 0;
  useEffect(() => {
    if (!has) return undefined;
    const measure = () => {
      const tile = tileRef.current;
      const content = videoContentBox(tile?.querySelector("video.rmVideo"));
      if (!tile || !content) { setBox(null); return; }
      const tileRect = tile.getBoundingClientRect();
      setBox({ left: content.left - tileRect.left, top: content.top - tileRect.top, width: content.width, height: content.height });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [has, tileRef, view]);
  if (!has || !box) return null;
  const lines = items.filter((item) => item.kind === "stroke" || item.kind === "arrow");
  return (
    <div className="rmDrawLayer" style={{ ...box, "--bh": `${box.height}px` }}>
      {lines.length > 0 && (
        <svg viewBox="0 0 1 1" preserveAspectRatio="none">
          {lines.map((item) => <polyline key={item.key} points={item.pts.join(" ")} stroke={avatarColor(item.from)} />)}
        </svg>
      )}
      {items.filter((item) => item.kind === "arrow").map((item) => {
        const [x1, y1, x2, y2] = item.pts;
        const angle = Math.atan2((y2 - y1) * box.height, (x2 - x1) * box.width);
        return <span key={`${item.key}-head`} className="rmDrawArrowHead" style={{ left: `${x2 * 100}%`, top: `${y2 * 100}%`, transform: `rotate(${angle}rad)`, "--c": avatarColor(item.from) }} />;
      })}
      {items.filter((item) => item.kind === "laser").map((item) => (
        <span key={item.key} className="rmDrawLaser" style={{ left: `${item.x * 100}%`, top: `${item.y * 100}%` }} />
      ))}
      {items.filter((item) => item.kind !== "stroke" && item.kind !== "arrow" && item.kind !== "laser").map((item) => {
        const mine = editable && item.from === me;
        const style = { left: `${item.x * 100}%`, top: `${item.y * 100}%`, "--c": avatarColor(item.from) };
        const grab = mine ? (event) => { if (event.button === 0) { event.stopPropagation(); event.preventDefault(); onGrab(item, event); } } : undefined;
        if (item.kind === "image" && item.fx) {
          const inPlace = FX_IN_PLACE.has(item.fx);
          return (
            <span
              key={item.key}
              className={`fxw fx-${item.fx}`}
              style={{ "--c": avatarColor(item.from), "--x": `${item.x * 100}%`, "--y": `${item.y * 100}%`, "--w": `${item.w * 100}%`, "--h": `${item.h * 100}%` }}
            >
              {item.fx === "tile" && Array.from({ length: 16 }, (_, i) => <img key={i} src={item.src} alt="" draggable={false} style={{ "--i": i }} />)}
              {item.fx === "split" && [1, 2, 4, 8].map((n) => (
                <div key={n} style={{ gridTemplateColumns: `repeat(${n},1fr)`, gridTemplateRows: `repeat(${n},1fr)` }}>
                  {Array.from({ length: n * n }, (_, i) => <img key={i} src={item.src} alt="" draggable={false} />)}
                </div>
              ))}
              {item.fx === "rain" && Array.from({ length: 14 }, (_, i) => (
                <img key={i} src={item.src} alt="" draggable={false} style={{ "--l": `${(i * 37) % 92}%`, "--d": `${(-(i * 0.43) % 3).toFixed(2)}s`, "--s": `${(2.2 + (i % 5) * 0.35).toFixed(2)}s` }} />
              ))}
              {!["tile", "split", "rain"].includes(item.fx) && (
                <img
                  src={item.src}
                  alt=""
                  draggable={false}
                  style={inPlace && mine ? { pointerEvents: "auto", cursor: "grab" } : undefined}
                  onMouseDown={inPlace ? grab : undefined}
                />
              )}
            </span>
          );
        }
        if (item.kind === "image") {
          return (
            <span
              key={item.key}
              className={`rmDrawImage ${mine ? "mine" : ""}`}
              style={{ ...style, width: `${item.w * 100}%`, height: `${item.h * 100}%` }}
              onMouseDown={grab}
              onWheel={mine ? (event) => onResize(item, event.deltaY < 0 ? 1.1 : 0.9) : undefined}
            >
              <img src={item.src} alt="" draggable={false} />
              {/* Cantos para aumentar/diminuir arrastando, como uma janela */}
              {mine && onResizeStart && RESIZE_CORNERS.map(([dx, dy]) => (
                <i
                  key={`${dx}${dy}`}
                  className={`rmDrawHandle ${dy < 0 ? "t" : "b"}${dx < 0 ? "l" : "r"}`}
                  onMouseDown={(event) => { if (event.button === 0) { event.stopPropagation(); event.preventDefault(); onResizeStart(item, dx, dy, event); } }}
                />
              ))}
            </span>
          );
        }
        if (item.kind === "troll") {
          const troll = TROLL_CHOICES.find(([id]) => id === item.troll);
          return <span key={item.key} className="rmDrawTroll" style={style}>{troll?.[2]} {troll?.[1]}{item.music ? " 🎵" : ""}</span>;
        }
        if (item.kind === "sound") return <span key={item.key} className="rmDrawTroll sound" style={{ "--c": avatarColor(item.from) }}>🔊 {item.name || "som"}</span>;
        if (item.kind === "sticker") return <span key={item.key} className={`rmDrawSticker ${mine ? "mine" : ""}`} style={style} onMouseDown={grab}>{item.emoji}</span>;
        return <span key={item.key} className={`rmDrawText ${mine ? "mine" : ""}`} style={style} onMouseDown={grab}>{item.text}</span>;
      })}
    </div>
  );
}

// Modo administrador: menu dentro da barra de desenho (tempo, efeito, tamanho, lugares salvos por voce).
// Aba "Trollar": trollagens prontas na tela de quem transmite.
function AdminTrollTab({ onTroll }) {
  const admin = useAdmin();
  const needsText = TROLL_CHOICES.filter((item) => item[4]).map(([, label]) => label).join(", ");
  return (
    <div className="rmAdmTab">
      <div className="rmAdmTrolls">
        {TROLL_CHOICES.map(([id, label, emoji, desc]) => (
          <button key={id} onClick={() => onTroll(id)} title={desc}><b>{emoji}</b><small>{label}</small></button>
        ))}
      </div>
      <input className="rmAdmText" maxLength={80} placeholder={`Texto (${needsText})`} value={admin.trollText} onChange={(e) => setAdminPref({ trollText: e.target.value })} />
      <section className="rmAdmSwitches">
        <label><input type="checkbox" checked={admin.trollMusic} onChange={(e) => setAdminPref({ trollMusic: e.target.checked })} /> 🎵 Com som (toca no PC dele)</label>
        <span className="rmAdmHint">Dura o tempo de “Imagem fica”. O Limpar dele tira tudo e para o som.</span>
      </section>
    </div>
  );
}

// Aba "Sons": um som MEU tocando no PC dele, ou o soundboard DELE (se ele deixar).
function AdminSoundTab({ targetId, targetName, remote }) {
  const [mine, setMine] = useState(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const [vol, setVol] = useState(80);
  useEffect(() => {
    let alive = true;
    getAPI("/api/state").then((data) => { if (alive) setMine((data?.sounds || []).filter((sound) => sound.path)); }).catch(() => alive && setMine([]));
    requestRemoteSounds(targetId);
    return () => { alive = false; };
  }, [targetId]);
  const match = (sound) => !query || String(sound.name || "").toLowerCase().includes(query.toLowerCase());
  const sendMine = async (sound) => {
    setBusy(sound.id);
    try { await sendSoundToScreen(targetId, sound, postAPI, vol / 100); } catch (error) { setBusy(`erro:${error.message}`); return; }
    setBusy("");
  };
  return (
    <div className="rmAdmTab">
      <input className="rmAdmText" placeholder="Procurar som" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="rmAdmCols">
        <section>
          <span>🔊 Meu som no PC dele <em>volume {vol}%</em></span>
          <input type="range" min={5} max={100} value={vol} onChange={(e) => setVol(Number(e.target.value))} />
          {busy.startsWith("erro:") && <small className="rmAdmErr">{busy.slice(5)}</small>}
          <div className="rmAdmList">
            {mine == null && <small>Carregando...</small>}
            {mine && !mine.filter(match).length && <small>Nenhum som.</small>}
            {(mine || []).filter(match).slice(0, 80).map((sound) => (
              <button key={sound.id} disabled={busy === sound.id} onClick={() => sendMine(sound)}>{busy === sound.id ? "⏳" : "▶"} {sound.name}</button>
            ))}
          </div>
        </section>
        <section>
          <span>🎛️ Soundboard do {targetName}</span>
          {remote?.loading && <small>Perguntando para o app dele...</small>}
          {remote?.off && <small className="rmAdmErr">Ele desligou o lápis da tela dele, não está transmitindo ou o app dele é antigo.</small>}
          {remote?.error && <small className="rmAdmErr">Não deu para ler os sons dele.</small>}
          {!remote && <small>Sem resposta (o app dele precisa ser 2.18.2 ou mais novo).</small>}
          <div className="rmAdmList">
            {(remote?.sounds || []).filter(match).slice(0, 120).map((sound) => (
              <button key={sound.id} onClick={() => playRemoteSound(targetId, sound)}>▶ {sound.name}</button>
            ))}
          </div>
          <div className="rmAdmChips">
            <button onClick={() => requestRemoteSounds(targetId)}>↻ Atualizar</button>
            <button onClick={() => stopRemoteSounds(targetId)}>⏹ Parar sons dele</button>
          </div>
        </section>
      </div>
    </div>
  );
}

function AdminDrawMenu({ lastImage, onTroll, targetId, targetName, remote }) {
  const admin = useAdmin();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("image");
  const [savedNote, setSavedNote] = useState("");
  if (!admin.on) return null;
  const ttl = (kind, value) => (
    <div className="rmAdmChips">
      {TTL_CHOICES.map(([seconds, label]) => (
        <button key={String(seconds)} className={value === seconds ? "on" : ""} onClick={() => setAdminTtl(kind, seconds)}>{seconds === 0 ? "♾️" : label}</button>
      ))}
    </div>
  );
  const fxLabel = FX_CHOICES.find(([id]) => id === admin.imageFx);
  const spot = (id) => admin.imageSpot === id ? "on" : "";
  const saveSpot = () => {
    if (!lastImage) return;
    if (saveAdminSpot(lastImage)) { setSavedNote("Salvo!"); setTimeout(() => setSavedNote(""), 1500); }
    else setSavedNote("Limite de lugares");
  };
  return (
    <>
      <button className={`rmAdmToggle ${open ? "on" : ""}`} onClick={() => setOpen(!open)} title="Opções do modo administrador">
        👑 {fxLabel?.[2]} {admin.imageTtl === 0 ? "♾️" : ""}
      </button>
      {open && (
        <div className="rmAdmMenu" onMouseDown={(e) => e.stopPropagation()}>
          <nav className="rmAdmTabs">
            <button className={tab === "image" ? "on" : ""} onClick={() => setTab("image")}>🖼️ Imagem</button>
            {onTroll && <button className={tab === "troll" ? "on" : ""} onClick={() => setTab("troll")}>😈 Trollar</button>}
            {targetId && <button className={tab === "sound" ? "on" : ""} onClick={() => setTab("sound")}>🔊 Sons</button>}
          </nav>
          {tab === "troll" && onTroll && <AdminTrollTab onTroll={onTroll} />}
          {tab === "sound" && targetId && <AdminSoundTab targetId={targetId} targetName={targetName} remote={remote} />}
          {tab === "image" && <>
          <section>
            <span>✏️ Desenho fica</span>{ttl("draw", admin.drawTtl)}
            <span>🖼️ Imagem fica</span>{ttl("image", admin.imageTtl)}
          </section>
          <section>
            <span>✨ Efeito da imagem</span>
            <div className="rmAdmFx">
              {FX_CHOICES.map(([id, label, emoji, desc]) => (
                <button key={id || "none"} className={admin.imageFx === id ? "on" : ""} onClick={() => setAdminPref({ imageFx: id })} title={`${label}: ${desc}`}>
                  <b>{emoji}</b><small>{label}</small>
                </button>
              ))}
            </div>
            <span>📐 Tamanho</span>
            <div className="rmAdmChips">
              {SIZE_CHOICES.map(([size, label]) => <button key={size} className={Math.abs(admin.imageSize - size) < 0.001 ? "on" : ""} onClick={() => setAdminPref({ imageSize: size })}>{label}</button>)}
            </div>
          </section>
          <section>
            <span>📍 Onde a imagem aparece</span>
            <div className="rmAdmPlace">
              <div className="rmAdmScreen">
                {SPOTS.slice(0, 9).map((item) => <button key={item.id || "c"} className={spot(item.id)} onClick={() => setAdminPref({ imageSpot: item.id })}>{item.label}</button>)}
              </div>
              <div className="rmAdmChips col">
                <button className={spot("random")} onClick={() => setAdminPref({ imageSpot: "random" })}>🎲 Aleatório</button>
                <button className={spot("corners")} onClick={() => setAdminPref({ imageSpot: "corners" })}>🔄 Cantos</button>
              </div>
            </div>
            <span>📌 Meus lugares</span>
            <div className="rmAdmChips">
              {admin.savedSpots.map((item) => (
                <span key={item.id} className={`rmAdmSaved ${spot(`saved:${item.id}`)}`}>
                  <button onClick={() => setAdminPref({ imageSpot: `saved:${item.id}` })} title="A imagem cai aqui, com este tamanho">{item.name}</button>
                  <i onClick={() => removeAdminSpot(item.id)} title="Apagar este lugar">×</i>
                </span>
              ))}
              {admin.savedSpots.length > 1 && (
                <>
                  <button className={spot("saved-cycle")} onClick={() => setAdminPref({ imageSpot: "saved-cycle" })} title="Cada imagem vai para o próximo lugar salvo">🔁 Um de cada vez</button>
                  <button className={spot("saved-all")} onClick={() => setAdminPref({ imageSpot: "saved-all" })} title="A mesma imagem aparece em todos os lugares salvos de uma vez">💥 Todos juntos</button>
                </>
              )}
            </div>
            <button className="rmAdmSave" disabled={!lastImage} onClick={saveSpot} title={lastImage ? "Guarda onde está e o tamanho da sua última imagem nesta tela" : "Coloque uma imagem na tela e arrume do jeito que quiser primeiro"}>
              {savedNote || "＋ Salvar o lugar da minha última imagem"}
            </button>
          </section>
          <section className="rmAdmSwitches">
            <label><input type="checkbox" checked={admin.freeResize} onChange={(e) => setAdminPref({ freeResize: e.target.checked })} /> Esticar livre pelos cantos (Shift segura a proporção)</label>
            <label><input type="checkbox" checked={admin.multiImage} onChange={(e) => setAdminPref({ multiImage: e.target.checked })} /> Várias imagens de uma vez (até 12)</label>
          </section>
          </>}
        </div>
      )}
    </>
  );
}

export function DrawToolbar({ tool, onTool, sticker, onSticker, onImage, onClear, onClose, lastImage = null, own = false, onTroll = null, targetId = "", targetName = "", remote = null }) {
  const fileRef = useRef(null);
  const admin = useAdmin();
  return (
    <div className="rmDrawBar" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <button className={tool === "pen" ? "on" : ""} onClick={() => onTool("pen")} title="Caneta: arraste para desenhar"><Scribble size={16} /> Desenhar</button>
      <button className={tool === "arrow" ? "on" : ""} onClick={() => onTool("arrow")} title="Seta: arraste do começo até a ponta"><ArrowUpRight size={16} /> Seta</button>
      <button className={tool === "laser" ? "on" : ""} onClick={() => onTool("laser")} title="Laser: a bolinha vermelha segue o seu mouse na tela dele"><Record size={16} /> Laser</button>
      <button className={tool === "text" ? "on" : ""} onClick={() => onTool("text")} title="Texto: clique onde quer escrever"><TextT size={16} /> Texto</button>
      <button className={tool === "sticker" ? "on" : ""} onClick={() => onTool("sticker")} title="Figurinha: escolha uma e clique na tela"><Sticker size={16} /> Figurinha</button>
      <button onClick={() => fileRef.current?.click()} title="Imagem: escolha uma (ou Ctrl+V) e arraste para onde quiser. Some 5 s depois de soltar."><ImageSquare size={16} /> Imagem</button>
      <button onClick={onClear} title="Apaga o que você colocou nesta tela"><Eraser size={16} /> Limpar</button>
      <button className="close" onClick={onClose} title="Sair do modo desenho (Esc)"><X size={15} /></button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple={admin.on && admin.multiImage} hidden onChange={(e) => { const files = [...(e.target.files || [])].slice(0, 12); e.target.value = ""; files.forEach((file, index) => onImage(file, files.length > 1 ? index : -1)); }} />
      <AdminDrawMenu lastImage={lastImage} onTroll={onTroll} targetId={own ? "" : targetId} targetName={targetName} remote={remote} />
      {tool === "sticker" && (
        <div className="rmDrawStickers">
          {STICKERS.map((emoji) => <button key={emoji} className={emoji === sticker ? "on" : ""} onClick={() => onSticker(emoji)}>{emoji}</button>)}
        </div>
      )}
    </div>
  );
}

function ViewerStack({ ids = [], members = [] }) {
  const viewers = ids.map((id) => members.find((member) => member.id === id)).filter(Boolean);
  if (!viewers.length) return null;
  const names = viewers.map((member) => member.name).join(", ");
  return (
    <span className="rmViewers" title={`Assistindo: ${names}`} aria-label={`Assistindo: ${names}`}>
      {viewers.slice(0, 4).map((member) => (
        <Avatar key={member.id} name={member.name} seed={member.clientId} profile={member.profile} size={18} />
      ))}
      {viewers.length > 4 && <em>+{viewers.length - 4}</em>}
    </span>
  );
}

function statText(stats) {
  if (!stats) return "Conectando...";
  const parts = [];
  if (stats.width) parts.push(`${stats.width}×${stats.height}`);
  parts.push(`${stats.fps} fps`);
  if (stats.pingMs != null) parts.push(`${stats.pingMs} ms`);
  if (stats.lossPct >= 1) parts.push(`${stats.lossPct}% perdido`);
  return parts.join(" · ");
}

const SIGNAL_TEXT = {
  good: "Conexão boa",
  ok: "Conexão instável: pode travar um pouco",
  bad: "Conexão ruim (Radmin/internet). A qualidade baixa sozinha para não travar."
};

function SignalBars({ quality, stats = null, name = "" }) {
  if (!quality) return null;
  const text = stats ? `${SIGNAL_TEXT[quality]}\n${statText(stats)}\n${diagnoseText(stats.cause, stats, name)}` : SIGNAL_TEXT[quality];
  return (
    <span className={`rmSignal ${quality}`} title={text} aria-label={SIGNAL_TEXT[quality]}>
      <i /><i /><i />
    </span>
  );
}

// Aviso de por que esta travando: internet entre voces, PC de quem transmite ou este PC. Passe o mouse para detalhes.
const CAUSE_TAG = { net: "🌐 INTERNET", sharer: "🖥️ PC DELE", me: "💻 SEU PC" };
function CauseTag({ stats, name }) {
  const label = CAUSE_TAG[stats?.cause];
  if (!label) return null;
  const text = diagnoseText(stats.cause, stats, name);
  return <span className={`rmTag rmCause ${stats.cause}`} title={`${text}\n${statText(stats)}`} aria-label={text}>{label}</span>;
}

// ---------- guia ----------
function Guide({ startOpen = false, onSeen }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <section className={`ssCard ssGuide ${open ? "open" : ""}`}>
      <button className="ssGuideHead" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <Question size={17} weight="fill" />
        <span>Como usar com os amigos (Radmin VPN)</span>
        <CaretDown size={14} className="ssGuideCaret" />
      </button>
      {open && (
        <>
          <ol className="ssSteps">
            <li><b>Todo mundo instala o Radmin VPN</b> (é grátis). <button className="ssLink inline" onClick={openRadmin}>Baixar <ArrowSquareOut size={12} /></button></li>
            <li><b>Um de vocês cria uma rede</b> no Radmin (Rede › Criar rede) e os outros entram com o nome e a senha dela.</li>
            <li>Todos clicam em <b>Entrar</b> na <b>Sala da galera</b>. Quem entrar primeiro abre a sala; os outros caem nela sozinhos.</li>
            <li>Lá dentro, clique em <b>Compartilhar tela</b>. Os amigos clicam em <b>Assistir</b> no seu nome.</li>
            <li>Na primeira vez o Windows pergunta sobre o firewall: marque <b>Redes públicas</b> também e clique em Permitir.</li>
          </ol>
          {onSeen && <button className="btn btn-ghost ssSmallBtn" onClick={() => { setOpen(false); onSeen(); }}>Entendi</button>}
        </>
      )}
    </section>
  );
}

// ---------- lobby ----------
function RoomCard({ title, subtitle, room, featured = false, onEnter, busy }) {
  const names = room?.names || [];
  const live = room?.live || 0;
  return (
    <div className={`rmRoomCard ${featured ? "featured" : ""} ${room ? "active" : ""}`}>
      <div className="rmRoomIcon">{featured ? <UsersThree size={26} weight="fill" /> : <Hash size={24} weight="bold" />}</div>
      <div className="rmRoomInfo">
        <div className="rmRoomTitle">
          <b>{title}</b>
          {room?.hasPassword && <Lock size={13} weight="fill" title="Pede senha" />}
          {live > 0 && <span className="rmLivePill"><span className="ssDot" /> {live} ao vivo</span>}
        </div>
        <small>{subtitle}</small>
        {names.length > 0 && (
          <div className="rmAvatarStack">
            {names.map((name, index) => <Avatar key={`${name}-${index}`} name={name} size={24} />)}
            <span>{names.join(", ")}</span>
          </div>
        )}
      </div>
      <button className="btn btn-primary rmEnterBtn" onClick={onEnter} disabled={busy}>
        <SignIn size={16} weight="bold" /> Entrar
      </button>
    </div>
  );
}

function RecentHost({ item, onEnter, onForget, busy }) {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let alive = true;
    const check = () => probeRoom(item.host).then((result) => { if (alive) setStatus(result); }).catch(() => {});
    check();
    const timer = setInterval(check, 15000);
    return () => { alive = false; clearInterval(timer); };
  }, [item.host]);
  const online = status?.online;
  return (
    <div className={`ssRecent ${online ? "live" : ""}`}>
      <span className="ssRecentIcon">{online ? <WifiHigh size={18} weight="bold" /> : <WifiSlash size={18} />}</span>
      <div className="ssRequestText">
        <b>{online ? status.name : item.name || item.host}</b>
        <small>{item.host} · <span className="ssRecentState">{!status ? "Verificando..." : online ? `${status.members} na sala` : "Sem sala aberta"}</span></small>
      </div>
      <button className="ssIconBtn" onClick={() => onForget(item.host)} title="Esquecer" aria-label="Esquecer"><Trash size={15} /></button>
      <button className="btn btn-primary ssSmallBtn" disabled={busy || !online} onClick={() => onEnter(status)}>Entrar</button>
    </div>
  );
}

function PasswordPrompt({ room, onCancel, onSubmit }) {
  const [password, setPassword] = useState("");
  return (
    <div className="modalOverlay" onClick={onCancel}>
      <form className="modalContent rmModal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); if (password.trim()) onSubmit(password.trim()); }}>
        <div className="rmModalHead"><Lock size={18} weight="fill" /> <b>{room.name}</b> pede senha</div>
        <label className="ssField">
          <span>Senha da sala</span>
          <input value={password} onChange={(e) => setPassword(e.target.value)} autoFocus maxLength={32} />
        </label>
        <div className="rmModalActions">
          <button type="button" className="btn btn-ghost ssSmallBtn" onClick={onCancel}>Cancelar</button>
          <button type="submit" className="btn btn-primary ssSmallBtn" disabled={!password.trim()}>Entrar</button>
        </div>
      </form>
    </div>
  );
}

function CreateRoomModal({ onCancel, onCreate }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  return (
    <div className="modalOverlay" onClick={onCancel}>
      <form className="modalContent rmModal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); if (name.trim()) onCreate(name.trim(), password.trim()); }}>
        <div className="rmModalHead"><Plus size={18} weight="bold" /> <b>Criar uma sala</b></div>
        <label className="ssField">
          <span>Nome da sala</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex: Minecraft da noite" maxLength={40} autoFocus />
        </label>
        <label className="ssField">
          <span>Senha (opcional)</span>
          <input value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Deixe vazio para qualquer um da rede entrar" maxLength={32} />
        </label>
        <p className="ssMuted small">A sala aparece para todo mundo na mesma rede do Radmin enquanto tiver alguém dentro.</p>
        <div className="rmModalActions">
          <button type="button" className="btn btn-ghost ssSmallBtn" onClick={onCancel}>Cancelar</button>
          <button type="submit" className="btn btn-primary ssSmallBtn" disabled={!name.trim()}>Criar e entrar</button>
        </div>
      </form>
    </div>
  );
}

function Lobby({ share, setToast }) {
  const [busy, setBusy] = useState(false);
  const [ip, setIp] = useState("");
  const [addresses, setAddresses] = useState([]);
  const [recents, setRecents] = useState(readRecentHosts);
  const [passwordFor, setPasswordFor] = useState(null);
  const [creating, setCreating] = useState(false);
  const [prefs, setPrefs] = useState(readHostPrefs);

  useEffect(() => {
    startDiscovery();
    listAddresses().then(setAddresses).catch(() => {});
    return () => stopDiscovery();
  }, []);

  useEffect(() => {
    if (share.needsPassword) setPasswordFor(share.needsPassword);
  }, [share.needsPassword]);

  const go = async (options) => {
    setBusy(true);
    try {
      await enterRoom(options);
    } catch (error) {
      setToast?.(error.message);
    } finally {
      setBusy(false);
      setRecents(readRecentHosts());
    }
  };

  const tryEnter = (options, hasPassword) => {
    if (hasPassword) setPasswordFor(options);
    else go(options);
  };

  const rooms = share.rooms || [];
  const defaultRoom = rooms.find((room) => room.roomId === DEFAULT_ROOM.id && !room.own) || rooms.find((room) => room.roomId === DEFAULT_ROOM.id);
  const otherRooms = rooms.filter((room) => room.roomId !== DEFAULT_ROOM.id);
  const main = addresses[0];
  const hasVpn = addresses.some((item) => item.vpn);

  const defaultSubtitle = defaultRoom
    ? `${defaultRoom.own ? "Aberta neste PC" : `Host: ${defaultRoom.hostName || defaultRoom.host}`} · ${defaultRoom.members} na sala`
    : "Vazia agora. Quem entrar primeiro abre a sala para todo mundo.";

  return (
    <div className="ssColumns">
      <div className="ssMain">
        {!prefs.guideSeen && <Guide startOpen onSeen={() => { saveHostPrefs({ guideSeen: true }); setPrefs(readHostPrefs()); }} />}
        <section className="ssCard">
          <div className="ssCardHead">
            <span className="ssLabel">Salas</span>
            <span className="ssScanning"><span className="ssScanDot" /> procurando na rede</span>
          </div>
          <RoomCard
            featured
            title={DEFAULT_ROOM.name}
            subtitle={defaultSubtitle}
            room={defaultRoom}
            busy={busy}
            onEnter={() => go({ roomId: DEFAULT_ROOM.id, name: DEFAULT_ROOM.name })}
          />
          {otherRooms.map((room) => (
            <RoomCard
              key={`${room.host}-${room.roomId}`}
              title={room.name}
              subtitle={`${room.own ? "Aberta neste PC" : `Host: ${room.hostName || room.host}`} · ${room.members} na sala`}
              room={room}
              busy={busy}
              onEnter={() => tryEnter({ roomId: room.roomId, name: room.name, host: room.own ? "127.0.0.1" : room.host, port: room.port }, room.hasPassword && !room.own)}
            />
          ))}
          <button className="rmCreateCard" onClick={() => setCreating(true)} disabled={busy}>
            <Plus size={18} weight="bold" /> Criar outra sala
          </button>
        </section>
        {prefs.guideSeen && <Guide />}
      </div>
      <aside className="ssSide">
        <section className="ssCard">
          <span className="ssLabel">Seu IP na rede</span>
          {main ? (
            <div className="ssIpRow">
              <div>
                <span className="ssIp">{main.address}</span>
                <span className="ssIpKind">{main.kind}</span>
              </div>
              <button className="btn btn-ghost ssSmallBtn" onClick={() => copy(main.address, setToast)}><Copy size={14} /> Copiar</button>
            </div>
          ) : <p className="ssMuted">Não achei nenhuma rede. Abra o Radmin VPN.</p>}
          {!hasVpn && addresses.length > 0 && (
            <div className="ssWarn"><Info size={15} /> Não achei o Radmin VPN. Ele precisa estar aberto e na mesma rede dos seus amigos.</div>
          )}
        </section>
        <section className="ssCard">
          <span className="ssLabel">A sala não apareceu?</span>
          <form className="ssJoinForm" onSubmit={(e) => { e.preventDefault(); if (ip.trim()) go({ host: ip.trim(), roomId: "", name: "" }); }}>
            <label className="ssField">
              <span>IP de quem está na sala</span>
              <input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="Ex: 26.123.45.67" inputMode="decimal" disabled={busy} />
            </label>
            <button className="btn btn-primary ssBigBtn" type="submit" disabled={busy || !ip.trim()}><SignIn size={18} weight="bold" /> Entrar pelo IP</button>
          </form>
          {recents.length > 0 && (
            <div className="ssRecents">
              {recents.map((item) => (
                <RecentHost
                  key={item.host}
                  item={item}
                  busy={busy}
                  onEnter={(status) => tryEnter({ host: item.host, roomId: status.roomId, name: status.name }, status.hasPassword)}
                  onForget={(host) => { forgetRecentHost(host); setRecents(readRecentHosts()); }}
                />
              ))}
            </div>
          )}
        </section>
      </aside>
      {passwordFor && (
        <PasswordPrompt
          room={passwordFor}
          onCancel={() => { setPasswordFor(null); clearScreenShareError(); }}
          onSubmit={(password) => { const options = { ...passwordFor, password }; setPasswordFor(null); clearScreenShareError(); go(options); }}
        />
      )}
      {creating && (
        <CreateRoomModal
          onCancel={() => setCreating(false)}
          onCreate={(name, password) => { setCreating(false); go({ roomId: createRoomId(name), name, password }); }}
        />
      )}
    </div>
  );
}

// ---------- dentro da sala ----------
// Lista de telas e apps: primeiro rapido (nome + icone), depois as miniaturas chegam.
function useSources() {
  const [sources, setSources] = useState([]);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const run = ++generation.current;
    setLoading(true);
    let quick = [];
    try {
      quick = await listScreenSources({ thumbnails: false });
      if (run === generation.current) setSources(quick);
    } catch {}
    try {
      const full = await listScreenSources({ thumbnails: true });
      if (run !== generation.current) return quick;
      const icons = new Map(quick.map((item) => [item.id, item.icon]));
      const merged = full.map((item) => ({ ...item, icon: item.icon || icons.get(item.id) || "" }));
      setSources(merged);
      return merged;
    } catch {
      return quick;
    } finally {
      if (run === generation.current) setLoading(false);
    }
  }, []);
  return { sources, loading, refresh };
}

// Escolher o que compartilhar, igual ao Discord: abas Aplicativos/Telas e depois resolucao, FPS e som.
function SharePicker({ current, onClose, setToast }) {
  const { sources, loading, refresh } = useSources();
  const prefs = useMemo(() => readHostPrefs(), []);
  const [tab, setTab] = useState(current ? (current.isScreen ? "screens" : "apps") : "apps");
  const [selectedId, setSelectedId] = useState(current?.sourceId || "");
  const [resolution, setResolution] = useState(current?.resolution || prefs.resolution);
  const [fps, setFps] = useState(current?.fps || prefs.fps);
  const [audioMode, setAudioMode] = useState(current?.audioMode || prefs.audioMode);
  const [busy, setBusy] = useState(false);

  useEffect(() => { refresh(); }, [refresh]);

  const apps = sources.filter((item) => !item.isScreen);
  const screens = sources.filter((item) => item.isScreen);
  const list = tab === "apps" ? apps : screens;
  const selected = sources.find((item) => item.id === selectedId) || null;
  const mode = selected?.isScreen && audioMode === "app" ? "system" : audioMode;

  const select = (item) => {
    setSelectedId(item.id);
    if (item.isScreen && audioMode === "app") setAudioMode("system");
  };

  const go = async (item = selected) => {
    if (!item) return;
    setBusy(true);
    try {
      const chosenMode = item.isScreen && audioMode === "app" ? "system" : audioMode;
      await startShare({ sourceId: item.id, sourceName: item.name, isScreen: item.isScreen, resolution, fps, audioMode: chosenMode });
      onClose();
    } catch (error) {
      setToast?.(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modalOverlay" onClick={() => !busy && onClose()}>
      <div className="modalContent dsPicker" onClick={(e) => e.stopPropagation()}>
        <div className="dsHead">
          <div>
            <h3>{current ? "Trocar o que você compartilha" : "Compartilhar tela"}</h3>
            <p>Escolha um aplicativo ou uma tela inteira.</p>
          </div>
          <button className="ttsIconBtn" onClick={refresh} disabled={loading} title="Atualizar" aria-label="Atualizar"><ArrowClockwise size={17} className={loading ? "dsSpin" : ""} /></button>
          <button className="ttsIconBtn" onClick={onClose} disabled={busy} aria-label="Fechar"><X size={18} /></button>
        </div>
        <div className="dsTabs" role="tablist">
          <button role="tab" aria-selected={tab === "apps"} className={tab === "apps" ? "on" : ""} onClick={() => setTab("apps")}><AppWindow size={16} /> Aplicativos <em>{apps.length}</em></button>
          <button role="tab" aria-selected={tab === "screens"} className={tab === "screens" ? "on" : ""} onClick={() => setTab("screens")}><Monitor size={16} /> Telas <em>{screens.length}</em></button>
        </div>
        <div className="dsGrid">
          {list.length === 0 && (
            <div className="dsEmpty">{loading ? <><span className="ssSpinner" /> Procurando...</> : tab === "apps" ? "Nenhum aplicativo aberto." : "Nenhuma tela encontrada."}</div>
          )}
          {list.map((item) => (
            <button
              key={item.id}
              className={`dsCard ${selectedId === item.id ? "on" : ""}`}
              onClick={() => select(item)}
              onDoubleClick={() => go(item)}
              title={item.name}
            >
              <span className={`dsThumb ${item.thumbnail ? "" : "loading"}`}>
                {item.thumbnail ? <img src={item.thumbnail} alt="" /> : item.icon ? <img className="dsBigIcon" src={item.icon} alt="" /> : item.isScreen ? <Monitor size={34} /> : <AppWindow size={34} />}
              </span>
              <span className="dsName">
                {item.icon ? <img src={item.icon} alt="" /> : item.isScreen ? <Monitor size={14} /> : <AppWindow size={14} />}
                <span>{item.name}</span>
              </span>
            </button>
          ))}
        </div>
        <div className={`dsOptions ${selected ? "" : "disabled"}`}>
          <div className="dsOption">
            <span className="dsLabel">Resolução</span>
            <div className="dsSegment">
              {RESOLUTIONS.map((item) => (
                <button key={item.id} className={resolution === item.id ? "on" : ""} onClick={() => setResolution(item.id)}>{item.label}</button>
              ))}
            </div>
          </div>
          <div className="dsOption">
            <span className="dsLabel">Taxa de quadros</span>
            <div className="dsSegment">
              {FRAME_RATES.map((rate) => (
                <button key={rate} className={fps === rate ? "on" : ""} onClick={() => setFps(rate)}>{rate} FPS</button>
              ))}
            </div>
          </div>
          <div className="dsOption">
            <span className="dsLabel">Som</span>
            <div className="dsSegment">
              <button className={mode === "none" ? "on" : ""} onClick={() => setAudioMode("none")}><SpeakerSlash size={14} /> Sem som</button>
              <button className={mode === "app" ? "on" : ""} disabled={selected?.isScreen} onClick={() => setAudioMode("app")} title={selected?.isScreen ? "Escolha um aplicativo para mandar só o som dele" : "Só o som desse aplicativo"}><AppWindow size={14} /> Só deste app</button>
              <button className={mode === "system" ? "on" : ""} onClick={() => setAudioMode("system")}><SpeakerHigh size={14} /> PC inteiro</button>
            </div>
          </div>
        </div>
        <div className="dsFoot">
          <small className="dsNote"><Info size={14} /> O som do Discord e do VozLab nunca vai junto: ninguém ouve eco nem a sua voz.</small>
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="btn btn-primary dsGo" onClick={() => go()} disabled={!selected || busy}>
            <Broadcast size={16} weight="fill" /> {busy ? "Abrindo..." : current ? "Trocar" : "Ao vivo"}
          </button>
        </div>
      </div>
    </div>
  );
}

function MemberRow({ member, me, isHostView, watching, onWatch, onOpen }) {
  const isMe = member.id === me;
  return (
    <div className={`rmMember ${member.live ? "live" : ""} ${watching ? "watching" : ""}`}>
      <button className="rmMemberOpen" onClick={onOpen} title={`Ver o perfil de ${member.name}`}>
        <Avatar name={member.name} seed={member.clientId} profile={member.profile} size={34} live={Boolean(member.live)} />
        <span className="rmMemberText">
          <b>{member.name}{isMe && <em> (você)</em>}{member.isHost && <Crown size={13} weight="fill" className="rmCrown" title="Host da sala" />}</b>
          <small>{member.live ? member.live.title : member.profile?.status || (member.isHost ? "Host da sala" : "Na sala")}</small>
        </span>
      </button>
      {member.live && !isMe && (
        <button className={`rmLiveBtn ${watching ? "on" : ""}`} onClick={() => onWatch(member.id)} title={watching ? "Parar de assistir" : "Assistir"}>
          {watching ? <EyeSlash size={14} /> : <Eye size={14} />} {watching ? "Parar" : "Assistir"}
        </button>
      )}
      {member.live && isMe && <span className="rmLivePill small"><span className="ssDot" /> AO VIVO</span>}
      {isHostView && !isMe && (
        <button className="ssIconBtn rmKick" onClick={() => kickMember(member.id)} title="Tirar da sala" aria-label={`Tirar ${member.name} da sala`}><X size={14} /></button>
      )}
    </div>
  );
}

// ---------- som das telas: volume de 0 a 1000% (WebAudio) ----------
let playbackContext = null;
function getPlaybackContext() {
  if (!playbackContext || playbackContext.state === "closed") playbackContext = new AudioContext({ latencyHint: "interactive" });
  if (playbackContext.state === "suspended") playbackContext.resume().catch(() => {});
  return playbackContext;
}

// Volume automatico: um compressor nivela o som (explosao nao estoura, conversa baixa sobe). Custa quase nada.
const AUTO_VOLUME_KEY = "vozlab.streamAutoVolume";
function readAutoVolume(key) {
  try { return JSON.parse(localStorage.getItem(AUTO_VOLUME_KEY) || "{}")[key] === true; } catch { return false; }
}
function saveAutoVolume(key, on) {
  try {
    const all = JSON.parse(localStorage.getItem(AUTO_VOLUME_KEY) || "{}");
    if (on) all[key] = true; else delete all[key];
    localStorage.setItem(AUTO_VOLUME_KEY, JSON.stringify(all));
  } catch {}
}

function useStreamGain(stream, enabled, gainValue, autoLevel = false) {
  const gainRef = useRef(null);
  const audioCount = stream?.getAudioTracks?.().length || 0;
  useEffect(() => {
    if (!enabled || !stream || !audioCount) return undefined;
    const ctx = getPlaybackContext();
    let source;
    try {
      source = ctx.createMediaStreamSource(stream);
    } catch {
      return undefined;
    }
    const gain = ctx.createGain();
    gain.gain.value = gainValue;
    const nodes = [source, gain];
    if (autoLevel) {
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -30;
      compressor.knee.value = 12;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.3;
      const makeup = ctx.createGain();
      makeup.gain.value = 2.2; // devolve o volume que o compressor tirou
      source.connect(compressor).connect(makeup).connect(gain).connect(ctx.destination);
      nodes.push(compressor, makeup);
    } else {
      source.connect(gain).connect(ctx.destination);
    }
    gainRef.current = gain;
    return () => {
      for (const node of nodes) { try { node.disconnect(); } catch {} }
      if (gainRef.current === gain) gainRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, enabled, audioCount, autoLevel]);
  useEffect(() => {
    if (gainRef.current) gainRef.current.gain.setTargetAtTime(gainValue, gainRef.current.context.currentTime, 0.02);
  }, [gainValue]);
}

// ---------- janela fixa (sempre por cima) ----------
const popouts = new Map();
const POPOUT_ICONS = {
  top: '<path d="M216 168h-9.29L176 85.07V40a8 8 0 0 0 0-16H80a8 8 0 0 0 0 16v45.07L49.29 168H40a8 8 0 0 0 0 16h80v48a8 8 0 0 0 16 0v-48h80a8 8 0 0 0 0-16Z"/>',
  fullscreen: '<path d="M216 48v48a8 8 0 0 1-16 0V56h-40a8 8 0 0 1 0-16h48a8 8 0 0 1 8 8ZM96 200H56v-40a8 8 0 0 0-16 0v48a8 8 0 0 0 8 8h48a8 8 0 0 0 0-16Zm112-48a8 8 0 0 0-8 8v40h-40a8 8 0 0 0 0 16h48a8 8 0 0 0 8-8v-48a8 8 0 0 0-8-8ZM96 40H48a8 8 0 0 0-8 8v48a8 8 0 0 0 16 0V56h40a8 8 0 0 0 0-16Z"/>',
  left: '<path d="M216 40H40a16 16 0 0 0-16 16v144a16 16 0 0 0 16 16h176a16 16 0 0 0 16-16V56a16 16 0 0 0-16-16ZM40 56h80v144H40Z"/>',
  right: '<path d="M216 40H40a16 16 0 0 0-16 16v144a16 16 0 0 0 16 16h176a16 16 0 0 0 16-16V56a16 16 0 0 0-16-16Zm0 160h-80V56h80Z"/>',
  corner: '<path d="M216 40H40a16 16 0 0 0-16 16v144a16 16 0 0 0 16 16h176a16 16 0 0 0 16-16V56a16 16 0 0 0-16-16Zm0 160H136v-56h80Z"/>',
  "next-display": '<path d="M208 40H48a24 24 0 0 0-24 24v112a24 24 0 0 0 24 24h72v16H96a8 8 0 0 0 0 16h64a8 8 0 0 0 0-16h-24v-16h72a24 24 0 0 0 24-24V64a24 24 0 0 0-24-24Zm-38.34 93.66-32 32a8 8 0 0 1-11.32-11.32L144.69 136H88a8 8 0 0 1 0-16h56.69l-18.35-18.34a8 8 0 0 1 11.32-11.32l32 32a8 8 0 0 1 0 11.32Z"/>',
  close: '<path d="M205.66 194.34a8 8 0 0 1-11.32 11.32L128 139.31l-66.34 66.35a8 8 0 0 1-11.32-11.32L116.69 128 50.34 61.66a8 8 0 0 1 11.32-11.32L128 116.69l66.34-66.35a8 8 0 0 1 11.32 11.32L139.31 128Z"/>'
};

const POPOUT_CSS = `
  html,body{margin:0;height:100%;background:#000;overflow:hidden;font-family:"Segoe UI",sans-serif;user-select:none}
  video{width:100vw;height:100vh;object-fit:contain;background:#000;display:block}
  body.idle{cursor:none}
  .bar{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:flex;align-items:center;gap:4px;padding:6px;border-radius:14px;background:rgba(17,17,24,.88);border:1px solid rgba(255,255,255,.12);box-shadow:0 10px 30px rgba(0,0,0,.5);transition:opacity .3s}
  .who{position:fixed;left:12px;top:12px;display:flex;align-items:center;gap:8px;padding:5px 12px 5px 6px;border-radius:999px;background:rgba(17,17,24,.8);color:#fff;font-size:13px;font-weight:700;transition:opacity .3s}
  .who i{width:8px;height:8px;border-radius:50%;background:#ff4d4f;box-shadow:0 0 0 3px rgba(255,77,79,.25)}
  body.idle .bar, body.idle .who{opacity:0;pointer-events:none}
  button{width:38px;height:38px;display:grid;place-items:center;border:none;border-radius:10px;background:transparent;color:#d4d4dc;cursor:pointer;position:relative}
  button:hover{background:rgba(139,92,246,.25);color:#fff}
  button.on{color:#a78bfa;background:rgba(139,92,246,.18)}
  button.close:hover{background:rgba(255,77,79,.3)}
  button svg{width:19px;height:19px;fill:currentColor}
  button[data-tip]:hover::after{content:attr(data-tip);position:absolute;bottom:46px;left:50%;transform:translateX(-50%);white-space:nowrap;padding:5px 9px;border-radius:8px;background:#000;color:#fff;font-size:12px;font-weight:600}
  .sep{width:1px;height:22px;background:rgba(255,255,255,.12);margin:0 4px}
`;

// Janela fixa: um mini player da tela de alguem, com barra que some quando o mouse para.
function openPopout(member, stream) {
  const key = member.clientId || member.id;
  const existing = popouts.get(key);
  if (existing && !existing.closed) {
    existing.focus();
    return;
  }
  const name = `vozlab-popout-${key}`;
  const win = window.open("", name);
  if (!win) return;
  popouts.set(key, win);
  const run = (action) => window.micfudiddo?.screen?.popout?.(name, action);
  const doc = win.document;
  doc.title = `${member.name} - VozLab`;
  doc.head.innerHTML = `<style>${POPOUT_CSS}</style>`;
  doc.body.innerHTML = "";
  const video = doc.createElement("video");
  video.autoplay = true;
  video.muted = true; // o som continua tocando pela janela principal (com o volume escolhido)
  video.playsInline = true;
  video.srcObject = stream;
  doc.body.appendChild(video);

  const who = doc.createElement("div");
  who.className = "who";
  who.innerHTML = "<i></i>";
  who.appendChild(doc.createTextNode(member.name));
  doc.body.appendChild(who);

  const bar = doc.createElement("div");
  bar.className = "bar";
  const buttons = {};
  const add = (action, tip, extraClass = "") => {
    const button = doc.createElement("button");
    button.dataset.tip = tip;
    if (extraClass) button.className = extraClass;
    button.innerHTML = `<svg viewBox="0 0 256 256">${POPOUT_ICONS[action]}</svg>`;
    button.onclick = async () => {
      const result = await run(action);
      if (result) apply(result);
    };
    bar.appendChild(button);
    buttons[action] = button;
  };
  const sep = () => { const div = doc.createElement("div"); div.className = "sep"; bar.appendChild(div); };
  add("top", "Fixar por cima de tudo", "on");
  add("fullscreen", "Tela cheia (ou clique duas vezes)");
  sep();
  add("left", "Encaixar à esquerda");
  add("right", "Encaixar à direita");
  add("corner", "Cantinho (mini)");
  add("next-display", "Mandar para o outro monitor");
  sep();
  add("close", "Fechar", "close");
  doc.body.appendChild(bar);

  const apply = (status) => {
    buttons.top.classList.toggle("on", Boolean(status.alwaysOnTop));
    buttons.top.dataset.tip = status.alwaysOnTop ? "Por cima de tudo (clique para soltar)" : "Fixar por cima de tudo";
    buttons.fullscreen.dataset.tip = status.fullscreen ? "Sair da tela cheia" : "Tela cheia (ou clique duas vezes)";
    buttons["next-display"].style.display = status.displays > 1 ? "" : "none";
  };
  run("status").then((status) => status && apply(status)).catch(() => {});

  video.ondblclick = async () => { const result = await run("fullscreen"); if (result) apply(result); };
  win.addEventListener("keydown", async (event) => {
    if (event.key === "Escape") { const result = await run("status"); if (result?.fullscreen) apply(await run("fullscreen")); }
    if (event.key === "f" || event.key === "F") apply(await run("fullscreen"));
  });
  // Mouse parado: tudo some para ver a tela limpa.
  let idleTimer = null;
  const wake = () => {
    doc.body.classList.remove("idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!bar.matches(":hover")) doc.body.classList.add("idle"); }, 2500);
  };
  win.addEventListener("mousemove", wake);
  wake();
  video.play().catch(() => {});
}

function closePopout(member) {
  const key = member.clientId || member.id;
  const win = popouts.get(key);
  popouts.delete(key);
  try { win?.close(); } catch {}
}

// Esconder a previa da propria tela (igual ao Discord). So deixa de desenhar no seu PC: quem assiste continua vendo
// normal. De quebra economiza a placa de video enquanto voce joga.
const OWN_PREVIEW_KEY = "vozlab.hideOwnPreview";
function readHideOwnPreview() {
  try { return localStorage.getItem(OWN_PREVIEW_KEY) === "1"; } catch { return false; }
}
function saveHideOwnPreview(hidden) {
  try { localStorage.setItem(OWN_PREVIEW_KEY, hidden ? "1" : "0"); } catch {}
}

function TileMenu({ x, y, member, own, live, volume, muted, previewHidden, onTogglePreview, onPing, onClearDrawings, quality, autoLevel, onAutoLevel, zoomed, onResetZoom, onVolume, onMute, onFullscreen, onPopout, onProfile, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const close = (event) => { if (!ref.current?.contains(event.target)) onClose(); };
    const key = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, [onClose]);
  const left = Math.min(x, window.innerWidth - 260);
  const top = Math.min(y, window.innerHeight - 330);
  const percent = Math.round(volume * 100);
  return (
    <div ref={ref} className="rmMenu" style={{ left, top }} onContextMenu={(e) => e.preventDefault()}>
      <div className="rmMenuHead">
        <Avatar name={member.name} seed={member.clientId} profile={member.profile} size={26} />
        <b>{own ? "Sua tela" : member.name}</b>
      </div>
      {!own && live?.audio && (
        <div className="rmMenuVolume">
          <span>Volume da tela <em>{muted ? "mudo" : `${percent}%`}</em></span>
          <input type="range" min={0} max={10} step={0.05} value={muted ? 0 : volume} onChange={(e) => onVolume(Number(e.target.value))} aria-label="Volume da tela" style={{ "--fill": `${((muted ? 0 : volume) / 10) * 100}%` }} />
          <div className="rmMenuMarks"><span>0%</span><span>100%</span><span>1000%</span></div>
        </div>
      )}
      {!own && live?.audio && (
        <button onClick={onAutoLevel} title="Nivela o som: barulho alto não estoura e o que é baixinho sobe.">
          <Waveform size={15} /> Volume automático {autoLevel && <Check size={14} weight="bold" className="rmMenuCheck" />}
        </button>
      )}
      {zoomed && <button onClick={onResetZoom}><MagnifyingGlassMinus size={15} /> Tirar o zoom</button>}
      {!own && live?.audio && <button onClick={onMute}>{muted ? <SpeakerSimpleHigh size={15} /> : <SpeakerSlash size={15} />} {muted ? "Ativar o som" : "Silenciar"}</button>}
      {onPing && <button onClick={onPing}><Crosshair size={15} /> Apontar aqui</button>}
      {onClearDrawings && <button onClick={onClearDrawings} title={own ? "Apaga tudo que desenharam na sua tela" : "Apaga o que você desenhou nesta tela"}><Eraser size={15} /> Limpar desenhos</button>}
      {!own && (
        <button onClick={() => { setWatchQuality(member.id, quality === "low" ? "auto" : "low"); onClose(); }} title="Para conexão ruim: a imagem vem mais leve (menos resolução e dados) e trava menos.">
          <Gauge size={15} /> {quality === "low" ? "Qualidade automática" : "Qualidade leve"}
        </button>
      )}
      {own && (
        <button onClick={() => { setPingOverlayEnabled(!pingOverlayEnabled()); onClose(); }} title="Quando alguém apontar na sua tela, a marquinha aparece na sua tela de verdade (por cima do jogo). Funciona com tela inteira ou janela.">
          <Crosshair size={15} /> Marcas na minha tela {pingOverlayEnabled() && <Check size={14} weight="bold" className="rmMenuCheck" />}
        </button>
      )}
      {own && <button onClick={onTogglePreview}>{previewHidden ? <Eye size={15} /> : <EyeSlash size={15} />} {previewHidden ? "Mostrar a prévia" : "Ocultar a prévia"}</button>}
      {!(own && previewHidden) && <button onClick={onFullscreen}><CornersOut size={15} /> Tela cheia</button>}
      {!(own && previewHidden) && <button onClick={onPopout}><PictureInPicture size={15} /> Abrir em janela fixa</button>}
      {!own && <button onClick={onProfile}><UserCircle size={15} /> Ver perfil</button>}
      {own ? (
        <button className="danger" onClick={() => { stopShare(); onClose(); }}><StopCircle size={15} /> Parar de compartilhar</button>
      ) : (
        <button className="danger" onClick={() => { unwatch(member.id); onClose(); }}><X size={15} /> Parar de assistir</button>
      )}
    </div>
  );
}

function StreamTile({ member, stream, focused, onFocus, own = false, watchers = 0, viewerIds = [], members = [], pings = [], drawings = [], me = "", pingNotice = "", audioSources = [], reduced = false, encoder = "", limit = "", onOpenProfile }) {
  const tileRef = useRef(null);
  const volumeKey = member.clientId || member.id;
  const [volume, setVolume] = useState(() => readVolume(volumeKey));
  const [muted, setMuted] = useState(false);
  const [menu, setMenu] = useState(null);
  const [idle, setIdle] = useState(false);
  const [previewHidden, setPreviewHidden] = useState(() => own && readHideOwnPreview());
  const [pingMode, setPingMode] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [drawTool, setDrawTool] = useState("pen");
  const shareState = useScreenShare();
  const [sticker, setSticker] = useState(STICKERS[0]);
  const laserSent = useRef(0);
  const [textDraft, setTextDraft] = useState(null); // { x, y, left, top } enquanto escreve
  const [selection, setSelection] = useState(null); // { left, top, width, height } em px dentro da tela, enquanto arrasta
  const markRef = useRef(null);
  const [autoLevel, setAutoLevel] = useState(() => !own && readAutoVolume(member.clientId || member.id));
  // Zoom: rodinha do mouse em cima da tela (na tela em destaque) e arrastar para mover.
  const [view, setView] = useState({ z: 1, x: 0, y: 0 });
  const dragRef = useRef(null);
  const zoomed = view.z > 1.001;
  const detail = useDetailMode();
  const clampView = (z, x, y) => {
    const rect = tileRef.current?.getBoundingClientRect();
    if (!rect || z <= 1.001) return { z: 1, x: 0, y: 0 };
    return { z, x: Math.min(0, Math.max(rect.width * (1 - z), x)), y: Math.min(0, Math.max(rect.height * (1 - z), y)) };
  };
  const resetZoom = () => setView({ z: 1, x: 0, y: 0 });
  useEffect(() => { resetZoom(); }, [stream?.stream]); // tela nova: sem zoom
  useEffect(() => {
    // A tela mudou de tamanho (abriu o chat, janela maior...): o zoom acompanha em vez de sair do lugar.
    const tile = tileRef.current;
    if (!tile || typeof ResizeObserver === "undefined") return undefined;
    let last = tile.getBoundingClientRect();
    const observer = new ResizeObserver(() => {
      const now = tile.getBoundingClientRect();
      if (!last.width || !last.height || (now.width === last.width && now.height === last.height)) return;
      const sx = now.width / last.width;
      const sy = now.height / last.height;
      last = now;
      setView((current) => (current.z > 1.001 ? clampView(current.z, current.x * sx, current.y * sy) : current));
    });
    observer.observe(tile);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const tile = tileRef.current;
    if (!tile) return undefined;
    // passive: false para a rodinha nao rolar a pagina enquanto da zoom
    const onWheel = (event) => {
      if (!focused || !stream?.stream || (own && previewHidden)) return;
      event.preventDefault();
      if (event.target?.closest?.(".rmDrawImage.mine")) return; // rodinha em cima da sua imagem muda o tamanho dela
      const rect = tile.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      setView((current) => {
        const step = Math.min(2, Math.max(0.5, Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0018)))); // rodinha: ~1,2x por clique; touchpad: suave
        const z = Math.min(4, Math.max(1, current.z * step));
        return clampView(z, cx - (cx - current.x) * (z / current.z), cy - (cy - current.y) * (z / current.z));
      });
    };
    tile.addEventListener("wheel", onWheel, { passive: false });
    return () => tile.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused, stream?.stream, own, previewHidden]);
  const startDrag = (event) => {
    if (drawMode) { if (event.button === 0) startDraw(event); return; }
    if (event.button === 0 && (event.altKey || pingMode) && stream?.stream && !(own && previewHidden)) { startMark(event); return; }
    if (!zoomed || event.button !== 0 || event.altKey || pingMode) return;
    const start = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
    dragRef.current = start;
    const move = (e) => {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) start.moved = true;
      setView((current) => clampView(current.z, start.vx + dx, start.vy + dy));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setTimeout(() => { if (dragRef.current === start) dragRef.current = null; }, 0);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const toggleAutoLevel = () => {
    const next = !autoLevel;
    setAutoLevel(next);
    saveAutoVolume(member.clientId || member.id, next);
  };
  // ---- modo desenho ----
  const startDraw = (event) => {
    if (!stream?.stream || (own && previewHidden)) return;
    const point = videoPointClamped(tileRef.current, event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    if (drawTool === "text") {
      const tileRect = tileRef.current.getBoundingClientRect();
      setTextDraft({ x: point.x, y: point.y, left: event.clientX - tileRect.left, top: event.clientY - tileRect.top });
      return;
    }
    if (drawTool === "laser") return; // o laser so segue o mouse
    if (drawTool === "sticker") {
      sendDraw(member.id, { op: "sticker", id: newDrawId(), x: point.x, y: point.y, emoji: sticker });
      return;
    }
    if (drawTool === "arrow") {
      const id = newDrawId();
      let end = { x: point.x, y: point.y };
      let lastSent = 0;
      let pendingTimer = null;
      const flush = () => {
        clearTimeout(pendingTimer);
        pendingTimer = null;
        lastSent = Date.now();
        const box = point.box;
        if (Math.hypot((end.x - point.x) * box.width, (end.y - point.y) * box.height) < 12) return;
        sendDraw(member.id, { op: "arrow", id, pts: [point.x, point.y, end.x, end.y] });
      };
      const move = (e) => {
        const next = videoPointClamped(tileRef.current, e.clientX, e.clientY);
        if (!next) return;
        end = { x: next.x, y: next.y };
        if (Date.now() - lastSent > 60) flush();
        else if (!pendingTimer) pendingTimer = setTimeout(flush, 60);
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        flush();
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
      return;
    }
    // Caneta: o traco vai sendo mandado enquanto desenha (quem transmite ve aparecendo ao vivo).
    const id = newDrawId();
    const pts = [point.x, point.y];
    let lastSent = 0;
    let pendingTimer = null;
    const flush = () => {
      clearTimeout(pendingTimer);
      pendingTimer = null;
      lastSent = Date.now();
      sendDraw(member.id, { op: "stroke", id, pts: simplifyPoints(pts) });
    };
    const move = (e) => {
      const next = videoPointClamped(tileRef.current, e.clientX, e.clientY);
      if (!next) return;
      pts.push(next.x, next.y);
      if (Date.now() - lastSent > 60) flush();
      else if (!pendingTimer) pendingTimer = setTimeout(flush, 60);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (pts.length === 2) pts.push(pts[0] + 0.001, pts[1] + 0.001); // um clique vira um pontinho
      flush();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  // Arrastar uma imagem/texto seu: cada movimento vai na hora (quem transmite ve andando, como uma janela).
  const grabItem = (item, event) => {
    const start = videoPointClamped(tileRef.current, event.clientX, event.clientY);
    if (!start) return;
    const id = item.key.slice(item.key.lastIndexOf(":") + 1);
    const offset = { x: item.x - start.x, y: item.y - start.y };
    let last = { x: item.x, y: item.y };
    let lastSent = 0;
    let pendingTimer = null;
    const flush = () => {
      clearTimeout(pendingTimer);
      pendingTimer = null;
      lastSent = Date.now();
      sendDraw(member.id, { op: "move", id, x: last.x, y: last.y });
    };
    // Segurando parado, a imagem nao pode sumir (os 3 s contam depois de soltar).
    const keepAlive = setInterval(flush, 1000);
    const move = (e) => {
      const point = videoPointClamped(tileRef.current, e.clientX, e.clientY);
      if (!point) return;
      last = { x: Math.min(1, Math.max(0, point.x + offset.x)), y: Math.min(1, Math.max(0, point.y + offset.y)) };
      if (Date.now() - lastSent > 33) flush();
      else if (!pendingTimer) pendingTimer = setTimeout(flush, 33);
    };
    const up = () => {
      clearInterval(keepAlive);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      flush();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const resizeItem = (item, factor) => {
    const w = Math.min(1, Math.max(0.03, item.w * factor));
    const h = Math.min(1, Math.max(0.03, item.h * (w / item.w)));
    sendDraw(member.id, { op: "move", id: item.key.slice(item.key.lastIndexOf(":") + 1), x: item.x, y: item.y, w, h });
  };
  // Arrastar um canto da sua imagem: o canto oposto fica parado e a imagem cresce/encolhe sem deformar.
  const startResize = (item, dx, dy, event) => {
    const start = videoPointClamped(tileRef.current, event.clientX, event.clientY);
    if (!start) return;
    const { box } = start;
    const id = item.key.slice(item.key.lastIndexOf(":") + 1);
    const fixed = { x: item.x - (dx * item.w) / 2, y: item.y - (dy * item.h) / 2 };
    const ratio = (item.w * box.width) / (item.h * box.height); // largura/altura em pixels
    let next = { x: item.x, y: item.y, w: item.w, h: item.h };
    let lastSent = 0;
    let pendingTimer = null;
    const flush = () => {
      clearTimeout(pendingTimer);
      pendingTimer = null;
      lastSent = Date.now();
      sendDraw(member.id, { op: "move", id, ...next });
    };
    const keepAlive = setInterval(flush, 1000);
    const move = (e) => {
      const point = videoPointClamped(tileRef.current, e.clientX, e.clientY);
      if (!point) return;
      let w;
      let h;
      const admin = getAdmin();
      const free = admin.on && admin.freeResize && !e.shiftKey;
      if (free) {
        // Modo administrador: estica livre (largura e altura separadas). Shift segura a proporcao.
        w = Math.min(1, Math.max(0.02, Math.abs(point.x - fixed.x)));
        h = Math.min(1, Math.max(0.02, Math.abs(point.y - fixed.y)));
      } else {
        let widthPx = Math.max(Math.abs(point.x - fixed.x) * box.width, Math.abs(point.y - fixed.y) * box.height * ratio);
        widthPx = Math.max(24, widthPx);
        w = widthPx / box.width;
        h = widthPx / ratio / box.height;
        const fit = Math.min(1, 1 / w, 1 / h);
        w = Math.max(0.02, w * fit);
        h = Math.max(0.02, h * fit);
      }
      next = free ? {
        x: Math.min(1, Math.max(0, (fixed.x + Math.min(1, Math.max(0, point.x))) / 2)),
        y: Math.min(1, Math.max(0, (fixed.y + Math.min(1, Math.max(0, point.y))) / 2)),
        w,
        h
      } : {
        x: Math.min(1, Math.max(0, fixed.x + (dx * w) / 2)),
        y: Math.min(1, Math.max(0, fixed.y + (dy * h) / 2)),
        w,
        h
      };
      if (Date.now() - lastSent > 33) flush();
      else if (!pendingTimer) pendingTimer = setTimeout(flush, 33);
    };
    const up = () => {
      clearInterval(keepAlive);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      flush();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  // index >= 0: varias imagens de uma vez (modo administrador) -> cada uma num lugar aleatorio.
  const placeImage = async (file, index = -1) => {
    try {
      const { src, width, height } = await shrinkImage(file);
      const video = tileRef.current?.querySelector("video.rmVideo");
      const vw = video?.videoWidth || 16;
      const vh = video?.videoHeight || 9;
      // Modo administrador: lugar e tamanho escolhidos (ou lugares salvos, onde a imagem pode ir esticada).
      const spots = adminImagePlacements(index) || [{ x: 0.5, y: 0.5, w: 0.25 }];
      const fx = getAdmin().on ? getAdmin().imageFx : "";
      for (const spot of spots) {
        let w = spot.w || 0.25;
        let h = spot.h || Math.min(0.9, (w * vw * height) / width / vh);
        if (!spot.h && h === 0.9) w = (0.9 * vh * width) / height / vw;
        sendDraw(member.id, { op: "image", id: newDrawId(), x: spot.x, y: spot.y, w, h, src, ...(fx ? { fx } : {}) });
      }
    } catch {}
  };
  const submitText = (text) => {
    if (textDraft && text.trim()) sendDraw(member.id, { op: "text", id: newDrawId(), x: textDraft.x, y: textDraft.y, text });
    setTextDraft(null);
  };
  const moveLaser = (event) => {
    if (!drawMode || drawTool !== "laser" || Date.now() - laserSent.current < 33) return;
    const point = videoPoint(tileRef.current, event.clientX, event.clientY);
    if (!point) return;
    laserSent.current = Date.now();
    sendDraw(member.id, { op: "laser", id: "laser", x: point.x, y: point.y });
  };
  const clearDrawings = () => (own ? clearMyScreenDrawings() : sendDraw(member.id, { op: "clear" }));
  // Modo administrador: trollagem pronta na tela dele (algumas miram num ponto aleatorio).
  const sendTroll = (troll) => {
    const admin = getAdmin();
    const aim = ["crack", "bomb", "spider"].includes(troll);
    sendDraw(member.id, {
      op: "troll", id: newDrawId(), troll,
      x: aim ? 0.2 + Math.random() * 0.6 : 0.5, y: aim ? 0.25 + Math.random() * 0.5 : troll === "marquee" ? 0.5 : 0.5,
      music: admin.trollMusic, text: admin.trollText
    });
  };
  useEffect(() => {
    if (!drawMode) return undefined;
    const key = (event) => { if (event.key === "Escape" && !textDraft) setDrawMode(false); };
    const paste = (event) => {
      const file = [...(event.clipboardData?.files || [])].find((item) => item.type.startsWith("image/"));
      if (file) { event.preventDefault(); placeImage(file); }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("paste", paste);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("paste", paste); };
  }, [drawMode, textDraft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pingMode) return undefined;
    const key = (event) => { if (event.key === "Escape") setPingMode(false); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pingMode]);
  const idleTimer = useRef(null);
  const mediaStream = stream?.stream || null;
  const hideVideo = own && previewHidden;
  const togglePreview = () => {
    const next = !previewHidden;
    setPreviewHidden(next);
    saveHideOwnPreview(next);
    if (next) closePopout(member);
  };
  // Igual ao Discord: com o mouse parado em cima da tela, os botoes e o cursor somem.
  const wake = () => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), 2500);
  };
  useEffect(() => () => clearTimeout(idleTimer.current), []);
  const hasAudio = !own && Boolean(member.live?.audio);
  useStreamGain(mediaStream, hasAudio, muted ? 0 : volume, autoLevel);
  useEffect(() => () => { if (!own) closePopout(member); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fullscreen = () => {
    const el = tileRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else el.requestFullscreen?.().catch(() => {});
  };
  const changeVolume = (value) => {
    setVolume(value);
    setMuted(false);
    saveVolume(volumeKey, value);
  };
  const status = own ? "live" : stream?.status;
  const tileInfo = own
    ? `${watchers} assistindo${detail && audioSources.length ? ` · som: ${audioSources.join(", ")}` : ""}${reduced ? " · qualidade reduzida (conexão ruim)" : ""}${encoder === "cpu" ? " · vídeo no processador (pesa mais no jogo)" : ""}${limit === "bandwidth" ? " · sua internet de envio está no limite" : limit === "cpu" ? " · seu PC não está dando conta de codificar" : ""}`
    : detail ? statText(stream?.stats) : stream?.stats ? "" : "Conectando...";
  // "Olha aqui": Alt + clique, o botao da mira ou o menu do botao direito.
  const pingAt = (clientX, clientY) => {
    const point = videoPoint(tileRef.current, clientX, clientY);
    if (point) sendPing(member.id, point.x, point.y);
    return Boolean(point);
  };
  // Alt + arrastar (ou o botao da mira + arrastar): marca uma area. Soltar sem arrastar continua sendo o ping.
  const startMark = (event) => {
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY };
    const mark = { start, moved: false };
    markRef.current = mark;
    const move = (e) => {
      if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 6) mark.moved = true;
      if (!mark.moved) return;
      const tileRect = tileRef.current?.getBoundingClientRect();
      if (!tileRect) return;
      setSelection({
        left: Math.min(start.x, e.clientX) - tileRect.left,
        top: Math.min(start.y, e.clientY) - tileRect.top,
        width: Math.abs(e.clientX - start.x),
        height: Math.abs(e.clientY - start.y)
      });
    };
    const up = (e) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setSelection(null);
      if (!mark.moved) return; // o clique cuida do ping
      const area = videoArea(tileRef.current, start, { x: e.clientX, y: e.clientY });
      if (area) sendPing(member.id, area.x, area.y, area);
      setPingMode(false);
      setTimeout(() => { if (markRef.current === mark) markRef.current = null; }, 0);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const clickTile = (event) => {
    if (drawMode) return; // no modo desenho o clique e da caneta/texto
    if (markRef.current?.moved) return; // foi uma area marcada, nao um clique
    if (dragRef.current?.moved) return; // foi um arraste do zoom, nao um clique
    if ((event.altKey || pingMode) && mediaStream && !hideVideo) {
      if (pingAt(event.clientX, event.clientY)) setPingMode(false);
      return;
    }
    if (!focused) onFocus(member.id);
  };
  return (
    <div
      ref={tileRef}
      className={`rmTile ${focused ? "focused" : ""} ${idle && !menu && !drawMode ? "idle" : ""} ${pingMode || drawMode ? "pinging" : ""} ${zoomed ? "zoomed" : ""}`}
      onClick={clickTile}
      onMouseDown={startDrag}
      onMouseMove={(event) => { wake(); moveLaser(event); }}
      onMouseEnter={wake}
      onMouseLeave={() => { clearTimeout(idleTimer.current); setIdle(false); }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
    >
      {mediaStream && !hideVideo && (
        <VideoView
          stream={mediaStream}
          className="rmVideo"
          muted
          onDoubleClick={fullscreen}
          style={zoomed ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, transformOrigin: "0 0" } : undefined}
        />
      )}
      {zoomed && (
        <button className="rmZoomPill" onClick={(e) => { e.stopPropagation(); resetZoom(); }} title="Tirar o zoom">
          {view.z.toFixed(1).replace(".", ",")}× <X size={12} weight="bold" />
        </button>
      )}
      {hideVideo && (
        <div className="rmOwnHidden">
          <Avatar name={member.name} seed={member.clientId} profile={member.profile} size={focused ? 64 : 34} live />
          <b>Você está ao vivo</b>
          <button className="btn btn-ghost" onClick={(e) => { e.stopPropagation(); togglePreview(); }} title="A prévia some só aqui: quem assiste continua vendo a sua tela."><Eye size={15} /> Mostrar a prévia</button>
        </div>
      )}
      {!hideVideo && <DrawLayer tileRef={tileRef} items={drawings} view={view} me={me} editable={drawMode} onGrab={grabItem} onResize={resizeItem} onResizeStart={startResize} />}
      {!hideVideo && <PingLayer tileRef={tileRef} pings={pings} view={view} />}
      {drawMode && !hideVideo && <DrawToolbar tool={drawTool} onTool={setDrawTool} sticker={sticker} onSticker={setSticker} onImage={placeImage} onClear={clearDrawings} onClose={() => { setDrawMode(false); setTextDraft(null); }} lastImage={drawings.filter((item) => item.from === me && item.kind === "image").at(-1) || null} own={own} onTroll={sendTroll} targetId={member.id} targetName={member.name} remote={shareState.remoteSounds?.[member.id] || null} />}
      {textDraft && (
        <input
          className="rmDrawInput"
          style={{ left: textDraft.left, top: textDraft.top }}
          autoFocus
          maxLength={120}
          placeholder="Escreva e aperte Enter"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") e.currentTarget.value = ""; if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur(); }}
          onBlur={(e) => submitText(e.currentTarget.value)}
        />
      )}
      {status === "connecting" && <div className="rmTileWait"><span className="ssSpinner" /> Abrindo a tela de {member.name}...</div>}
      {status === "reconnecting" && <div className="rmTileWait"><span className="ssSpinner" /> A conexão caiu. Reconectando com {member.name}...</div>}
      {status === "live" && stream?.unstable && <div className="rmTileUnstable"><WifiSlash size={14} /> Conexão instável...</div>}
      {selection && <div className="rmMarkDraft" style={selection} />}
      {pingMode && <div className="rmPingHint">Clique para apontar ou arraste para marcar uma área <small>(Esc cancela)</small></div>}
      {!pingMode && pingNotice && <div className="rmPingHint warn">{pingNotice}</div>}
      {status === "error" && <div className="rmTileWait error">{stream.error}</div>}
      <div className="rmTileBar" onClick={(e) => e.stopPropagation()}>
        <span className="rmTileName">
          <span className="rmLivePill small"><span className="ssDot" /> AO VIVO</span>
          <b>{own ? "Você" : member.name}</b>
          {!own && <SignalBars quality={stream?.stats?.quality} stats={stream?.stats} name={member.name} />}
          {!own && status === "live" && <CauseTag stats={stream?.stats} name={member.name} />}
          <ViewerStack ids={viewerIds} members={members} />
          {!own && stream?.quality === "low" && <span className="rmTag" title="Qualidade leve ligada (clique com o botão direito para mudar)">LEVE</span>}
          {tileInfo && <small>{tileInfo}</small>}
        </span>
        {hasAudio && (
          <span className="ssVolume">
            <button className="ssIconBtn light" onClick={() => setMuted((value) => !value)} aria-label={muted ? "Ligar o som" : "Tirar o som"}>
              {muted || volume === 0 ? <SpeakerSlash size={16} /> : <SpeakerSimpleHigh size={16} />}
            </button>
            <input type="range" min={0} max={2} step={0.05} value={muted ? 0 : Math.min(2, volume)} onChange={(e) => changeVolume(Number(e.target.value))} aria-label="Volume" title="Até 200% aqui; clique com o botão direito para ir até 1000%" style={{ "--fill": `${((muted ? 0 : Math.min(2, volume)) / 2) * 100}%` }} />
          </span>
        )}
        {own && (
          <button className="ssIconBtn light" onClick={togglePreview} title={previewHidden ? "Mostrar a prévia da sua tela" : "Ocultar a prévia da sua tela (quem assiste continua vendo)"} aria-label={previewHidden ? "Mostrar a prévia" : "Ocultar a prévia"}>
            {previewHidden ? <Eye size={17} /> : <EyeSlash size={17} />}
          </button>
        )}
        {own && (
          <button className={`ssIconBtn light ${pingOverlayEnabled() ? "" : "off"}`} onClick={() => setPingOverlayEnabled(!pingOverlayEnabled())} title={pingOverlayEnabled() ? "Desenhos, marcas e sons de quem assiste aparecem na sua tela de verdade (por cima do jogo). Clique para desligar tudo." : "Desenhos, marcas e sons de quem assiste estão desligados. Clique para ligar."} aria-label="Desenhos na minha tela">
            {pingOverlayEnabled() ? <PencilSimple size={17} /> : <PencilSimpleSlash size={17} />}
          </button>
        )}
        {mediaStream && !hideVideo && (
          <button className={`ssIconBtn light ${drawMode ? "on" : ""}`} onClick={() => { setDrawMode((value) => !value); setPingMode(false); setTextDraft(null); }} title="Desenhar, escrever ou colocar imagem na tela. Quem transmite vê na tela dele, por cima de tudo." aria-label="Desenhar na tela">
            <Scribble size={17} />
          </button>
        )}
        {mediaStream && !hideVideo && (
          <button className={`ssIconBtn light ${pingMode ? "on" : ""}`} onClick={() => setPingMode((value) => !value)} title="Apontar na tela: clique para apontar ou arraste para marcar uma área. Todo mundo que está vendo vê (atalho: Alt + clique ou Alt + arrastar)" aria-label="Apontar na tela">
            <Crosshair size={17} />
          </button>
        )}
        {!hideVideo && <button className="ssIconBtn light" onClick={() => openPopout(member, mediaStream)} title="Abrir em janela fixa" aria-label="Abrir em janela fixa"><PictureInPicture size={17} /></button>}
        {!hideVideo && <button className="ssIconBtn light" onClick={fullscreen} title="Tela cheia (ou clique duas vezes)" aria-label="Tela cheia"><CornersOut size={17} /></button>}
        {!own && <button className="ssIconBtn light" onClick={() => unwatch(member.id)} title="Parar de assistir" aria-label="Parar de assistir"><X size={16} /></button>}
      </div>
      {menu && (
        <TileMenu
          x={menu.x}
          y={menu.y}
          member={member}
          own={own}
          live={member.live}
          volume={volume}
          muted={muted}
          previewHidden={previewHidden}
          onTogglePreview={() => { setMenu(null); togglePreview(); }}
          onPing={mediaStream && !hideVideo && videoPoint(tileRef.current, menu.x, menu.y) ? () => { pingAt(menu.x, menu.y); setMenu(null); } : null}
          onClearDrawings={drawings.some((item) => own || item.from === me) ? () => { clearDrawings(); setMenu(null); } : null}
          quality={stream?.quality}
          autoLevel={autoLevel}
          onAutoLevel={() => { toggleAutoLevel(); setMenu(null); }}
          zoomed={zoomed}
          onResetZoom={() => { resetZoom(); setMenu(null); }}
          onVolume={changeVolume}
          onMute={() => setMuted((value) => !value)}
          onFullscreen={() => { setMenu(null); fullscreen(); }}
          onPopout={() => { setMenu(null); if (mediaStream) openPopout(member, mediaStream); }}
          onProfile={() => { setMenu(null); onOpenProfile?.(member); }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function Stage({ share, setToast, onShare, onOpenProfile }) {
  const detail = useDetailMode();
  const me = share.me;
  const members = share.members;
  const watchedIds = Object.keys(share.streams);
  const liveOthers = members.filter((member) => member.live && member.id !== me);
  const notWatched = liveOthers.filter((member) => !share.streams[member.id]);
  const tiles = [
    ...watchedIds.map((id) => members.find((member) => member.id === id)).filter(Boolean).map((member) => ({ member, stream: share.streams[member.id], own: false })),
    ...(share.share ? [{ member: members.find((member) => member.id === me) || { id: me, name: "Você" }, stream: { stream: share.share.preview || share.share.stream, hasAudio: false, status: "live" }, own: true }] : [])
  ];
  const focusId = tiles.some((tile) => tile.member.id === share.focus) ? share.focus : tiles[0]?.member.id;
  const focused = tiles.find((tile) => tile.member.id === focusId);
  const others = tiles.filter((tile) => tile !== focused);
  const tileProps = (tile) => ({
    member: tile.member,
    stream: tile.stream,
    own: tile.own,
    watchers: share.watchers.length,
    viewerIds: tile.own ? share.watchers : tile.member.live?.viewers || [],
    members: share.members,
    pings: (share.pings || []).filter((ping) => ping.stream === tile.member.id),
    drawings: (share.drawings || []).filter((item) => item.stream === tile.member.id),
    me: share.me,
    pingNotice: share.pingNotice?.stream === tile.member.id ? share.pingNotice.text : "",
    audioSources: tile.own ? share.share?.audioSources || [] : [],
    reduced: tile.own ? Boolean(share.share?.reduced) : false,
    encoder: tile.own ? share.share?.encoder || "" : "",
    limit: tile.own ? share.share?.limit || "" : "",
    onFocus: setFocus,
    onOpenProfile
  });

  return (
    <div className="rmStage">
      {tiles.length === 0 ? (
        <div className="rmEmpty">
          <Screencast size={46} weight="duotone" />
          {liveOthers.length > 0 ? (
            <>
              <b>{liveOthers.length === 1 ? `${liveOthers[0].name} está ao vivo` : `${liveOthers.length} pessoas ao vivo`}</b>
              <div className="rmLiveCards">
                {liveOthers.map((member) => (
                  <button key={member.id} className="rmLiveCard" onClick={() => watch(member.id)}>
                    <Avatar name={member.name} seed={member.clientId} profile={member.profile} size={40} live />
                    <span><b>{member.name}</b><small>{member.live.title}{detail && member.live.quality ? ` · ${member.live.quality}` : ""}{detail && member.live.audio ? " · com som" : ""}</small></span>
                    <span className="rmLiveCardBtn"><Eye size={15} /> Assistir</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <b>Ninguém está compartilhando a tela</b>
              <button className="btn btn-primary rmShareCta" onClick={onShare}><Broadcast size={17} weight="fill" /> Compartilhar tela</button>
            </>
          )}
        </div>
      ) : (
        <>
          {focused && <StreamTile key={`f-${focused.member.id}`} {...tileProps(focused)} focused />}
          {(others.length > 0 || notWatched.length > 0) && (
            <div className="rmStrip">
              {others.map((tile) => <StreamTile key={`s-${tile.member.id}`} {...tileProps(tile)} />)}
              {notWatched.map((member) => (
                <button key={`n-${member.id}`} className="rmStripLive" onClick={() => watch(member.id)}>
                  <Avatar name={member.name} seed={member.clientId} profile={member.profile} size={30} live />
                  <span><b>{member.name}</b><small>{member.live.title}</small></span>
                  <Eye size={15} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function formatBytes(bytes) {
  if (!bytes) return "";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDuration(seconds) {
  if (!seconds) return "";
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// Som mandado no chat: ouve aqui mesmo e salva no seu soundboard com um clique.
function SoundAttachment({ attachment, mine, setToast, call }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => () => audioRef.current?.pause(), []);
  const toggle = () => {
    if (!attachment.data) return;
    if (playing) {
      audioRef.current?.pause();
      return;
    }
    const audio = audioRef.current || new Audio(attachment.data);
    audioRef.current = audio;
    audio.volume = 0.8;
    audio.ontimeupdate = () => setProgress(audio.duration ? audio.currentTime / audio.duration : 0);
    audio.onended = () => { setPlaying(false); setProgress(0); };
    audio.onpause = () => setPlaying(false);
    audio.play().then(() => setPlaying(true)).catch(() => setToast?.("Não consegui tocar esse som."));
  };
  const save = async () => {
    setSaving(true);
    try {
      const filePath = await saveSoundToDisk(attachment);
      await call?.("/api/sounds/add", { paths: [filePath] });
      setSaved(true);
      setToast?.(`"${attachment.name}" foi para o seu soundboard!`);
    } catch (error) {
      setToast?.(error.message || "Não consegui salvar o som.");
    } finally {
      setSaving(false);
    }
  };
  if (attachment.expired || !attachment.data) return <div className="rmAttach expired">Som que não está mais disponível.</div>;
  return (
    <div className={`rmSound ${attachment.voice ? "voice" : ""}`}>
      <button className={`rmSoundPlay ${playing ? "on" : ""}`} onClick={toggle} aria-label={playing ? "Parar" : "Ouvir"}>
        {playing ? <Stop size={15} weight="fill" /> : <Play size={15} weight="fill" />}
      </button>
      <div className="rmSoundInfo">
        <b>{attachment.voice ? <><Microphone size={12} weight="fill" /> Mensagem de voz</> : attachment.name}</b>
        <span className="rmSoundBar"><span style={{ width: `${progress * 100}%` }} /></span>
        <small>{[formatDuration(attachment.duration), formatBytes(attachment.size)].filter(Boolean).join(" · ")}</small>
      </div>
      <button className="btn btn-ghost ssSmallBtn rmSoundSave" onClick={save} disabled={saving || saved} title="Baixar para o seu soundboard">
        {saved ? <Check size={14} weight="bold" /> : <DownloadSimple size={14} weight="bold" />} {saved ? "Salvo" : saving ? "Salvando..." : "Salvar"}
      </button>
    </div>
  );
}

function ImageAttachment({ attachment, onOpen }) {
  if (attachment.expired || !attachment.data) return <div className="rmAttach expired">Imagem que não está mais disponível.</div>;
  const ratio = attachment.width && attachment.height ? attachment.width / attachment.height : 16 / 9;
  return (
    <button className="rmImage" onClick={() => onOpen(attachment)} style={{ aspectRatio: String(Math.min(2.4, Math.max(0.5, ratio))) }} title="Abrir">
      <img src={attachment.data} alt={attachment.name} loading="lazy" />
    </button>
  );
}

// Video no chat: toca ali mesmo; "Salvar o áudio" manda so o som para o seu soundboard.
function VideoAttachment({ attachment, setToast, call }) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  if (attachment.expired || !attachment.data) return <div className="rmAttach expired">Vídeo que não está mais disponível.</div>;
  const saveAudio = async () => {
    setSaving(true);
    try {
      const filePath = await saveSoundToDisk(attachment);
      await call?.("/api/sounds/add", { paths: [filePath] });
      setSaved(true);
      setToast?.(`O áudio de "${attachment.name}" foi para o seu soundboard!`);
    } catch (error) {
      setToast?.(error.message || "Não consegui salvar o áudio.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rmVideoMsg">
      <ChatVideoPlayer
        src={attachment.data}
        name={attachment.name}
        onSaveAudio={saveAudio}
        saveState={saved ? "done" : saving ? "busy" : "idle"}
        onDownload={() => {
          const link = document.createElement("a");
          link.href = attachment.data;
          link.download = `${attachment.name || "video"}.mp4`;
          link.click();
        }}
      />
      <div className="rmVideoBar">
        <small>{[attachment.name, formatDuration(attachment.duration), formatBytes(attachment.size)].filter(Boolean).join(" · ")}</small>
        <button className="btn btn-ghost ssSmallBtn" onClick={saveAudio} disabled={saving || saved} title="Tira o áudio do vídeo e põe no seu soundboard">
          {saved ? <Check size={14} weight="bold" /> : <MusicNotes size={14} />} {saved ? "No soundboard" : saving ? "Salvando..." : "Salvar o áudio"}
        </button>
      </div>
    </div>
  );
}

// Visualizador de imagens do chat, como o do Discord: rodinha da zoom no ponto do mouse, arrastar move, dois
// cliques alternam 100%/200%, girar, salvar e passar para a anterior/proxima (setas do teclado tambem).
function Lightbox({ items, index, onIndex, onClose, setToast }) {
  const attachment = items[index];
  const [view, setView] = useState({ z: 1, x: 0, y: 0, r: 0 });
  const stageRef = useRef(null);
  const dragRef = useRef(null);
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (event.key === "ArrowRight" && index < items.length - 1) onIndex(index + 1);
      else if (event.key === "+" || event.key === "=") zoomBy(1.25);
      else if (event.key === "-") zoomBy(1 / 1.25);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const cx = event.clientX - rect.left - rect.width / 2;
      const cy = event.clientY - rect.top - rect.height / 2;
      setView((current) => {
        const z = Math.min(8, Math.max(1, current.z * Math.exp(-event.deltaY * 0.0018)));
        if (z === 1) return { ...current, z: 1, x: 0, y: 0 };
        const k = z / current.z;
        return { ...current, z, x: cx - (cx - current.x) * k, y: cy - (cy - current.y) * k };
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);
  const zoomBy = (factor) => setView((current) => {
    const z = Math.min(8, Math.max(1, current.z * factor));
    return z === 1 ? { ...current, z: 1, x: 0, y: 0 } : { ...current, z, x: current.x * (z / current.z), y: current.y * (z / current.z) };
  });
  const startDrag = (event) => {
    if (view.z <= 1 || event.button !== 0) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y };
    dragRef.current = start;
    const move = (e) => setView((current) => ({ ...current, x: start.vx + e.clientX - start.x, y: start.vy + e.clientY - start.y }));
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); dragRef.current = null; };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const save = async () => {
    try {
      const saved = await saveImageToDisk(attachment);
      if (saved) setToast?.("Imagem salva!");
    } catch (error) {
      setToast?.(error.message);
    }
  };
  if (!attachment) return null;
  return (
    <div className="rmViewer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="rmViewerTop">
        <span className="rmViewerName">{attachment.name}{items.length > 1 ? ` · ${index + 1} de ${items.length}` : ""}</span>
        <div className="rmViewerTools">
          <button onClick={() => zoomBy(1 / 1.25)} title="Diminuir (-)" aria-label="Diminuir o zoom"><MagnifyingGlassMinus size={18} /></button>
          <span className="rmViewerZoom">{Math.round(view.z * 100)}%</span>
          <button onClick={() => zoomBy(1.25)} title="Aumentar (+)" aria-label="Aumentar o zoom"><MagnifyingGlassPlus size={18} /></button>
          <button onClick={() => setView((current) => ({ ...current, r: (current.r + 90) % 360 }))} title="Girar" aria-label="Girar"><ArrowClockwise size={18} /></button>
          <button onClick={save} title="Salvar imagem" aria-label="Salvar imagem"><DownloadSimple size={18} /></button>
          <button className="close" onClick={onClose} title="Fechar (Esc)" aria-label="Fechar"><X size={18} /></button>
        </div>
      </div>
      <div
        ref={stageRef}
        className={`rmViewerStage ${view.z > 1 ? "zoomed" : ""}`}
        onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); else startDrag(e); }}
        onDoubleClick={() => setView((current) => (current.z > 1 ? { ...current, z: 1, x: 0, y: 0 } : { ...current, z: 2 }))}
      >
        <img
          src={attachment.data}
          alt={attachment.name}
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z}) rotate(${view.r}deg)` }}
        />
      </div>
      {index > 0 && <button className="rmViewerNav prev" onClick={() => onIndex(index - 1)} aria-label="Anterior"><CaretLeft size={26} weight="bold" /></button>}
      {index < items.length - 1 && <button className="rmViewerNav next" onClick={() => onIndex(index + 1)} aria-label="Próxima"><CaretRight size={26} weight="bold" /></button>}
    </div>
  );
}

function SoundPicker({ sounds, onClose, setToast, call }) {
  const [query, setQuery] = useState("");
  const [sending, setSending] = useState("");
  const previewRef = useRef(null);
  useEffect(() => () => previewRef.current?.pause(), []);
  const list = (sounds || []).filter((sound) => sound.path && (!query.trim() || String(sound.name || "").toLowerCase().includes(query.trim().toLowerCase()))).slice(0, 80);
  const preview = (sound) => {
    previewRef.current?.pause();
    const audio = new Audio("file:///" + String(sound.path).replace(/\\/g, "/"));
    audio.volume = 0.6;
    previewRef.current = audio;
    audio.play().catch(() => {});
  };
  const send = async (sound) => {
    setSending(sound.id);
    try {
      previewRef.current?.pause();
      const result = await sendSound(sound, call);
      if (result?.trimmed) setToast?.("Esse som passa de 5 minutos: foram só os 5 primeiros.");
      onClose();
    } catch (error) {
      setToast?.(error.message);
    } finally {
      setSending("");
    }
  };
  return (
    <div className="modalOverlay" onClick={onClose}>
      <div className="modalContent rmModal rmSoundPicker" onClick={(e) => e.stopPropagation()}>
        <div className="rmModalHead"><MusicNotes size={18} weight="fill" /> <b>Mandar um som no chat</b></div>
        <p className="ssMuted small">Até 5 minutos por som.</p>
        <label className="ssSearch rmSoundSearch">
          <MagnifyingGlass size={14} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Procurar no seu soundboard" />
        </label>
        <div className="rmSoundList">
          {list.length === 0 && <p className="ssMuted small">Nenhum som encontrado.</p>}
          {list.map((sound) => (
            <div key={sound.id} className="rmSoundRow">
              <button className="ssIconBtn" onClick={() => preview(sound)} aria-label="Ouvir"><Play size={13} weight="fill" /></button>
              <span>{sound.name}</span>
              {Number(sound.duration) > 0 && <small className="rmSoundLen">{formatDuration(Math.min(Number(sound.duration), 600))}{Number(sound.duration) > MAX_VOICE_SECONDS ? " · vai até 5:00" : ""}</small>}
              <button className="btn btn-primary ssSmallBtn" disabled={Boolean(sending)} onClick={() => send(sound)}>
                {sending === sound.id ? "Enviando..." : <><PaperPlaneRight size={13} weight="fill" /> Mandar</>}
              </button>
            </div>
          ))}
        </div>
        <div className="rmModalActions"><button className="btn btn-ghost ssSmallBtn" onClick={onClose}>Fechar</button></div>
      </div>
    </div>
  );
}

// Grava uma mensagem de voz (ate 5 minutos) com o microfone padrao do Windows.
function VoiceRecorder({ onCancel, onSend, setToast }) {
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const recorder = useRef(null);
  const chunks = useRef([]);
  const media = useRef(null);
  const sendOnStop = useRef(false);
  const startedAt = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let meterCtx = null;
    let raf = 0;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        media.current = stream;
        const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
        const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64000 });
        recorder.current = rec;
        rec.ondataavailable = (event) => { if (event.data.size) chunks.current.push(event.data); };
        rec.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          const duration = (performance.now() - startedAt.current) / 1000;
          if (sendOnStop.current) onSend(new Blob(chunks.current, { type: "audio/webm" }), Math.min(MAX_VOICE_SECONDS, duration));
        };
        startedAt.current = performance.now();
        rec.start(250);
        timer = setInterval(() => {
          const elapsed = (performance.now() - startedAt.current) / 1000;
          setSeconds(elapsed);
          if (elapsed >= MAX_VOICE_SECONDS && rec.state === "recording") {
            sendOnStop.current = true;
            rec.stop();
          }
        }, 200);
        // medidor de volume para mostrar que esta captando
        meterCtx = new AudioContext();
        const analyser = meterCtx.createAnalyser();
        analyser.fftSize = 512;
        meterCtx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (const value of data) peak = Math.max(peak, Math.abs(value - 128));
          setLevel(peak / 128);
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        setToast?.("Não consegui usar o microfone para gravar.");
        onCancel();
      }
    })();
    return () => {
      cancelled = true;
      clearInterval(timer);
      cancelAnimationFrame(raf);
      try { meterCtx?.close(); } catch {}
      if (recorder.current?.state === "recording") {
        sendOnStop.current = false;
        recorder.current.stop();
      }
      media.current?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = () => {
    if (recorder.current?.state === "recording") {
      sendOnStop.current = true;
      recorder.current.stop();
    }
  };

  return (
    <div className="rmRecorder">
      <span className="rmRecDot" style={{ transform: `scale(${1 + level * 1.4})` }} />
      <span className="rmRecTime">{formatDuration(seconds) || "0:00"}</span>
      <span className="rmRecLimit">/ 5:00</span>
      <span className="rmRecBar"><span style={{ width: `${Math.min(100, (seconds / MAX_VOICE_SECONDS) * 100)}%` }} /></span>
      <button type="button" className="ssIconBtn" onClick={onCancel} title="Cancelar" aria-label="Cancelar gravação"><Trash size={16} /></button>
      <button type="button" className="rmRecSend" onClick={finish} title="Enviar" aria-label="Enviar gravação"><PaperPlaneRight size={16} weight="fill" /></button>
    </div>
  );
}

// Destaca "@Nome" de quem esta na sala.
function ChatText({ text, names }) {
  const list = names.filter(Boolean).sort((a, b) => b.length - a.length);
  if (!list.length || !text.includes("@")) return <p>{text}</p>;
  const escaped = list.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(@(?:${escaped.join("|")}))`, "gi"));
  return <p>{parts.map((part, index) => (index % 2 ? <span key={index} className="rmMention">{part}</span> : part))}</p>;
}

// Mesma pessoa: compara o clientId tambem, porque o id muda quando ela reconecta.
const sameAuthor = (a, b) => a.from === b.from || Boolean(a.clientId && a.clientId === b.clientId);

// Monta a lista do chat como no Discord: mensagens seguidas da mesma pessoa (ate 5 min) ficam juntas, e fotos
// mandadas de uma vez viram uma grade.
function buildChatItems(chat) {
  const out = [];
  for (const message of chat) {
    const previous = out[out.length - 1];
    const imageOnly = !message.system && message.attachment?.kind === "image";
    if (imageOnly && !message.text && previous?.images && sameAuthor(previous, message) && message.at - previous.lastAt < 15000) {
      previous.images.push(message);
      previous.lastAt = message.at;
      continue;
    }
    const continued = Boolean(
      previous && !previous.system && !message.system && sameAuthor(previous, message) && !message.replyTo &&
      message.at - (previous.lastAt || previous.at) < 5 * 60 * 1000
    );
    out.push(imageOnly ? { ...message, images: [message], lastAt: message.at, continued } : { ...message, continued });
  }
  return out;
}

const MAX_PENDING = 10;

function ChatPanel({ share, sounds, setToast, call, onOpenProfile, onHide }) {
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState("");
  const [editing, setEditing] = useState(null); // { id, text }
  const [pending, setPending] = useState([]); // anexos esperando o Enter: { id, file, kind, url, name }
  const inputRef = useRef(null);
  const me = myClientId();
  const meName = myName();
  const memberNames = useMemo(() => share.members.map((member) => member.name), [share.members]);
  // Autocompletar o @: mostra quem esta na sala enquanto voce digita "@na..."
  const mentionQuery = (text.match(/(?:^|\s)@([^@\s]{0,24})$/) || [])[1];
  const mentionOptions = mentionQuery == null ? [] : share.members
    .filter((member) => member.id !== share.me && member.name.toLocaleLowerCase("pt-BR").startsWith(mentionQuery.toLocaleLowerCase("pt-BR")))
    .slice(0, 5);
  const pickMention = (member) => {
    setText((current) => current.replace(/@([^@\s]{0,24})$/, `@${member.name} `));
    inputRef.current?.focus();
  };
  const [menu, setMenu] = useState(false);
  const [soundPicker, setSoundPicker] = useState(false);
  const [viewer, setViewer] = useState(-1);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const listRef = useRef(null);
  const fileRef = useRef(null);
  const audioFileRef = useRef(null);

  const isMine = (message) => message.from === share.me || (message.clientId && message.clientId === me);

  useEffect(() => {
    setChatVisible(true);
    return () => setChatVisible(false);
  }, []);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [share.chat.length]);
  // A bandeja atual fica num ref: ao sair da sala, libera as previas que ainda nao foram mandadas.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => () => pendingRef.current.forEach((item) => item.url && URL.revokeObjectURL(item.url)), []);
  const membersById = useMemo(() => new Map(share.members.map((member) => [member.id, member])), [share.members]);
  const items = useMemo(() => buildChatItems(share.chat), [share.chat]);
  const gallery = useMemo(() => share.chat.filter((message) => message.attachment?.kind === "image" && message.attachment.data).map((message) => message.attachment), [share.chat]);
  const openImage = (attachment) => setViewer(gallery.indexOf(attachment));

  // ---------- anexos: vao para a bandeja e so saem no Enter (com a legenda) ----------
  // asAudio: veio de "Áudio do PC" -> video vai so como audio (da para trocar na bandeja).
  const addFiles = (files, { asAudio = false } = {}) => {
    const list = [...(files || [])];
    const accepted = [];
    for (const file of list) {
      const type = file.type || "";
      const kind = type.startsWith("image/") ? "image" : type.startsWith("audio/") || type.startsWith("video/") || /\.(mp3|wav|ogg|m4a|flac|mp4|mkv|mov|webm|avi)$/i.test(file.name || "") ? "media" : "";
      if (!kind) continue;
      accepted.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        kind,
        video: type.startsWith("video/") || /\.(mp4|mkv|mov|webm|avi)$/i.test(file.name || ""),
        asAudio: Boolean(asAudio),
        url: kind === "image" || type.startsWith("video/") ? URL.createObjectURL(file) : "",
        name: file.name || "arquivo"
      });
    }
    if (!accepted.length) {
      if (list.length) setToast?.("Dá para mandar imagem, áudio ou vídeo.");
      return;
    }
    const room = Math.max(0, MAX_PENDING - pendingRef.current.length);
    if (accepted.length > room) {
      accepted.splice(room).forEach((item) => item.url && URL.revokeObjectURL(item.url));
      setToast?.(`Até ${MAX_PENDING} arquivos por vez.`);
    }
    if (accepted.length) setPending((current) => [...current, ...accepted].slice(0, MAX_PENDING));
    inputRef.current?.focus();
  };
  const removePending = (id) => setPending((current) => {
    const item = current.find((entry) => entry.id === id);
    if (item?.url) URL.revokeObjectURL(item.url);
    return current.filter((entry) => entry.id !== id);
  });
  const clearPending = () => {
    pending.forEach((item) => item.url && URL.revokeObjectURL(item.url));
    setPending([]);
  };

  const submit = async () => {
    if (pending.length) {
      const queue = pending;
      const caption = text;
      setPending([]);
      setText("");
      setReplyTo(null);
      setSending(true);
      // Um arquivo que falha nao derruba os outros; a legenda vai no primeiro que sair de verdade.
      let captionLeft = caption;
      const failed = [];
      for (const item of queue) {
        try {
          if (item.kind === "image") await sendImage(item.file, captionLeft);
          else {
            const result = await sendMediaFile(item.file, call, captionLeft, { asAudio: item.asAudio });
            if (result?.trimmed) setToast?.(`"${item.name}": mandei só o começo (${result.video ? "3" : "5"} minutos).`);
          }
          captionLeft = "";
        } catch (error) {
          failed.push(`"${item.name}": ${error.message || "não deu para mandar."}`);
        }
      }
      if (captionLeft.trim()) sendChat(captionLeft);
      if (failed.length) setToast?.(failed.length === 1 ? failed[0] : `${failed.length} arquivos não foram: ${failed[0]}`);
      queue.forEach((item) => item.url && URL.revokeObjectURL(item.url));
      setSending(false);
      return;
    }
    if (!text.trim()) return;
    sendChat(text, { replyTo });
    setText("");
    setReplyTo(null);
  };

  const onPaste = (event) => {
    const files = [...(event.clipboardData?.files || [])];
    if (files.length) {
      event.preventDefault();
      addFiles(files);
    }
  };

  // Seta para cima com a caixa vazia: edita a sua ultima mensagem (igual ao Discord).
  const editLast = () => {
    const last = [...share.chat].reverse().find((message) => !message.system && isMine(message));
    if (last) setEditing({ id: last.id, text: last.text || "" });
  };
  const saveEdit = () => {
    if (!editing) return;
    const original = share.chat.find((message) => message.id === editing.id);
    const clean = editing.text.trim();
    if (original && clean !== (original.text || "")) {
      if (!clean && !original.attachment) deleteChat(original.id);
      else editChat(original.id, clean);
    }
    setEditing(null);
    inputRef.current?.focus();
  };
  const remove = (event, ids) => {
    // Shift + clique apaga na hora; sem Shift pede confirmacao.
    if (event.shiftKey || confirmDelete === ids[0]) {
      ids.forEach((id) => deleteChat(id));
      setConfirmDelete("");
    } else {
      setConfirmDelete(ids[0]);
    }
  };

  return (
    <aside
      className={`rmChat ${dragging ? "dragging" : ""}`}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
    >
      <div className="rmColHead">
        <ChatsCircle size={15} weight="fill" /> Chat da sala
        {onHide && <button className="rmColHide" onClick={onHide} title="Esconder o chat (o botão no topo traz de volta)" aria-label="Esconder o chat"><X size={14} /></button>}
      </div>
      <div className="rmChatList" ref={listRef}>
        {share.chat.length === 0 && <p className="ssMuted small rmChatEmpty">Nenhuma mensagem ainda.</p>}
        {items.map((message) => {
          if (message.system) return <div key={message.id} className="rmChatSystem">{message.text}</div>;
          const author = membersById.get(message.from);
          const mine = isMine(message);
          const mentioned = !mine && mentionsName(message.text, meName);
          const ids = message.images ? message.images.map((item) => item.id) : [message.id];
          const isEditing = editing?.id === message.id;
          return (
            <div
              key={message.id}
              className={`rmChatMsg ${mine ? "mine" : ""} ${mentioned ? "mention" : ""} ${message.continued ? "cont" : ""}`}
              onMouseLeave={() => confirmDelete === ids[0] && setConfirmDelete("")}
            >
              {!isEditing && (
                <span className="rmChatActions">
                  <button onClick={() => { setReplyTo(message); inputRef.current?.focus(); }} title="Responder" aria-label="Responder"><ArrowBendUpLeft size={14} /></button>
                  {mine && <button onClick={() => setEditing({ id: message.id, text: message.text || "" })} title="Editar (ou ↑ com a caixa vazia)" aria-label="Editar a mensagem"><PencilSimple size={14} /></button>}
                  {mine && (
                    confirmDelete === ids[0]
                      ? <button className="danger wide" onClick={(e) => remove(e, ids)}>Apagar?</button>
                      : <button className="danger" onClick={(e) => remove(e, ids)} title="Apagar (Shift + clique apaga direto)" aria-label="Apagar a mensagem"><Trash size={14} /></button>
                  )}
                </span>
              )}
              {message.continued ? (
                <time className="rmChatSideTime">{new Date(message.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</time>
              ) : (
                <button className="rmChatAvatar" onClick={() => author && onOpenProfile(author)} disabled={!author} aria-label={`Perfil de ${message.name}`}>
                  <Avatar name={message.name} seed={author?.clientId || message.name} profile={author?.profile} size={28} />
                </button>
              )}
              <div className="rmChatContent">
                {!message.continued && <span className="rmChatMeta"><b>{message.name}</b> <time>{new Date(message.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</time></span>}
                {message.replyTo && (
                  <span className="rmChatQuote"><ArrowBendUpLeft size={11} /> <b>{message.replyTo.name}</b> {message.replyTo.text}</span>
                )}
                {isEditing ? (
                  <div className="rmEditBox">
                    <input
                      autoFocus
                      value={editing.text}
                      maxLength={500}
                      onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") { e.preventDefault(); saveEdit(); }
                        if (e.key === "Escape") { e.preventDefault(); setEditing(null); inputRef.current?.focus(); }
                      }}
                    />
                    <small>Esc para cancelar · Enter para salvar</small>
                  </div>
                ) : (
                  message.text && <div className="rmChatTextWrap"><ChatText text={message.text} names={memberNames} />{message.edited && <em className="rmEdited">(editada)</em>}</div>
                )}
                {message.images && (
                  <div className={`rmImageGrid n${Math.min(message.images.length, 4)}`}>
                    {message.images.map((item) => <ImageAttachment key={item.id} attachment={item.attachment} onOpen={openImage} />)}
                  </div>
                )}
                {message.attachment?.kind === "sound" && <SoundAttachment attachment={message.attachment} mine={mine} setToast={setToast} call={call} />}
                {message.attachment?.kind === "video" && <VideoAttachment attachment={message.attachment} setToast={setToast} call={call} />}
              </div>
            </div>
          );
        })}
      </div>
      {dragging && <div className="rmDropHint"><ImageSquare size={30} /> Solte para anexar</div>}
      {replyTo && (
        <div className="rmReplyBar">
          <ArrowBendUpLeft size={13} /> <span>Respondendo <b>{replyTo.name}</b>{replyTo.text ? `: ${replyTo.text}` : ""}</span>
          <button onClick={() => setReplyTo(null)} aria-label="Cancelar resposta"><X size={13} /></button>
        </div>
      )}
      {pending.length > 0 && (
        <div className="rmPending">
          {pending.map((item) => (
            <div key={item.id} className="rmPendingItem" title={item.name}>
              {item.kind === "image" ? <img src={item.url} alt="" /> : item.video ? <video src={item.url} muted /> : <span className="rmPendingIcon"><FileAudio size={22} /></span>}
              {item.video ? (
                <button
                  className={`rmPendingMode ${item.asAudio ? "audio" : ""}`}
                  onClick={() => setPending((current) => current.map((entry) => (entry.id === item.id ? { ...entry, asAudio: !entry.asAudio } : entry)))}
                  title="Clique para trocar: mandar o vídeo ou só o áudio dele"
                >
                  {item.asAudio ? "Só o áudio" : "Vídeo"}
                </button>
              ) : <small>{item.name}</small>}
              <button className="rmPendingRemove" onClick={() => removePending(item.id)} aria-label={`Tirar ${item.name}`}><X size={11} weight="bold" /></button>
            </div>
          ))}
          <span className="rmPendingHint">Escreva uma legenda (opcional) e aperte Enter · Esc cancela</span>
        </div>
      )}
      {mentionOptions.length > 0 && (
        <div className="rmMentionList">
          {mentionOptions.map((member) => (
            <button key={member.id} type="button" onMouseDown={(e) => { e.preventDefault(); pickMention(member); }}>
              <Avatar name={member.name} seed={member.clientId} profile={member.profile} size={20} /> {member.name}
            </button>
          ))}
        </div>
      )}
      <form className="rmChatInput" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="rmAttachWrap">
          <button type="button" className="ssIconBtn" onClick={() => setMenu((value) => !value)} aria-label="Anexar" title="Mandar imagem, áudio, vídeo ou som" disabled={sending}>
            {sending ? <span className="ssSpinner tiny" /> : <PlusCircle size={19} weight="fill" />}
          </button>
          {menu && (
            <div className="rmAttachMenu" onMouseLeave={() => setMenu(false)}>
              <button type="button" onClick={() => { setMenu(false); fileRef.current?.click(); }}><ImageSquare size={16} /> Imagem ou vídeo</button>
              <button type="button" onClick={() => { setMenu(false); setSoundPicker(true); }}><MusicNotes size={16} /> Som do soundboard</button>
              <button type="button" onClick={() => { setMenu(false); audioFileRef.current?.click(); }}><FileAudio size={16} /> Áudio (de um áudio ou vídeo do PC)</button>
              <button type="button" onClick={() => { setMenu(false); setRecording(true); }}><Microphone size={16} /> Gravar mensagem de voz</button>
            </div>
          )}
          <input ref={fileRef} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          <input ref={audioFileRef} type="file" accept="audio/*,video/*" multiple hidden onChange={(e) => { addFiles(e.target.files, { asAudio: true }); e.target.value = ""; }} />
        </div>
        {recording ? (
          <VoiceRecorder
            setToast={setToast}
            onCancel={() => setRecording(false)}
            onSend={(blob, duration) => {
              setRecording(false);
              setSending(true);
              sendAudioBlob(blob, { name: "Mensagem de voz", voice: true, duration }).catch((error) => setToast?.(error.message)).finally(() => setSending(false));
            }}
          />
        ) : (
          <>
            <input
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if ((e.key === "Tab" || e.key === "Enter") && mentionOptions.length) { e.preventDefault(); pickMention(mentionOptions[0]); }
                else if (e.key === "ArrowUp" && !text && !pending.length) { e.preventDefault(); editLast(); }
                else if (e.key === "Escape") {
                  if (pending.length) clearPending();
                  else if (replyTo) setReplyTo(null);
                }
              }}
              placeholder={pending.length ? "Legenda (opcional)" : replyTo ? `Responder ${replyTo.name}` : `Conversar na ${share.room?.name || "sala"}`}
              maxLength={500}
            />
            {text.trim() || pending.length ? (
              <button type="submit" className="ssIconBtn" aria-label="Enviar" disabled={sending}><PaperPlaneRight size={17} weight="fill" /></button>
            ) : (
              <button type="button" className="ssIconBtn" onClick={() => setRecording(true)} title="Gravar mensagem de voz (até 5 min)" aria-label="Gravar mensagem de voz" disabled={sending}><Microphone size={17} weight="fill" /></button>
            )}
          </>
        )}
      </form>
      {soundPicker && <SoundPicker sounds={sounds} onClose={() => setSoundPicker(false)} setToast={setToast} call={call} />}
      {viewer >= 0 && gallery[viewer] && <Lightbox key={viewer} items={gallery} index={viewer} onIndex={setViewer} onClose={() => setViewer(-1)} setToast={setToast} />}
    </aside>
  );
}

function MemberProfileModal({ member, share, onClose }) {
  const isMe = member.id === share.me;
  const watching = Boolean(share.streams[member.id]);
  const profile = { ...(member.profile || {}), name: member.name };
  const badges = (
    <>
      {member.isHost && <span className="pfBadge gold"><Crown size={12} weight="fill" /> Host</span>}
      {member.live && <span className="rmLivePill"><span className="ssDot" /> AO VIVO</span>}
      {isMe && <span className="pfBadge">você</span>}
    </>
  );
  const actions = (
    <>
      {member.live && !isMe && (
        <button className="btn btn-primary ssSmallBtn" onClick={() => { if (watching) unwatch(member.id); else watch(member.id); onClose(); }}>
          {watching ? <><EyeSlash size={14} /> Parar de assistir</> : <><Eye size={14} /> Assistir a tela</>}
        </button>
      )}
      {share.room?.isHost && !isMe && (
        <button className="btn btn-ghost ssSmallBtn danger" onClick={() => { kickMember(member.id); onClose(); }}><X size={14} /> Tirar da sala</button>
      )}
    </>
  );
  return (
    <div className="modalOverlay" onClick={onClose}>
      <div className="modalContent pfModal" onClick={(e) => e.stopPropagation()}>
        <ProfileCard profile={profile} badges={badges} actions={actions} onClose={onClose} />
      </div>
    </div>
  );
}

function Reactions({ reactions }) {
  return (
    <div className="rmReactions" aria-hidden="true">
      {reactions.map((reaction) => (
        <span key={reaction.id} className="rmReaction" style={{ left: `${reaction.x}%` }}>
          <span className="rmReactionEmoji">{reaction.emoji}</span>
          {reaction.name && <small>{reaction.name}</small>}
        </span>
      ))}
    </div>
  );
}

const ROOM_LAYOUT_KEY = "vozlab.roomLayout";
function readRoomLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(ROOM_LAYOUT_KEY) || "{}");
    return { members: saved.members !== false, chat: saved.chat !== false };
  } catch {
    return { members: true, chat: true };
  }
}

function ReactButton() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    const key = (event) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="rmReactWrap" ref={ref}>
      <button className={`rmCtrlBtn ${open ? "on" : ""}`} onClick={() => setOpen((value) => !value)} title="Reagir para a sala" aria-label="Reagir">
        <Smiley size={20} />
      </button>
      {open && (
        <div className="rmReactPop" role="group" aria-label="Reações">
          {REACTIONS.map((emoji) => (
            <button key={emoji} onClick={() => react(emoji)} title="Reagir para a sala">{emoji}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// Com o chat fechado, as mensagens novas aparecem rapidinho em cima da tela (dá para abrir o chat clicando).
function ChatPeek({ share, onOpen }) {
  const [items, setItems] = useState([]);
  const lastId = useRef(share.chat[share.chat.length - 1]?.id);
  useEffect(() => {
    const last = share.chat[share.chat.length - 1];
    if (!last || last.id === lastId.current) return;
    lastId.current = last.id;
    if (last.system || last.from === share.me) return;
    setItems((current) => [...current.filter((item) => item.id !== last.id), last].slice(-3));
    setTimeout(() => setItems((current) => current.filter((item) => item.id !== last.id)), 6000);
  }, [share.chat, share.me]);
  if (!items.length) return null;
  const memberOf = (id) => share.members.find((member) => member.id === id);
  return (
    <div className="rmPeek">
      {items.map((message) => {
        const member = memberOf(message.from);
        const what = message.text || (message.attachment?.voice ? "mandou um áudio" : message.attachment?.kind === "image" ? "mandou uma imagem" : message.attachment ? "mandou um som" : "");
        return (
          <button key={message.id} className="rmPeekItem" onClick={onOpen} title="Abrir o chat">
            <Avatar name={message.name} seed={member?.clientId} profile={member?.profile} size={26} />
            <span><b>{message.name}</b><small>{what}</small></span>
          </button>
        );
      })}
    </div>
  );
}

// Largura do chat e da lista de pessoas: arraste a divisoria (fica salvo). Dois cliques voltam ao padrao.
const ROOM_PANELS_KEY = "vozlab.roomPanels";
const PANEL_LIMITS = { members: [170, 380, 230], chat: [240, 560, 300] };
function clampPanel(part, value) {
  const [min, max, fallback] = PANEL_LIMITS[part];
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(Math.min(max, Math.max(min, number))) : fallback;
}
function readPanels() {
  try {
    const saved = JSON.parse(localStorage.getItem(ROOM_PANELS_KEY) || "{}");
    return { members: clampPanel("members", saved.members ?? PANEL_LIMITS.members[2]), chat: clampPanel("chat", saved.chat ?? PANEL_LIMITS.chat[2]) };
  } catch {
    return { members: PANEL_LIMITS.members[2], chat: PANEL_LIMITS.chat[2] };
  }
}

function PanelResizer({ part, side, width, onChange }) {
  const start = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    // Parte da largura que aparece de verdade (em janela pequena o CSS pode limitar a escolhida).
    const shown = parseFloat(getComputedStyle(event.currentTarget)[side]);
    const base = Number.isFinite(shown) && shown > 0 ? Math.min(width, shown) : width;
    document.body.classList.add("resizingSidebar");
    // membros: arrastar para a direita aumenta; chat: arrastar para a esquerda aumenta
    const widthAt = (e) => clampPanel(part, base + (side === "left" ? e.clientX - startX : startX - e.clientX));
    const move = (e) => onChange(widthAt(e), false);
    const up = (e) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizingSidebar");
      onChange(widthAt(e), true);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return (
    <div
      className={`rmResizer ${side}`}
      onMouseDown={start}
      onDoubleClick={() => onChange(PANEL_LIMITS[part][2], true)}
      title="Arraste para mudar a largura (dois cliques: padrão)"
      aria-hidden="true"
    />
  );
}

function RoomView({ share, setToast, sounds, call }) {
  const detail = useDetailMode();
  const [picker, setPicker] = useState(false);
  const [layout, setLayout] = useState(readRoomLayout);
  const toggleLayout = (part) => {
    setLayout((current) => {
      const next = { ...current, [part]: !current[part] };
      try { localStorage.setItem(ROOM_LAYOUT_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  };
  const [panels, setPanels] = useState(readPanels);
  const changePanel = (part) => (width, persist) => {
    setPanels((current) => {
      const next = { ...current, [part]: width };
      if (persist) { try { localStorage.setItem(ROOM_PANELS_KEY, JSON.stringify(next)); } catch {} }
      return next;
    });
  };
  const [profileOf, setProfileOf] = useState(null);
  const room = share.room;
  const meMember = share.members.find((member) => member.id === share.me);
  const hostMember = share.members.find((member) => member.isHost);
  const inviteIp = hostMember?.address || room.host;
  const live = share.members.filter((member) => member.live);
  const idle = share.members.filter((member) => !member.live);
  const profileMember = profileOf ? share.members.find((member) => member.id === profileOf) : null;

  useEffect(() => {
    // Na sala a descoberta continua ligada: se dois PCs abriram a mesma sala ao mesmo tempo, elas se juntam sozinhas.
    startDiscovery();
    return () => stopDiscovery();
  }, []);

  const toggleWatch = (id) => (share.streams[id] ? unwatch(id) : watch(id));

  return (
    <div className="rmRoom" style={{ "--rm-members-pref": `${panels.members}px`, "--rm-chat-pref": `${panels.chat}px` }}>
      <header className="rmTop">
        <div className="rmTopTitle">
          <Hash size={20} weight="bold" />
          <b>{room.name}</b>
          {hostMember && <span className="rmHostTag"><Crown size={12} weight="fill" /> {hostMember.id === share.me ? "Você é o host" : `Host: ${hostMember.name}`}</span>}
          {share.reconnecting && <span className="rmReconnecting"><span className="ssSpinner tiny" /> Reconectando...</span>}
        </div>
        {inviteIp && inviteIp !== "127.0.0.1" && (
          <button className="rmInvite" onClick={() => copy(inviteIp, setToast)} title="Copiar o IP para quem não vê a sala sozinho">
            <Copy size={13} /> {inviteIp}
          </button>
        )}
        <span className="rmTopToggles">
          <button className={`rmTopBtn ${layout.members ? "on" : ""}`} onClick={() => toggleLayout("members")} title={layout.members ? "Esconder a lista de pessoas" : "Mostrar a lista de pessoas"} aria-label="Lista de pessoas">
            <Users size={18} />
          </button>
          <button className={`rmTopBtn ${layout.chat ? "on" : ""}`} onClick={() => toggleLayout("chat")} title={layout.chat ? "Esconder o chat" : "Mostrar o chat"} aria-label="Chat da sala">
            <ChatCircleDots size={18} />
            {!layout.chat && share.unread > 0 && <span className="ssDockBadge">{share.unread > 9 ? "9+" : share.unread}</span>}
          </button>
        </span>
        <button className="btn ssStopBtn" onClick={() => leaveRoom()}><SignOut size={15} /> Sair da sala</button>
      </header>

      <div className="rmBody" style={{ gridTemplateColumns: [layout.members && "var(--rm-members-w)", "minmax(0, 1fr)", layout.chat && "var(--rm-chat-w)"].filter(Boolean).join(" ") }}>
        {layout.members && <PanelResizer part="members" side="left" width={panels.members} onChange={changePanel("members")} />}
        {layout.chat && <PanelResizer part="chat" side="right" width={panels.chat} onChange={changePanel("chat")} />}
        {layout.members && (
        <aside className="rmMembers">
          {live.length > 0 && (
            <>
              <div className="rmColHead">Ao vivo — {live.length}</div>
              {live.map((member) => (
                <MemberRow key={member.id} member={member} me={share.me} isHostView={room.isHost} watching={Boolean(share.streams[member.id])} onWatch={toggleWatch} onOpen={() => setProfileOf(member.id)} />
              ))}
            </>
          )}
          <div className="rmColHead"><Users size={13} /> Na sala — {idle.length}</div>
          {idle.map((member) => (
            <MemberRow key={member.id} member={member} me={share.me} isHostView={room.isHost} watching={false} onWatch={toggleWatch} onOpen={() => setProfileOf(member.id)} />
          ))}
        </aside>
        )}

        <div className="rmCenter">
          <div className="rmStageWrap">
            <Stage share={share} setToast={setToast} onShare={() => setPicker(true)} onOpenProfile={(member) => setProfileOf(member.id)} />
            <Reactions reactions={share.reactions || []} />
            {!layout.chat && <ChatPeek share={share} onOpen={() => toggleLayout("chat")} />}
          </div>
          <div className="rmControls">
            {share.share ? (
              <>
                <span className="rmLiveInfo">
                  <span className="rmLivePill"><span className="ssDot" /> AO VIVO</span>
                  <b>{share.share.sourceName}</b>
                  <small>{detail ? `${share.share.label} · ` : ""}{share.watchers.length} assistindo{detail ? (share.share.hasAudio ? ` · som: ${share.share.audioSources?.length ? share.share.audioSources.join(", ") : share.share.audioMode === "app" ? "do app" : "do PC"}` : " · sem som") : ""}</small>
                </span>
              </>
            ) : (
              <span className="rmLiveInfo">
                <button className="rmMeChip" onClick={() => meMember && setProfileOf(meMember.id)} title="Ver o meu perfil na sala">
                  <Avatar name={meMember?.name || "Você"} seed={meMember?.clientId} profile={meMember?.profile} size={28} />
                  <span><b>{meMember?.name || "Você"}</b><small>{share.members.length} {share.members.length === 1 ? "pessoa" : "pessoas"} na sala</small></span>
                </button>
              </span>
            )}
            <ReactButton />
            {share.share ? (
              <>
                <button className="btn btn-ghost ssSmallBtn" onClick={() => setPicker(true)}><ArrowsLeftRight size={15} /> Trocar</button>
                <button className="btn ssStopBtn" onClick={() => stopShare()}><StopCircle size={16} weight="fill" /> Parar</button>
              </>
            ) : (
              <button className="btn btn-primary rmShareBtn" onClick={() => setPicker(true)}><Screencast size={18} weight="fill" /> Compartilhar tela</button>
            )}
          </div>
        </div>

        {layout.chat && <ChatPanel share={share} sounds={sounds} setToast={setToast} call={call} onOpenProfile={(member) => setProfileOf(member.id)} onHide={() => toggleLayout("chat")} />}
      </div>

      {picker && <SharePicker current={share.share} onClose={() => setPicker(false)} setToast={setToast} />}
      {profileMember && <MemberProfileModal member={profileMember} share={share} onClose={() => setProfileOf(null)} />}
    </div>
  );
}

export function ScreenSharePage({ setToast, sounds = [], call }) {

  const share = useScreenShare();
  const available = isScreenShareAvailable();

  if (!available) {
    return (
      <div className="ssPage">
        <header className="ssHeader"><div><h1>Salas</h1><p>Compartilhe a tela com os amigos pelo Radmin VPN.</p></div></header>
        <section className="ssCard"><p className="ssMuted">As salas só funcionam no app instalado (não no navegador).</p></section>
      </div>
    );
  }

  if (share.phase === "room" && share.room) return <RoomView share={share} setToast={setToast} sounds={sounds} call={call} />;

  return (
    <div className="ssPage">
      <header className="ssHeader">
        <div>
          <h1>Salas</h1>
          <p>Compartilhe a tela com os amigos.</p>
        </div>
      </header>
      {share.phase === "joining" ? (
        <section className="ssCard rmJoining">
          <span className="ssSpinner" />
          <b>{share.joiningText || "Entrando..."}</b>
          <button className="btn btn-ghost ssSmallBtn" onClick={() => leaveRoom()}>Cancelar</button>
        </section>
      ) : (
        <Lobby share={share} setToast={setToast} />
      )}
    </div>
  );
}

// Fica sempre montado: liga o atalho global e o menu da bandeja, mostra os avisos e, fora da aba, um atalho de volta.
