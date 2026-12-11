import React, { useEffect, useRef, useState } from "react";
import {
  Microphone, MicrophoneSlash, MicrophoneStage, Headphones, Waveform, ArrowCounterClockwise, SpeakerHigh,
  MusicNotes, SlidersHorizontal, X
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

// Linhas do Mixer Rapido de antes: ganho e volume de 0 a 100 com caixinha para digitar; retornos em %.
function MixerNumber({ label, icon: Icon, value, onChange }) {
  return (
    <div className="mixer-row">
      <div className="row-label">
        <Icon size={14} className="row-icon" />
        <span className="label-text">{label}</span>
      </div>
      <div className="slider-wrapper">
        <input type="range" min={0} max={100} step={0.01} value={value} onChange={(e) => onChange(Number(e.target.value))} className="mixer-slider" />
        <input className="slider-value-input" type="number" min={0} max={100} step={0.01} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={`Valor: ${label}`} />
      </div>
    </div>
  );
}

function MixerPercent({ label, icon: Icon, value, onChange, on = true, onToggle }) {
  return (
    <div className={`mixer-row ${on ? "" : "is-off"}`}>
      <div className="row-label">
        <Icon size={14} className="row-icon" />
        <span className="label-text">{label}</span>
        {onToggle && (
          <button className={`mixer-row-toggle ${on ? "on" : ""}`} onClick={onToggle} title={on ? "Parar de ouvir" : "Ouvir no fone"} aria-pressed={on}>
            {on ? "Ligado" : "Desligado"}
          </button>
        )}
      </div>
      <div className="slider-wrapper">
        <input type="range" min={0} max={300} step={1} value={Math.round(value * 100)} disabled={!on} onChange={(e) => onChange(Number(e.target.value) / 100)} className="mixer-slider" />
        <span className="slider-value">{Math.round(value * 100)}%</span>
      </div>
    </div>
  );
}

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
  onOpenProfile,
  onNormalVoice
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
  // Fone: liga/desliga so o retorno da propria voz. Os sons do soundboard tem a chave deles no mixer.
  const toggleHearing = () => {
    if (hearing) updateControls({ monitor: false });
    else updateControls({ monitor: true }); // liga/desliga sem mexer no volume que voce escolheu
  };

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
        {mode === "on" && !clean && onNormalVoice && (
          <button className="upNormal" onClick={onNormalVoice} title="Voltar para a voz normal (sem efeito)" aria-label="Voltar para a voz normal">
            <ArrowCounterClockwise size={15} weight="bold" />
          </button>
        )}
        <label className="upToggle" title={voiceOn ? "Desligar a voz" : "Ligar a voz"}>
          <input type="checkbox" checked={voiceOn} onChange={toggleVoice} aria-label={voiceOn ? "Desligar a voz" : "Ligar a voz"} />
          <i />
        </label>
        <button className={`upAdjust ${open ? "on" : ""}`} onClick={() => setOpen((value) => !value)} title="Mixer rápido" aria-label="Mixer rápido">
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

      {/* ---------- Mixer Rapido (o mesmo de antes), abrindo ao lado da barra lateral ---------- */}
      {open && (
        <div className="dock-quick-mixer upMixer" role="dialog" aria-label="Mixer rápido">
          <div className="mixer-header">
            <div className="mixer-title">
              <SlidersHorizontal size={16} color="var(--purple)" />
              <h4>Mixer Rápido</h4>
            </div>
            <div className="mixer-header-actions">
              <button
                className="mixer-action-btn reset"
                title="Resetar Valores"
                onClick={() => updateControls({
                  gain: 1.0,
                  masterMicGain: 1.0,
                  masterVoiceVolume: 1.0,
                  masterPitch: 0.0,
                  masterMute: false,
                  monitor: true,
                  monitorVolume: 1.0,
                  soundboardMonitor: true,
                  soundboardMonitorVolume: 0.65,
                  pitch: 0.0
                })}
              >
                <ArrowCounterClockwise size={12} />
                <span>Redefinir</span>
              </button>
              <button className="mixer-action-btn close" title="Fechar" onClick={() => setOpen(false)}>
                <X size={14} />
              </button>
            </div>
          </div>
          <div className="mixer-body">
            <span className="mixer-section">Sai no microfone <em>o que os outros ouvem</em></span>
            <MixerNumber label="Ganho do Microfone" icon={Microphone} value={Number(controls.masterMicGain ?? 1)} onChange={(v) => updateControls({ masterMicGain: v })} />
            <MixerNumber label="Volume da Voz" icon={MicrophoneStage} value={Number(controls.masterVoiceVolume ?? 1)} onChange={(v) => updateControls({ masterVoiceVolume: v })} />
            <div className="mixer-row">
              <div className="row-label">
                <Waveform size={14} className="row-icon" />
                <span className="label-text">Pitch</span>
              </div>
              <div className="slider-wrapper">
                <input type="range" min={-36} max={36} step={1} value={controls.masterPitch ?? 0} onChange={(e) => updateControls({ masterPitch: Number(e.target.value) })} className="mixer-slider" />
                <span className="slider-value">{(controls.masterPitch ?? 0) > 0 ? `+${controls.masterPitch}` : controls.masterPitch ?? 0}st</span>
              </div>
            </div>

            <span className="mixer-section">No seu fone <em>igual ao que sai, no volume que você quiser</em></span>
            <MixerPercent label="Retorno da Voz" icon={SpeakerHigh} value={Number(controls.monitorVolume ?? 1)} on={hearing} onToggle={toggleHearing} onChange={(v) => updateControls({ monitorVolume: v })} />
            <MixerPercent label="Retorno dos Sons" icon={MusicNotes} value={Number(controls.soundboardMonitorVolume ?? 0.65)} on={Boolean(controls.soundboardMonitor)} onToggle={() => updateControls({ soundboardMonitor: !controls.soundboardMonitor })} onChange={(v) => updateControls({ soundboardMonitorVolume: v })} />
            <button
              className="mixer-same"
              onClick={() => updateControls({ monitor: true, soundboardMonitor: true, monitorVolume: 1, soundboardMonitorVolume: 1 })}
              title="Retornos em 100%: você ouve exatamente o que sai no microfone"
            >
              <Headphones size={14} /> Ouvir igual ao microfone (100%)
            </button>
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
