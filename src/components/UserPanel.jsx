import React, { useEffect, useRef, useState } from "react";
import {
  Microphone, MicrophoneSlash, Headphones, Waveform, ArrowCounterClockwise, Stop, SpeakerHigh,
  MusicNotes, Question, SlidersHorizontal, ArrowsLeftRight
} from "@phosphor-icons/react";
import { profileGradient } from "./ProfileCard";

// Painel no canto inferior esquerdo, inspirado no Discord.
// Em cima, a voz: so duas situacoes (ligada com tal voz / desligada), o power e UM botao de ajustes com tudo.
// Embaixo, voce: foto, nome, microfone (mudo) e fone (se ouvir). Configuracoes ja tem a aba propria.

const voiceImages = import.meta.glob("../../assets/voices/*.webp", { eager: true, import: "default" });
function voiceImage(id) {
  for (const [path, url] of Object.entries(voiceImages)) {
    if (path.includes(`/${id}.`)) return url;
  }
  return null;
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

function Slider({ label, value, min, max, step = 0.01, format, onChange, icon: Icon, disabled = false }) {
  return (
    <label className={`upSlider ${disabled ? "disabled" : ""}`}>
      <span>{Icon && <Icon size={13} />} {label} <em>{format(value)}</em></span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

const percent = (value) => `${Math.round(value * 100)}%`;

export function UserPanel({
  state,
  call,
  updateControls,
  toggleMute,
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
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const controls = state?.controls || {};
  const muted = Boolean(controls.masterMute);
  const hearing = Boolean(controls.monitor);
  const voiceOn = processingActive || Boolean(state?.virtualMode);
  const trouble = Boolean(state?.voiceProblem) || (Boolean(state?.voiceWanted) && !voiceOn && !state?.monitorOnly);
  const clean = bypassActive || activePreset?.id === "clean";
  const voiceName = clean ? "Normal" : activePreset?.id === "personalizado" ? "Personalizada" : activePreset?.label || "Personalizada";
  const image = activePreset && !clean ? voiceImage(activePreset.id) : null;
  const mode = trouble ? "trouble" : voiceOn ? "on" : "off";

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    const key = (event) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, [open]);

  const toggleVoice = () => {
    call(voiceOn ? "/api/stop" : "/api/virtual/start").catch((e) => setToast?.(`Não deu para mudar a voz: ${e.message}`));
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
  const go = (page) => { setOpen(false); setPage(page); };

  return (
    <div className="userPanel" ref={ref}>
      {/* ---------- a voz: qual voz + chave liga/desliga + ajustes ---------- */}
      <div className={`upVoice ${mode}`}>
        <button className="upVoiceInfo" onClick={() => setPage("vozes")} title="Trocar de voz">
          {image && mode === "on" && <img className="upVoiceArt" src={image} alt="" />}
          <span className="upVoiceText">
            <b>{mode === "on" ? voiceName : mode === "trouble" ? "A voz caiu" : "Voz desligada"}</b>
            <small>{mode === "on" ? "Voz ligada" : mode === "trouble" ? "Ligue de novo na chave" : "Ninguém ouve o efeito"}</small>
          </span>
        </button>
        <label className="upToggle" title={voiceOn ? "Desligar a voz" : "Ligar a voz"}>
          <input type="checkbox" checked={voiceOn} onChange={toggleVoice} aria-label={voiceOn ? "Desligar a voz" : "Ligar a voz"} />
          <i />
        </label>
        <button className={`upAdjust ${open ? "on" : ""}`} onClick={() => setOpen((value) => !value)} title="Ajustes de som" aria-label="Ajustes de som">
          <SlidersHorizontal size={16} />
        </button>
      </div>

      {/* ---------- voce ---------- */}
      <div className="upRow">
        <button className="upUser" onClick={onOpenProfile} title="Ver o meu perfil">
          <span className="upAvatar" style={{ background: profileGradient(profileColor) }}>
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
            <small>{muted ? "Microfone mudo" : profileSub || "Ver meu perfil"}</small>
          </span>
        </button>
        <span className="upBtns">
          <button className={muted ? "danger" : ""} onClick={toggleMute} title={muted ? "Ligar o microfone" : "Mutar o microfone"} aria-label={muted ? "Ligar o microfone" : "Mutar o microfone"}>
            {muted ? <MicrophoneSlash size={18} weight="fill" /> : <Microphone size={18} weight="fill" />}
          </button>
          <button className={hearing ? "" : "danger"} onClick={toggleHearing} title={hearing ? "Parar de ouvir a sua voz no fone" : "Ouvir a sua voz no fone"} aria-label="Ouvir no fone">
            <Headphones size={18} weight="fill" />
            {!hearing && <i className="upSlash" />}
          </button>
        </span>
      </div>

      {/* ---------- um painel so com todos os ajustes ---------- */}
      {open && (
        <div className="upMenu" role="dialog" aria-label="Ajustes de som">
          <div className="upMenuHead">
            <b>Ajustes de som</b>
            <button onClick={() => updateControls({ masterMicGain: 1, masterVoiceVolume: 1, masterPitch: 0, monitorVolume: 1, soundboardMonitorVolume: 0.65 })} title="Voltar tudo ao padrão">
              <ArrowCounterClockwise size={13} /> Padrão
            </button>
          </div>

          <section>
            <h4>Voz</h4>
            <Switch label="Voz ligada" checked={voiceOn} onChange={toggleVoice} />
            <Slider label="Volume" icon={SpeakerHigh} value={Number(controls.masterVoiceVolume ?? 1)} min={0} max={4} format={percent} onChange={(v) => updateControls({ masterVoiceVolume: v })} />
            <Slider label="Pitch" icon={Waveform} value={Number(controls.masterPitch ?? 0)} min={-24} max={24} step={1} format={(v) => `${v > 0 ? "+" : ""}${v}`} onChange={(v) => updateControls({ masterPitch: v })} />
          </section>

          <section>
            <h4>Microfone</h4>
            <Switch label="Mudo" checked={muted} onChange={toggleMute} />
            <Slider label="Ganho" icon={Microphone} value={Number(controls.masterMicGain ?? 1)} min={0} max={4} format={percent} onChange={(v) => updateControls({ masterMicGain: v })} />
          </section>

          <section>
            <h4>No seu fone</h4>
            <Switch label="Ouvir a minha voz" checked={hearing} onChange={toggleHearing} />
            <Slider label="Minha voz" icon={Headphones} value={Number(controls.monitorVolume ?? 1)} min={0} max={3} format={percent} disabled={!hearing} onChange={(v) => updateControls({ monitorVolume: v })} />
            <Switch label="Ouvir os sons" checked={Boolean(controls.soundboardMonitor)} onChange={(v) => updateControls({ soundboardMonitor: v })} />
            <Slider label="Sons" icon={MusicNotes} value={Number(controls.soundboardMonitorVolume ?? 0.65)} min={0} max={3} format={percent} disabled={!controls.soundboardMonitor} onChange={(v) => updateControls({ soundboardMonitorVolume: v })} />
          </section>

          <div className="upLinks">
            <button onClick={() => go("vozes")}><ArrowsLeftRight size={14} /> Trocar de voz</button>
            <button onClick={() => call("/api/sounds/stop").then(() => setToast?.("Sons parados.")).catch(() => {})}><Stop size={14} weight="fill" /> Parar todos os sons</button>
            <button onClick={() => { setOpen(false); openAudioAssistant?.(); }}><Question size={14} /> Problemas de áudio?</button>
          </div>
        </div>
      )}
    </div>
  );
}

// Faixa no topo do conteudo quando a voz caiu ou esta desligada.
export function VoiceNotice({ state, processingActive, call, setToast, openAudioAssistant }) {
  const [dismissed, setDismissed] = useState(false);
  const trouble = Boolean(state?.voiceProblem) || (Boolean(state?.voiceWanted) && !processingActive && !state?.monitorOnly);
  const autoStarts = state?.settings?.autoStartVirtual === true;
  const off = !autoStarts && !trouble && !dismissed && !processingActive && !state?.monitorOnly;
  if (!trouble && !off) return null;
  return (
    <div className={`noticeBar ${trouble ? "danger" : ""}`} role="alert">
      <span>{state?.voiceProblem || (trouble ? "A voz caiu e não voltou sozinha." : "A voz está desligada: as pessoas ouvem o seu microfone sem efeito.")}</span>
      <button onClick={() => call("/api/virtual/start").catch((e) => setToast?.(e.message))}>Ligar voz</button>
      {trouble && <button className="ghost" onClick={() => openAudioAssistant?.()}>Como resolver</button>}
      {off && <button className="ghost close" aria-label="Fechar aviso" onClick={() => setDismissed(true)}>✕</button>}
    </div>
  );
}
