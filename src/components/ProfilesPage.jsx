import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Plus, Check, DotsThreeVertical, Trash, PencilSimple, ArrowsClockwise, Export, UploadSimple, Keyboard,
  GameController, X, Crosshair, UserSwitch
} from "@phosphor-icons/react";
import { voicePresets } from "../voicePresets";
import { ContextMenu } from "./ContextMenu";
import { postAPI } from "../apiClient";

// Perfis: cada um guarda uma voz com todos os ajustes. Ligue um jogo ao perfil e ele entra sozinho quando o jogo
// fica na tela. Tudo se configura no proprio cartao (sem janela escondida).

const EMOJIS = ["🎙️", "🎮", "💬", "📺", "🎧", "🤖", "👹", "🎤", "🔥", "🌙"];

function describeProfile(profile, voiceName) {
  const effects = Object.entries(profile.controls?.effects || {}).filter(([key, value]) => key.endsWith("_enabled") && value).length;
  const parts = [voiceName];
  if (effects) parts.push(`${effects} efeito${effects > 1 ? "s" : ""}`);
  if (profile.controls?.masterMute) parts.push("mudo");
  return parts.join(" · ");
}

// Nome bonito do jogo: o titulo da janela quando foi escolhido da lista ("VALORANT"); senao o arquivo sem ".exe".
const PROGRAM_NAMES_KEY = "vozlab.programNames";
function readProgramNames() {
  try { return JSON.parse(localStorage.getItem(PROGRAM_NAMES_KEY) || "{}") || {}; } catch { return {}; }
}
function rememberProgramName(exe, title) {
  if (!exe || !title) return;
  try { localStorage.setItem(PROGRAM_NAMES_KEY, JSON.stringify({ ...readProgramNames(), [exe]: String(title).slice(0, 40) })); } catch {}
}
function programLabel(exe) {
  return readProgramNames()[exe] || String(exe || "").replace(/\.exe$/i, "");
}

function Toggle({ checked, onChange, label }) {
  return (
    <label className="prfToggle" aria-label={label}>
      <input type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      <i />
    </label>
  );
}

// "+ Jogo": lista os programas abertos agora (ou detecta o proximo que voce abrir).
function GamePicker({ onPick, setToast, taken }) {
  const [open, setOpen] = useState(false);
  const [programs, setPrograms] = useState(null);
  const [detecting, setDetecting] = useState(0);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    setPrograms(null);
    postAPI("/api/profiles/running").then((result) => setPrograms(result?.programs || [])).catch(() => setPrograms([]));
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const detect = async () => {
    setOpen(false);
    for (let left = 5; left > 0; left--) {
      setDetecting(left);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    setDetecting(0);
    try {
      const result = await postAPI("/api/profiles/foreground");
      const exe = result?.process;
      if (!exe || /vozlab|micfudiddo/i.test(exe)) setToast("Não deu para ver qual jogo era. Tente de novo trocando para ele.");
      else onPick(exe);
    } catch (error) {
      setToast(error.message);
    }
  };
  const list = (programs || []).filter((program) => !taken.includes(program.process));
  return (
    <span className="prfPicker" ref={ref}>
      <button className="prfAddChip" onClick={() => setOpen((value) => !value)} disabled={detecting > 0}>
        {detecting ? `Troque para o jogo... ${detecting}` : <><Plus size={12} weight="bold" /> Jogo</>}
      </button>
      {open && (
        <div className="prfPop">
          <span className="prfPopTitle">Programas abertos agora</span>
          {programs === null && <small className="prfPopHint">Procurando...</small>}
          {programs && !list.length && <small className="prfPopHint">Nenhum programa aberto. Abra o jogo e tente de novo, ou use a opção abaixo.</small>}
          {list.map((program) => (
            <button key={program.process} onClick={() => { rememberProgramName(program.process, program.title); onPick(program.process); setOpen(false); }}>
              <b>{program.title || programLabel(program.process)}</b>
              <small>{program.process}</small>
            </button>
          ))}
          <button className="prfPopDetect" onClick={detect}><Crosshair size={14} /> Detectar o jogo que eu abrir (5 s)</button>
        </div>
      )}
    </span>
  );
}

function HotkeyField({ value, onChange }) {
  const [capturing, setCapturing] = useState(false);
  const capture = (event) => {
    event.preventDefault();
    if (event.key === "Escape") { setCapturing(false); return; }
    const keys = [];
    if (event.ctrlKey) keys.push("Ctrl");
    if (event.shiftKey) keys.push("Shift");
    if (event.altKey) keys.push("Alt");
    const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
    if (!["Control", "Shift", "Alt", "Meta"].includes(key)) keys.push(key);
    if (keys.length > 1 || /^F\d+$/.test(key)) {
      onChange(keys.join("+"));
      setCapturing(false);
    }
  };
  if (capturing) {
    return <button className="prfKey capturing" autoFocus onKeyDown={capture} onBlur={() => setCapturing(false)}>Aperte as teclas...</button>;
  }
  return value ? (
    <span className="prfKeyWrap">
      <button className="prfKey" onClick={() => setCapturing(true)} title="Trocar o atalho"><kbd>{value}</kbd></button>
      <button className="prfKeyClear" onClick={() => onChange("")} aria-label="Remover atalho"><X size={11} weight="bold" /></button>
    </span>
  ) : (
    <button className="prfAddChip" onClick={() => setCapturing(true)}><Plus size={12} weight="bold" /> Atalho</button>
  );
}

function RenameModal({ profile, onSave, onClose }) {
  const [name, setName] = useState(profile.name);
  const [emoji, setEmoji] = useState(profile.emoji || EMOJIS[0]);
  return (
    <div className="modalOverlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modalContent prfRenameModal">
        <h3>Nome e ícone</h3>
        <div className="prfEmojis">
          {EMOJIS.map((item) => <button key={item} className={emoji === item ? "on" : ""} onClick={() => setEmoji(item)}>{item}</button>)}
        </div>
        <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onSave({ name, emoji }); }} />
        <div className="prfModalBtns">
          <button className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" onClick={() => onSave({ name, emoji })}>Salvar</button>
        </div>
      </div>
    </div>
  );
}

export function ProfilesPage({ state, call, setToast, customVoices = [] }) {
  const profiles = state.audioProfiles || [];
  const activeId = state.activeAudioProfileId || "";
  const settings = state.settings || {};
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ name: "", emoji: EMOJIS[0] });
  const [menu, setMenu] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const importRef = useRef(null);

  const voiceNames = useMemo(() => {
    const map = new Map();
    for (const voice of [...voicePresets, ...customVoices]) map.set(voice.id, voice.label || voice.name || voice.id);
    return map;
  }, [customVoices]);

  const run = async (path, body, success) => {
    try {
      await call(path, body);
      if (success) setToast(success);
      return true;
    } catch (error) {
      setToast(error.message);
      return false;
    }
  };
  const patch = (profile, change, success) => run("/api/profiles/update", { id: profile.id, patch: change }, success);

  const createProfile = async () => {
    if (!draft.name.trim()) {
      setToast("Dê um nome para o perfil.");
      return;
    }
    const ok = await run("/api/profiles/create", { ...draft, name: draft.name.trim(), applyDevices: false }, `Perfil "${draft.name.trim()}" salvo com a voz de agora.`);
    if (ok) {
      setCreating(false);
      setDraft({ name: "", emoji: EMOJIS[0] });
    }
  };

  const exportProfiles = () => {
    const blob = new Blob([JSON.stringify({ app: "micfudiddo", version: 1, profiles }, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "perfis-vozlab.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    setToast("Perfis exportados.");
  };

  const importProfiles = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 2_000_000) {
      setToast("Arquivo grande demais para ser de perfis.");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed) ? parsed : parsed.profiles;
      await run("/api/profiles/import", { profiles: list }, "Perfis importados.");
    } catch {
      setToast("Esse arquivo não parece ser de perfis do VozLab.");
    }
  };

  const autoOn = settings.profileAutoSwitch !== false;
  const anyGame = profiles.some((profile) => profile.processes?.length);

  return (
    <div className="prfPage">
      <header className="prfHead">
        <div>
          <h1>Perfis</h1>
          <p>Cada perfil guarda uma voz com todos os ajustes. Ligue um jogo a ele e a voz entra sozinha.</p>
        </div>
        <div className="prfHeadBtns">
          <button className="btn btn-ghost prfIconBtn" onClick={() => importRef.current?.click()} title="Importar perfis"><UploadSimple size={16} /></button>
          <button className="btn btn-ghost prfIconBtn" onClick={exportProfiles} disabled={!profiles.length} title="Exportar perfis"><Export size={16} /></button>
          <button className="btn btn-primary" onClick={() => setCreating((open) => !open)}><Plus size={14} weight="bold" /> Salvar a voz atual</button>
          <input ref={importRef} type="file" accept="application/json,.json" hidden onChange={importProfiles} />
        </div>
      </header>

      {creating && (
        <div className="prfCreate">
          <div className="prfEmojis">
            {EMOJIS.map((emoji) => (
              <button key={emoji} className={draft.emoji === emoji ? "on" : ""} onClick={() => setDraft({ ...draft, emoji })} aria-label={`Ícone ${emoji}`}>{emoji}</button>
            ))}
          </div>
          <input
            autoFocus
            value={draft.name}
            maxLength={40}
            placeholder="Nome (ex.: Valorant, Discord, Live)"
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Enter") createProfile(); if (event.key === "Escape") setCreating(false); }}
          />
          <button className="btn btn-ghost" onClick={() => setCreating(false)}>Cancelar</button>
          <button className="btn btn-primary" onClick={createProfile}><Check size={14} weight="bold" /> Salvar</button>
        </div>
      )}

      {profiles.length > 0 && (
        <section className="prfAuto">
          <div className="prfAutoRow">
            <GameController size={20} weight="duotone" />
            <span><b>Trocar sozinho pelo jogo</b><small>{anyGame ? "Quando o jogo de um perfil está na tela, o perfil entra sozinho." : "Use o \"+ Jogo\" num perfil para ligar um jogo a ele."}</small></span>
            <Toggle label="Trocar sozinho pelo jogo" checked={autoOn} onChange={(value) => run("/api/settings", { profileAutoSwitch: value })} />
          </div>
          {autoOn && (
            <div className="prfAutoRow sub">
              <ArrowsClockwise size={18} />
              <span><b>Voltar à voz de antes ao sair do jogo</b><small>Espera uns segundos, para não trocar num Alt+Tab rápido.</small></span>
              <Toggle label="Voltar ao sair do jogo" checked={settings.profileRestoreOnExit !== false} onChange={(value) => run("/api/settings", { profileRestoreOnExit: value })} />
            </div>
          )}
        </section>
      )}

      {!profiles.length && !creating && (
        <div className="prfEmpty">
          <UserSwitch size={34} weight="duotone" />
          <h3>Nenhum perfil ainda</h3>
          <p>Deixe a voz do jeito que quer (na aba Vozes ou no Voice Lab) e clique em <b>Salvar a voz atual</b>.</p>
        </div>
      )}

      <div className="prfGrid">
        {profiles.map((profile) => {
          const isActive = profile.id === activeId;
          const games = profile.processes || [];
          return (
            <article key={profile.id} className={`prfCard ${isActive ? "active" : ""}`}>
              <div className="prfTop">
                <span className="prfEmoji">{profile.emoji}</span>
                <span className="prfTitle">
                  <b>{profile.name}</b>
                  <small>{describeProfile(profile, voiceNames.get(profile.voiceId) || "Voz personalizada")}</small>
                </span>
                {isActive && <span className="prfBadge">Em uso</span>}
                <button
                  className="prfMore"
                  aria-label={`Mais opções de ${profile.name}`}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenu({ x: rect.left, y: rect.bottom, profile });
                  }}
                >
                  <DotsThreeVertical size={18} weight="bold" />
                </button>
              </div>

              <div className="prfField">
                <span className="prfLabel"><GameController size={14} /> Jogos</span>
                <div className="prfChips">
                  {games.map((exe) => (
                    <span key={exe} className="prfChip" title={exe}>
                      {programLabel(exe)}
                      <button onClick={() => patch(profile, { processes: games.filter((item) => item !== exe) })} aria-label={`Tirar ${exe}`}><X size={10} weight="bold" /></button>
                    </span>
                  ))}
                  <GamePicker
                    taken={games}
                    setToast={setToast}
                    onPick={(exe) => patch(profile, { processes: Array.from(new Set([...games, exe])) }, `Pronto: o perfil entra quando ${programLabel(exe)} estiver na tela.`)}
                  />
                </div>
              </div>

              <div className="prfField">
                <span className="prfLabel"><Keyboard size={14} /> Atalho</span>
                <HotkeyField value={profile.hotkey} onChange={(hotkey) => patch(profile, { hotkey })} />
              </div>

              <label className="prfCheck">
                <input type="checkbox" checked={Boolean(profile.applyDevices)} onChange={(event) => patch(profile, { applyDevices: event.target.checked })} />
                Também trocar microfone e fone
              </label>

              <div className="prfActions">
                <button className={`btn ${isActive ? "btn-ghost" : "btn-primary"}`} disabled={isActive} onClick={() => run("/api/profiles/apply", { id: profile.id })}>
                  {isActive ? <><Check size={14} weight="bold" /> Em uso</> : "Usar agora"}
                </button>
                <button className="btn btn-ghost" onClick={() => patch(profile, { capture: true }, `"${profile.name}" agora guarda a voz de agora.`)} title="Troca a voz guardada pela voz e ajustes de agora">
                  <ArrowsClockwise size={14} /> Guardar voz de agora
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <button onClick={() => { setRenaming(menu.profile); setMenu(null); }}>
            <PencilSimple size={14} /> Nome e ícone
          </button>
          <div className="menuSep" role="separator" />
          <button className="danger" onClick={() => { if (confirm(`Excluir o perfil "${menu.profile.name}"?`)) run("/api/profiles/delete", { id: menu.profile.id }, "Perfil excluído."); setMenu(null); }}>
            <Trash size={14} /> Excluir perfil
          </button>
        </ContextMenu>
      )}

      {renaming && (
        <RenameModal
          profile={renaming}
          onClose={() => setRenaming(null)}
          onSave={async ({ name, emoji }) => {
            if (await patch(renaming, { name, emoji })) setRenaming(null);
          }}
        />
      )}
    </div>
  );
}
