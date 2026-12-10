const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { INTRO_URL, createIntroOpener, createSessionGate } = require("../electron/onboarding.cjs");

test("update checks are claimed once per app process, not per renderer", () => {
  const claim = createSessionGate();
  assert.equal(claim(), true);
  assert.equal(claim(), false);
  assert.equal(claim(), false);
  assert.equal(createSessionGate()(), true);
});

test("video opens only on the first install, never again after updates", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mic-intro-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const opened = [];
  const open = async (url) => opened.push(url);
  const marker = path.join(root, "intro-video.json");
  const first = createIntroOpener(marker, open);
  await Promise.all([first(), first()]);
  assert.deepEqual(opened, [INTRO_URL]);
  assert.equal(await createIntroOpener(marker, open)(), false);
  assert.deepEqual(opened, [INTRO_URL]);
});

test("people upgrading from an old version (per-version marker) never get the video", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mic-intro-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "intro-video-2.9.1.json"), "{}");
  const opened = [];
  assert.equal(await createIntroOpener(path.join(root, "intro-video.json"), async (url) => opened.push(url))(), false);
  assert.deepEqual(opened, []);
});

test("browser failure can retry next launch without claiming a completed video", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mic-intro-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const marker = path.join(root, "intro-video.json");
  await assert.rejects(createIntroOpener(marker, async () => { throw Error("browser unavailable"); })());
  assert.equal(await createIntroOpener(marker, async () => {})(), true);
});
