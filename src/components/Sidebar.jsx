import React, { useEffect } from "react";

// Largura da barra lateral: arraste a borda (de SIDEBAR_MIN a SIDEBAR_MAX). Dois cliques voltam ao padrao.
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 380;
export const SIDEBAR_DEFAULT = 248;
const SIDEBAR_KEY = "vozlab.sidebarWidth";
export function clampSidebar(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, number))) : SIDEBAR_DEFAULT;
}
function applySidebarWidth(width) {
  document.documentElement.style.setProperty("--sidebar-user-width", `${width}px`);
}

function SidebarResizer() {
  useEffect(() => {
    let saved = SIDEBAR_DEFAULT;
    try { saved = clampSidebar(localStorage.getItem(SIDEBAR_KEY) || SIDEBAR_DEFAULT); } catch {}
    applySidebarWidth(saved);
  }, []);
  const save = (width) => {
    applySidebarWidth(width);
    try { localStorage.setItem(SIDEBAR_KEY, String(width)); } catch {}
  };
  const start = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    document.body.classList.add("resizingSidebar");
    // Mede a partir de onde a alca foi pega: um clique sem arrastar nao muda a largura.
    const sidebar = event.currentTarget.parentElement;
    const startWidth = sidebar ? sidebar.getBoundingClientRect().width : SIDEBAR_DEFAULT;
    const startX = event.clientX;
    const widthAt = (e) => clampSidebar(startWidth + e.clientX - startX);
    const move = (e) => applySidebarWidth(widthAt(e));
    const up = (e) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizingSidebar");
      save(widthAt(e));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return <div className="sbResizer" onMouseDown={start} onDoubleClick={() => save(SIDEBAR_DEFAULT)} title="Arraste para mudar a largura (dois cliques: tamanho padrão)" aria-hidden="true" />;
}
import { motion } from "framer-motion";
import {
  MicrophoneStage,
  MusicNotes,
  Broadcast,
  Star,
  Flask,
  GearSix,
  UserSwitch,
  Screencast,
  Crown
} from "@phosphor-icons/react";
import { useAdmin } from "../adminMode.js";

export const sections = [
  {
    label: "Estúdio",
    pages: [
      { id: "vozes", label: "Vozes", icon: MicrophoneStage },
      { id: "soundboard", label: "Soundboard", icon: MusicNotes },
      { id: "voicelab", label: "Voice Lab", icon: Flask },
      { id: "perfis", label: "Perfis", icon: UserSwitch }
    ]
  },
  {
    label: "Biblioteca",
    pages: [
      { id: "online_library", label: "Explorar Sons", icon: Broadcast },
      { id: "favoritos", label: "Favoritos", icon: Star },
      { id: "tela", label: "Salas", icon: Screencast }
    ]
  },
  {
    label: "Sistema",
    pages: [{ id: "config", label: "Configurações", icon: GearSix }]
  }
];

const ADMIN_SECTION = { label: "Admin", pages: [{ id: "admin", label: "Administrador", icon: Crown }] };

export const NAV_PAGES = [...sections, ADMIN_SECTION].flatMap((section) => section.pages);

export function Sidebar({
  page,
  setPage,
  roomDock = null,
  userPanel = null
}) {
  const admin = useAdmin();
  const visible = admin.on ? [...sections, ADMIN_SECTION] : sections;
  return (
    <aside className="sidebar">
      <SidebarResizer />
      <div className="sidebar-logo">
        <div className="logo-icon">
          <svg viewBox="0 0 32 32" fill="none">
            <rect x="3" y="14" width="3" height="8" rx="1.5" fill="url(#lg1)" opacity="0.7"/>
            <rect x="8" y="10" width="3" height="16" rx="1.5" fill="url(#lg1)" opacity="0.85"/>
            <rect x="13" y="6" width="3" height="24" rx="1.5" fill="url(#lg1)"/>
            <rect x="18" y="8" width="3" height="20" rx="1.5" fill="url(#lg2)"/>
            <rect x="23" y="12" width="3" height="12" rx="1.5" fill="url(#lg2)" opacity="0.85"/>
            <rect x="28" y="14" width="3" height="8" rx="1.5" fill="url(#lg2)" opacity="0.6"/>
            <circle cx="5" cy="12" r="1.5" fill="url(#lg1)" opacity="0.5"/>
            <circle cx="29" cy="12" r="1.5" fill="url(#lg2)" opacity="0.5"/>
            <defs>
              <linearGradient id="lg1" x1="0" y1="0" x2="0" y2="1"><stop style={{ stopColor: "var(--logo-1a)" }}/><stop offset="1" style={{ stopColor: "var(--logo-1b)" }}/></linearGradient>
              <linearGradient id="lg2" x1="0" y1="0" x2="0" y2="1"><stop style={{ stopColor: "var(--logo-2a)" }}/><stop offset="1" style={{ stopColor: "var(--logo-2b)" }}/></linearGradient>
            </defs>
          </svg>
        </div>
        <div className="logo-text">
          <span className="brand-name">VozLab</span>
          <span className="brand-sub">STUDIO</span>
        </div>
      </div>

      <nav>
        {visible.map((section) => (
          <div className="nav-section" key={section.label}>
            <span className="nav-label">{section.label}</span>
            {section.pages.map((item) => {
              const Icon = item.icon;
              const active = page === item.id;
              return (
                <motion.button
                  className={`${active ? "active" : ""} ${item.id === "admin" ? "navAdmin" : ""}`}
                  aria-current={active ? "page" : undefined}
                  key={item.id}
                  onClick={() => setPage(item.id)}
                  whileTap={{ scale: 0.98 }}
                >
                  <Icon size={19} weight={active ? "fill" : "regular"} />
                  <span>{item.label}</span>
                </motion.button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar-bottom">
        {roomDock}
        {userPanel}
      </div>
    </aside>
  );
}
