// Som do PC no microfone: o que toca no PC entra na voz que os outros ouvem (sem o Discord e sem o VozLab).

export const PC_AUDIO_MODES = [
  ["toggle", "Clicar liga/desliga"],
  ["hold", "Segurar para tocar"]
];

export function pcAudioMode(value, fallback = "toggle") {
  return value === "hold" || value === "toggle" ? value : fallback;
}

export function pcAudioButtonText(active, mode) {
  if (active) return mode === "hold" ? "Tocando no mic..." : "Som do PC no mic (ligado)";
  return mode === "hold" ? "Segure: som do PC no mic" : "Som do PC no mic";
}

export function pcAudioSourcesText(pcAudio) {
  if (!pcAudio?.active) return "";
  const names = (pcAudio.sources || []).filter(Boolean);
  return names.length ? `Indo para o mic: ${names.join(", ")}` : "Nenhum app tocando som agora";
}
