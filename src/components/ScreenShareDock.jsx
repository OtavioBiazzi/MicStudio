import React, { useEffect } from "react";
import { WifiHigh, ChatsCircle, StopCircle, SignOut } from "@phosphor-icons/react";
import { useScreenShare, installScreenShareBridge, clearScreenShareError, leaveRoom, stopShare } from "../screenShare";

// Fica sempre carregado (barra lateral): por isso mora fora da pagina das salas, que so carrega quando aberta.
export function ScreenShareFloating({ page, setPage, setToast }) {
  const share = useScreenShare();

  useEffect(() => installScreenShareBridge(), []);
  useEffect(() => {
    if (share.error) {
      setToast?.(share.error);
      clearScreenShareError();
    }
  }, [share.error, setToast]);

  if (share.phase === "lobby") return null;
  // Painel fixo na barra lateral (igual ao "Voz conectada" do Discord): nao fica mais por cima dos botoes das
  // outras abas.
  const liveCount = share.members.filter((member) => member.live).length;
  const joining = share.phase === "joining" || share.reconnecting;
  const status = joining ? (share.reconnecting ? "Reconectando..." : "Entrando...") : share.share ? "Você está ao vivo" : "Conectado à sala";
  const detail = `${share.members.length} ${share.members.length === 1 ? "pessoa" : "pessoas"}${liveCount ? ` · ${liveCount} ao vivo` : ""}`;
  return (
    <div className={`ssDock ${share.share ? "live" : ""} ${joining ? "joining" : ""}`}>
      <button className="ssDockMain" onClick={() => setPage("tela")} title={`Abrir a ${share.room?.name || "sala"}`}>
        <span className="ssDockStatus">{share.share ? <span className="ssDot" /> : <WifiHigh size={14} weight="bold" />} {status}</span>
        <span className="ssDockRoom">{share.room?.name || "Sala"} <small>· {detail}</small></span>
      </button>
      <span className="ssDockBtns">
        <button className="ssIconBtn" onClick={() => setPage("tela")} title={share.unread ? `${share.unread} mensagens novas` : "Abrir o chat da sala"} aria-label="Abrir o chat da sala">
          <ChatsCircle size={16} />
          {share.unread > 0 && <span className="ssDockBadge">{share.unread > 9 ? "9+" : share.unread}</span>}
        </button>
        {share.share && (
          <button className="ssIconBtn danger" onClick={() => stopShare()} title="Parar de compartilhar" aria-label="Parar de compartilhar"><StopCircle size={16} /></button>
        )}
        <button className="ssIconBtn" onClick={() => leaveRoom()} title="Sair da sala" aria-label="Sair da sala"><SignOut size={16} /></button>
      </span>
    </div>
  );
}
