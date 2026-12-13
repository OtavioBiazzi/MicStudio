import React, { useMemo, useState } from "react";
import { Crown, MagnifyingGlass, Play, Stop, Prohibit, Shuffle, Key, SignOut, Lightning, SpeakerHigh, MaskHappy, Monitor } from "@phosphor-icons/react";
import { Slider } from "../utils";
import { useDetailMode, setDetailMode } from "../detailMode";
import { pingOverlayEnabled, setPingOverlayEnabled, useScreenShare } from "../screenShare.js";
import {
  useAdmin, lockAdmin, changeAdminCode, setAdminTtl, setAdminPref, cleanTtl,
  TTL_CHOICES, FX_CHOICES, ADMIN_LIMITS, ADMIN_VOICES, MAX_TTL_SECONDS, SPOTS, SIZE_CHOICES, removeAdminSpot, renameAdminSpot
} from "../adminMode.js";
import "./admin.css";

function Card({ icon: Icon, title, desc, children, wide = false }) {
  return (
    <section className={`adm-card ${wide ? "wide" : ""}`}>
      <header>
        <span className="adm-card-icon"><Icon size={18} weight="fill" /></span>
        <div>
          <h3>{title}</h3>
          {desc && <p>{desc}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

function Toggle({ label, desc, checked, onChange }) {
  return (
    <label className="adm-toggle">
      <span>
        <strong>{label}</strong>
        {desc && <small>{desc}</small>}
      </span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <i />
    </label>
  );
}

// Escolha do tempo: botoes rapidos + campo para qualquer valor em segundos.
function TtlPicker({ label, value, onChange }) {
  const [custom, setCustom] = useState("");
  const preset = TTL_CHOICES.some(([seconds]) => seconds === value);
  return (
    <div className="adm-ttl">
      <span className="adm-ttl-label">{label}</span>
      <div className="adm-chips">
        {TTL_CHOICES.map(([seconds, text]) => (
          <button key={String(seconds)} className={value === seconds ? "on" : ""} onClick={() => onChange(seconds)}>
            {seconds === 0 ? "♾️ " : ""}{text}
          </button>
        ))}
        <form
          className={`adm-custom ${!preset ? "on" : ""}`}
          onSubmit={(e) => { e.preventDefault(); const next = cleanTtl(custom); if (next) onChange(next); setCustom(""); }}
        >
          <input
            type="number" min={1} max={MAX_TTL_SECONDS}
            placeholder={!preset ? `${value} s` : "Outro (s)"}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
        </form>
      </div>
    </div>
  );
}

function SoundRow({ sound, blocked, call, setToast, onBlock }) {
  const [volume, setVolume] = useState(Math.round(Number(sound.volume ?? 1) * 100));
  const [timer, setTimer] = useState(null);
  const change = (value) => {
    setVolume(value);
    clearTimeout(timer);
    setTimer(setTimeout(() => {
      call("/api/sounds/update", { id: sound.id, volume: value / 100 }).catch((error) => setToast?.(error.message));
    }, 150));
  };
  const loud = volume > 200;
  return (
    <div className={`adm-sound ${blocked ? "blocked" : ""}`}>
      <button className="adm-play" onClick={() => call("/api/sounds/play", { id: sound.id }).catch((error) => setToast?.(error.message))} disabled={blocked} title="Tocar">
        <Play size={14} weight="fill" />
      </button>
      <span className="adm-sound-name" title={sound.name}>{sound.name}</span>
      <input
        type="range" min={0} max={ADMIN_LIMITS.soundVolume * 100} step={5} value={volume}
        style={{ "--fill": `${(volume / (ADMIN_LIMITS.soundVolume * 100)) * 100}%` }}
        className={loud ? "loud" : ""}
        onChange={(e) => change(Number(e.target.value))}
        onDoubleClick={() => change(100)}
        title="Dois cliques: volta para 100%"
      />
      <span className={`adm-sound-vol ${loud ? "loud" : ""}`}>{volume}%</span>
      <button className={`adm-block ${blocked ? "on" : ""}`} onClick={onBlock} title={blocked ? "Liberar este som" : "Bloquear: o som não toca nem pela tecla de atalho"}>
        <Prohibit size={15} weight={blocked ? "fill" : "regular"} />
      </button>
    </div>
  );
}

export function AdminPage({ state, call, setToast, applyVoicePreset, setPage }) {
  const admin = useAdmin();
  const detailMode = useDetailMode();
  useScreenShare(); // so para atualizar o botao das marcas na tela
  const settings = state?.settings || {};
  const sounds = state?.sounds || [];
  const blocked = useMemo(() => new Set(Array.isArray(settings.blockedSounds) ? settings.blockedSounds : []), [settings.blockedSounds]);
  const [query, setQuery] = useState("");
  const [onlyBlocked, setOnlyBlocked] = useState(false);
  const [newCode, setNewCode] = useState("");
  const save = (patch) => call("/api/settings", patch).catch((error) => setToast?.(error.message));

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return sounds
      .filter((sound) => !onlyBlocked || blocked.has(sound.id))
      .filter((sound) => !text || String(sound.name || "").toLowerCase().includes(text))
      .slice(0, 150);
  }, [sounds, query, onlyBlocked, blocked]);

  const toggleBlock = (id) => {
    const next = new Set(blocked);
    if (next.has(id)) next.delete(id); else next.add(id);
    save({ blockedSounds: [...next] });
  };

  const chaos = async () => {
    const pool = sounds.filter((sound) => !blocked.has(sound.id));
    if (!pool.length) { setToast?.("Não tem som liberado para tocar."); return; }
    if (!settings.allowMultipleSounds) await save({ allowMultipleSounds: true });
    const picks = [...pool].sort(() => Math.random() - 0.5).slice(0, 5);
    for (const sound of picks) {
      call("/api/sounds/play", { id: sound.id }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    setToast?.(`🌪️ Caos: ${picks.length} sons ao mesmo tempo`);
  };

  const random = () => {
    const pool = sounds.filter((sound) => !blocked.has(sound.id));
    const sound = pool[Math.floor(Math.random() * pool.length)];
    if (sound) call("/api/sounds/play", { id: sound.id }).then(() => setToast?.(`🎲 ${sound.name}`)).catch(() => {});
  };

  const saveCode = async (event) => {
    event.preventDefault();
    if (await changeAdminCode(newCode)) { setNewCode(""); setToast?.("🔑 Código novo salvo. Não esquece!"); }
    else setToast?.("O código precisa ter pelo menos 4 caracteres.");
  };

  const leave = () => {
    lockAdmin();
    setPage?.("config");
    setToast?.("Modo administrador desligado. Para voltar: 7 cliques em Versão instalada.");
  };

  const pct = (key, fallback) => Math.round(Number(settings[key] ?? fallback) * 100);

  return (
    <div className="adm">
      <div className="adm-hero">
        <div className="adm-hero-glow" />
        <Crown size={42} weight="fill" className="adm-crown" />
        <div className="adm-hero-text">
          <h2>Modo administrador</h2>
          <p>Só neste PC. Os limites sobem, a imagem fica o tempo que você quiser e a tela do amigo vira seu playground.</p>
        </div>
        <button className="adm-leave" onClick={leave}><SignOut size={16} /> Sair do modo admin</button>
      </div>

      <div className="adm-grid">
        <Card icon={Monitor} title="Na tela do amigo" desc="Vale para o que você colocar na tela de quem está transmitindo. O amigo precisa estar na versão 2.18.0 ou mais nova; quem transmite sempre pode apagar tudo com Limpar." wide>
          <TtlPicker label="✏️ Desenho, texto, seta e figurinha" value={admin.drawTtl} onChange={(value) => setAdminTtl("draw", value)} />
          <TtlPicker label="🖼️ Imagem" value={admin.imageTtl} onChange={(value) => setAdminTtl("image", value)} />
          <span className="adm-ttl-label">✨ Efeito da imagem</span>
          <div className="adm-fx">
            {FX_CHOICES.map(([id, label, emoji, desc]) => (
              <button key={id || "none"} className={`adm-fx-card ${admin.imageFx === id ? "on" : ""}`} onClick={() => setAdminPref({ imageFx: id })} title={desc}>
                <span className={`adm-fx-emoji ${id ? `demo-${id}` : ""}`}>{emoji}</span>
                <strong>{label}</strong>
                <small>{desc}</small>
              </button>
            ))}
          </div>
          <div className="adm-place">
            <div>
              <span className="adm-ttl-label">📍 Onde a imagem aparece</span>
              <div className="adm-spots">
                <div className="adm-screen">
                  {SPOTS.slice(0, 9).map((spot) => (
                    <button key={spot.id || "center"} className={admin.imageSpot === spot.id ? "on" : ""} onClick={() => setAdminPref({ imageSpot: spot.id })} title={spot.id ? "Cai aqui" : "No meio (padrão)"}>{spot.label}</button>
                  ))}
                </div>
                <div className="adm-chips vertical">
                  <button className={admin.imageSpot === "random" ? "on" : ""} onClick={() => setAdminPref({ imageSpot: "random" })}>🎲 Aleatório</button>
                  <button className={admin.imageSpot === "corners" ? "on" : ""} onClick={() => setAdminPref({ imageSpot: "corners" })}>🔄 Um canto de cada vez</button>
                </div>
              </div>
              <span className="adm-ttl-label adm-gap">📌 Meus lugares</span>
              <div className="adm-chips">
                {admin.savedSpots.map((spot) => (
                  <span key={spot.id} className={`adm-saved ${admin.imageSpot === `saved:${spot.id}` ? "on" : ""}`}>
                    <button onClick={() => setAdminPref({ imageSpot: `saved:${spot.id}` })} onDoubleClick={() => { const name = prompt("Nome do lugar", spot.name); if (name) renameAdminSpot(spot.id, name); }} title="Clique: usar. Dois cliques: renomear.">
                      {spot.name} <small>{Math.round(spot.w * 100)}×{Math.round(spot.h * 100)}%</small>
                    </button>
                    <i onClick={() => removeAdminSpot(spot.id)} title="Apagar">×</i>
                  </span>
                ))}
                {admin.savedSpots.length > 1 && (
                  <>
                    <button className={admin.imageSpot === "saved-cycle" ? "on" : ""} onClick={() => setAdminPref({ imageSpot: "saved-cycle" })}>🔁 Um de cada vez</button>
                    <button className={admin.imageSpot === "saved-all" ? "on" : ""} onClick={() => setAdminPref({ imageSpot: "saved-all" })}>💥 Todos juntos</button>
                  </>
                )}
              </div>
              {!admin.savedSpots.length && <p className="adm-hint">Na sala, coloque uma imagem, arraste e estique do jeito que quiser e use “Salvar o lugar” no menu 👑 da barra de desenho.</p>}
            </div>
            <div>
              <span className="adm-ttl-label">📐 Tamanho</span>
              <div className="adm-chips">
                {SIZE_CHOICES.map(([size, label]) => (
                  <button key={size} className={Math.abs(admin.imageSize - size) < 0.001 ? "on" : ""} onClick={() => setAdminPref({ imageSize: size })}>{label}</button>
                ))}
              </div>
              <p className="adm-hint">Vale quando você escolhe a imagem ou cola (Ctrl+V). Depois dá para arrastar e redimensionar como sempre.</p>
            </div>
          </div>
          <Toggle
            label="Esticar livre"
            desc="Na sala, os cantos da sua imagem esticam largura e altura separadas, até cobrir a tela toda. Segure Shift para manter a proporção."
            checked={admin.freeResize}
            onChange={(value) => setAdminPref({ freeResize: value })}
          />
          <Toggle
            label="Várias imagens de uma vez"
            desc="No botão Imagem dá para escolher até 12; cada uma cai num lugar da tela."
            checked={admin.multiImage}
            onChange={(value) => setAdminPref({ multiImage: value })}
          />
        </Card>

        <Card icon={SpeakerHigh} title="Volume turbinado" desc={`Até ${ADMIN_LIMITS.volumePercent}% (o normal é 200%). Acima de 200% começa a estourar de propósito.`}>
          <Slider label="Volume máximo dos sons" value={pct("maxSoundVolume", 1)} min={0} max={ADMIN_LIMITS.volumePercent} step={5} suffix="%" onChange={(v) => save({ maxSoundVolume: String(v / 100) })} />
          <Slider label="Volume do TTS" value={Number(settings.ttsVolume ?? 100)} min={0} max={ADMIN_LIMITS.volumePercent} step={5} suffix="%" onChange={(v) => save({ ttsVolume: v })} />
          <Slider label="Som do PC no microfone" value={pct("pcAudioVolume", 1)} min={0} max={ADMIN_LIMITS.volumePercent} step={5} suffix="%" onChange={(v) => save({ pcAudioVolume: String(v / 100) })} />
          <p className="adm-hint">No Voice Lab, o Gain Boost agora vai até {ADMIN_LIMITS.gainBoost}x e o volume de cada som até {ADMIN_LIMITS.soundVolume * 100}%.</p>
        </Card>

        <Card icon={Lightning} title="Funções" desc="Liga e desliga rápido o que você mais usa.">
          <Toggle label="Desenhos na minha tela" desc="O que os amigos desenham aparece por cima dos seus jogos." checked={pingOverlayEnabled()} onChange={setPingOverlayEnabled} />
          <Toggle label="Vários sons ao mesmo tempo" checked={Boolean(settings.allowMultipleSounds)} onChange={(v) => save({ allowMultipleSounds: v })} />
          <Toggle label="Nivelar volume" checked={settings.soundLevelingEnabled !== false} onChange={(v) => save({ soundLevelingEnabled: v })} />
          <Toggle label="TTS sem limite de texto" checked={settings.unlimitedTts === true} onChange={(v) => save({ unlimitedTts: v })} />
          <Toggle label="Modo detalhado" desc="Números técnicos nas salas (FPS, ping, perda)." checked={detailMode} onChange={setDetailMode} />
        </Card>

        <Card icon={MaskHappy} title="Vozes secretas" desc="Só existem aqui. Clique para usar; volte em Vozes quando cansar." wide>
          <div className="adm-voices">
            {ADMIN_VOICES.map((voice) => (
              <button
                key={voice.id}
                className={`adm-voice ${state?.activeVoiceId === voice.id ? "on" : ""}`}
                style={{ "--g": voice.gradient }}
                onClick={() => { applyVoicePreset?.(voice); setToast?.(`${voice.emoji} ${voice.label}`); }}
              >
                <span>{voice.emoji}</span>
                <strong>{voice.label}</strong>
                <small>{voice.description}</small>
              </button>
            ))}
          </div>
        </Card>

        <Card icon={Shuffle} title="Mesa de sons" desc={`Volume de cada som até ${ADMIN_LIMITS.soundVolume * 100}% e bloqueio (som bloqueado não toca nem pelo atalho).`} wide>
          <div className="adm-sound-tools">
            <label className="adm-search">
              <MagnifyingGlass size={15} />
              <input placeholder="Procurar som" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <button className={onlyBlocked ? "on" : ""} onClick={() => setOnlyBlocked(!onlyBlocked)}><Prohibit size={14} /> Bloqueados ({blocked.size})</button>
            <button onClick={random}>🎲 Som aleatório</button>
            <button className="hot" onClick={chaos}>🌪️ Caos (5 juntos)</button>
            <button onClick={() => call("/api/sounds/stop", {}).catch(() => {})}><Stop size={14} weight="fill" /> Parar tudo</button>
          </div>
          <div className="adm-sounds">
            {filtered.map((sound) => (
              <SoundRow key={sound.id} sound={sound} blocked={blocked.has(sound.id)} call={call} setToast={setToast} onBlock={() => toggleBlock(sound.id)} />
            ))}
            {!filtered.length && <p className="adm-hint">Nenhum som aqui.</p>}
            {sounds.length > 150 && filtered.length === 150 && <p className="adm-hint">Mostrando 150. Use a busca para achar os outros.</p>}
          </div>
        </Card>

        <Card icon={Key} title="Código secreto" desc="Para ligar: 7 cliques em “Versão instalada” nas Configurações.">
          <form className="adm-code" onSubmit={saveCode}>
            <input type="password" placeholder="Código novo (mín. 4)" value={newCode} onChange={(e) => setNewCode(e.target.value)} />
            <button type="submit" disabled={newCode.trim().length < 4}>Trocar código</button>
          </form>
        </Card>
      </div>
    </div>
  );
}

// Caixinha do codigo (abre com 7 cliques na versao).
export function AdminUnlock({ onClose, onUnlocked, unlock }) {
  const [code, setCode] = useState("");
  const [wrong, setWrong] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    if (await unlock(code)) onUnlocked();
    else { setWrong(true); setCode(""); setTimeout(() => setWrong(false), 600); }
  };
  return (
    <div className="adm-unlock-bg" onMouseDown={onClose}>
      <form className={`adm-unlock ${wrong ? "wrong" : ""}`} onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <Crown size={30} weight="fill" />
        <input autoFocus type="password" placeholder="Código" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }} />
      </form>
    </div>
  );
}
