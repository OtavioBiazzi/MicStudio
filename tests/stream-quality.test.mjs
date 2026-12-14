import test from "node:test";
import assert from "node:assert/strict";
import { tuneOpus, adaptedEncoding, nextAdaptLevel, connectionQuality, streamPreset } from "../src/screenShare.js";

const OFFER = [
  "v=0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111 63",
  "a=rtpmap:111 opus/48000/2",
  "a=fmtp:111 minptime=10;useinbandfec=1",
  "a=rtpmap:63 red/48000/2",
  ""
].join("\r\n");

test("som da transmissao vai em estereo, com mais qualidade e protecao contra perda", () => {
  const sdp = tuneOpus(OFFER);
  const line = sdp.split("\r\n").find((item) => item.startsWith("a=fmtp:111"));
  assert.match(line, /minptime=10/);
  assert.match(line, /stereo=1/);
  assert.match(line, /sprop-stereo=1/);
  assert.match(line, /maxaveragebitrate=128000/);
  assert.equal(line.match(/useinbandfec/g).length, 1);
  assert.equal(tuneOpus(sdp), sdp, "aplicar duas vezes nao muda nada");
});

test("cria a linha do opus quando ela nao existe e ignora SDP sem opus", () => {
  const sdp = tuneOpus("m=audio 9 RTP 111\r\na=rtpmap:111 opus/48000/2\r\n");
  assert.match(sdp, /a=rtpmap:111 opus\/48000\/2\r\na=fmtp:111 stereo=1;/);
  assert.equal(tuneOpus("m=video 9 RTP 96\r\n"), "m=video 9 RTP 96\r\n");
});

test("qualidade automatica desce rapido com conexao ruim e sobe devagar", () => {
  const peer = { level: 0 };
  for (let i = 0; i < 2; i++) assert.equal(nextAdaptLevel(peer, { lost: 0.1, rttMs: 40 }), 0);
  peer.level = nextAdaptLevel(peer, { lost: 0.1, rttMs: 40 });
  assert.equal(peer.level, 1);
  for (let i = 0; i < 9; i++) peer.level = nextAdaptLevel(peer, { lost: 0, rttMs: 30 });
  assert.equal(peer.level, 1, "ainda nao: precisa de 10 s bons");
  peer.level = nextAdaptLevel(peer, { lost: 0, rttMs: 30 });
  assert.equal(peer.level, 0);
  peer.level = 3;
  for (let i = 0; i < 6; i++) peer.level = nextAdaptLevel(peer, { lost: 0, rttMs: 500 });
  assert.equal(peer.level, 3, "nunca passa do ultimo degrau");
});

test("cada degrau baixa bitrate, resolucao e fps sem passar do minimo", () => {
  const preset = streamPreset("1080", 60);
  const full = adaptedEncoding(preset, 0);
  assert.deepEqual(full, { maxBitrate: preset.bitrate, scaleResolutionDownBy: 1, maxFramerate: 60 });
  const worst = adaptedEncoding(preset, 3);
  assert.ok(worst.maxBitrate < full.maxBitrate / 3);
  assert.equal(worst.scaleResolutionDownBy, 2);
  assert.equal(worst.maxFramerate, 30);
  assert.equal(adaptedEncoding(streamPreset("720", 15), 3).maxFramerate, 15);
});

test("barrinhas de sinal", () => {
  assert.equal(connectionQuality({ lossPct: 0, pingMs: 30 }), "good");
  assert.equal(connectionQuality({ lossPct: 2, pingMs: 30 }), "ok");
  assert.equal(connectionQuality({ lossPct: 0, pingMs: 200 }), "ok");
  assert.equal(connectionQuality({ lossPct: 8, pingMs: 30 }), "bad");
  assert.equal(connectionQuality({ lossPct: 0, pingMs: 30, froze: true }), "bad");
});

test("qualidade leve: fica no degrau pedido, mas ainda desce se a conexao piorar", () => {
  const peer = { level: 2, minLevel: 2 };
  for (let i = 0; i < 30; i++) peer.level = nextAdaptLevel(peer, { lost: 0, rttMs: 20 });
  assert.equal(peer.level, 2);
  for (let i = 0; i < 3; i++) peer.level = nextAdaptLevel(peer, { lost: 0.2, rttMs: 20 });
  assert.equal(peer.level, 3);
  for (let i = 0; i < 40; i++) peer.level = nextAdaptLevel(peer, { lost: 0, rttMs: 20 });
  assert.equal(peer.level, 2);
});

test("previa da propria tela fica pequena, com poucos quadros e no mesmo formato", async () => {
  const { previewConstraints, OWN_PREVIEW } = await import("../src/screenShare.js");
  const wide = previewConstraints({ width: 2560, height: 1080 });
  assert.equal(wide.frameRate.max, OWN_PREVIEW.fps);
  assert.equal(wide.width.ideal, 960);
  assert.equal(wide.height.ideal, 405);
  const small = previewConstraints({ width: 640, height: 480 });
  assert.equal(small.width.ideal, 640);
  assert.equal(small.height.ideal, 480);
  const unknown = previewConstraints({});
  assert.equal(unknown.width.max, OWN_PREVIEW.width);
});

test("identifica se o video e codificado pela placa de video ou pelo processador", async () => {
  const { encoderKind } = await import("../src/screenShare.js");
  assert.equal(encoderKind({ encoderImplementation: "OpenH264" }), "cpu");
  assert.equal(encoderKind({ encoderImplementation: "libvpx" }), "cpu");
  assert.equal(encoderKind({ encoderImplementation: "MediaFoundationVideoEncodeAccelerator" }), "gpu");
  assert.equal(encoderKind({ encoderImplementation: "ExternalEncoder", powerEfficientEncoder: true }), "gpu");
  assert.equal(encoderKind({ encoderImplementation: "unknown" }), "");
  assert.equal(encoderKind(null), "");
});

test("bitrate volta ao de antes da 2.18.0 (jogo travava) e cai por pessoa quando muita gente assiste", async () => {
  const { watcherShare } = await import("../src/screenShare.js");
  assert.equal(streamPreset("1080", 30).bitrate, 5_000_000);
  assert.equal(streamPreset("1080", 60).bitrate, Math.round(5_000_000 * Math.pow(2, 0.7)));
  assert.equal(watcherShare(1), 1);
  assert.equal(watcherShare(3), 0.8);
  assert.equal(watcherShare(6), 0.65);
  assert.equal(adaptedEncoding(streamPreset("1080", 30), 0, 6).maxBitrate, Math.round(5_000_000 * 0.65));
});

test("diz se a tela trava pela internet, pelo PC de quem transmite ou por este PC", async () => {
  const { diagnoseShare, diagnoseText } = await import("../src/screenShare.js");
  const good = { fps: 30, lossPct: 0, pingMs: 40, dropPct: 0, froze: false };
  assert.equal(diagnoseShare(null), "ok");
  assert.equal(diagnoseShare(good), "ok");
  assert.equal(diagnoseShare({ ...good, lossPct: 5 }), "net");
  assert.equal(diagnoseShare({ ...good, pingMs: 400 }), "net");
  assert.equal(diagnoseShare({ ...good, src: { fps: 30, target: 30, limit: "bandwidth", level: 0 } }), "net");
  assert.equal(diagnoseShare({ ...good, src: { fps: 30, target: 30, limit: "", level: 2 } }), "net", "qualidade ja reduzida pela rede");
  assert.equal(diagnoseShare({ ...good, fps: 12, src: { fps: 12, target: 60, limit: "cpu", level: 0 } }), "sharer");
  assert.equal(diagnoseShare({ ...good, fps: 12, src: { fps: 58, target: 60, limit: "", level: 0 } }), "me");
  assert.equal(diagnoseShare({ ...good, dropPct: 30 }), "me");
  assert.equal(diagnoseShare({ ...good, fps: 5, src: { fps: 5, target: 30, limit: "", level: 0 } }), "ok", "tela parada manda poucos quadros e esta tudo bem");
  assert.equal(diagnoseShare({ ...good, froze: true }), "net");
  assert.match(diagnoseText("net", { lossPct: 5, pingMs: 40, src: { upKbps: 1800 } }, "Joao"), /INTERNET.*5% .*1,8 Mbps/);
  assert.match(diagnoseText("sharer", { src: { enc: "cpu" } }, "Joao"), /PC do Joao/);
});
