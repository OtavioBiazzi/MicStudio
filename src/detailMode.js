// "Modo detalhado": mostra os numeros tecnicos (resolucao, FPS, ping, pacotes perdidos, fontes de som...).
// Desligado por padrao: a maioria das pessoas nao precisa ver isso. Fica salvo neste PC.
import { useSyncExternalStore } from "react";

const KEY = "vozlab.detailMode";
const listeners = new Set();

export function isDetailMode() {
  try { return localStorage.getItem(KEY) === "on"; } catch { return false; }
}

export function setDetailMode(on) {
  try { localStorage.setItem(KEY, on ? "on" : "off"); } catch {}
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  const onStorage = (event) => { if (event.key === KEY) listener(); };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useDetailMode() {
  return useSyncExternalStore(subscribe, isDetailMode, () => false);
}
