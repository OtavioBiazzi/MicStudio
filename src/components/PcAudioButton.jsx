import React, { useEffect, useRef, useState } from "react";
import { SpeakerHigh } from "@phosphor-icons/react";
import { PC_AUDIO_MODES, pcAudioMode, pcAudioButtonText, pcAudioSourcesText } from "../pcAudio.js";

// Botao do soundboard que manda o som do PC para o microfone.
// "Clicar": um clique liga, outro desliga. "Segurar": toca so enquanto o botao (ou Espaco/Enter) fica apertado.
export function PcAudioButton({ state, call, setToast }) {
  const pcAudio = state.pcAudio || {};
  const mode = pcAudioMode(state.settings?.pcAudioButtonMode, "toggle");
  const holdingRef = useRef(false);
  const [holding, setHolding] = useState(false);
  const active = Boolean(pcAudio.active) || holding;

  const send = (body) => call("/api/pc-audio", body).catch((e) => {
    holdingRef.current = false;
    setHolding(false);
    setToast(e.message);
  });

  const press = () => {
    if (holdingRef.current) return;
    holdingRef.current = true;
    setHolding(true);
    send({ active: true });
  };
  const release = () => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    setHolding(false);
    send({ active: false });
  };

  // Saiu da tela (trocou de aba, janela perdeu o foco) segurando: desliga para nao ficar preso.
  useEffect(() => {
    const stop = () => release();
    window.addEventListener("blur", stop);
    return () => { window.removeEventListener("blur", stop); if (holdingRef.current) release(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const holdProps = mode === "hold"
    ? {
        onPointerDown: (e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture?.(e.pointerId); press(); },
        onPointerUp: release,
        onPointerCancel: release,
        onLostPointerCapture: release,
        onKeyDown: (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); press(); } },
        onKeyUp: (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); release(); } },
        onContextMenu: (e) => e.preventDefault()
      }
    : { onClick: () => send({ active: !pcAudio.active }) };

  const shortcut = state.settings?.shortcutPcAudio;
  const tip = [
    "Manda o som que toca no PC (jogo, vídeo, música) para o microfone. O Discord e o próprio VozLab ficam de fora para não dar eco.",
    shortcut ? `Tecla: ${shortcut} (${state.settings?.pcAudioShortcutMode === "toggle" ? "liga/desliga" : "segurar"}).` : "Dá para pôr uma tecla em Configurações > Atalhos."
  ].join(" ");

  return (
    <div className="pcAudioBar">
      <button
        type="button"
        className={`pcAudioBtn ${active ? "on" : ""}`}
        aria-pressed={active}
        title={pcAudio.available === false ? "Precisa do ajudante de som (Windows 10 versão 2004 ou mais novo)." : tip}
        disabled={pcAudio.available === false}
        {...holdProps}
      >
        <SpeakerHigh size={14} weight={active ? "fill" : "regular"} /> {pcAudioButtonText(active, mode)}
      </button>
      <select
        className="pcAudioMode"
        aria-label="Como o botão do som do PC funciona"
        value={mode}
        onChange={(e) => {
          if (pcAudio.active) send({ active: false });
          call("/api/settings", { pcAudioButtonMode: e.target.value }).catch((err) => setToast(err.message));
        }}
      >
        {PC_AUDIO_MODES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      {pcAudio.active && <span className="pcAudioSources">{pcAudioSourcesText(pcAudio)}</span>}
      {!pcAudio.active && pcAudio.error && <span className="pcAudioSources error">{pcAudio.error}</span>}
    </div>
  );
}
