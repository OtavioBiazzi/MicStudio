import React, { useEffect, useMemo, useRef, useState, useCallback, lazy, Suspense } from "react";
import { HelpCenter } from "./components/HelpCenter.jsx";
import { accentVariables } from "./accentTheme.js";
import { freshEvents, newestSeq, patchSoundsWithPlays } from "./playEvents.js";
import { createRoot } from "react-dom/client";
import { motion, AnimatePresence } from "framer-motion";
import "./styles.css";
import "./components/workspace.css";
import "./design.css";

// Utils & Helpers
import {
  makeDisabledEffects,
  countEnabledEffects,
  controlsForPreset,
  isVoicePresetActive,
  ErrorBoundary
} from "./utils";
import { effectDefaults } from "./utils";
import { restoreVoiceEdits, voiceEditSnapshot } from "./voiceState";

// Voice Presets
import { voicePresets } from "./voicePresets";

// API Client
import { API, getAPI } from "./apiClient";
import { useTtsVoices } from "./useTtsVoices";
import packageMetadata from "../package.json";
import { runtimeRefreshDelay } from "./runtimePolicy";

const TTS_CHARACTER_LIMIT = 10000;

// Layout Components
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { AudioPlayer } from "./components/AudioPlayer";
import { UserPanel, VoiceNotice } from "./components/UserPanel";
import { StartupScreen } from "./components/StartupScreen";

// Page Components
import { VozesPage } from "./components/VozesPage";
import { SoundboardPage } from "./components/SoundboardPage";
import { FavoritosPage } from "./components/FavoritosPage";
import { ScreenShareFloating } from "./components/ScreenShareDock";
// Paginas usadas de vez em quando: so carregam quando abertas (o app abre mais leve).
const ScreenSharePage = lazy(() => import("./components/ScreenSharePage").then((m) => ({ default: m.ScreenSharePage })));
const OnlineSoundsPage = lazy(() => import("./components/OnlineSoundsPage").then((m) => ({ default: m.OnlineSoundsPage })));
const ProfilesPage = lazy(() => import("./components/ProfilesPage.jsx").then((m) => ({ default: m.ProfilesPage })));
const VoiceLabPage = lazy(() => import("./components/VoiceLabPage").then((m) => ({ default: m.VoiceLabPage })));
const AdminPage = lazy(() => import("./components/AdminPage").then((m) => ({ default: m.AdminPage })));
const AdminUnlock = lazy(() => import("./components/AdminPage").then((m) => ({ default: m.AdminUnlock })));
import { useAdmin, unlockAdmin, installAdminShortcut, ADMIN_VOICES } from "./adminMode.js";
import { setLocalProfile } from "./screenShare";
import { mergeState } from "./stateMerge";
import { ConfigPage, colorPalettes } from "./components/ConfigPage";

// Modals
import {
  ChooseMicOnCloseModal,
  CloseChoiceModal,
  UserProfileModal,
  EditProfileModal,
  MoveCategoryModal,
  ReleasesModal,
  UpdateAlertModal
} from "./components/Modals";

function hexToRgba(hex, alpha) {
  let r = 0, g = 0, b = 0;
  hex = (hex || "").replace("#", "");
  if (hex.length === 3) {
    r = parseInt(hex[0] + hex[0], 16);
    g = parseInt(hex[1] + hex[1], 16);
    b = parseInt(hex[2] + hex[2], 16);
  } else if (hex.length === 6) {
    r = parseInt(hex.substring(0, 2), 16);
    g = parseInt(hex.substring(2, 4), 16);
    b = parseInt(hex.substring(4, 6), 16);
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function adjustColor(hex, percent) {
  hex = (hex || "").replace("#", "");
  if (isNaN(parseInt(hex, 16))) return "#8b5cf6";
  let num = parseInt(hex, 16);
  let amt = Math.round(2.55 * percent);
  let R = (num >> 16) + amt;
  let G = (num >> 8 & 0x00FF) + amt;
  let B = (num & 0x0000FF) + amt;
  R = Math.max(0, Math.min(255, R));
  G = Math.max(0, Math.min(255, G));
  B = Math.max(0, Math.min(255, B));
  return "#" + (0x1000000 + R * 0x10000 + G * 0x100 + B).toString(16).slice(1);
}

function App() {
  const [state, setState] = useState(null);
  const [page, setPageRaw] = useState(() => {
    const saved = localStorage.getItem("micfudiddo.page") || "vozes";
    const validPages = ["vozes", "soundboard", "online_library", "favoritos", "tela", "voicelab", "perfis", "config", "admin"];
    return validPages.includes(saved) ? saved : "vozes";
  });
  // Voltar/avancar entre as paginas (setas do topo e botoes laterais do mouse), como no Discord.
  const pageHistory = useRef({ back: [], forward: [] });
  const [, setHistoryTick] = useState(0);
  const setPage = useCallback((next) => {
    setPageRaw((current) => {
      const target = typeof next === "function" ? next(current) : next;
      if (!target || target === current) return current;
      pageHistory.current.back = [...pageHistory.current.back, current].slice(-30);
      pageHistory.current.forward = [];
      setHistoryTick((tick) => tick + 1);
      return target;
    });
  }, []);
  const goBack = useCallback(() => {
    setPageRaw((current) => {
      const back = pageHistory.current.back;
      if (!back.length) return current;
      const target = back[back.length - 1];
      pageHistory.current.back = back.slice(0, -1);
      pageHistory.current.forward = [current, ...pageHistory.current.forward].slice(0, 30);
      setHistoryTick((tick) => tick + 1);
      return target;
    });
  }, []);
  const goForward = useCallback(() => {
    setPageRaw((current) => {
      const [target, ...rest] = pageHistory.current.forward;
      if (!target) return current;
      pageHistory.current.forward = rest;
      pageHistory.current.back = [...pageHistory.current.back, current].slice(-30);
      setHistoryTick((tick) => tick + 1);
      return target;
    });
  }, []);
  // Protecao: nada no app deve rolar para o lado. Se a barra lateral ou a pagina rolarem na horizontal (o Chromium
  // deixa isso acontecer ao arrastar uma selecao ate a borda), volta para o lugar na hora.
  useEffect(() => {
    const fix = (event) => {
      const el = event.target;
      if (el instanceof Element && el.scrollLeft && (el.classList.contains("sidebar") || el.classList.contains("mainContent"))) el.scrollLeft = 0;
    };
    document.addEventListener("scroll", fix, true);
    return () => document.removeEventListener("scroll", fix, true);
  }, []);
  useEffect(() => {
    const onMouse = (event) => {
      if (event.button === 3) { event.preventDefault(); goBack(); }
      if (event.button === 4) { event.preventDefault(); goForward(); }
    };
    window.addEventListener("mouseup", onMouse);
    return () => window.removeEventListener("mouseup", onMouse);
  }, [goBack, goForward]);
  const [selectedSound, setSelectedSound] = useState(null);
  const [pinnedSoundId, setPinnedSoundId] = useState(null);
  const [selectedVoice, setSelectedVoice] = useState(null);
  const [favorites, setFavorites] = useState(() => {
    try { return JSON.parse(localStorage.getItem("micfudiddo.voiceFavorites") || "[]"); } catch { return []; }
  });
  const [customVoices, setCustomVoices] = useState(() => {
    try { return JSON.parse(localStorage.getItem("micfudiddo.customPresets") || "[]"); } catch { return []; }
  });
  const [selectedRecordDevices, setSelectedRecordDevices] = useState([]);
  const [toast, setToast] = useState("");
  const [autoBootTried, setAutoBootTried] = useState(false);
  const [closeChoiceOpen, setCloseChoiceOpen] = useState(false);
  const [chooseMicOnCloseOpen, setChooseMicOnCloseOpen] = useState(false);
  // Central de ajuda: "novidades" | "audio" | "guia" (null = fechada)
  const [helpTab, setHelpTab] = useState(null);
  // Modo administrador (escondido): Ctrl+Shift+Alt+A abre a caixinha do codigo, ou o painel se ja estiver ligado.
  const admin = useAdmin();
  const [adminUnlockOpen, setAdminUnlockOpen] = useState(false);
  const openAdmin = useCallback(() => {
    if (admin.on) setPage("admin");
    else setAdminUnlockOpen(true);
  }, [admin.on, setPage]);
  useEffect(() => installAdminShortcut(openAdmin), [openAdmin]);
  useEffect(() => {
    const onOpen = () => openAdmin();
    window.addEventListener("vozlab:admin-open", onOpen);
    return () => window.removeEventListener("vozlab:admin-open", onOpen);
  }, [openAdmin]);
  useEffect(() => { if (!admin.on && page === "admin") setPage("config"); }, [admin.on, page, setPage]);
  const guideCheckedRef = useRef(false);
  const [bootError, setBootError] = useState(null);
  const [bootStatus, setBootStatus] = useState(null);
  const [bootElapsed, setBootElapsed] = useState(0);
  const bootStartedRef = useRef(Date.now());
  const controlsOptimisticRef = useRef(null);
  const lastYoutubeStatusRef = useRef("");
  const controlsTimerRef = useRef(null);
  const controlsFlushRef = useRef(null);
  const controlsQueueRef = useRef(Promise.resolve());
  const controlsRevisionRef = useRef(0);
  const controlsPendingResetRef = useRef(false);
  const controlsErrorRef = useRef(null);
  const latestControlsRef = useRef(null);
  const stateRef = useRef(state);
  const categoriesHydratedRef = useRef(false);

  const [bypassActive, setBypassActive] = useState(false);
  const [lastActivePresetId, setLastActivePresetId] = useState(null);
  const [savedCustomControls, setSavedCustomControls] = useState(null);
  const [forcedPresetId, setForcedPresetId] = useState(null);

  const [lastNonZeroGain, setLastNonZeroGain] = useState(() => {
    try {
      const g = parseFloat(localStorage.getItem("micfudiddo.lastNonZeroGain"));
      return isNaN(g) ? 1.0 : g;
    } catch {
      return 1.0;
    }
  });

  useEffect(() => {
    if (state?.controls?.gain > 0) {
      setLastNonZeroGain(state.controls.gain);
      localStorage.setItem("micfudiddo.lastNonZeroGain", state.controls.gain.toString());
    }
  }, [state?.controls?.gain]);



  const [accentColor, setAccentColor] = useState(() => {
    return localStorage.getItem("micfudiddo.accentColor") || "purple";
  });
  const [customAccentColor, setCustomAccentColor] = useState(() => {
    return localStorage.getItem("micfudiddo.customAccentColor") || "#8B5CF6";
  });
  const [profileName, setProfileName] = useState(() => {
    const saved = localStorage.getItem("micfudiddo.profileName");
    return !saved || saved === "MicFudido" ? "VozLab" : saved;
  });
  const [profileSub, setProfileSub] = useState(() => {
    // O antigo "Plano Vitalício" era so enfeite; agora o campo e o seu status.
    const saved = localStorage.getItem("micfudiddo.profileSub") || "";
    return saved === "Plano Vitalício" ? "" : saved;
  });
  const [profileImage, setProfileImage] = useState(() => {
    return localStorage.getItem("micfudiddo.profileImage") || "";
  });
  const [userProfileOpen, setUserProfileOpen] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [profileColor, setProfileColor] = useState(() => localStorage.getItem("micfudiddo.profileColor") || "violet");
  const readJsonSetting = (key) => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; } };
  const [profileAvatarCrop, setProfileAvatarCrop] = useState(() => readJsonSetting("micfudiddo.profileAvatarCrop"));
  const [profileBanner, setProfileBanner] = useState(() => readJsonSetting("micfudiddo.profileBanner"));
  const [profileTheme, setProfileTheme] = useState(() => readJsonSetting("micfudiddo.profileTheme"));
  const [profileShowStats, setProfileShowStats] = useState(() => localStorage.getItem("micfudiddo.profileShowStats") !== "false");
  const [profileBio, setProfileBio] = useState(() => {
    return localStorage.getItem("micfudiddo.profileBio") !== null ? localStorage.getItem("micfudiddo.profileBio") : "Olá! Bem-vindo ao meu perfil.";
  });
  const [profileReadme, setProfileReadme] = useState(() => {
    const defaultReadme = "# Sobre Mim\n\nOlá! Bem-vindo ao meu perfil no **VozLab Studio**.\n\n### Meus Presets Favoritos\n- **Monstro Mecânico**: Voz grossa com modulação metálica\n- **Esquilo**: Voz super aguda para zoeira\n- **Rádio Antigo**: Perfeito para roleplay militar\n\n> Sinta-se livre para editar meu README clicando em *Editar Perfil*!\n\n_Criado com amor no VozLab Studio._";
    const saved = localStorage.getItem("micfudiddo.profileReadme");
    if (saved === null) return defaultReadme;
    // Se o texto salvo e exatamente o padrao antigo (com o nome antigo do app), atualiza para o novo nome.
    if (saved.includes("Bem-vindo ao meu perfil no **MicFudiddo Studio**") && saved.includes("_Criado com amor no MicFudiddo._")) {
      return saved.replace("**MicFudiddo Studio**", "**VozLab Studio**").replace("_Criado com amor no MicFudiddo._", "_Criado com amor no VozLab Studio._");
    }
    return saved;
  });
  const [profileImagePosition, setProfileImagePosition] = useState(() => {
    return localStorage.getItem("micfudiddo.profileImagePosition") || "50";
  });
  
  // Opções de personalização visual
  const [prefFontSize, setPrefFontSize] = useState(() => localStorage.getItem("micfudiddo.prefFontSize") || "normal");
  const [prefGlow, setPrefGlow] = useState(() => localStorage.getItem("micfudiddo.prefGlow") || "medium");
  const [prefRadius, setPrefRadius] = useState(() => localStorage.getItem("micfudiddo.prefRadius") || "rounded");
  const [prefGlass, setPrefGlass] = useState(() => localStorage.getItem("micfudiddo.prefGlass") !== "false");
  const [prefGamerMode, setPrefGamerMode] = useState(() => localStorage.getItem("micfudiddo.prefGamerMode") === "true");
  const [prefDockOpacity, setPrefDockOpacity] = useState(() => Number(localStorage.getItem("micfudiddo.prefDockOpacity") || 0.95));

  const [customCategories, setCustomCategories] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("micfudiddo.customCategories") || "[]");
    } catch {
      return [];
    }
  });

  const [customVoiceCategories, setCustomVoiceCategories] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("micfudiddo.customVoiceCategories") || "[]");
    } catch {
      return [];
    }
  });

  const [promptState, setPromptState] = useState(null);
  const [moveCategorySoundId, setMoveCategorySoundId] = useState(null);

  const [soundboardFavorites, setSoundboardFavorites] = useState(() => {
    try { return JSON.parse(localStorage.getItem("micfudiddo.soundboardFavorites") || "[]"); } catch { return []; }
  });

  const [appVersion, setAppVersion] = useState(`v${packageMetadata.version}`);
  const [updateAvailable, setUpdateAvailable] = useState(null);
  const [pendingUpdate, setPendingUpdate] = useState(null); // versao nova encontrada: o botao do topo fica verde
  const [showReleasesModal, setShowReleasesModal] = useState(false);

  useEffect(() => {
    window.micfudiddo?.getVersion?.().then((v) => {
      if (v) setAppVersion("v" + v.replace(/^v/, ""));
    });
  }, []);

  const [updateStatus, setUpdateStatus] = useState("");
  const [autoUpdateCheck, setAutoUpdateCheckState] = useState(() => {
    try { return localStorage.getItem("vozlab.autoUpdateCheck") !== "off"; } catch { return true; }
  });
  const setAutoUpdateCheck = (value) => {
    setAutoUpdateCheckState(value);
    try { localStorage.setItem("vozlab.autoUpdateCheck", value ? "on" : "off"); } catch {}
  };
  // Atualizar sozinho: baixa em segundo plano e instala quando o app fecha (ligado por padrao).
  const [autoInstallUpdates, setAutoInstallUpdatesState] = useState(() => {
    try { return localStorage.getItem("vozlab.autoInstallUpdates") !== "off"; } catch { return true; }
  });
  const autoInstallRef = useRef(autoInstallUpdates);
  autoInstallRef.current = autoInstallUpdates;
  const setAutoInstallUpdates = (value) => {
    setAutoInstallUpdatesState(value);
    try { localStorage.setItem("vozlab.autoInstallUpdates", value ? "on" : "off"); } catch {}
  };
  const [silentUpdate, setSilentUpdate] = useState(null);
  useEffect(() => {
    let alive = true;
    window.micfudiddo?.getUpdateState?.().then((status) => { if (alive && status) setSilentUpdate(status); }).catch(() => {});
    const stop = window.micfudiddo?.onUpdateState?.((status) => setSilentUpdate(status));
    return () => { alive = false; stop?.(); };
  }, []);

  // Procura atualizacao so quando o app abre (se o usuario nao desligou) ou quando ele clica no botao. Nunca em loop.
  const checkForUpdates = async ({ manual = false, periodic = false, signal } = {}) => {
    try {
      const currentVersion = await window.micfudiddo?.getVersion?.();
      if (!currentVersion) return;
      if (!manual && !periodic && window.micfudiddo?.claimUpdateCheck && !await window.micfudiddo.claimUpdateCheck()) return;
      if (manual) setUpdateStatus("Procurando atualizações...");
      // 1) Pelo latest.yml (processo principal): nao tem o limite de 60 consultas por hora da API do GitHub.
      // 2) Se o app for antigo/sem esse caminho, cai na API como antes.
      let latest = null;
      if (window.micfudiddo?.checkLatestUpdate) {
        const result = await window.micfudiddo.checkLatestUpdate().catch(() => null);
        if (result?.version && result?.url) latest = { version: result.version, url: result.url, checksumUrl: result.checksumUrl || "", body: "" };
      }
      if (!latest) {
        const controller = new AbortController();
        signal?.addEventListener?.("abort", () => controller.abort());
        const timeout = setTimeout(() => controller.abort(), 8000);
        let res;
        try {
          res = await fetch(
            `https://api.github.com/repos/OtavioBiazzi/MicStudio/releases/latest?ts=${Date.now()}`,
            { cache: "no-store", headers: { Accept: "application/vnd.github+json" }, signal: controller.signal }
          );
        } finally {
          clearTimeout(timeout);
        }
        if (!res.ok) throw new Error(`GitHub ${res.status}`);
        const release = await res.json();
        if (!release?.tag_name) throw new Error("sem versão");
        const assets = release.assets || [];
        const asset = assets.find(a => a.name.includes("Setup") && a.name.endsWith(".exe")) || assets.find(a => a.name.endsWith(".exe"));
        const yml = assets.find((a) => a.name === "latest.yml");
        if (asset) latest = { version: release.tag_name, url: asset.browser_download_url, checksumUrl: yml?.browser_download_url || "", body: release.body || "" };
        else latest = { version: release.tag_name, url: "", checksumUrl: "", body: release.body || "" };
      }
      const latestVersion = latest.version;
      const isNewer = (curr, lat) => {
        const clean = (v) => v.replace(/^v/, "").split(".").map(Number);
        const cParts = clean(curr);
        const lParts = clean(lat);
        for (let i = 0; i < Math.max(cParts.length, lParts.length); i++) {
          const cVal = cParts[i] || 0;
          const lVal = lParts[i] || 0;
          if (lVal > cVal) return true;
          if (cVal > lVal) return false;
        }
        return false;
      };
      if (isNewer(currentVersion, latestVersion)) {
        if (latest.url) {
          // Sem perguntar nada: baixa em segundo plano e instala ao fechar. Se nao der (versao portatil, erro no
          // download), cai no aviso de sempre.
          if (!manual && autoInstallRef.current && window.micfudiddo?.prepareUpdate) {
            const result = await window.micfudiddo.prepareUpdate({ version: latestVersion, url: latest.url, checksumUrl: latest.checksumUrl });
            if (result?.phase === "ready" || result?.phase === "downloading") {
              setUpdateAvailable(null);
              setPendingUpdate(null);
              return { status: result.phase, version: latestVersion };
            }
          }
          // Notas da versao: so quando vai mostrar a janela (uma consulta a API; se falhar, abre sem as notas).
          let changelog = latest.body;
          if (!changelog && manual) {
            try {
              const notes = await fetch(`https://api.github.com/repos/OtavioBiazzi/MicStudio/releases/tags/${latestVersion}`, { headers: { Accept: "application/vnd.github+json" } });
              if (notes.ok) changelog = (await notes.json())?.body || "";
            } catch { /* sem notas */ }
          }
          const info = { version: latestVersion, changelog, downloadUrl: latest.url };
          setPendingUpdate(info);
          // Sozinho, so o botao do topo fica verde; pelo botao "Procurar atualizacao" abre a janela na hora.
          if (manual) setUpdateAvailable(info);
          if (manual) setUpdateStatus(`Versão ${latestVersion} disponível.`);
          return { status: "available", version: latestVersion };
        }
      }
      setUpdateAvailable(null);
      setPendingUpdate(null);
      if (manual) setUpdateStatus("Você já está na versão mais recente.");
      return { status: "latest", version: latestVersion };
    } catch (err) {
      console.error("Erro ao verificar atualizações:", err);
      if (!manual) return { status: "error" };
      if (manual) setUpdateStatus("Não consegui verificar agora. Confira sua internet e tente de novo.");
    }
  };

  useEffect(() => {
    if (!autoUpdateCheck) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => checkForUpdates({ signal: controller.signal }), 4000);
    // Com o app aberto o dia todo, olha de novo a cada 4 horas (uma consulta pequena ao GitHub).
    const every = setInterval(() => checkForUpdates({ periodic: true, signal: controller.signal }), 4 * 60 * 60 * 1000);
    return () => { controller.abort(); clearTimeout(timer); clearInterval(every); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpdateApp = async (downloadUrl) => {
    if (window.micfudiddo?.updateApp) {
      await window.micfudiddo.updateApp(downloadUrl);
    } else {
      window.open(downloadUrl, "_blank");
    }
  };

  // Apply accent color
  useEffect(() => {
    const applyAccentColor = (key) => {
      let p;
      if (key === "custom") {
        const hex = customAccentColor;
        p = {
          primary: hex,
          hover: adjustColor(hex, 15),
          dim: adjustColor(hex, -15),
          glow: hexToRgba(hex, 0.35),
          soft: hexToRgba(hex, 0.12),
          bg: hexToRgba(hex, 0.08),
          borderHover: hexToRgba(hex, 0.25),
          borderActive: hexToRgba(hex, 0.5)
        };
      } else {
        p = colorPalettes[key] || colorPalettes.purple;
      }
      const root = document.documentElement;
      for (const [name, value] of Object.entries(accentVariables(p))) root.style.setProperty(name, value);
    };
    applyAccentColor(accentColor);
  }, [accentColor, customAccentColor]);

  // Efeitos para aplicar as opções de personalização visual
  useEffect(() => {
    localStorage.setItem("micfudiddo.prefFontSize", prefFontSize);
    const szMap = { small: "12px", normal: "13px", large: "15px" };
    document.documentElement.style.setProperty("--font-size-base", szMap[prefFontSize] || "13px");
  }, [prefFontSize]);

  useEffect(() => {
    localStorage.setItem("micfudiddo.prefGlow", prefGlow);
    const glowMap = {
      none: "none",
      soft: "0 0 10px rgba(var(--accent-rgb), 0.15)",
      medium: "0 0 20px rgba(var(--accent-rgb), 0.25)",
      high: "0 0 35px rgba(var(--accent-rgb), 0.45)"
    };
    document.documentElement.style.setProperty("--shadow-glow-purple", glowMap[prefGlow] || glowMap.medium);
    document.documentElement.style.setProperty("--shadow-glow-cyan", (glowMap[prefGlow] || glowMap.medium).replace(/var\(--accent-rgb\)/g, "var(--accent-light-rgb)"));
    document.documentElement.style.setProperty("--shadow-glow-green", (glowMap[prefGlow] || glowMap.medium).replace(/139,\s*92,\s*246/g, "34, 197, 94"));
  }, [prefGlow]);

  useEffect(() => {
    localStorage.setItem("micfudiddo.prefRadius", prefRadius);
    const radMap = {
      sharp: { xs: "0px", sm: "0px", md: "0px", lg: "0px", xl: "0px" },
      rounded: { xs: "6px", sm: "8px", md: "12px", lg: "16px", xl: "20px" },
      soft: { xs: "10px", sm: "14px", md: "20px", lg: "26px", xl: "32px" }
    };
    const current = radMap[prefRadius] || radMap.rounded;
    document.documentElement.style.setProperty("--radius-xs", current.xs);
    document.documentElement.style.setProperty("--radius-sm", current.sm);
    document.documentElement.style.setProperty("--radius-md", current.md);
    document.documentElement.style.setProperty("--radius-lg", current.lg);
    document.documentElement.style.setProperty("--radius-xl", current.xl);
  }, [prefRadius]);

  useEffect(() => {
    localStorage.setItem("micfudiddo.prefGlass", String(prefGlass));
    document.documentElement.style.setProperty("--backdrop-filter-value", prefGlass ? "blur(12px)" : "none");
  }, [prefGlass]);

  useEffect(() => {
    localStorage.setItem("micfudiddo.prefGamerMode", String(prefGamerMode));
    if (prefGamerMode) {
      document.body.classList.add("gamer-mode-active");
      document.documentElement.style.setProperty("--transition", "none");
      document.documentElement.style.setProperty("--transition-fast", "none");
      document.documentElement.style.setProperty("--transition-slow", "none");
    } else {
      document.body.classList.remove("gamer-mode-active");
      document.documentElement.style.setProperty("--transition", ".18s ease");
      document.documentElement.style.setProperty("--transition-fast", ".1s ease");
      document.documentElement.style.setProperty("--transition-slow", ".3s ease");
    }
  }, [prefGamerMode]);

  useEffect(() => {
    localStorage.setItem("micfudiddo.prefDockOpacity", String(prefDockOpacity));
    document.documentElement.style.setProperty("--dock-opacity", String(prefDockOpacity));
  }, [prefDockOpacity]);

  // Persistence hooks
  useEffect(() => { localStorage.setItem("micfudiddo.page", page); }, [page]);
  // Cada pagina abre do topo (antes herdava a rolagem da pagina anterior e cortava o titulo).
  useEffect(() => {
    const top = () => { const main = document.querySelector(".mainContent"); if (main) main.scrollTop = 0; };
    top();
    const timer = setTimeout(top, 220); // de novo depois da animacao de troca de pagina
    return () => clearTimeout(timer);
  }, [page]);
  useEffect(() => { localStorage.setItem("micfudiddo.accentColor", accentColor); }, [accentColor]);
  useEffect(() => { localStorage.setItem("micfudiddo.customAccentColor", customAccentColor); }, [customAccentColor]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileName", profileName); }, [profileName]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileSub", profileSub); }, [profileSub]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileImage", profileImage); }, [profileImage]);
  useEffect(() => { localStorage.removeItem("micfudiddo.profilePlan"); }, []);
  useEffect(() => { localStorage.setItem("micfudiddo.profileColor", profileColor); }, [profileColor]);
  useEffect(() => { localStorage.removeItem("micfudiddo.profileEntrySound"); }, []);
  useEffect(() => { localStorage.setItem("micfudiddo.profileAvatarCrop", JSON.stringify(profileAvatarCrop)); }, [profileAvatarCrop]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileBanner", JSON.stringify(profileBanner)); }, [profileBanner]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileTheme", JSON.stringify(profileTheme)); }, [profileTheme]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileShowStats", String(profileShowStats)); }, [profileShowStats]);
  // Estatisticas que voce pode mostrar no seu perfil das salas.
  const profileStats = useMemo(() => ({
    sounds: state?.sounds?.length || 0,
    plays: state?.totalPlayCount || 0,
    favoriteVoices: favorites.length,
    favoriteSounds: soundboardFavorites.length,
    customVoices: customVoices.length
  }), [state?.sounds?.length, state?.totalPlayCount, favorites.length, soundboardFavorites.length, customVoices.length]);
  // As salas mostram o seu perfil (foto, status, cor...). Muda na hora para quem esta na sala com voce.
  useEffect(() => {
    setLocalProfile({
      name: profileName,
      status: profileSub,
      bio: profileBio,
      readme: profileReadme,
      avatar: profileImage,
      avatarPosition: Number(profileImagePosition) || 50,
      color: profileColor,
      avatarCrop: profileAvatarCrop,
      banner: profileBanner,
      theme: profileTheme,
      showStats: profileShowStats,
      stats: profileStats
    });
  }, [profileName, profileSub, profileBio, profileReadme, profileImage, profileImagePosition, profileColor, profileAvatarCrop, profileBanner, profileTheme, profileShowStats, profileStats]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileBio", profileBio); }, [profileBio]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileReadme", profileReadme); }, [profileReadme]);
  useEffect(() => { localStorage.setItem("micfudiddo.profileImagePosition", profileImagePosition); }, [profileImagePosition]);
  useEffect(() => { localStorage.setItem("micfudiddo.customCategories", JSON.stringify(customCategories)); }, [customCategories]);
  useEffect(() => { localStorage.setItem("micfudiddo.customVoiceCategories", JSON.stringify(customVoiceCategories)); }, [customVoiceCategories]);
  useEffect(() => { localStorage.setItem("micfudiddo.soundboardFavorites", JSON.stringify(soundboardFavorites)); }, [soundboardFavorites]);
  useEffect(() => { localStorage.setItem("micfudiddo.voiceFavorites", JSON.stringify(favorites)); }, [favorites]);
  useEffect(() => { localStorage.setItem("micfudiddo.customPresets", JSON.stringify(customVoices)); }, [customVoices]);

  const applyIncomingState = (data) => {
    if (!data) return;

    if (!categoriesHydratedRef.current && Array.isArray(data.customSoundCategories)) {
      setCustomCategories((current) => Array.from(new Set([...data.customSoundCategories, ...current])));
      categoriesHydratedRef.current = true;
    }
    
    // Normalizar a duração de todos os sons para números decimais limpos no frontend
    if (data.sounds && Array.isArray(data.sounds)) {
      data.sounds = data.sounds.map((sound) => {
        let dur = sound.duration;
        if (dur === null || dur === undefined) {
          dur = 3.0;
        } else if (typeof dur === "string") {
          const cleanDur = dur.replace("s", "").trim();
          if (cleanDur === "N/A" || cleanDur === "") {
            dur = 3.0;
          } else {
            const parsed = parseFloat(cleanDur);
            dur = isNaN(parsed) || parsed <= 0 ? 3.0 : parsed;
          }
        } else if (typeof dur === "number") {
          if (dur <= 0) dur = 3.0;
        } else {
          dur = 3.0;
        }
        return { ...sound, duration: dur };
      });
    }

    // Tocar um som nao refaz a biblioteca inteira: o backend manda so "o som X foi tocado" e atualizamos so esse card.
    let playPatches = null;
    if (Array.isArray(data.playEvents)) {
      if (data.sounds) {
        playSeqRef.current = newestSeq(data.playEvents);
      } else {
        const fresh = freshEvents(data.playEvents, playSeqRef.current);
        if (fresh.length) {
          playPatches = fresh;
          playSeqRef.current = newestSeq(fresh);
        }
      }
    }

    const optimistic = controlsOptimisticRef.current;
    setState((prev) => {
      let normalizedData = data;
      if (data.sounds && Array.isArray(data.sounds)) {
        normalizedData = { ...data };
      }
      if (!prev) return normalizedData;
      const nextState = { ...prev, ...normalizedData };
      if (playPatches && prev.sounds) {
        nextState.sounds = patchSoundsWithPlays(prev.sounds, playPatches);
        nextState.totalPlayCount = (prev.totalPlayCount || 0) + playPatches.length;
      }
      if (data.controlsRevision != null && prev.controlsRevision > data.controlsRevision &&
          prev.diagnostics?.pid === data.diagnostics?.pid) {
        nextState.controls = prev.controls;
        nextState.activeVoiceId = prev.activeVoiceId;
        nextState.controlsRevision = prev.controlsRevision;
      }
      if (optimistic && Date.now() < optimistic.until && nextState.controls) {
        nextState.controls = { ...nextState.controls, ...optimistic.controls };
      } else {
        controlsOptimisticRef.current = null;
        if (nextState.controls) latestControlsRef.current = nextState.controls;
      }
      // Sem nada novo, devolve o mesmo objeto: o React nao redesenha a interface a cada consulta ao backend.
      const merged = mergeState(prev, nextState);
      if (merged !== nextState && merged.controls && !(optimistic && Date.now() < optimistic.until)) {
        latestControlsRef.current = merged.controls;
      }
      return merged;
    });
  };

  const quickRefreshRef = useRef(null);
  const playSeqRef = useRef(0);

  const call = async (path, body = {}) => {
    if (path === "/api/glitch/trigger") {
      controlsFlushRef.current?.();
      await controlsQueueRef.current;
      if (controlsErrorRef.current?.revision === controlsRevisionRef.current) {
        throw new Error("Não foi possível aplicar os ajustes da repetição. Altere o controle novamente antes de disparar.");
      }
    }
    const res = await fetch(`${API}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || "Erro no backend");
    applyIncomingState(data);
    scheduleQuickRefresh();
    return data;
  };

  // Depois de uma acao, confirma o estado real logo em seguida em vez de esperar o proximo ciclo.
  const scheduleQuickRefresh = () => {
    if (quickRefreshRef.current) return;
    quickRefreshRef.current = setTimeout(() => {
      quickRefreshRef.current = null;
      refreshRuntime().catch(() => {});
    }, 150);
  };

  const callSilent = async (path, body = {}) => {
    const res = await fetch(`${API}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      let message = "Erro no backend";
      try {
        const data = await res.json();
        if (data?.error) message = data.error;
      } catch {
        // ignore parse errors
      }
      throw new Error(message);
    }
  };

  const refresh = async () => {
    applyIncomingState(await getAPI("/api/state"));
  };

  const refreshRuntime = async () => {
    const data = await getAPI("/api/runtime");
    const currentPid = stateRef.current?.diagnostics?.pid;
    if (currentPid != null && data.diagnostics?.pid !== currentPid) {
      await refresh();
      return;
    }
    const currentRevision = stateRef.current?.libraryRevision;
    if (currentRevision != null && data.libraryRevision !== currentRevision) {
      await refresh();
      return;
    }
    applyIncomingState(data);
  };

  const selected = useMemo(
    () => state?.sounds?.find((s) => s.id === selectedSound) || state?.sounds?.[0],
    [state, selectedSound]
  );

  const localSaveTimerRef = useRef(null);

  const updateControls = (patch, { persistVoiceId = forcedPresetId || stateRef.current?.activeVoiceId, persist = true, resetVoice = false } = {}) => {
    if (resetVoice) controlsPendingResetRef.current = true;
    const currentControls = latestControlsRef.current || stateRef.current?.controls || state?.controls || {};
    const editingVoice = persist && ["gain", "pitch", "effects"].some((key) => key in patch);
    const controls = { ...currentControls, ...(currentControls.voiceBypassed && editingVoice ? savedCustomControls || {} : {}), ...patch };
    if (editingVoice && !("voiceBypassed" in patch)) controls.voiceBypassed = false;
    const revision = ++controlsRevisionRef.current;
    controlsErrorRef.current = null;
    controlsOptimisticRef.current = { controls, until: Infinity };
    latestControlsRef.current = controls;
    setState((currentState) => ({ ...currentState, controls, activeVoiceId: persistVoiceId || currentState?.activeVoiceId }));

    // Se mudou algum controle não-limpo enquanto em bypassActive, desativa o bypass
    const isCurrentlyClean = Math.abs(Number(controls.pitch ?? 0)) < 0.05 && 
      countEnabledEffects(controls.effects) === 0;
    if (!isCurrentlyClean && bypassActive) {
      setBypassActive(false);
    }

    // Salvar configurações de Voz Personalizada se ativo (agrupado: nao grava a cada passo do slider)
    const editsVoice = persist && !controls.voiceBypassed && ["gain", "pitch", "effects"].some((key) => key in patch);
    clearTimeout(localSaveTimerRef.current);
    localSaveTimerRef.current = setTimeout(() => {
    if (editsVoice && persistVoiceId === "personalizado") {
      localStorage.setItem("personalizado_settings", JSON.stringify({
        gain: controls.gain,
        pitch: controls.pitch,
        effects: controls.effects
      }));
    } else if (
      editsVoice && persistVoiceId &&
      persistVoiceId !== "clean" &&
      stateRef.current?.settings?.voiceEditPersistence !== "reset"
    ) {
      try {
        const savedVoiceEdits = JSON.parse(localStorage.getItem("micfudiddo.voiceEdits") || "{}");
        savedVoiceEdits[persistVoiceId] = voiceEditSnapshot(controls);
        localStorage.setItem("micfudiddo.voiceEdits", JSON.stringify(savedVoiceEdits));
      } catch {
        // Storage failures must not interrupt real-time audio controls.
      }
    }
    }, 250);

    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    
    const sendControls = () => {
      clearTimeout(controlsTimerRef.current);
      controlsTimerRef.current = null;
      controlsFlushRef.current = null;
      const controlsToSend = latestControlsRef.current;
      controlsQueueRef.current = controlsQueueRef.current.catch(() => {}).then(async () => {
        if (revision !== controlsRevisionRef.current) return;
        const resetVoice = controlsPendingResetRef.current;
        controlsPendingResetRef.current = false;
        const response = await fetch(`${API}/api/controls`, {
          method: "POST", headers: { "content-type": "application/json" },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({ controls: controlsToSend, activeVoiceId: persistVoiceId,
            voiceBypassed: controlsToSend.voiceBypassed ?? false, resetVoice })
        });
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || "Erro no backend");
        if (revision === controlsRevisionRef.current) {
          controlsErrorRef.current = null;
          controlsOptimisticRef.current = null;
          applyIncomingState(data);
        }
      }).catch((e) => {
        if (revision === controlsRevisionRef.current) {
          controlsOptimisticRef.current = null;
          controlsErrorRef.current = { revision, error: e.message };
        }
        setToast(e.message);
      });
    };
    controlsFlushRef.current = sendControls;
    controlsTimerRef.current = setTimeout(sendControls, 60);
  };

  const toggleMute = () => {
    if (!state) return;
    const isCurrentlyMuted = !!state.controls?.masterMute;
    updateControls({ masterMute: !isCurrentlyMuted });
  };

  const updateEffects = (patch) => {
    const currentControls = latestControlsRef.current || stateRef.current?.controls || state?.controls || {};
    const baseEffects = currentControls.voiceBypassed ? savedCustomControls?.effects || currentControls.effects : currentControls.effects;
    updateControls({ effects: { ...(baseEffects || {}), ...patch } });
  };

  const applyVoicePreset = (voice, { resetSaved = false } = {}) => {
    if (!state || !voice) return;
    const currentControls = latestControlsRef.current || stateRef.current?.controls || state.controls;
    setForcedPresetId(voice.id);
    if (voice.id !== "clean") {
      setBypassActive(false);
      setLastActivePresetId(voice.id);
      setSavedCustomControls(null);
    } else {
      setBypassActive(true);
    }

    let targetControls;
    if (voice.id === "personalizado") {
      const saved = localStorage.getItem("personalizado_settings");
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          targetControls = {
            ...currentControls,
            gain: parsed.gain,
            pitch: parsed.pitch,
            effects: { ...currentControls.effects, ...parsed.effects }
          };
        } catch (e) {
          targetControls = controlsForPreset(currentControls, voice);
        }
      } else {
        targetControls = controlsForPreset(currentControls, voice);
      }
    } else {
      targetControls = controlsForPreset(currentControls, voice);
      if (voice.id !== "clean") {
        try {
          const savedVoiceEdits = JSON.parse(localStorage.getItem("micfudiddo.voiceEdits") || "{}");
          if (resetSaved) {
            delete savedVoiceEdits[voice.id];
            localStorage.setItem("micfudiddo.voiceEdits", JSON.stringify(savedVoiceEdits));
          } else if (stateRef.current?.settings?.voiceEditPersistence !== "reset" && savedVoiceEdits[voice.id]) {
            targetControls = restoreVoiceEdits(targetControls, savedVoiceEdits[voice.id], effectDefaults);
          }
        } catch {
          // Fall back to the original preset if saved edits are invalid.
        }
      }
    }

    updateControls({ ...targetControls, voiceBypassed: false }, { persistVoiceId: voice.id, resetVoice: true });
  };

  const toggleFavorite = (voiceId) => {
    setFavorites((prev) => prev.includes(voiceId) ? prev.filter((f) => f !== voiceId) : [...prev, voiceId]);
  };

  const toggleSoundboardFavorite = (soundId) => {
    setSoundboardFavorites((prev) =>
      prev.includes(soundId) ? prev.filter((id) => id !== soundId) : [...prev, soundId]
    );
  };

  const activePreset = useMemo(() => {
    const all = [...voicePresets, ...customVoices];
    if (forcedPresetId || state?.activeVoiceId !== "clean") {
      const forced = all.find(p => p.id === (forcedPresetId || state?.activeVoiceId));
      if (forced) return forced;
    }
    const matched = all.find((p) => p.id !== "personalizado" && isVoicePresetActive(state?.controls, p));
    if (matched) return matched;
    
    return null;
  }, [state?.controls, state?.activeVoiceId, customVoices, forcedPresetId]);

  function toggleBypass() {
    if (!state) return;
    const currentControls = latestControlsRef.current || stateRef.current?.controls || state.controls;
    const isCurrentlyClean = Math.abs(Number(currentControls?.pitch ?? 0)) < 0.05 &&
      countEnabledEffects(currentControls?.effects) === 0;
      
    if (!isCurrentlyClean) {
      setSavedCustomControls({
        gain: currentControls.gain,
        pitch: currentControls.pitch,
        effects: { ...currentControls.effects }
      });
      if (activePreset && activePreset.id !== "clean") {
        setLastActivePresetId(activePreset.id);
      }
      setBypassActive(true);
      updateControls({
        ...currentControls,
        gain: 1.0,
        pitch: 0.0,
        effects: {
          ...makeDisabledEffects(),
          output_volume: 1.0,
          output_volume_enabled: false
        },
        voiceBypassed: true
      }, { persist: false });
    } else {
      setBypassActive(false);
      if (savedCustomControls) {
        updateControls({
          gain: savedCustomControls.gain,
          pitch: savedCustomControls.pitch,
          effects: savedCustomControls.effects,
          voiceBypassed: false
        }, { persist: false });
      } else {
        const targetId = lastActivePresetId || "alien";
        const all = [...voicePresets, ...customVoices, ...ADMIN_VOICES];
        const targetVoice = all.find((v) => v.id === targetId) || voicePresets.find(v => v.id === "alien") || voicePresets[0];
        applyVoicePreset(targetVoice);
      }
    }
  }

  const lastPlayedSound = useMemo(() => {
    if (!state?.sounds || state.sounds.length === 0) return null;
    const played = state.sounds.filter(s => s.last_played_at > 0);
    if (played.length > 0) {
      return played.sort((a, b) => b.last_played_at - a.last_played_at)[0];
    }
    return state.sounds[0];
  }, [state?.sounds]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    let active = true;
    let refreshTimer = null;
    let refreshing = false;
    const acceptStatus = (status) => {
      if (active) setBootStatus(status);
    };
    const unsubscribe = window.micfudiddo?.onBackendStatus?.(acceptStatus);
    const statusTimer = setInterval(() => {
      if (!active || stateRef.current) return;
      setBootElapsed(Math.floor((Date.now() - bootStartedRef.current) / 1000));
      window.micfudiddo?.getBackendStatus?.().then(acceptStatus).catch(() => {});
    }, 2000);
    window.micfudiddo?.getBackendStatus?.().then(acceptStatus).catch(() => {});
    
    const runRefresh = async () => {
      if (!active || refreshing) return;
      refreshing = true;
      clearTimeout(refreshTimer);
      try {
        if (stateRef.current) {
          await refreshRuntime();
        } else {
          await refresh();
        }
        if (active) setBootError(null);
      } catch (err) {
        // Ignore connection errors during polling
      } finally {
        refreshing = false;
        if (active) {
          if (stateRef.current) clearInterval(statusTimer);
          refreshTimer = setTimeout(runRefresh, runtimeRefreshDelay({
            ready: Boolean(stateRef.current), hidden: document.hidden, focused: document.hasFocus(),
            playing: Boolean(stateRef.current?.players?.length),
          }));
        }
      }
    };

    const visibilityChanged = () => {
      const background = document.hidden || !document.hasFocus();
      document.body.classList.toggle("app-background", background);
      if (!background) runRefresh();
      else if (!refreshing && stateRef.current) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(runRefresh, 10000);
      }
    };
    window.addEventListener("focus", visibilityChanged);
    window.addEventListener("blur", visibilityChanged);
    document.addEventListener("visibilitychange", visibilityChanged);
    document.body.classList.toggle("app-background", document.hidden || !document.hasFocus());
    runRefresh();
    
    const timeoutId = setTimeout(async () => {
      if (!active || stateRef.current) return;
      try {
        const details = await getAPI("/api/health");
        if (details?.ok) {
          if (active) setBootError(details.ready === false
            ? "O servidor respondeu, mas nao concluiu a preparacao dos dispositivos. Consulte os logs ou tente novamente."
            : "O servidor respondeu, mas a biblioteca nao carregou. Consulte os logs ou tente novamente.");
          return;
        }
      } catch {
        // Show the boot error only when the backend itself is unreachable.
      }
      if (active && !stateRef.current) {
        setBootError("Não foi possível conectar ao backend. Verifique se outra instância do VozLab Studio está em execução ou se há um conflito de porta (38717).");
      }
    }, 60000);

    return () => {
      active = false;
      window.removeEventListener("focus", visibilityChanged);
      window.removeEventListener("blur", visibilityChanged);
      document.removeEventListener("visibilitychange", visibilityChanged);
      document.body.classList.remove("app-background");
      clearInterval(statusTimer);
      unsubscribe?.();
      clearTimeout(timeoutId);
      if (refreshTimer) clearTimeout(refreshTimer);
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (state?.recordSelected) setSelectedRecordDevices(state.recordSelected);
  }, [state?.recordSelected?.join("|")]);

  const allowMultiple = state?.settings?.allowMultipleSounds;
  useEffect(() => {
    if (lastPlayedSound) {
      if (!allowMultiple || !pinnedSoundId) {
        setSelectedSound(lastPlayedSound.id);
      }
    }
  }, [lastPlayedSound?.id, allowMultiple, pinnedSoundId]);

  useEffect(() => {
    if (!state || autoBootTried) return;
    setAutoBootTried(true);
    // Janela acordada da bandeja nao e uma abertura do app: nao religa a voz que voce desligou.
    const wokenFromTray = new URLSearchParams(window.location.search).has("wake");
    if (!wokenFromTray && state.settings?.autoStartVirtual && !state.running && !state.virtualMode) {
      call("/api/virtual/start").catch((e) => setToast(e.message));
    }
  }, [state, autoBootTried]);

  useEffect(() => {
    if (!state || guideCheckedRef.current) return;
    guideCheckedRef.current = true;
    let seen = true;
    try { seen = localStorage.getItem("micfudiddo.guideSeen") === "1"; } catch { /* sem storage */ }
    if (seen) return;
    // Marca como visto assim que decide: nunca reaparece, nem apos atualizar o app.
    try { localStorage.setItem("micfudiddo.guideSeen", "1"); } catch { /* sem storage */ }
    // Quem ja usa o app (tem sons ou ja tocou algo) nao precisa do guia.
    const existingUser = (state.sounds?.length || 0) > 0 || (state.totalPlayCount || 0) > 0;
    if (!existingUser) setHelpTab("guia");
  }, [state]);

  // Arrastar um slider nao pode selecionar texto da pagina (isso travava o ajuste).
  useEffect(() => {
    const start = (event) => {
      if (event.target instanceof HTMLInputElement && event.target.type === "range") {
        document.body.classList.add("draggingSlider");
      }
    };
    const end = () => document.body.classList.remove("draggingSlider");
    window.addEventListener("pointerdown", start, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointerdown", start, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", end);
    };
  }, []);

  useEffect(() => {
    if (!state?.profileNotice) return;
    setToast(state.profileNotice);
    callSilent("/api/profiles/notice-dismiss").catch(() => {});
  }, [state?.profileNotice]);

  useEffect(() => {
    if (!state?.voiceNotice) return;
    setToast(state.voiceNotice);
    callSilent("/api/voice/notice-dismiss").catch(() => {});
  }, [state?.voiceNotice]);

  const handleConfirmMicOnClose = useCallback(async (device_id) => {
    setChooseMicOnCloseOpen(false);
    try {
      await callSilent("/api/windows/set-default-mic", { device_id });
    } catch (e) {
      console.error("Erro ao alterar o microfone padrao:", e);
    }
    window.micfudiddo?.quitApp?.();
  }, []);

  const handleCloseRequest = useCallback(() => {
    const confirmClose = state?.settings?.confirmClose !== false;
    const closeBehavior = state?.settings?.closeBehavior || "ask";
    const defaultMicBehavior = state?.settings?.defaultMicOnClose || "restore";
    
    if (!confirmClose || closeBehavior !== "ask") {
      if (closeBehavior === "tray") {
        window.micfudiddo?.closeToTray?.();
      } else {
        if (defaultMicBehavior === "choose") {
          setChooseMicOnCloseOpen(true);
        } else {
          window.micfudiddo?.quitApp?.();
        }
      }
    } else {
      setCloseChoiceOpen(true);
    }
  }, [state?.settings]);

  const handleMinimizeClose = useCallback((dontShow) => {
    setCloseChoiceOpen(false);
    if (dontShow) {
      call("/api/settings", { settings: { confirmClose: false, closeBehavior: "tray" } }).catch(() => {});
    }
    window.micfudiddo?.closeToTray?.();
  }, [call]);

  const handleQuitClose = useCallback((dontShow) => {
    setCloseChoiceOpen(false);
    if (dontShow) {
      call("/api/settings", { settings: { confirmClose: false, closeBehavior: "quit" } }).catch(() => {});
    }
    const defaultMicBehavior = state?.settings?.defaultMicOnClose || "restore";
    if (defaultMicBehavior === "choose") {
      setChooseMicOnCloseOpen(true);
    } else {
      window.micfudiddo?.quitApp?.();
    }
  }, [call, state?.settings]);

  useEffect(() => {
    return window.micfudiddo?.onCloseChoiceRequested?.(handleCloseRequest);
  }, [handleCloseRequest]);

  useEffect(() => {
    if (!window.micfudiddo?.onHotkeyTriggered) return;
    return window.micfudiddo.onHotkeyTriggered((action) => {
      if (action === "mute_mic") {
        toggleMute();
        setToast(state?.controls?.micMute ? "🎙️ Microfone Desmutado" : "🎙️ Microfone Mutado");
      } else if (action === "toggle_bypass") {
        toggleBypass();
        setToast(bypassActive ? "🎧 Bypass Desativado" : "🎧 Bypass Ativado");
      } else if (action === "stop_sounds") {
        call("/api/sounds/stop").then(() => setToast("⏹️ Sons parados")).catch((e) => setToast(e.message));
      } else if (action === "toggle_soundboard") {
        updateControls({ soundboardMonitor: !state?.controls?.soundboardMonitor });
        setToast(state?.controls?.soundboardMonitor ? "🔊 Som da Soundboard Mutado" : "🔊 Som da Soundboard Ativado");
      } else if (action === "toggle_voicechanger") {
        const isVoiceChangerActive = (state?.running && !state?.monitorOnly) || state?.virtualMode;
        const togglePath = isVoiceChangerActive ? "/api/stop" : "/api/virtual/start";
        call(togglePath).then(() => setToast(isVoiceChangerActive ? "🎛️ Voice Changer Desativado" : "🎛️ Voice Changer Ativado")).catch((err) => setToast(err.message));
      } else if (action === "record_voice") {
        const isRecording = state?.recording?.voice;
        call(isRecording ? "/api/record/voice/stop" : "/api/record/voice/start").then(() => setToast(isRecording ? "⏹️ Gravação de Voz Parada" : "⏺️ Gravação de Voz Iniciada")).catch((e) => setToast(e.message));
      } else if (action === "record_pc") {
        const isRecording = state?.recording?.pc;
        call(isRecording ? "/api/record/pc/stop" : "/api/record/pc/start", { indexes: selectedRecordDevices }).then(() => setToast(isRecording ? "⏹️ Gravação do PC Parada" : "⏺️ Gravação do PC Iniciada")).catch((e) => setToast(e.message));
      } else if (action === "record_combo") {
        const isRecording = state?.recording?.combo;
        call(isRecording ? "/api/record/combo/stop" : "/api/record/combo/start", { indexes: selectedRecordDevices }).then(() => setToast(isRecording ? "⏹️ Gravação Combo Parada" : "⏺️ Gravação Combo Iniciada")).catch((e) => setToast(e.message));
      } else if (action === "clip") {
        if (!state?.settings?.clipEnabled) {
          setToast("⚠️ Clipping desativado nas configurações");
          return;
        }
        const duration = Number(state?.settings?.clipDuration || 30);
        setToast("🎬 Salvando clipe...");
        call("/api/record/clip", { duration })
          .then((res) => setToast(`🎬 Clipe de ${duration}s salvo!`))
          .catch((e) => setToast("Erro ao clipar: " + e.message));
      }
      // Com a janela minimizada o Chromium segura os timers: manda o ajuste ja, sem esperar a pausa de 60 ms.
      controlsFlushRef.current?.();
    });
  }, [state, bypassActive, toggleBypass, updateControls, toggleMute, call, selectedRecordDevices]);

  // Toast automatic clear
  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => setToast(""), 3000);
      return () => clearTimeout(id);
    }
  }, [toast]);

  // Global YouTube status change monitoring (shows toast even if modal is closed)
  useEffect(() => {
    if (state?.youtubeStatus) {
      const currentStatus = state.youtubeStatus;
      const lastStatus = lastYoutubeStatusRef.current;
      if (currentStatus !== lastStatus) {
        lastYoutubeStatusRef.current = currentStatus;
        const lower = currentStatus.toLowerCase();
        if (
          lower.startsWith("concluido:") ||
          lower.startsWith("erro:") ||
          lower.startsWith("importacao cancelada")
        ) {
          setToast(currentStatus);
        }
      }
    } else if (state?.youtubeStatus === "") {
      lastYoutubeStatusRef.current = "";
    }
  }, [state?.youtubeStatus, setToast]);

  if (!state) {
    return <StartupScreen status={bootStatus} error={bootError} elapsed={bootElapsed} onRetry={async () => {
      setBootError(null);
      setBootStatus(null);
      setBootElapsed(0);
      bootStartedRef.current = Date.now();
      try {
        if (window.micfudiddo?.retryBackend) setBootStatus(await window.micfudiddo.retryBackend());
        await refresh();
      } catch (error) {
        setBootError(error.name === "TimeoutError" ? "O servidor nao respondeu a tempo. Consulte os logs." : "Nao foi possivel conectar ao servidor de audio.");
      }
    }} />;
  }

  const processingActive = state.running && !state.monitorOnly;

  return (
    <div className="appFrame">
      {/* Titlebar */}
      <TitleBar
        page={page}
        canBack={pageHistory.current.back.length > 0}
        canForward={pageHistory.current.forward.length > 0}
        onBack={goBack}
        onForward={goForward}
        silentUpdate={silentUpdate}
        pendingUpdate={pendingUpdate}
        onInstallUpdate={() => window.micfudiddo?.installUpdateNow?.()}
        onOpenUpdate={() => setUpdateAvailable(pendingUpdate)}
        onOpenGuide={() => setHelpTab("guia")}
        onOpenAssistant={() => setHelpTab("audio")}
        onOpenReleases={() => setHelpTab("novidades")}
        appVersion={appVersion}
        onCloseRequest={handleCloseRequest}
      />

      {/* Body */}
      <div className="appBody">
        <ErrorBoundary>
          <Sidebar
            page={page}
            setPage={setPage}
            roomDock={<ScreenShareFloating page={page} setPage={setPage} setToast={setToast} />}
            userPanel={(
              <UserPanel
                state={state}
                call={call}
                updateControls={updateControls}
                toggleMute={toggleMute}
                toggleBypass={toggleBypass}
                bypassActive={bypassActive}
                processingActive={processingActive}
                activePreset={activePreset}
                setPage={setPage}
                setToast={setToast}
                openAudioAssistant={() => setHelpTab("audio")}
                profileName={profileName}
                profileSub={profileSub}
                profileImage={profileImage}
                profileImagePosition={profileImagePosition}
                profileAvatarCrop={profileAvatarCrop}
                profileColor={profileColor}
                onOpenProfile={() => setUserProfileOpen(true)}
                onNormalVoice={() => applyVoicePreset(voicePresets.find((voice) => voice.id === "clean"))}
              />
            )}
          />
        </ErrorBoundary>

        <main className="mainContent">
          <VoiceNotice state={state} processingActive={processingActive} call={call} setToast={setToast} openAudioAssistant={() => setHelpTab("audio")} />
          <ErrorBoundary>
            <AudioPlayer
              state={state}
              selected={selected}
              call={call}
              pinnedSoundId={pinnedSoundId}
              setPinnedSoundId={setPinnedSoundId}
              setSelectedSound={setSelectedSound}
            />
          </ErrorBoundary>

          {state.virtualCableDetected === false && (
            <div style={{ 
              margin: "16px 28px 0 28px",
              padding: "14px 18px", 
              background: "rgba(239, 68, 68, 0.06)", 
              border: "1px solid var(--danger-soft)", 
              borderRadius: "var(--radius-md)", 
              display: "flex", 
              alignItems: "center", 
              justifyContent: "space-between", 
              gap: 16,
              boxShadow: "0 4px 20px rgba(0,0,0,0.15)"
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: 20 }}>⚠️</span>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ fontSize: 13, color: "var(--danger)", fontWeight: 700 }}>
                    Cabo Virtual (VB-CABLE) não detectado
                  </span>
                  <span style={{ fontSize: 11.5, color: "var(--text-secondary)", lineHeight: 1.4 }}>
                    Para transmitir sua voz modificada e os sons da Soundboard no Discord ou em jogos, você precisa de um cabo virtual instalado.
                  </span>
                </div>
              </div>
              <a 
                href="https://vb-audio.com/Cable/" 
                target="_blank" 
                rel="noopener noreferrer" 
                className="btn btn-primary" 
                style={{ 
                  padding: "8px 16px", 
                  fontSize: 11.5, 
                  background: "linear-gradient(135deg, var(--danger), var(--danger-dim))", 
                  border: "1px solid var(--danger)",
                  textDecoration: "none", 
                  color: "#fff", 
                  display: "inline-flex", 
                  alignItems: "center", 
                  gap: 6, 
                  fontWeight: 700,
                  whiteSpace: "nowrap",
                  borderRadius: "var(--radius-sm)",
                  boxShadow: "0 2px 8px rgba(239, 68, 68, 0.2)"
                }}
              >
                📥 Baixar VB-CABLE
              </a>
            </div>
          )}
          <AnimatePresence mode="wait">
            <motion.div
              key={page}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
              className={`page page-${page}`}
            >
              <Suspense fallback={null}>
              {page === "vozes" && (
                <ErrorBoundary>
                  <VozesPage
                    state={state}
                    call={call}
                    updateControls={updateControls}
                    updateEffects={updateEffects}
                    applyVoicePreset={applyVoicePreset}
                    selectedVoice={selectedVoice}
                    setSelectedVoice={setSelectedVoice}
                    favorites={favorites}
                    toggleFavorite={toggleFavorite}
                    customVoices={customVoices}
                    setCustomVoices={setCustomVoices}
                    setToast={setToast}
                    setPage={setPage}
                    promptState={promptState}
                    setPromptState={setPromptState}
                    customVoiceCategories={customVoiceCategories}
                    setCustomVoiceCategories={setCustomVoiceCategories}
                    activePreset={activePreset}
                  />
                </ErrorBoundary>
              )}
              {page === "soundboard" && (
                <ErrorBoundary>
                  <SoundboardPage
                    state={state}
                    call={call}
                    selected={selected}
                    selectedSound={selectedSound}
                    setSelectedSound={setSelectedSound}
                    setToast={setToast}
                    selectedRecordDevices={selectedRecordDevices}
                    setSelectedRecordDevices={setSelectedRecordDevices}
                    soundboardFavorites={soundboardFavorites}
                    toggleSoundboardFavorite={toggleSoundboardFavorite}
                    updateControls={updateControls}
                    customCategories={customCategories}
                    setCustomCategories={setCustomCategories}
                    promptState={promptState}
                    setPromptState={setPromptState}
                    setMoveCategorySoundId={setMoveCategorySoundId}
                  />
                </ErrorBoundary>
              )}
              {page === "online_library" && (
                <ErrorBoundary>
                  <OnlineSoundsPage
                    state={state}
                    call={call}
                    setToast={setToast}
                    soundboardFavorites={soundboardFavorites}
                    toggleSoundboardFavorite={toggleSoundboardFavorite}
                  />
                </ErrorBoundary>
              )}
              {page === "favoritos" && (
                <ErrorBoundary>
                  <FavoritosPage
                    state={state}
                    call={call}
                    favorites={favorites}
                    toggleFavorite={toggleFavorite}
                    updateControls={updateControls}
                    applyVoicePreset={applyVoicePreset}
                    selectedVoice={selectedVoice}
                    setSelectedVoice={setSelectedVoice}
                    setSelectedSound={setSelectedSound}
                    setPage={setPage}
                    customVoices={customVoices}
                    activePreset={activePreset}
                    setToast={setToast}
                    soundboardFavorites={soundboardFavorites}
                    toggleSoundboardFavorite={toggleSoundboardFavorite}
                  />
                </ErrorBoundary>
              )}
              {page === "tela" && (
                <ErrorBoundary>
                  <ScreenSharePage setToast={setToast} sounds={state?.sounds || []} call={call} />
                </ErrorBoundary>
              )}
              {page === "perfis" && (
                <ErrorBoundary>
                  <ProfilesPage state={state} call={call} setToast={setToast} customVoices={customVoices} />
                </ErrorBoundary>
              )}
              {page === "voicelab" && (
                <ErrorBoundary>
                  <VoiceLabPage
                    state={state}
                    call={call}
                    updateControls={updateControls}
                    updateEffects={updateEffects}
                    customVoices={customVoices}
                    setCustomVoices={setCustomVoices}
                    setToast={setToast}
                    setPage={setPage}
                    customVoiceCategories={customVoiceCategories}
                  />
                </ErrorBoundary>
              )}
              {page === "admin" && admin.on && (
                <ErrorBoundary>
                  <AdminPage state={state} call={call} setToast={setToast} applyVoicePreset={applyVoicePreset} setPage={setPage} />
                </ErrorBoundary>
              )}
              {page === "config" && (
                <ErrorBoundary>
                  <ConfigPage
                    state={state}
                    call={call}
                    setToast={setToast}
                    openAudioAssistant={() => setHelpTab("audio")}
                    appVersion={appVersion}
                    updateStatus={updateStatus}
                    autoUpdateCheck={autoUpdateCheck}
                    setAutoUpdateCheck={setAutoUpdateCheck}
                    autoInstallUpdates={autoInstallUpdates}
                    setAutoInstallUpdates={setAutoInstallUpdates}
                    onCheckUpdates={() => checkForUpdates({ manual: true })}
                    selectedRecordDevices={selectedRecordDevices}
                    setSelectedRecordDevices={setSelectedRecordDevices}
                    setPage={setPage}
                    accentColor={accentColor}
                    setAccentColor={setAccentColor}
                    customAccentColor={customAccentColor}
                    setCustomAccentColor={setCustomAccentColor}
                    updateEffects={updateEffects}
                    prefFontSize={prefFontSize}
                    setPrefFontSize={setPrefFontSize}
                    prefGlow={prefGlow}
                    setPrefGlow={setPrefGlow}
                    prefRadius={prefRadius}
                    setPrefRadius={setPrefRadius}
                    prefGlass={prefGlass}
                    setPrefGlass={setPrefGlass}
                    prefGamerMode={prefGamerMode}
                    setPrefGamerMode={setPrefGamerMode}
                    prefDockOpacity={prefDockOpacity}
                    setPrefDockOpacity={setPrefDockOpacity}
                  />
                </ErrorBoundary>
              )}
              </Suspense>
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Modals */}
      {adminUnlockOpen && (
        <Suspense fallback={null}>
          <AdminUnlock
            unlock={unlockAdmin}
            onClose={() => setAdminUnlockOpen(false)}
            onUnlocked={() => { setAdminUnlockOpen(false); setPage("admin"); setToast("👑 Modo administrador ligado"); }}
          />
        </Suspense>
      )}
      <AnimatePresence>
        {helpTab && (
          <HelpCenter
            tab={helpTab}
            onTab={setHelpTab}
            onClose={() => {
              try { localStorage.setItem("micfudiddo.guideSeen", "1"); } catch { /* sem storage */ }
              setHelpTab(null);
            }}
            appVersion={appVersion}
            updateReady={silentUpdate?.phase === "ready" || Boolean(pendingUpdate)}
            updateVersion={silentUpdate?.phase === "ready" ? `v${silentUpdate.version}` : pendingUpdate?.version || ""}
            onUpdate={() => (silentUpdate?.phase === "ready" ? window.micfudiddo?.installUpdateNow?.() : setUpdateAvailable(pendingUpdate))}
            audioProps={{ state, call, updateControls, setPage, setToast }}
            onCheckUpdate={() => checkForUpdates({ periodic: true })}
            updateDownloading={silentUpdate?.phase === "downloading" ? silentUpdate : null}
          />
        )}
        {chooseMicOnCloseOpen && (
          <ChooseMicOnCloseModal
            state={state}
            onConfirm={handleConfirmMicOnClose}
            onCancel={() => setChooseMicOnCloseOpen(false)}
          />
        )}
        {closeChoiceOpen && (
          <CloseChoiceModal
            onCancel={() => setCloseChoiceOpen(false)}
            onMinimize={handleMinimizeClose}
            onQuit={handleQuitClose}
          />
        )}
        {userProfileOpen && (
          <UserProfileModal
            onClose={() => setUserProfileOpen(false)}
            onEdit={() => {
              setUserProfileOpen(false);
              setEditProfileOpen(true);
            }}
            profileName={profileName}
            profileSub={profileSub}
            profileImage={profileImage}
            profileImagePosition={profileImagePosition}
            profileBio={profileBio}
            profileReadme={profileReadme}
            profileColor={profileColor}
            profileAvatarCrop={profileAvatarCrop}
            profileBanner={profileBanner}
            profileTheme={profileTheme}
            stats={{
              sounds: state?.sounds?.length || 0,
              plays: state?.totalPlayCount || 0,
              favoriteVoices: favorites.length,
              favoriteSounds: soundboardFavorites.length,
              customVoices: customVoices.length,
              profiles: state?.audioProfiles?.length || 0
            }}
          />
        )}
        {editProfileOpen && (
          <EditProfileModal
            onClose={() => setEditProfileOpen(false)}
            profileName={profileName}
            setProfileName={setProfileName}
            profileSub={profileSub}
            setProfileSub={setProfileSub}
            profileColor={profileColor}
            setProfileColor={setProfileColor}
            profileAvatarCrop={profileAvatarCrop}
            setProfileAvatarCrop={setProfileAvatarCrop}
            profileBanner={profileBanner}
            setProfileBanner={setProfileBanner}
            profileTheme={profileTheme}
            setProfileTheme={setProfileTheme}
            profileShowStats={profileShowStats}
            setProfileShowStats={setProfileShowStats}
            profileStats={profileStats}
            profileImage={profileImage}
            setProfileImage={setProfileImage}
            profileImagePosition={profileImagePosition}
            setProfileImagePosition={setProfileImagePosition}
            profileBio={profileBio}
            setProfileBio={setProfileBio}
            profileReadme={profileReadme}
            setProfileReadme={setProfileReadme}
          />
        )}
        {moveCategorySoundId && (
          <MoveCategoryModal
            soundId={moveCategorySoundId}
            state={state}
            call={call}
            onClose={() => setMoveCategorySoundId(null)}
            setToast={setToast}
            customCategories={customCategories}
            setCustomCategories={setCustomCategories}
          />
        )}
        {promptState && (
          <div className="modalOverlay" onClick={() => setPromptState(null)}>
            <div className="modalContent" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 360, padding: 24 }}>
              <div className="modalHeader" style={{ borderBottom: "none", marginBottom: 12, padding: 0 }}>
                <h3 className="modalTitle" style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>{promptState.title}</h3>
              </div>
              <div className="modalBody" style={{ padding: 0 }}>
                <input
                  type="text"
                  className="form-control"
                  style={{
                    width: "100%",
                    padding: "10px 14px",
                    background: "rgba(0,0,0,0.3)",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    color: "var(--text)",
                    outline: "none",
                    fontSize: 13,
                    fontFamily: "var(--font)",
                    boxSizing: "border-box"
                  }}
                  value={promptState.value}
                  onChange={(e) => {
                    if (!promptState.readOnly) setPromptState({ ...promptState, value: e.target.value });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      promptState.onConfirm(promptState.value);
                      setPromptState(null);
                    }
                  }}
                  readOnly={!!promptState.readOnly}
                  onClick={(e) => {
                    if (promptState.readOnly) e.target.select();
                  }}
                  autoFocus
                />
              </div>
              <div className="modalFooter" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
                <button className="btn btn-ghost" style={{ padding: "8px 16px", fontSize: 12 }} onClick={() => setPromptState(null)}>Cancelar</button>
                <button className="btn btn-primary" style={{ padding: "8px 16px", fontSize: 12 }} onClick={() => {
                  promptState.onConfirm(promptState.value);
                  if (promptState.closeOnConfirm !== false) setPromptState(null);
                }}>{promptState.confirmText || "Confirmar"}</button>
              </div>
            </div>
          </div>
        )}
        {updateAvailable && (
          <UpdateAlertModal
            onClose={() => setUpdateAvailable(null)}
            latestVersion={updateAvailable.version}
            changelog={updateAvailable.changelog}
            onConfirm={() => handleUpdateApp(updateAvailable.downloadUrl)}
          />
        )}
        {state?.youtubeStatus && state.youtubeStatus !== "" && !state.youtubeStatus.startsWith("Concluido") && !state.youtubeStatus.startsWith("Erro") && !state.youtubeStatus.startsWith("Importacao cancelada") && (
          <div className="floating-yt-status">
            <span className="yt-spinner"></span>
            <span>{state.youtubeStatus}</span>
            <button 
              className="btn btn-ghost" 
              style={{ padding: "4px 8px", marginLeft: "auto", minWidth: 0, color: "var(--text-muted)" }}
              onClick={() => fetch("http://127.0.0.1:38717/api/sounds/import-youtube/cancel")}
              title="Cancelar"
            >
              <svg width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z"></path></svg>
            </button>
          </div>
        )}
        {toast && (
          <motion.div key="toast" className="toast" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {toast}
            <button onClick={() => setToast("")}>OK</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function TTSWidget() {
  const [text, setText] = useState("");
  const [selectedVoice, setSelectedVoice] = useState(() => {
    return localStorage.getItem("tts_default_voice") || "pt-BR-AntonioNeural";
  });
  const [speaking, setSpeaking] = useState(false);
  const [speakError, setSpeakError] = useState("");
  const [showSpeed, setShowSpeed] = useState(true);
  const [showVolume, setShowVolume] = useState(true);
  const [volume, setVolume] = useState(100);
  const [unlimited, setUnlimited] = useState(false);
  const [opacity, setOpacity] = useState(0.82);
  const [keepText, setKeepText] = useState(false);
  const [focusShortcut, setFocusShortcut] = useState("");
  const [rate, setRate] = useState(() => {
    return Number(localStorage.getItem("tts_default_rate") || 0);
  });

  const inputRef = useRef(null);
  const volumeDraggingRef = useRef(false);

  const voicesList = useTtsVoices();

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const res = await fetch(`${API}/api/hotkeys`);
        const json = await res.json();
        if (json && json.settings) {
          setShowSpeed(json.settings.showTtsWidgetSpeed !== false);
          setShowVolume(json.settings.showTtsWidgetVolume !== false);
          setUnlimited(json.settings.unlimitedTts === true);
          setOpacity((json.settings.ttsWidgetOpacity ?? 82) / 100);
          setKeepText(json.settings.keepTtsTextAfterSpeak === true);
          setFocusShortcut(json.settings.shortcutFocusTtsWidget || "");
          if (!volumeDraggingRef.current) {
            setVolume(Number(json.settings.ttsVolume ?? 100));
          }
        }
      } catch (err) {
        console.error("Error fetching state:", err);
      }
    };
    // So consulta com o widget na tela; ao voltar (foco/visivel) confere na hora.
    fetchSettings();
    const interval = setInterval(() => { if (!document.hidden) fetchSettings(); }, 3000);
    const onShow = () => { if (!document.hidden) fetchSettings(); };
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);

  useEffect(() => {
    if (window.micfudiddo?.onTtsWidgetFocusInput) {
      return window.micfudiddo.onTtsWidgetFocusInput(() => {
        const focusInput = () => {
          if (inputRef.current) {
            inputRef.current.focus();
            inputRef.current.select();
          }
        };
        focusInput();
        setTimeout(focusInput, 50);
        setTimeout(focusInput, 150);
      });
    }
  }, []);

  const handleSpeak = async () => {
    if (!text.trim() || speaking) return;

    const lineCount = text.split('\n').length;
    if (lineCount >= 5000) {
      const confirm = window.confirm(`Aviso: O texto contém ${lineCount.toLocaleString()} linhas. A geração do áudio pode demorar bastante. Deseja continuar mesmo assim?`);
      if (!confirm) return;
    }

    const ttsText = text.trim();
    if (!keepText) {
      setText("");
    } else {
      if (inputRef.current) {
        inputRef.current.setSelectionRange(text.length, text.length);
      }
    }

    setSpeaking(true);
    const formattedRate = rate >= 0 ? `+${rate}%` : `${rate}%`;
    try {
      const res = await fetch(`${API}/api/tts/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: ttsText,
          voice: selectedVoice,
          rate: formattedRate
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        throw new Error(data.error || "Erro ao gerar a voz.");
      }
      setSpeakError("");
    } catch (err) {
      console.error(err);
      setText(ttsText);
      setSpeakError(err.message || "Erro ao gerar a voz.");
    } finally {
      setSpeaking(false);
    }
  };

  const handleVoiceChange = (e) => {
    const val = e.target.value;
    setSelectedVoice(val);
    localStorage.setItem("tts_default_voice", val);
  };

  const handleRateChange = (val) => {
    setRate(val);
    localStorage.setItem("tts_default_rate", val);
  };

  const handleVolumeChange = async (val) => {
    setVolume(val);
    try {
      await fetch(`${API}/api/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ttsVolume: val })
      });
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div style={{
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      padding: "8px 12px",
      height: (showSpeed || showVolume) ? "88px" : "60px",
      width: "100vw",
      borderRadius: "16px",
      background: `color-mix(in srgb, var(--bg-sidebar) ${Math.round(opacity * 100)}%, transparent)`,
      backdropFilter: "blur(20px)",
      border: "1px solid var(--border)",
      boxSizing: "border-box",
      overflow: "hidden",
      gap: "6px",
      color: "var(--text)",
      fontFamily: "var(--font)"
    }}>
      {/* Row 1: Controls */}
      <div style={{
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        width: "100%",
        gap: "8px",
        height: "36px"
      }}>
        {/* Drag Handle */}
        <div 
          title="Arraste para mover" 
          style={{
            cursor: "move",
            width: "18px",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: "3px",
            padding: "0 4px",
            color: "var(--text-faint)",
            WebkitAppRegion: "drag",
            userSelect: "none"
          }}
        >
          <div style={{ display: "flex", gap: "3px" }}><div style={{ width: "3px", height: "3px", background: "currentColor", borderRadius: "50%" }}></div><div style={{ width: "3px", height: "3px", background: "currentColor", borderRadius: "50%" }}></div></div>
          <div style={{ display: "flex", gap: "3px" }}><div style={{ width: "3px", height: "3px", background: "currentColor", borderRadius: "50%" }}></div><div style={{ width: "3px", height: "3px", background: "currentColor", borderRadius: "50%" }}></div></div>
          <div style={{ display: "flex", gap: "3px" }}><div style={{ width: "3px", height: "3px", background: "currentColor", borderRadius: "50%" }}></div><div style={{ width: "3px", height: "3px", background: "currentColor", borderRadius: "50%" }}></div></div>
        </div>

        {/* Voice Select */}
        <select 
          value={selectedVoice} 
          onChange={handleVoiceChange}
          style={{
            WebkitAppRegion: "no-drag",
            background: "var(--bg-input)",
            border: "1px solid var(--border)",
            borderRadius: "6px",
            color: "var(--text)",
            padding: "6px 8px",
            fontSize: "12px",
            maxWidth: "110px",
            cursor: "pointer",
            outline: "none"
          }}
        >
          {voicesList.map(v => (
            <option key={v.id} value={v.id} style={{ background: "var(--bg-card)", color: "var(--text)" }}>
              {v.name}
            </option>
          ))}
        </select>

        {/* Input Field with Character Limit & Counter */}
        <div style={{ display: "flex", flex: 1, alignItems: "center", position: "relative", WebkitAppRegion: "no-drag" }}>
          <input 
            ref={inputRef}
            type="text" 
            autoFocus
            title={speakError || undefined}
            placeholder={speakError ? `⚠ ${speakError}` : focusShortcut ? `Digite para falar... (${focusShortcut} para escrever)` : "Digite para falar..."} 
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                handleSpeak();
              } else if (e.key === "Escape") {
                window.micfudiddo?.closeTtsWidget();
              }
            }}
            {...(!unlimited ? { maxLength: TTS_CHARACTER_LIMIT } : {})}
            style={{
              width: "100%",
              background: "var(--bg-input)",
              border: "1px solid var(--border)",
              borderRadius: "6px",
              color: "var(--text)",
              padding: "6px 50px 6px 12px",
              fontSize: "12px",
              outline: "none"
            }}
          />
          <span style={{
            position: "absolute",
            right: "10px",
            fontSize: "10px",
            color: "var(--text-muted)",
            pointerEvents: "none"
          }}>
            {text.length}{unlimited ? "" : `/${TTS_CHARACTER_LIMIT}`}
          </span>
        </div>

        {/* Speak Button */}
        <button 
          onClick={handleSpeak}
          disabled={speaking}
          style={{
            WebkitAppRegion: "no-drag",
            background: speaking ? "var(--bg-card-secondary)" : "linear-gradient(135deg, var(--purple), var(--purple-dim))",
            border: "none",
            borderRadius: "6px",
            color: "var(--text)",
            padding: "6px 12px",
            fontSize: "12px",
            fontWeight: "bold",
            cursor: speaking ? "not-allowed" : "pointer",
            display: "flex",
            alignItems: "center",
            gap: "4px",
            outline: "none"
          }}
        >
          <span>{speaking ? "📢" : "Falar"}</span>
        </button>

        {/* Close Button */}
        <button 
          onClick={() => window.micfudiddo?.closeTtsWidget()}
          style={{
            WebkitAppRegion: "no-drag",
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: "24px",
            height: "24px",
            borderRadius: "4px",
            outline: "none"
          }}
          title="Fechar Widget"
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--danger-soft)"; e.currentTarget.style.color = "var(--danger)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "none"; e.currentTarget.style.color = "var(--text-muted)"; }}
        >
          <svg width="14" height="14" viewBox="0 0 256 256" fill="currentColor"><path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z"></path></svg>
        </button>
      </div>

      {/* Row 2: Speed and Volume Sliders */}
      {(showSpeed || showVolume) && (
        <div style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          width: "100%",
          gap: "16px",
          paddingLeft: "26px",
          paddingRight: "32px",
          height: "24px",
          WebkitAppRegion: "no-drag"
        }}>
          {showSpeed && (
            <div style={{ display: "flex", flex: 1, flexDirection: "row", alignItems: "center", gap: "8px" }}>
              <span style={{ fontSize: "11px", color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
                Velocidade:
              </span>
              <input
                type="range"
                min={-95}
                max={200}
                step={5}
                value={rate}
                onChange={(e) => handleRateChange(Number(e.target.value))}
                style={{
                  flex: 1,
                  height: "4px",
                  accentColor: "var(--purple)",
                  cursor: "pointer",
                  background: "var(--bg-card-secondary)",
                  border: "none",
                  outline: "none"
                }}
              />
              <span style={{ fontSize: "11px", color: "var(--text)", minWidth: "35px", textAlign: "right" }}>
                {rate >= 0 ? `+${rate}%` : `${rate}%`}
              </span>
            </div>
          )}
          {showVolume && (
            <div style={{ display: "flex", flex: 1, flexDirection: "row", alignItems: "center", gap: "8px" }}>
              <span style={{ fontSize: "11px", color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
                Volume:
              </span>
              <input
                type="range"
                min={0}
                max={admin.on ? 1000 : 200}
                step={5}
                value={volume}
                onMouseDown={() => { volumeDraggingRef.current = true; }}
                onMouseUp={() => { volumeDraggingRef.current = false; }}
                onTouchStart={() => { volumeDraggingRef.current = true; }}
                onTouchEnd={() => { volumeDraggingRef.current = false; }}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                style={{
                  flex: 1,
                  height: "4px",
                  accentColor: "var(--purple)",
                  cursor: "pointer",
                  background: "var(--bg-card-secondary)",
                  border: "none",
                  outline: "none"
                }}
              />
              <span style={{ fontSize: "11px", color: "var(--text)", minWidth: "35px", textAlign: "right" }}>
                {volume}%
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const isTtsWidget = window.location.search.includes("widget=tts");

const container = document.getElementById("root");
// A moldura do app nunca rola: html/body/#root/.appFrame/.appBody tem overflow escondido, mas o navegador ainda
// consegue "empurrar" eles (foco, tela cheia, troca de monitor) e o app aparecia cortado de lado ou deslocado.
const FRAME_SELECTOR = "html, body, #root, .appFrame, .appBody";
// A barra lateral e a area principal rolam so para baixo, nunca para o lado.
const NO_SIDE_SCROLL = ".sidebar, .mainContent";
document.addEventListener("scroll", (event) => {
  const target = event.target === document ? document.scrollingElement : event.target;
  if (target?.matches?.(FRAME_SELECTOR) && (target.scrollLeft || target.scrollTop)) {
    target.scrollLeft = 0;
    target.scrollTop = 0;
  } else if (target?.matches?.(NO_SIDE_SCROLL) && target.scrollLeft) {
    target.scrollLeft = 0;
  }
}, true);
// Ctrl + rodinha nunca da zoom na pagina inteira (os visualizadores tratam a rodinha deles).
window.addEventListener("wheel", (event) => { if (event.ctrlKey) event.preventDefault(); }, { passive: false });

const root = createRoot(container);
if (isTtsWidget) {
  // Override background colors of root elements to enable transparent window corners
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
  if (container) container.style.background = "transparent";
  
  root.render(<TTSWidget />);
} else {
  root.render(<App />);
}
