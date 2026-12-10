const fs = require("node:fs/promises");
const path = require("node:path");

const INTRO_URL = "https://www.youtube.com/watch?v=YIkJsHZbfis";

function createSessionGate() {
  let claimed = false;
  return () => {
    if (claimed) return false;
    claimed = true;
    return true;
  };
}

// Quem ja tinha o VozLab antes tem um "intro-video-<versao>.json" na pasta: nao e a primeira instalacao.
async function hasOlderMarker(markerPath) {
  try {
    const names = await fs.readdir(path.dirname(markerPath));
    return names.some((name) => /^intro-video-.+\.json$/i.test(name));
  } catch {
    return false;
  }
}

// O video de apresentacao abre UMA vez, na primeira instalacao. Atualizacoes nunca abrem o video.
function createIntroOpener(markerPath, openExternal) {
  let pending;
  return () => {
    if (pending) return pending;
    pending = (async () => {
      try {
        await fs.access(markerPath);
        return false;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await fs.mkdir(path.dirname(markerPath), { recursive: true });
      if (await hasOlderMarker(markerPath)) {
        await fs.writeFile(markerPath, JSON.stringify({ introVideo: 1, upgraded: true })).catch(() => {});
        return false;
      }
      // Reserve the one-time action before opening the browser, including upgrades.
      await fs.writeFile(markerPath, JSON.stringify({ introVideo: 1 }), { flag: "wx" });
      try {
        await openExternal(INTRO_URL);
      } catch (error) {
        await fs.unlink(markerPath).catch(() => {});
        throw error;
      }
      return true;
    })();
    return pending;
  };
}

module.exports = { INTRO_URL, createIntroOpener, createSessionGate };
