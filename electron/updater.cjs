// Atualizacao silenciosa: baixa a versao nova em segundo plano, confere se o arquivo chegou inteiro (sha512 do
// latest.yml do GitHub) e instala quando o app fecha, sem perguntar nada (instalador NSIS com /S).
// O botao "Reiniciar e atualizar" faz o mesmo na hora e abre o app de novo no final (--force-run).
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const https = require("node:https");

const ALLOWED_URL = /^https:\/\/(github\.com|objects\.githubusercontent\.com|github-releases\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//;
const MAX_INSTALL_ATTEMPTS = 3;

function isAllowedUrl(url) {
  return ALLOWED_URL.test(String(url || ""));
}

function cleanVersion(version) {
  return String(version || "").trim().replace(/^v/i, "");
}

function isNewerVersion(current, latest) {
  const parts = (value) => cleanVersion(value).split(".").map((piece) => Number.parseInt(piece, 10) || 0);
  const a = parts(current);
  const b = parts(latest);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((b[i] || 0) > (a[i] || 0)) return true;
    if ((b[i] || 0) < (a[i] || 0)) return false;
  }
  return false;
}

// Le o latest.yml que o electron-builder publica junto com o instalador.
function parseLatestYml(text) {
  const result = { version: "", path: "", sha512: "", size: 0 };
  for (const raw of String(text || "").split(/\r?\n/)) {
    const top = raw.match(/^(version|path|sha512):\s*'?([^']*?)'?\s*$/);
    if (top) result[top[1]] = top[2];
    const size = raw.match(/^\s+size:\s*(\d+)/);
    if (size && !result.size) result.size = Number(size[1]);
  }
  return result;
}

// A ultima versao vem do latest.yml do release mais novo (um download comum do github.com).
// A API do GitHub so deixa cada internet perguntar 60 vezes por hora; quando estourava, o app achava que nao
// tinha atualizacao. O latest.yml nao tem esse limite.
const REPO_URL = "https://github.com/OtavioBiazzi/MicStudio";
const LATEST_YML_URL = `${REPO_URL}/releases/latest/download/latest.yml`;

function latestFromYml(text, repoUrl = REPO_URL) {
  const yml = parseLatestYml(text);
  const version = cleanVersion(yml.version);
  const file = String(yml.path || "").trim();
  if (!/^\d+(\.\d+){1,3}$/.test(version) || !/^[\w.-]+\.exe$/i.test(file)) return null;
  const base = `${repoUrl}/releases/download/v${version}`;
  return { version: `v${version}`, url: `${base}/${encodeURIComponent(file)}`, checksumUrl: `${base}/latest.yml`, size: yml.size || 0 };
}

async function checkLatestRelease({ getText = fetchText } = {}) {
  return latestFromYml(await getText(`${LATEST_YML_URL}?ts=${Date.now()}`));
}

function installerArgs({ relaunch = false } = {}) {
  return ["/S", "--updated", ...(relaunch ? ["--force-run"] : [])];
}

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha512");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("base64")));
  });
}

// Baixa seguindo os redirecionamentos do GitHub. Desiste se ficar 60 s sem chegar nada.
function downloadFile(link, target, { onProgress, timeoutMs = 60_000, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error("Redirecionamentos demais no download."));
      return;
    }
    const request = https.get(link, { headers: { "User-Agent": "VozLab-Updater" } }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        resolve(downloadFile(response.headers.location, target, { onProgress, timeoutMs, redirects: redirects + 1 }));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`O GitHub respondeu ${response.statusCode} no download.`));
        return;
      }
      const expected = Number(response.headers["content-length"]) || 0;
      let received = 0;
      const file = fs.createWriteStream(target);
      response.on("data", (chunk) => {
        received += chunk.length;
        onProgress?.(received, expected);
      });
      response.on("error", (error) => { file.destroy(); reject(error); });
      file.on("error", (error) => { response.destroy(); reject(new Error(`Não consegui salvar o instalador: ${error.message}`)); });
      file.on("finish", () => {
        file.close(() => {
          if (expected && received !== expected) reject(new Error("O download veio incompleto. Tente de novo."));
          else resolve({ file: target, size: received });
        });
      });
      response.pipe(file);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error("O download travou (sem resposta por 60 s).")));
    request.on("error", reject);
  });
}

function fetchText(link, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error("Redirecionamentos demais."));
      return;
    }
    const request = https.get(link, { headers: { "User-Agent": "VozLab-Updater" } }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        resolve(fetchText(response.headers.location, redirects + 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`O GitHub respondeu ${response.statusCode}.`));
        return;
      }
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
        if (body.length > 64 * 1024) request.destroy(new Error("Resposta grande demais."));
      });
      response.on("end", () => resolve(body));
      response.on("error", reject);
    });
    request.setTimeout(20_000, () => request.destroy(new Error("Sem resposta do GitHub.")));
    request.on("error", reject);
  });
}

function createUpdater({
  dir,
  currentVersion,
  download = downloadFile,
  getText = fetchText,
  spawn = require("node:child_process").spawn,
  onChange = () => {}
}) {
  const readyFile = path.join(dir, "ready.json");
  let state = { phase: "idle", version: "", progress: 0, error: "" };
  let ready = null; // { version, file, attempts }
  let running = null; // { version, promise }
  let lastEmit = 0;

  const setState = (patch, { force = true } = {}) => {
    state = { ...state, ...patch };
    const now = Date.now();
    if (force || now - lastEmit > 400) {
      lastEmit = now;
      onChange({ ...state });
    }
  };

  async function writeReady(info) {
    await fsp.writeFile(readyFile, JSON.stringify(info));
  }

  async function clearFolder(keep = "") {
    let names = [];
    try { names = await fsp.readdir(dir); } catch { return; }
    for (const name of names) {
      const full = path.join(dir, name);
      if (keep && full === keep) continue;
      if (name === "ready.json" && keep) continue;
      await fsp.rm(full, { force: true, recursive: true }).catch(() => {});
    }
  }

  // Ao abrir: se ja tem uma versao nova baixada de antes, ela continua valendo. Se ja foi instalada (ou e velha),
  // limpa a pasta.
  async function restore() {
    try {
      const info = JSON.parse(await fsp.readFile(readyFile, "utf8"));
      if (
        info?.file && isNewerVersion(currentVersion, info.version) &&
        (info.attempts || 0) < MAX_INSTALL_ATTEMPTS && fs.existsSync(info.file)
      ) {
        ready = { version: cleanVersion(info.version), file: info.file, attempts: info.attempts || 0 };
        setState({ phase: "ready", version: ready.version, progress: 1, error: "" });
        return { ...state };
      }
    } catch {}
    ready = null;
    await clearFolder();
    return { ...state };
  }

  async function prepare({ version, url, checksumUrl = "" } = {}) {
    const wanted = cleanVersion(version);
    if (!wanted || !isNewerVersion(currentVersion, wanted)) return { ...state };
    if (!isAllowedUrl(url) || (checksumUrl && !isAllowedUrl(checksumUrl))) throw new Error("Link de atualização inválido.");
    if (ready && !isNewerVersion(ready.version, wanted)) return { ...state };
    if (running?.version === wanted) return running.promise;
    const promise = (async () => {
      await fsp.mkdir(dir, { recursive: true });
      const finalFile = path.join(dir, `VozLab-Setup-${wanted}.exe`);
      const partFile = `${finalFile}.part`;
      setState({ phase: "downloading", version: wanted, progress: 0, error: "" });
      try {
        let expected = null;
        if (checksumUrl) {
          const yml = parseLatestYml(await getText(checksumUrl));
          if (yml.sha512 && (!yml.version || cleanVersion(yml.version) === wanted)) expected = yml;
        }
        await fsp.rm(partFile, { force: true });
        const result = await download(url, partFile, {
          onProgress: (received, total) => total && setState({ progress: Math.min(0.99, received / total) }, { force: false })
        });
        if ((result?.size || 0) < 1024 * 1024) throw new Error("O instalador baixado está vazio ou corrompido.");
        if (expected?.size && result.size !== expected.size) throw new Error("O download veio com o tamanho errado.");
        if (expected?.sha512 && (await sha512File(partFile)) !== expected.sha512) {
          throw new Error("O instalador baixado não bate com o original (arquivo corrompido).");
        }
        await fsp.rm(finalFile, { force: true });
        await fsp.rename(partFile, finalFile);
        ready = { version: wanted, file: finalFile, attempts: 0 };
        await writeReady(ready);
        await clearFolder(finalFile);
        setState({ phase: "ready", version: wanted, progress: 1, error: "" });
      } catch (error) {
        await fsp.rm(partFile, { force: true }).catch(() => {});
        setState({ phase: ready ? "ready" : "error", version: ready ? ready.version : wanted, error: error.message || String(error) });
        throw error;
      } finally {
        running = null;
      }
      return { ...state };
    })();
    running = { version: wanted, promise };
    return promise;
  }

  // Roda o instalador em modo silencioso. Chamado quando o app ja esta fechando.
  function launchInstaller({ relaunch = false } = {}) {
    if (!ready || !fs.existsSync(ready.file)) return false;
    try {
      ready.attempts = (ready.attempts || 0) + 1;
      fs.writeFileSync(readyFile, JSON.stringify(ready));
    } catch {}
    try {
      const child = spawn(ready.file, installerArgs({ relaunch }), { detached: true, stdio: "ignore", windowsHide: true });
      child.on?.("error", () => {});
      child.unref?.();
      return true;
    } catch {
      return false;
    }
  }

  return {
    restore,
    prepare,
    launchInstaller,
    status: () => ({ ...state }),
    isReady: () => Boolean(ready)
  };
}

module.exports = {
  isAllowedUrl, isNewerVersion, parseLatestYml, installerArgs, sha512File, downloadFile, fetchText, createUpdater,
  latestFromYml, checkLatestRelease, LATEST_YML_URL
};
