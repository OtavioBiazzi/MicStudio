const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createUpdater, isNewerVersion, parseLatestYml, installerArgs, isAllowedUrl } = require("../electron/updater.cjs");

const URL_EXE = "https://github.com/OtavioBiazzi/MicStudio/releases/download/v2.10.0/VozLab-Setup-2.10.0.exe";
const URL_YML = "https://github.com/OtavioBiazzi/MicStudio/releases/download/v2.10.0/latest.yml";
const BODY = Buffer.alloc(2 * 1024 * 1024, 7);
const SHA = crypto.createHash("sha512").update(BODY).digest("base64");
const YML = `version: 2.10.0\nfiles:\n  - url: VozLab-Setup-2.10.0.exe\n    sha512: ${SHA}\n    size: ${BODY.length}\npath: VozLab-Setup-2.10.0.exe\nsha512: ${SHA}\nreleaseDate: '2026-12-10T10:00:00.000Z'\n`;

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vozlab-upd-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, "updates");
}

const fakeDownload = (body = BODY) => async (_url, target, { onProgress } = {}) => {
  await fs.writeFile(target, body);
  onProgress?.(body.length, body.length);
  return { file: target, size: body.length };
};

test("versoes e argumentos do instalador silencioso", () => {
  assert.equal(isNewerVersion("2.9.1", "v2.10.0"), true);
  assert.equal(isNewerVersion("2.10.0", "2.9.9"), false);
  assert.equal(isNewerVersion("2.10.0", "2.10.0"), false);
  assert.deepEqual(installerArgs(), ["/S", "--updated"]);
  assert.deepEqual(installerArgs({ relaunch: true }), ["/S", "--updated", "--force-run"]);
  assert.equal(isAllowedUrl("https://evil.example.com/VozLab.exe"), false);
  assert.equal(isAllowedUrl(URL_EXE), true);
});

test("le o latest.yml do GitHub", () => {
  assert.deepEqual(parseLatestYml(YML), { version: "2.10.0", path: "VozLab-Setup-2.10.0.exe", sha512: SHA, size: BODY.length });
});

test("baixa, confere o sha512 e deixa pronto; ao fechar roda o instalador em silencio", async (t) => {
  const dir = await tempDir(t);
  const spawned = [];
  const updater = createUpdater({
    dir, currentVersion: "2.9.1", download: fakeDownload(), getText: async () => YML,
    spawn: (file, args) => { spawned.push({ file, args }); return { unref() {}, on() {} }; }
  });
  const status = await updater.prepare({ version: "v2.10.0", url: URL_EXE, checksumUrl: URL_YML });
  assert.equal(status.phase, "ready");
  assert.equal(updater.isReady(), true);
  assert.equal(updater.launchInstaller({ relaunch: false }), true);
  assert.equal(path.basename(spawned[0].file), "VozLab-Setup-2.10.0.exe");
  assert.deepEqual(spawned[0].args, ["/S", "--updated"]);
});

test("arquivo corrompido nao fica pronto e nada e instalado", async (t) => {
  const dir = await tempDir(t);
  const updater = createUpdater({ dir, currentVersion: "2.9.1", download: fakeDownload(Buffer.alloc(BODY.length, 1)), getText: async () => YML });
  await assert.rejects(updater.prepare({ version: "2.10.0", url: URL_EXE, checksumUrl: URL_YML }), /não bate/);
  assert.equal(updater.isReady(), false);
  assert.equal(updater.status().phase, "error");
  assert.equal(updater.launchInstaller(), false);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("versao igual ou velha e link estranho sao ignorados", async (t) => {
  const dir = await tempDir(t);
  let downloads = 0;
  const updater = createUpdater({ dir, currentVersion: "2.10.0", download: async () => { downloads++; return { size: 0 }; }, getText: async () => YML });
  assert.equal((await updater.prepare({ version: "2.10.0", url: URL_EXE })).phase, "idle");
  assert.equal(downloads, 0);
  const newer = createUpdater({ dir, currentVersion: "2.9.1", download: fakeDownload(), getText: async () => YML });
  await assert.rejects(newer.prepare({ version: "2.10.0", url: "https://evil.example.com/x.exe" }), /inválido/);
});

test("pedidos repetidos baixam uma vez so", async (t) => {
  const dir = await tempDir(t);
  let downloads = 0;
  const download = async (...args) => { downloads++; return fakeDownload()(...args); };
  const updater = createUpdater({ dir, currentVersion: "2.9.1", download, getText: async () => YML });
  await Promise.all([
    updater.prepare({ version: "2.10.0", url: URL_EXE, checksumUrl: URL_YML }),
    updater.prepare({ version: "2.10.0", url: URL_EXE, checksumUrl: URL_YML })
  ]);
  await updater.prepare({ version: "2.10.0", url: URL_EXE, checksumUrl: URL_YML });
  assert.equal(downloads, 1);
});

test("atualizacao baixada antes continua pronta ao abrir; depois de instalada a pasta e limpa", async (t) => {
  const dir = await tempDir(t);
  const first = createUpdater({ dir, currentVersion: "2.9.1", download: fakeDownload(), getText: async () => YML });
  await first.prepare({ version: "2.10.0", url: URL_EXE, checksumUrl: URL_YML });

  const reopened = createUpdater({ dir, currentVersion: "2.9.1" });
  assert.equal((await reopened.restore()).phase, "ready");
  assert.equal(reopened.isReady(), true);

  const afterUpdate = createUpdater({ dir, currentVersion: "2.10.0" });
  assert.equal((await afterUpdate.restore()).phase, "idle");
  assert.equal(afterUpdate.isReady(), false);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("instalador que falha 3 vezes e descartado (nao fica tentando para sempre)", async (t) => {
  const dir = await tempDir(t);
  const spawn = () => ({ unref() {}, on() {} });
  const first = createUpdater({ dir, currentVersion: "2.9.1", download: fakeDownload(), getText: async () => YML, spawn });
  await first.prepare({ version: "2.10.0", url: URL_EXE, checksumUrl: URL_YML });
  for (let i = 0; i < 3; i++) {
    const session = createUpdater({ dir, currentVersion: "2.9.1", spawn });
    await session.restore();
    assert.equal(session.launchInstaller(), true);
  }
  const last = createUpdater({ dir, currentVersion: "2.9.1", spawn });
  await last.restore();
  assert.equal(last.isReady(), false);
});

test("acha a ultima versao pelo latest.yml (sem o limite de 60 consultas da API do GitHub)", async () => {
  const { latestFromYml, checkLatestRelease, LATEST_YML_URL } = require("../electron/updater.cjs");
  const info = latestFromYml(YML);
  assert.deepEqual(info, {
    version: "v2.10.0",
    url: "https://github.com/OtavioBiazzi/MicStudio/releases/download/v2.10.0/VozLab-Setup-2.10.0.exe",
    checksumUrl: "https://github.com/OtavioBiazzi/MicStudio/releases/download/v2.10.0/latest.yml",
    size: BODY.length
  });
  assert.equal(isAllowedUrl(info.url), true);
  // arquivo estranho nao vira link de download
  assert.equal(latestFromYml("version: 2.10.0\npath: ../../evil.bat\n"), null);
  assert.equal(latestFromYml("lixo"), null);
  let asked = "";
  const result = await checkLatestRelease({ getText: async (url) => { asked = url; return YML; } });
  assert.equal(result.version, "v2.10.0");
  assert.ok(asked.startsWith(LATEST_YML_URL));
});
