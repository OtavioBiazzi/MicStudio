import React from "react";
import { motion } from "framer-motion";
import {
  MicrophoneStage,
  MusicNotes,
  Broadcast,
  Star,
  Flask,
  GearSix,
  UserSwitch,
  Screencast
} from "@phosphor-icons/react";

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

export const NAV_PAGES = sections.flatMap((section) => section.pages);

export function Sidebar({
  page,
  setPage,
  roomDock = null,
  userPanel = null
}) {
  return (
    <aside className="sidebar">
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
        {sections.map((section) => (
          <div className="nav-section" key={section.label}>
            <span className="nav-label">{section.label}</span>
            {section.pages.map((item) => {
              const Icon = item.icon;
              const active = page === item.id;
              return (
                <motion.button
                  className={active ? "active" : ""}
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
