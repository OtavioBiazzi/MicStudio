import React, { useEffect, useRef, useState } from "react";
import {
  Play, Pause, SpeakerHigh, SpeakerLow, SpeakerSlash, CornersOut, CornersIn, ArrowsOutSimple, X,
  DownloadSimple, MusicNotes, Repeat, Check
} from "@phosphor-icons/react";
import "./videoPlayer.css";

// Player de video do chat no estilo do Discord.
// - compacto (no chat): play grande no meio, barra fina, controles que somem quando o mouse para;
// - expandido: abre por cima do app com o video grande e controles completos (velocidade, repetir, baixar...).
// Teclado: espaco pausa, <- -> pulam 5 s, F tela cheia, M mudo, Esc fecha o expandido.

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

function formatTime(seconds) {
  const value = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const m = Math.floor(value / 60);
  const s = Math.floor(value % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// Tirar do mudo com o volume em 0 nao faria nada: volta o volume para um valor audivel.
function toggleMute(v) {
  if (!v) return;
  if (v.muted || v.volume === 0) {
    if (v.volume === 0) v.volume = 0.5;
    v.muted = false;
  } else {
    v.muted = true;
  }
}

function useVideoState(videoRef) {
  const [state, setState] = useState({ playing: false, time: 0, duration: 0, volume: 1, muted: false, buffered: 0, rate: 1, loop: false });
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const sync = () => {
      let buffered = 0;
      try { if (video.buffered.length) buffered = video.buffered.end(video.buffered.length - 1); } catch { /* sem buffer */ }
      setState({
        playing: !video.paused && !video.ended,
        time: video.currentTime || 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        volume: video.volume,
        muted: video.muted,
        buffered,
        rate: video.playbackRate,
        loop: video.loop
      });
    };
    const events = ["play", "pause", "ended", "timeupdate", "loadedmetadata", "durationchange", "volumechange", "progress", "ratechange", "seeked"];
    events.forEach((name) => video.addEventListener(name, sync));
    sync();
    return () => events.forEach((name) => video.removeEventListener(name, sync));
  }, [videoRef]);
  return state;
}

function Controls({ videoRef, state, expanded, onExpand, onFullscreen, fullscreen, onSaveAudio, saveState, onDownload }) {
  const barRef = useRef(null);
  const [hoverTime, setHoverTime] = useState(null);
  const [speedOpen, setSpeedOpen] = useState(false);
  const speedRef = useRef(null);
  // o menu de velocidade fecha ao clicar fora dele
  useEffect(() => {
    if (!speedOpen) return undefined;
    const close = (event) => { if (!speedRef.current?.contains(event.target)) setSpeedOpen(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [speedOpen]);
  const video = () => videoRef.current;
  const toggle = () => {
    const v = video();
    if (!v) return;
    if (v.paused || v.ended) v.play().catch(() => {});
    else v.pause();
  };
  const seekAt = (clientX) => {
    const v = video();
    const bar = barRef.current;
    if (!v || !bar || !state.duration) return;
    const rect = bar.getBoundingClientRect();
    v.currentTime = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * state.duration;
  };
  const startSeek = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    seekAt(event.clientX);
    const move = (e) => seekAt(e.clientX);
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const hover = (event) => {
    const bar = barRef.current;
    if (!bar || !state.duration) return;
    const rect = bar.getBoundingClientRect();
    // a dica nao pode passar da borda do player (o cvShell corta o que sai)
    setHoverTime({ x: Math.min(rect.width - 22, Math.max(22, event.clientX - rect.left)), t: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * state.duration });
  };
  const progress = state.duration ? (state.time / state.duration) * 100 : 0;
  const buffered = state.duration ? (state.buffered / state.duration) * 100 : 0;
  const volume = state.muted ? 0 : state.volume;
  const VolumeIcon = volume === 0 ? SpeakerSlash : volume < 0.5 ? SpeakerLow : SpeakerHigh;
  return (
    <div className="cvControls" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <div className="cvBar" ref={barRef} onMouseDown={startSeek} onMouseMove={hover} onMouseLeave={() => setHoverTime(null)}>
        <span className="cvBarTrack" />
        <span className="cvBarBuffered" style={{ width: `${buffered}%` }} />
        <span className="cvBarFill" style={{ width: `${progress}%` }} />
        <span className="cvBarThumb" style={{ left: `${progress}%` }} />
        {hoverTime && <span className="cvBarTip" style={{ left: hoverTime.x }}>{formatTime(hoverTime.t)}</span>}
      </div>
      <div className="cvRow">
        <button onClick={toggle} title={state.playing ? "Pausar (espaço)" : "Tocar (espaço)"} aria-label={state.playing ? "Pausar" : "Tocar"}>
          {state.playing ? <Pause size={18} weight="fill" /> : <Play size={18} weight="fill" />}
        </button>
        <span className="cvVolume">
          <button onClick={() => toggleMute(video())} title="Mudo (M)" aria-label="Mudo"><VolumeIcon size={18} weight="fill" /></button>
          <input
            type="range" min={0} max={1} step={0.01} value={volume}
            onChange={(e) => { const v = video(); if (v) { v.volume = Number(e.target.value); v.muted = Number(e.target.value) === 0; } }}
            style={{ "--fill": `${volume * 100}%` }}
            aria-label="Volume"
          />
        </span>
        <span className="cvTime">{formatTime(state.time)} / {formatTime(state.duration)}</span>
        <span className="cvSpacer" />
        {expanded && (
          <>
            <span className="cvSpeedWrap" ref={speedRef}>
              <button className="cvSpeed" onClick={() => setSpeedOpen((open) => !open)} title="Velocidade">{state.rate}×</button>
              {speedOpen && (
                <span className="cvSpeedMenu">
                  {SPEEDS.map((rate) => (
                    <button key={rate} className={rate === state.rate ? "on" : ""} onClick={() => { const v = video(); if (v) v.playbackRate = rate; setSpeedOpen(false); }}>{rate}×</button>
                  ))}
                </span>
              )}
            </span>
            <button className={state.loop ? "on" : ""} onClick={() => { const v = video(); if (v) { v.loop = !v.loop; v.dispatchEvent(new Event("ratechange")); } }} title="Repetir" aria-label="Repetir"><Repeat size={18} /></button>
            {onSaveAudio && (
              <button onClick={onSaveAudio} disabled={saveState !== "idle"} title="Salvar só o áudio no soundboard" aria-label="Salvar o áudio">
                {saveState === "done" ? <Check size={18} weight="bold" /> : <MusicNotes size={18} />}
              </button>
            )}
            {onDownload && <button onClick={onDownload} title="Baixar o vídeo" aria-label="Baixar o vídeo"><DownloadSimple size={18} /></button>}
          </>
        )}
        {!expanded && onExpand && <button onClick={onExpand} title="Expandir" aria-label="Expandir"><ArrowsOutSimple size={18} /></button>}
        <button onClick={onFullscreen} title="Tela cheia (F)" aria-label="Tela cheia">{fullscreen ? <CornersIn size={18} /> : <CornersOut size={18} />}</button>
      </div>
    </div>
  );
}

function usePlayerKeys(videoRef, active, onFullscreen) {
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event) => {
      const v = videoRef.current;
      if (!v || ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
      if (event.key === " " || event.key === "k") { event.preventDefault(); if (v.paused) v.play().catch(() => {}); else v.pause(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); v.currentTime = Math.max(0, v.currentTime - 5); }
      else if (event.key === "ArrowRight") { event.preventDefault(); v.currentTime = Math.min(v.duration || 0, v.currentTime + 5); }
      else if (event.key === "f" || event.key === "F") { event.preventDefault(); onFullscreen(); }
      else if (event.key === "m" || event.key === "M") { toggleMute(v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [videoRef, active, onFullscreen]);
}

function useIdle(active) {
  const [idle, setIdle] = useState(false);
  const timer = useRef(null);
  const wake = () => {
    setIdle(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setIdle(true), 2200);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  // ao comecar a tocar o contador recomeca (senao os controles sumiam na hora se o mouse estava parado);
  // ao pausar os controles voltam.
  useEffect(() => {
    if (active) wake();
    else { clearTimeout(timer.current); setIdle(false); }
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  return [idle && active, wake];
}

// Versao expandida: por cima do app, video grande.
function ExpandedPlayer({ src, name, startAt, autoPlay, startVolume = 1, startMuted = false, onClose, onSaveAudio, saveState, onDownload }) {
  const shellRef = useRef(null);
  const videoRef = useRef(null);
  const state = useVideoState(videoRef);
  const [fullscreen, setFullscreen] = useState(false);
  const [idle, wake] = useIdle(state.playing);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else shellRef.current?.requestFullscreen?.().catch(() => {});
  };
  // devolve o ponto e o volume/mudo para o player do chat
  const close = () => {
    const v = videoRef.current;
    onClose({ at: v?.currentTime || 0, volume: v ? v.volume : startVolume, muted: v ? v.muted : startMuted });
  };
  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = startAt || 0;
    v.volume = startVolume;
    v.muted = startMuted;
    if (autoPlay) v.play().catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape" && !document.fullscreenElement) close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  usePlayerKeys(videoRef, true, toggleFullscreen);
  return (
    <div className="cvOverlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="cvOverlayTop">
        <span>{name}</span>
        <button onClick={() => close()} title="Fechar (Esc)" aria-label="Fechar"><X size={18} /></button>
      </div>
      <div ref={shellRef} className={`cvShell expanded ${idle ? "idle" : ""}`} onMouseMove={wake} onMouseLeave={() => wake()}>
        <video ref={videoRef} src={src} onClick={() => { const v = videoRef.current; if (v) { if (v.paused) v.play().catch(() => {}); else v.pause(); } }} onDoubleClick={toggleFullscreen} playsInline />
        {!state.playing && <button className="cvBigPlay" onClick={() => videoRef.current?.play().catch(() => {})} aria-label="Tocar"><Play size={34} weight="fill" /></button>}
        <Controls videoRef={videoRef} state={state} expanded onFullscreen={toggleFullscreen} fullscreen={fullscreen} onSaveAudio={onSaveAudio} saveState={saveState} onDownload={onDownload} />
      </div>
    </div>
  );
}

// Versao do chat (minimizada).
export function ChatVideoPlayer({ src, name, onSaveAudio, saveState = "idle", onDownload }) {
  const shellRef = useRef(null);
  const videoRef = useRef(null);
  const state = useVideoState(videoRef);
  const [expanded, setExpanded] = useState(null); // { at, playing }
  const [fullscreen, setFullscreen] = useState(false);
  const [hover, setHover] = useState(false);
  const [idle, wake] = useIdle(state.playing);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else shellRef.current?.requestFullscreen?.().catch(() => {});
  };
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === shellRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  usePlayerKeys(videoRef, hover && !expanded, toggleFullscreen);
  const openExpanded = () => {
    const v = videoRef.current;
    const at = v?.currentTime || 0;
    const playing = v ? !v.paused : false;
    v?.pause();
    setExpanded({ at, playing: playing || at === 0, volume: v ? v.volume : 1, muted: v ? v.muted : false });
  };
  return (
    <>
      <div
        ref={shellRef}
        className={`cvShell ${idle ? "idle" : ""} ${state.playing ? "playing" : ""}`}
        onMouseEnter={() => { setHover(true); wake(); }}
        onMouseMove={wake}
        onMouseLeave={() => setHover(false)}
      >
        <video
          ref={videoRef}
          src={src}
          preload="metadata"
          playsInline
          onClick={() => { const v = videoRef.current; if (v) { if (v.paused) v.play().catch(() => {}); else v.pause(); } }}
          onDoubleClick={openExpanded}
        />
        {!state.playing && (
          <button className="cvBigPlay" onClick={() => videoRef.current?.play().catch(() => {})} aria-label="Tocar">
            <Play size={26} weight="fill" />
          </button>
        )}
        {!state.playing && state.duration > 0 && <span className="cvBigTime">{formatTime(state.duration)}</span>}
        <Controls videoRef={videoRef} state={state} expanded={false} onExpand={openExpanded} onFullscreen={toggleFullscreen} fullscreen={fullscreen} />
      </div>
      {expanded && (
        <ExpandedPlayer
          src={src}
          name={name}
          startAt={expanded.at}
          autoPlay={expanded.playing}
          startVolume={expanded.volume}
          startMuted={expanded.muted}
          onSaveAudio={onSaveAudio}
          saveState={saveState}
          onDownload={onDownload}
          onClose={({ at, volume, muted }) => {
            setExpanded(null);
            const v = videoRef.current;
            if (v) { v.currentTime = at || 0; v.volume = volume; v.muted = muted; }
          }}
        />
      )}
    </>
  );
}
