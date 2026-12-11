import React, { useEffect, useRef, useState } from "react";
import { SpeakerHigh } from "@phosphor-icons/react";
import { pcAudioMode, pcAudioButtonText, pcAudioSourcesText } from "../pcAudio.js";

// Botao da barra Gravar do soundboard que manda o som do PC para o microfone.
// "Clicar": um clique liga, outro desliga. "Segurar": toca so enquanto o botao (ou Espaco/Enter) fica apertado.
// A escolha fica em Configuracoes > Soundboard (padrao: clicar).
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
  const status = pcAudio.active ? pcAudioSourcesText(pcAudio) : pcAudio.error || "";
  const tip = [
    "Manda o som que toca no PC (jogo, vídeo, música) para o microfone. O Discord e o próprio VozLab ficam de fora para não dar eco.",
    mode === "hold" ? "Segure para tocar." : "Clique para ligar e de novo para desligar.",
    shortcut ? `Tecla: ${shortcut}.` : "",
    "Modo e tecla em Configurações.",
    status
  ].filter(Boolean).join(" ");

  return (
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
  );
}
