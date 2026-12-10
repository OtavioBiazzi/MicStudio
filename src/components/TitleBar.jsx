import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, DownloadSimple, Question, BookOpen, Wrench, Sparkle } from "@phosphor-icons/react";
import { WindowControls } from "./WindowControls";
import { NAV_PAGES } from "./Sidebar";

// Barra do topo no estilo do Discord: voltar/avancar, a pagina no meio e, a direita, atualizar, ajuda e a janela.
export function TitleBar({
  page,
  canBack,
  canForward,
  onBack,
  onForward,
  silentUpdate,
  pendingUpdate,
  onInstallUpdate,
  onOpenUpdate,
  onOpenGuide,
  onOpenAssistant,
  onOpenReleases,
  appVersion,
  onCloseRequest
}) {
  const current = NAV_PAGES.find((item) => item.id === page);
  const Icon = current?.icon;
  return (
    <header className="appTitlebar">
      <div className="tbNav">
        <button onClick={onBack} disabled={!canBack} title="Voltar" aria-label="Voltar"><ArrowLeft size={16} /></button>
        <button onClick={onForward} disabled={!canForward} title="Avançar" aria-label="Avançar"><ArrowRight size={16} /></button>
      </div>
      <div className="tbTitle">{Icon && <Icon size={16} weight="fill" />} {current?.label || "VozLab"}</div>
      <div className="tbRight">
        <UpdateButton silentUpdate={silentUpdate} pendingUpdate={pendingUpdate} onInstall={onInstallUpdate} onOpen={onOpenUpdate} />
        <HelpMenu appVersion={appVersion} onOpenGuide={onOpenGuide} onOpenAssistant={onOpenAssistant} onOpenReleases={onOpenReleases} />
        <span className="tbDivider" />
        <WindowControls onCloseRequest={onCloseRequest} />
      </div>
    </header>
  );
}

// Fica verde quando tem versao nova: um clique e atualiza (reinicia o app ja na versao nova).
function UpdateButton({ silentUpdate, pendingUpdate, onInstall, onOpen }) {
  if (silentUpdate?.phase === "ready") {
    return (
      <button className="tbUpdate ready" onClick={onInstall} title={`Versão v${silentUpdate.version} pronta. Clique para atualizar (o app reinicia sozinho).`} aria-label="Atualizar agora">
        <DownloadSimple size={17} weight="bold" />
      </button>
    );
  }
  if (silentUpdate?.phase === "downloading") {
    const progress = Math.round((silentUpdate.progress || 0) * 100);
    return (
      <span className="tbUpdate busy" title={`Baixando a versão v${silentUpdate.version}... ${progress}%`} style={{ "--p": `${progress}%` }}>
        <DownloadSimple size={15} />
      </span>
    );
  }
  if (pendingUpdate) {
    return (
      <button className="tbUpdate ready" onClick={onOpen} title={`Versão ${pendingUpdate.version} disponível. Clique para atualizar.`} aria-label="Atualizar">
        <DownloadSimple size={17} weight="bold" />
      </button>
    );
  }
  return null;
}

function HelpMenu({ appVersion, onOpenGuide, onOpenAssistant, onOpenReleases }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const pick = (fn) => () => { setOpen(false); fn?.(); };
  return (
    <div className="tbHelp" ref={ref}>
      <button className={open ? "on" : ""} onClick={() => setOpen((value) => !value)} title="Ajuda" aria-label="Ajuda"><Question size={17} weight="fill" /></button>
      {open && (
        <div className="tbMenu" role="menu">
          <button onClick={pick(onOpenGuide)}><BookOpen size={15} /> Como usar</button>
          <button onClick={pick(onOpenAssistant)}><Wrench size={15} /> Problemas de áudio</button>
          <button onClick={pick(onOpenReleases)}><Sparkle size={15} /> Novidades</button>
          <small>VozLab {appVersion}</small>
        </div>
      )}
    </div>
  );
}
