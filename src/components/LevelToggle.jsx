import React from "react";
import { Equalizer } from "@phosphor-icons/react";

// Botao rapido "Nivelado": liga/desliga o volume nivelado na hora (soundboard e Explorar Sons).
// So aparece se o recurso estiver ligado em Configuracoes. Nao muda o volume salvo de nenhum som.
export function LevelToggle({ state, call, setToast }) {
  const settings = state?.settings || {};
  if (settings.soundLevelingEnabled === false) return null;
  const on = Boolean(settings.evenSoundVolume);
  const toggle = () => {
    call("/api/settings", { evenSoundVolume: !on })
      .then(() => setToast?.(!on ? "Sons nivelados: nenhum estoura, os baixinhos sobem." : "Sons no volume original."))
      .catch((error) => setToast?.(error.message));
  };
  return (
    <button
      className={`levelToggle ${on ? "on" : ""}`}
      onClick={toggle}
      title={on ? "Sons nivelados. Clique para tocar no volume original." : "Clique para nivelar o volume dos sons (não muda o volume que você escolheu)."}
      aria-pressed={on}
    >
      <Equalizer size={15} weight={on ? "fill" : "regular"} /> Nivelado
    </button>
  );
}

// Escolha por som: seguir o botao, sempre nivelado ou sempre no volume original.
export function SoundLevelChoice({ value = "auto", onChange }) {
  const options = [["auto", "Padrão"], ["even", "Nivelado"], ["original", "Original"]];
  return (
    <div className="levelChoice" role="group" aria-label="Volume ao tocar">
      {options.map(([key, label]) => (
        <button key={key} className={value === key ? "on" : ""} onClick={() => onChange(key)} title={
          key === "auto" ? "Segue o botão Nivelado" : key === "even" ? "Sempre nivelado, mesmo com o botão desligado" : "Sempre no volume do arquivo (mais alto)"
        }>{label}</button>
      ))}
    </div>
  );
}
