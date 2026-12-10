import React, { useEffect, useRef, useState } from "react";
import {
  Microphone, MicrophoneSlash, Headphones, CaretDown, GearSix, Waveform, ArrowCounterClockwise, Stop, SpeakerHigh,
  MusicNotes, Question, Smiley, Power, MaskHappy, SlidersHorizontal
} from "@phosphor-icons/react";
import { profileGradient } from "./ProfileCard";
import { getAPI } from "../apiClient";

// Painel no canto inferior esquerdo, igual ao do Discord:
// em cima, o "cartao da voz" (como o "Voz conectada"): qual voz esta no ar, ligar/desligar, voz normal e ajustes;
// embaixo, voce: foto (acende quando voce fala), nome, microfone, fone e engrenagem.

const voiceImages = import.meta.glob("../../assets/voices/*.webp", { eager: true, import: "default" });
function voiceImage(id) {
  for (const [path, url] of Object.entries(voiceImages)) {
    if (path.includes(`/${id}.`)) return url;
  }
  return null;
}

// Anel verde quando voce fala. So pergunta o nivel do microfone com a voz ligada e a janela aberta.
function useSpeaking(enabled) {
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setSpeaking(false);
      return undefined;
    }
    let alive = true;
    let lastLoud = 0;
    let timer = null;
    const tick = async () => {
      if (!alive) return;
      if (document.visibilityState === "visible") {
        try {
          const data = await getAPI("/api/level");
          const now = Date.now();
          if (Number(data?.level) > 0.04) lastLoud = now;
          if (alive) setSpeaking(now - lastLoud < 350);
        } catch { /* backend ocupado: tenta de novo */ }
      }
      timer = setTimeout(tick, 150);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [enabled]);
  return speaking;
}

function Switch({ checked, onChange, label }) {
  return (
    <label className="upSwitch">
      <span>{label}</span>
      <input type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      <i />
    </label>
  );
}

function Slider({ label, value, min, max, step = 0.01, format, onChange, icon: Icon }) {
  return (
    <label className="upSlider">
      <span>{Icon && <Icon size={13} />} {label} <em>{format(value)}</em></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

const percent = (value) => `${Math.round(value * 100)}%`;

export function UserPanel({
  state,
  call,
  updateControls,
  toggleMute,
  toggleBypass,
  bypassActive,
  processingActive,
  activePreset,
  setPage,
  setToast,
  openAudioAssistant,
  profileName,
  profileSub,
  profileImage,
  profileImagePosition = 50,
  profileAvatarCrop,
  profileColor,
  onOpenProfile
}) {
  const [menu, setMenu] = useState(""); // "" | "voz" | "mic" | "fone"
  const ref = useRef(null);
  const controls = state?.controls || {};
  const muted = Boolean(controls.masterMute);
  const hearing = Boolean(controls.monitor);
  const voiceOn = processingActive || Boolean(state?.virtualMode);
  const clean = bypassActive || activePreset?.id === "clean";
  const trouble = Boolean(state?.voiceProblem) || (Boolean(state?.voiceWanted) && !voiceOn && !state?.monitorOnly);
  const speaking = useSpeaking(voiceOn && !muted);

  // Estado da voz: cor + texto, para bater o olho e saber o que os outros estao ouvindo.
  const mode = trouble ? "trouble" : !voiceOn ? "off" : clean ? "normal" : "on";
  const modeText = { trouble: "Voz caiu", off: "Voz desligada", normal: "Voz normal", on: "Voz ligada" }[mode];
  const voiceName = activePreset?.id === "personalizado" ? "Voz personalizada" : activePreset?.label || "Voz personalizada";
  const image = activePreset && !clean ? voiceImage(activePreset.id) : null;

  useEffect(() => {
    if (!menu) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setMenu(""); };
    const key = (event) => { if (event.key === "Escape") setMenu(""); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, [menu]);

  const toggleVoice = () => {
    call(voiceOn ? "/api/stop" : "/api/virtual/start").catch((e) => setToast?.(`Não deu para mudar a voz: ${e.message}`));
  };
  const toggleClean = () => {
    if (!voiceOn) {
      setToast?.("Ligue a voz primeiro.");
      return;
    }
    toggleBypass?.();
  };
  // Fone: liga/desliga o retorno da propria voz; os sons do soundboard acompanham.
  const toggleHearing = () => {
    if (hearing) {
      localStorage.setItem("prev_soundboardMonitor", controls.soundboardMonitor ? "true" : "false");
      updateControls({ monitor: false, soundboardMonitor: false });
    } else {
      const patch = { monitor: true, soundboardMonitor: localStorage.getItem("prev_soundboardMonitor") !== "false" };
      if ((controls.monitorVolume ?? 1) < 0.05) patch.monitorVolume = 1;
      updateControls(patch);
    }
  };
  const openMenu = (which) => setMenu((current) => (current === which ? "" : which));

  return (
    <div className="userPanel" ref={ref}>
      {/* ---------- cartao da voz ---------- */}
      <div className={`upVoice ${mode}`}>
        <button className="upVoiceInfo" onClick={() => setPage("vozes")} title="Trocar de voz">
          <span className="upVoiceArt" style={{ background: clean || !voiceOn ? "#2b2d31" : activePreset?.gradient || "linear-gradient(135deg, var(--purple-dim), var(--purple))" }}>
            {image ? <img src={image} alt="" /> : clean || !voiceOn ? <Microphone size={15} weight="fill" /> : <span>{activePreset?.emoji || "🎙️"}</span>}
          </span>
          <span className="upVoiceText">
            <b>{modeText}</b>
            <small>{mode === "trouble" ? "Clique no power" : mode === "on" ? voiceName : mode === "normal" ? (bypassActive ? "Efeito pausado" : "Escolha uma voz") : "Sem efeito"}</small>
          </span>
        </button>
        <span className="upVoiceBtns">
          <button className={`upPower ${voiceOn ? "on" : ""}`} onClick={toggleVoice} title={voiceOn ? "Desligar a voz modificada" : "Ligar a voz modificada"} aria-label={voiceOn ? "Desligar a voz" : "Ligar a voz"}>
            <Power size={16} weight="bold" />
          </button>
          <button className={clean && voiceOn ? "on amber" : ""} onClick={toggleClean} disabled={!voiceOn} title={clean ? "Voltar o efeito da voz" : "Falar com a voz normal (pausa o efeito)"} aria-label="Voz normal">
            <MaskHappy size={16} weight={clean && voiceOn ? "regular" : "fill"} />
          </button>
          <button className={menu === "voz" ? "on" : ""} onClick={() => openMenu("voz")} title="Ajustes da voz" aria-label="Ajustes da voz">
            <SlidersHorizontal size={16} weight="bold" />
          </button>
        </span>
      </div>

      {/* ---------- voce ---------- */}
      <div className="upRow">
        <button className="upUser" onClick={onOpenProfile} title="Ver o meu perfil">
          <span className={`upAvatar ${speaking ? "speaking" : ""}`} style={{ background: profileGradient(profileColor) }}>
            {profileImage ? (
              <img
                src={profileImage}
                alt=""
                style={{
                  objectPosition: `center ${profileImagePosition}%`,
                  ...(profileAvatarCrop ? { transform: `translate(${profileAvatarCrop.x * 100}%, ${profileAvatarCrop.y * 100}%) rotate(${profileAvatarCrop.rotation || 0}deg) scale(${profileAvatarCrop.zoom || 1})`, borderRadius: 0 } : {})
                }}
              />
            ) : (
              <Waveform size={18} weight="fill" color="#fff" />
            )}
            <i className={`upStatus ${muted ? "muted" : voiceOn ? "on" : "off"}`} />
          </span>
          <span className="upText">
            <b>{profileName || "Você"}</b>
            <small>{muted ? "Microfone mudo" : speaking ? "Falando..." : profileSub || "Ver meu perfil"}</small>
          </span>
        </button>

        <span className="upBtns">
          <span className={`upSplit ${menu === "mic" ? "open" : ""}`}>
            <button className={muted ? "danger" : ""} onClick={toggleMute} title={muted ? "Ligar o microfone" : "Mutar o microfone"} aria-label={muted ? "Ligar o microfone" : "Mutar o microfone"}>
              {muted ? <MicrophoneSlash size={18} weight="fill" /> : <Microphone size={18} weight="fill" />}
            </button>
            <button className="caret" onClick={() => openMenu("mic")} title="Microfone" aria-label="Opções do microfone"><CaretDown size={11} weight="bold" /></button>
          </span>
          <span className={`upSplit ${menu === "fone" ? "open" : ""}`}>
            <button className={hearing ? "" : "danger"} onClick={toggleHearing} title={hearing ? "Parar de ouvir a sua voz" : "Ouvir a sua voz no fone"} aria-label="Retorno no fone">
              <Headphones size={18} weight="fill" />
              {!hearing && <i className="upSlash" />}
            </button>
            <button className="caret" onClick={() => openMenu("fone")} title="Fone e sons" aria-label="Opções do fone"><CaretDown size={11} weight="bold" /></button>
          </span>
          <button className="upGear" onClick={() => setPage("config")} title="Configurações" aria-label="Configurações"><GearSix size={18} weight="fill" /></button>
        </span>
      </div>

      {menu === "voz" && (
        <div className="upMenu" role="dialog" aria-label="Ajustes da voz">
          <Switch label="Voz modificada ligada" checked={voiceOn} onChange={toggleVoice} />
          <Switch label="Voz normal (pausa o efeito)" checked={clean && voiceOn} onChange={toggleClean} />
          <div className="upSep" />
          <Slider label="Volume da voz" icon={SpeakerHigh} value={Number(controls.masterVoiceVolume ?? 1)} min={0} max={4} format={percent} onChange={(v) => updateControls({ masterVoiceVolume: v })} />
          <Slider label="Pitch (mais grave / mais agudo)" icon={Waveform} value={Number(controls.masterPitch ?? 0)} min={-24} max={24} step={1} format={(v) => `${v > 0 ? "+" : ""}${v} st`} onChange={(v) => updateControls({ masterPitch: v })} />
          <div className="upSep" />
          <div className="upLinks">
            <button onClick={() => { setMenu(""); setPage("vozes"); }}><Smiley size={14} /> Trocar de voz</button>
            <button onClick={() => { setMenu(""); setPage("voicelab"); }}><SlidersHorizontal size={14} /> Ajustes avançados (Voice Lab)</button>
            <button onClick={() => updateControls({ masterVoiceVolume: 1, masterPitch: 0 })}><ArrowCounterClockwise size={14} /> Redefinir volume e pitch</button>
          </div>
        </div>
      )}

      {menu === "mic" && (
        <div className="upMenu" role="dialog" aria-label="Microfone">
          <Switch label="Microfone mudo" checked={muted} onChange={toggleMute} />
          <Slider label="Ganho do microfone" icon={Microphone} value={Number(controls.masterMicGain ?? 1)} min={0} max={4} format={percent} onChange={(v) => updateControls({ masterMicGain: v })} />
          <div className="upSep" />
          <div className="upLinks">
            <button onClick={() => updateControls({ masterMicGain: 1 })}><ArrowCounterClockwise size={14} /> Ganho em 100%</button>
            <button onClick={() => { setMenu(""); setPage("config"); }}><GearSix size={14} /> Trocar o microfone</button>
            <button onClick={() => { setMenu(""); openAudioAssistant?.(); }}><Question size={14} /> Problemas de áudio?</button>
          </div>
        </div>
      )}

      {menu === "fone" && (
        <div className="upMenu" role="dialog" aria-label="Fone e sons">
          <Switch label="Ouvir a minha voz" checked={hearing} onChange={toggleHearing} />
          <Slider label="Volume da minha voz" icon={Headphones} value={Number(controls.monitorVolume ?? 1)} min={0} max={3} format={percent} onChange={(v) => updateControls({ monitorVolume: v })} />
          <div className="upSep" />
          <Switch label="Ouvir os sons do soundboard" checked={Boolean(controls.soundboardMonitor)} onChange={(v) => updateControls({ soundboardMonitor: v })} />
          <Slider label="Volume dos sons" icon={MusicNotes} value={Number(controls.soundboardMonitorVolume ?? 0.65)} min={0} max={3} format={percent} onChange={(v) => updateControls({ soundboardMonitorVolume: v })} />
          <div className="upSep" />
          <div className="upLinks">
            <button onClick={() => call("/api/sounds/stop").then(() => setToast?.("Sons parados.")).catch(() => {})}><Stop size={14} weight="fill" /> Parar todos os sons</button>
          </div>
        </div>
      )}
    </div>
  );
}

// Faixa no topo do conteudo quando a voz caiu ou esta desligada (antes ficava em cima da barra flutuante).
export function VoiceNotice({ state, processingActive, call, setToast, openAudioAssistant }) {
  const [dismissed, setDismissed] = useState(false);
  const trouble = Boolean(state?.voiceProblem) || (Boolean(state?.voiceWanted) && !processingActive && !state?.monitorOnly);
  const autoStarts = state?.settings?.autoStartVirtual === true;
  const off = !autoStarts && !trouble && !dismissed && !processingActive && !state?.monitorOnly;
  if (!trouble && !off) return null;
  return (
    <div className={`noticeBar ${trouble ? "danger" : ""}`} role="alert">
      <span>{state?.voiceProblem || (trouble ? "A voz caiu e não voltou sozinha." : "A voz está desligada: as pessoas ouvem o seu microfone normal.")}</span>
      <button onClick={() => call("/api/virtual/start").catch((e) => setToast?.(e.message))}>Ligar voz</button>
      {trouble && <button className="ghost" onClick={() => openAudioAssistant?.()}>Como resolver</button>}
      {off && <button className="ghost close" aria-label="Fechar aviso" onClick={() => setDismissed(true)}>✕</button>}
    </div>
  );
}
