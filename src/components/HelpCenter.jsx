import React, { useEffect, useMemo, useState } from "react";
import { Sparkle, Wrench, BookOpen, X, DownloadSimple, CaretDown, ArrowClockwise } from "@phosphor-icons/react";
import { LOCAL_CHANGELOGS } from "./Modals";
import { AudioAssistantPanel } from "./AudioAssistant";
import { VB_CABLE_URL } from "../audioChecks.js";
import { renderMarkdown } from "../utils";

// Central de ajuda: uma janela so, com o menu na esquerda (como as configuracoes do Discord).
const TABS = [
  { id: "novidades", label: "Novidades", icon: Sparkle },
  { id: "audio", label: "Problemas de áudio", icon: Wrench },
  { id: "guia", label: "Como usar", icon: BookOpen }
];

function versionParts(tag) {
  return String(tag).replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
}
function compareVersions(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  }
  return 0;
}

// Notas de uma versao que ainda nao esta instalada: vem do arquivo docs/releases/vX.md no GitHub
// (download comum, sem o limite de consultas da API).
function useRemoteNotes(version) {
  const [notes, setNotes] = useState("");
  useEffect(() => {
    if (!version) { setNotes(""); return undefined; }
    let alive = true;
    const tag = `v${String(version).replace(/^v/, "")}`;
    fetch(`https://raw.githubusercontent.com/OtavioBiazzi/MicStudio/main/docs/releases/${tag}.md?ts=${Date.now()}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.text() : ""))
      .then((text) => { if (alive) setNotes(String(text || "").replace(/^# .*\n+/, "").trim()); })
      .catch(() => {});
    return () => { alive = false; };
  }, [version]);
  return notes;
}

function News({ appVersion, updateReady, updateVersion, onUpdate, onCheck, downloading }) {
  // Abriu Novidades: confere na hora se saiu versao nova (sem esperar reabrir o app).
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState("");
  const runCheck = async (show) => {
    setChecking(true);
    try {
      const result = await onCheck?.();
      if (!show) return;
      const status = result?.status;
      setCheckResult(
        status === "latest" ? "Você já está na versão mais recente."
          : status === "downloading" ? `Achei a ${result.version}: baixando agora.`
            : status === "ready" || status === "available" ? `A ${result.version} está pronta para instalar.`
              : "Não consegui procurar agora. Veja sua internet e tente de novo."
      );
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => { runCheck(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const remoteNotes = useRemoteNotes(updateReady ? updateVersion : downloading?.version || "");
  const versions = useMemo(() => Object.keys(LOCAL_CHANGELOGS).sort(compareVersions), []);
  const [openCount, setOpenCount] = useState(3);
  const [expanded, setExpanded] = useState(() => new Set(versions.slice(0, 1)));
  const toggle = (version) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(version)) next.delete(version); else next.add(version);
    return next;
  });
  const current = `v${String(appVersion || "").replace(/^v/, "")}`;
  return (
    <>
      <header className="helpHead">
        <h2>Novidades</h2>
        <p>O que mudou em cada versão do VozLab.</p>
        <div className="helpCheck">
          <button className="btn btn-ghost" onClick={() => runCheck(true)} disabled={checking}>
            {checking ? <span className="ssSpinner tiny" /> : <ArrowClockwise size={15} weight="bold" />} {checking ? "Procurando..." : "Procurar atualização"}
          </button>
          {checkResult && !checking && <small>{checkResult}</small>}
        </div>
      </header>
      {updateReady && (
        <div className="helpUpdate">
          <span><b>Versão {updateVersion} disponível</b><small>O app atualiza e abre de novo sozinho.</small></span>
          <button className="btn btn-primary" onClick={onUpdate}><DownloadSimple size={15} weight="bold" /> Atualizar agora</button>
        </div>
      )}
      {!updateReady && downloading && (
        <div className="helpUpdate">
          <span><b>Baixando a versão v{String(downloading.version).replace(/^v/, "")}… {Math.round((downloading.progress || 0) * 100)}%</b><small>Pode continuar usando o app; quando terminar aparece o botão para atualizar.</small></span>
          <span className="ssSpinner tiny" />
        </div>
      )}
      {(updateReady || downloading) && remoteNotes && (
        <article className="helpRelease open upcoming">
          <div className="helpReleaseHead static">
            <b>{String(updateReady ? updateVersion : downloading?.version || "").replace(/^v?/, "Versão ")}</b>
            <span className="helpTag new">Nova (ainda não instalada)</span>
          </div>
          <div className="helpReleaseBody changelog-markdown">{renderMarkdown(remoteNotes)}</div>
        </article>
      )}
      <div className="helpNews">
        {versions.slice(0, openCount).map((version) => {
          const isOpen = expanded.has(version);
          return (
            <article key={version} className={`helpRelease ${isOpen ? "open" : ""}`}>
              <button className="helpReleaseHead" onClick={() => toggle(version)} aria-expanded={isOpen}>
                <b>{version.replace(/^v/, "Versão ")}</b>
                {version === current && <span className="helpTag">Você está nesta</span>}
                <CaretDown size={14} className="helpCaret" />
              </button>
              {isOpen && (
                <div className="helpReleaseBody changelog-markdown">
                  {renderMarkdown(String(LOCAL_CHANGELOGS[version] || "").replace(/^### .*\n+/, ""))}
                </div>
              )}
            </article>
          );
        })}
        {openCount < versions.length && (
          <button className="helpMore" onClick={() => setOpenCount((count) => count + 6)}>Ver versões mais antigas</button>
        )}
      </div>
    </>
  );
}

const FIRST_STEPS = [
  { title: "Instale o cabo virtual", text: "O VB-CABLE leva a sua voz modificada até o Discord e os jogos. Instale, reinicie o PC e abra o VozLab de novo.", link: { label: "Baixar o VB-CABLE", href: VB_CABLE_URL } },
  { title: "Escolha microfone e fone", text: "Em Configurações → Áudio: o seu microfone de verdade, o CABLE Input como saída da voz e o seu fone para se ouvir." },
  { title: "Ligue a voz", text: "No canto inferior esquerdo, ligue a chave ao lado de \"Voz desligada\". Ela fica na cor do app quando está ligada." },
  { title: "Escolha uma voz", text: "Na aba Vozes, clique numa voz. O nome dela aparece no canto inferior esquerdo." },
  { title: "Ajuste o som", text: "O botão de ajustes ao lado da chave tem tudo junto: volume e pitch da voz, ganho do microfone e o que você ouve no fone." }
];

const PROGRAMS = [
  { title: "Discord", text: "Configurações de voz → Dispositivo de entrada: \"CABLE Output (VB-Audio Virtual Cable)\". Se a voz sair cortada, desligue o cancelamento de ruído do Discord." },
  { title: "Jogos (Valorant, CS, Fortnite...)", text: "Nas opções de áudio do jogo, escolha \"CABLE Output\" como microfone." },
  { title: "OBS e lives", text: "Em Áudio, adicione \"Captura de entrada de áudio\" com o \"CABLE Output\"." },
  { title: "Zoom, Meet, Teams", text: "Nas configurações de áudio da chamada, escolha \"CABLE Output\" como microfone." }
];

const TIPS = [
  { title: "Atalhos", text: "Em Configurações → Atalhos: mutar, ligar a voz, parar todos os sons, compartilhar a tela e mais, mesmo com o app minimizado." },
  { title: "Voz por jogo", text: "Em Perfis, salve a voz do jeito que quer e escolha o jogo. Ela entra sozinha quando o jogo abre e volta ao sair." },
  { title: "Salas", text: "Compartilhe a tela com os amigos pelo Radmin VPN, com chat, reações e apontar na tela (Alt + clique)." },
  { title: "Ninguém me ouve?", text: "Confira se a voz está ligada, sem mudo, e se o programa usa o \"CABLE Output\". Se continuar, abra Problemas de áudio." }
];

function Guide({ section, onSection }) {
  const groups = [
    { id: "first", title: "Primeiros passos", items: FIRST_STEPS, numbered: true },
    { id: "programs", title: "No Discord, jogos e OBS", items: PROGRAMS },
    { id: "tips", title: "Dicas", items: TIPS }
  ];
  return (
    <>
      <header className="helpHead">
        <h2>Como usar</h2>
        <p>O básico para a sua voz chegar nos amigos.</p>
      </header>
      <div className="helpChips">
        {groups.map((group) => (
          <button key={group.id} className={section === group.id ? "on" : ""} onClick={() => onSection(group.id)}>{group.title}</button>
        ))}
      </div>
      {groups.filter((group) => group.id === section).map((group) => (
        <div key={group.id} className="helpSteps">
          {group.items.map((item, index) => (
            <div key={item.title} className="helpStep">
              {group.numbered && <span className="helpNum">{index + 1}</span>}
              <div>
                <b>{item.title}</b>
                <p>{item.text}</p>
                {item.link && <a href={item.link.href} target="_blank" rel="noopener noreferrer" className="btn btn-primary helpLink">{item.link.label}</a>}
              </div>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

export function HelpCenter({
  tab = "novidades",
  onTab,
  onClose,
  appVersion,
  updateReady = false,
  updateVersion = "",
  onUpdate,
  onCheckUpdate,
  updateDownloading,
  audioProps
}) {
  const [guideSection, setGuideSection] = useState("first");
  useEffect(() => {
    const key = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const openGuide = (section = "first") => {
    setGuideSection(section);
    onTab("guia");
  };
  return (
    <div className="modalOverlay helpOverlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="helpCenter" role="dialog" aria-label="Ajuda">
        <nav className="helpNav">
          <span className="helpNavTitle">Ajuda</span>
          {TABS.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} className={tab === item.id ? "on" : ""} onClick={() => onTab(item.id)}>
                <Icon size={17} weight={tab === item.id ? "fill" : "regular"} /> {item.label}
              </button>
            );
          })}
          <small className="helpVersion">VozLab {appVersion}</small>
        </nav>
        <section className="helpBody">
          <button className="helpClose" onClick={onClose} aria-label="Fechar"><X size={18} /></button>
          {tab === "novidades" && <News appVersion={appVersion} updateReady={updateReady} updateVersion={updateVersion} onUpdate={onUpdate} onCheck={onCheckUpdate} downloading={updateDownloading} />}
          {tab === "audio" && (
            <>
              <header className="helpHead">
                <h2>Problemas de áudio</h2>
                <p>O app confere tudo e cada item tem um botão que resolve.</p>
              </header>
              <AudioAssistantPanel {...audioProps} appVersion={appVersion} onClose={onClose} openGuide={openGuide} />
            </>
          )}
          {tab === "guia" && <Guide section={guideSection} onSection={setGuideSection} />}
        </section>
      </div>
    </div>
  );
}
