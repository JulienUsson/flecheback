import { compactPose, createPoseDetector, drawPose, headYaw } from "./pose.js";

const QUALITIES = { 480: [854, 480], 720: [1280, 720], 1080: [1920, 1080] };
const REVIEW_BEFORE = 10;
const MIN_DELAY = 1;
const MAX_DELAY = 30;
const JPEG_QUALITY = 0.8;
const RING = 276.46;
const POSE_MAX_FPS = 15;
const POSE_TTL = 150;
const POSE_TOO_SLOW = 250;
const LOOK_ENTER = 30;
const LOOK_EXIT = 45;
const LOOK_HOLD = 500;
const REPLAY_PAUSE = 700;
const AUTO_MAX_CLIP = 40;
const ABSENT_GAP = 1500;
const REPLAY_SPEEDS = [1, 0.5, 0.25];

const $ = (id) => document.getElementById(id);
const live = $("live");
const view = $("view");
const ctx = view.getContext("2d", { alpha: false });
const grab = document.createElement("canvas");
const grabCtx = grab.getContext("2d", { alpha: false });
const scrub = $("scrub");
const dialog = $("settings");

const stored = (key, fallback) => localStorage.getItem(`flecheback:${key}`) ?? fallback;
const store = (key, value) => localStorage.setItem(`flecheback:${key}`, String(value));
const clampDelay = (v) => Math.min(MAX_DELAY, Math.max(MIN_DELAY, Math.round(Number(v) || 8)));
const seconds = (ms) => `${(ms / 1000).toFixed(1).replace(".", ",")} s`;

const settings = {
  delay: clampDelay(stored("delay", 8)),
  quality: QUALITIES[stored("quality", "720")] ? stored("quality", "720") : "720",
  fps: [24, 30, 60].includes(Number(stored("fps", 30))) ? Number(stored("fps", 30)) : 30,
  mirror: false,
  mirrorFor: {
    user: stored("mirror:user", "1") === "1",
    environment: stored("mirror:environment", "0") === "1",
  },
  showLive: stored("showLive", "1") === "1",
  deviceId: stored("deviceId", ""),
  auto: stored("auto", "0") === "1",
  skeleton: stored("skeleton", "0") === "1",
  replaySpeed: REPLAY_SPEEDS.includes(Number(stored("replaySpeed", 0.5))) ? Number(stored("replaySpeed", 0.5)) : 0.5,
};

let stream = null;
let generation = 0;
let frames = [];
let bytes = 0;
let encoding = 0;
let nextCapture = 0;
let shown = null;
let wanted = null;
let decoding = false;
let review = null;
let scrubbing = false;
let wakeLock = null;
let started = false;
let lastStats = 0;
let hiddenAt = 0;
let detector = null;
let detectorLoading = null;
let poseError = "";
let lastPose = null;
let lastPoseAt = 0;
let lastDetect = 0;
let lastPoseTs = 0;
let detectCost = 0;
let detectCosts = [];
let poseTimes = [];
let yaw = null;
let looking = false;
let lookSince = 0;
let lookStartedAt = 0;
let turnStart = 0;
let lastTurnAway = 0;
let lastPersonAt = 0;
let lastReappear = 0;
let autoReplay = null;

function frameAt(list, t) {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

function captureFrame(t) {
  const vw = live.videoWidth;
  const vh = live.videoHeight;
  if (!vw || !vh) return;
  const [maxLong, maxShort] = QUALITIES[settings.quality];
  const scale = Math.min(1, maxLong / Math.max(vw, vh), maxShort / Math.min(vw, vh));
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);
  if (grab.width !== w || grab.height !== h) {
    grab.width = w;
    grab.height = h;
  }
  grabCtx.drawImage(live, 0, 0, w, h);
  const gen = generation;
  const pose = poseWanted() && lastPose && t - lastPoseAt < Math.max(POSE_TTL, poseInterval() * 1.5) ? lastPose : null;
  encoding++;
  grab.toBlob(
    (blob) => {
      encoding--;
      if (blob && gen === generation) addFrame({ t, blob, pose });
    },
    "image/jpeg",
    JPEG_QUALITY,
  );
}

function addFrame(frame) {
  let i = frames.length;
  while (i > 0 && frames[i - 1].t > frame.t) i--;
  frames.splice(i, 0, frame);
  bytes += frame.blob.size;
  const keep = settings.auto ? AUTO_MAX_CLIP + REVIEW_BEFORE : settings.delay + REVIEW_BEFORE;
  const keepFrom = performance.now() - keep * 1000;
  let drop = 0;
  while (drop < frames.length - 1 && frames[drop].t < keepFrom) {
    bytes -= frames[drop].blob.size;
    drop++;
  }
  if (drop) frames.splice(0, drop);
}

function resetBuffer() {
  generation++;
  frames = [];
  bytes = 0;
  nextCapture = 0;
}

function display(frame) {
  wanted = frame;
  if (!decoding && wanted !== shown) decodeLoop();
}

async function decodeLoop() {
  decoding = true;
  while (wanted && wanted !== shown) {
    const frame = wanted;
    const bitmap = await createImageBitmap(frame.blob).catch(() => null);
    if (bitmap) {
      paint(bitmap, frame);
      bitmap.close();
    }
    shown = frame;
  }
  decoding = false;
}

function paint(img, frame) {
  const cw = view.width;
  const ch = view.height;
  const scale = Math.min(cw / img.width, ch / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, cw, ch);
  if (settings.mirror) ctx.setTransform(-1, 0, 0, 1, cw, 0);
  ctx.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
  if (settings.skeleton && frame?.pose && detector) {
    drawPose(ctx, frame.pose, detector.connections, (cw - w) / 2, (ch - h) / 2, w, h, Math.max(1, cw / 900));
  }
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  view.width = Math.round(view.clientWidth * dpr);
  view.height = Math.round(view.clientHeight * dpr);
  shown = null;
}

function tick(now) {
  requestAnimationFrame(tick);
  if (!stream) return;
  if (poseWanted() && detector && now - lastDetect >= poseInterval() && live.readyState >= 2) {
    detectPose(now);
  }
  const interval = 1000 / settings.fps;
  if (now >= nextCapture - 4 && encoding < 3 && live.readyState >= 2) {
    nextCapture = now - nextCapture > interval ? now + interval : nextCapture + interval;
    captureFrame(now);
  }
  if (review) tickReview(now);
  else if (settings.auto) tickAuto(now);
  else tickDelayed(now);
  if (now - lastStats > 500) {
    lastStats = now;
    updateStats();
    updatePoseHud();
  }
}

function poseWanted() {
  return settings.auto || settings.skeleton;
}

function poseInterval() {
  return Math.max(1000 / POSE_MAX_FPS, detectCost * 2.5);
}

function detectPose(now) {
  const ts = Math.max(Math.round(now), lastPoseTs + 1);
  lastPoseTs = ts;
  lastDetect = now;
  const t0 = performance.now();
  let result;
  try {
    result = detector.landmarker.detectForVideo(live, ts);
  } catch (err) {
    failPose(err);
    return;
  }
  detectCosts.push(performance.now() - t0);
  if (detectCosts.length > 10) detectCosts.shift();
  detectCost = detectCosts.reduce((a, b) => a + b, 0) / detectCosts.length;
  if (detectCosts.length >= 4 && detectCost > POSE_TOO_SLOW) {
    tooSlow();
    return;
  }
  poseTimes.push(now);
  while (poseTimes[0] < now - 1000) poseTimes.shift();
  const landmarks = result.landmarks?.[0];
  if (landmarks) {
    if (now - lastPersonAt > ABSENT_GAP) lastReappear = now;
    lastPersonAt = now;
  }
  lastPose = landmarks ? compactPose(landmarks) : null;
  lastPoseAt = now;
  updateLook(lastPose ? headYaw(lastPose) : null, now);
}

function updateLook(value, now) {
  if (!looking) {
    if (value !== null && value < LOOK_EXIT) turnStart ||= now - poseInterval();
    else turnStart = 0;
  }
  yaw = value === null ? null : yaw === null ? value : yaw * 0.6 + value * 0.4;
  const wants = yaw !== null && yaw < (looking ? LOOK_EXIT : LOOK_ENTER);
  if (wants === looking) {
    lookSince = 0;
    return;
  }
  if (!lookSince) lookSince = now;
  if (now - lookSince >= (wants ? LOOK_HOLD : 300)) {
    looking = wants;
    if (looking) lookStartedAt = turnStart || lookSince;
    else lastTurnAway = lookSince;
    turnStart = 0;
    lookSince = 0;
    updatePoseHud();
    updateBadge();
  }
}

function updatePoseHud() {
  const gaze = $("gaze");
  let text = "";
  let state = "";
  if (!poseWanted()) {
    text = "";
  } else if (poseError) {
    text = "Détection indisponible";
    state = "error";
  } else if (!detector) {
    text = "Chargement de la détection…";
    state = "loading";
  } else if (!settings.auto) {
    text = "";
  } else if (!lastPose || performance.now() - lastPoseAt > 1000) {
    text = "Aucun archer détecté";
    state = "none";
  } else if (yaw === null) {
    text = "Visage non visible";
    state = "away";
  } else {
    text = `${looking ? "Regarde l'écran" : "De profil"} · ${Math.round(yaw)}°`;
    state = looking ? "looking" : "away";
  }
  gaze.hidden = !text;
  gaze.dataset.state = state;
  $("gaze-text").textContent = text;
}

async function refreshPose() {
  poseError = "";
  $("pose-error").hidden = true;
  lastPose = null;
  yaw = null;
  looking = false;
  autoReplay = null;
  lastTurnAway = 0;
  lastPersonAt = 0;
  lastReappear = 0;
  shown = null;
  updatePoseHud();
  updateBadge();
  if (!poseWanted() || detector) return;
  detectorLoading ??= createPoseDetector();
  try {
    detector = await detectorLoading;
  } catch (err) {
    detectorLoading = null;
    failPose(err);
  }
  updatePoseHud();
}

function setAuto(on) {
  settings.auto = on;
  store("auto", on ? 1 : 0);
  $("auto-check").checked = on;
  $("auto-options").hidden = !on;
  $("delay-range").disabled = on;
  $("delay-field").classList.toggle("disabled", on);
  for (const id of ["delay-minus", "delay-value", "delay-plus"]) $(id).hidden = on;
  $("buffering").hidden = true;
  refreshPose();
}

function setSkeleton(on) {
  settings.skeleton = on;
  store("skeleton", on ? 1 : 0);
  $("skeleton-check").checked = on;
  refreshPose();
}

async function tooSlow() {
  const previous = detector;
  const cost = Math.round(detectCost);
  detector = null;
  detectorLoading = null;
  detectCosts = [];
  detectCost = 0;
  previous.landmarker.close();
  if (previous.delegate === "CPU") {
    failPose(new Error(`appareil trop lent (${cost} ms par image)`));
    return;
  }
  updatePoseHud();
  detectorLoading = createPoseDetector("CPU");
  try {
    detector = await detectorLoading;
  } catch (err) {
    detectorLoading = null;
    failPose(err);
  }
  updatePoseHud();
}

function failPose(err) {
  detector = null;
  detectorLoading = null;
  poseError = err?.message || String(err);
  $("pose-error").textContent = `Détection du squelette indisponible : ${poseError}`;
  $("pose-error").hidden = false;
  updatePoseHud();
}

function tickAuto(now) {
  if (!looking || !detector) {
    if (autoReplay) {
      autoReplay = null;
      updateBadge();
    }
    if (frames.length) display(frames[frames.length - 1]);
    return;
  }
  if (!autoReplay) startAutoReplay(now);
  if (!autoReplay) {
    if (frames.length) display(frames[frames.length - 1]);
    return;
  }
  const r = autoReplay;
  const dt = now - r.last;
  r.last = now;
  if (r.holdUntil) {
    if (now >= r.holdUntil) {
      r.pos = r.start;
      r.holdUntil = 0;
    }
  } else {
    r.pos += dt * settings.replaySpeed;
    if (r.pos >= r.end) {
      r.pos = r.end;
      r.holdUntil = now + REPLAY_PAUSE;
    }
  }
  display(r.list[Math.max(0, frameAt(r.list, r.pos))]);
}

function startAutoReplay(now) {
  const end = lookStartedAt || now;
  const from = frameAt(frames, Math.max(lastTurnAway, lastReappear, end - AUTO_MAX_CLIP * 1000));
  const to = frameAt(frames, end);
  const list = frames.slice(Math.max(0, from), to + 1);
  if (list.length < 2) return;
  autoReplay = { list, start: list[0].t, end: list[list.length - 1].t, pos: list[0].t, last: now, holdUntil: 0 };
  updateBadge();
}

function tickDelayed(now) {
  const i = frameAt(frames, now - settings.delay * 1000);
  if (i < 0) {
    const filled = frames.length ? (now - frames[0].t) / 1000 : 0;
    showBuffering(filled);
    return;
  }
  $("buffering").hidden = true;
  display(frames[i]);
}

function showBuffering(filled) {
  const left = Math.max(1, Math.ceil(settings.delay - filled));
  const ratio = Math.min(1, filled / settings.delay);
  $("buffering").hidden = false;
  $("buffer-left").textContent = String(left);
  $("buffer-progress").style.strokeDashoffset = String(RING * (1 - ratio));
}

function updateStats() {
  if (frames.length < 2) {
    $("stats").textContent = "";
    return;
  }
  const span = (frames[frames.length - 1].t - frames[0].t) / 1000;
  const fps = span > 0 ? Math.round((frames.length - 1) / span) : 0;
  const pose = poseWanted() && detector ? ` · squelette ${poseTimes.length} i/s, ${Math.round(detectCost)} ms` : "";
  $("stats").textContent = `${fps} i/s · ${Math.round(bytes / 1048576)} Mo${pose}`;
}

function enterReview() {
  if (review || !frames.length) return;
  const now = performance.now();
  const list = frames.slice();
  const start = list[0].t;
  const end = list[list.length - 1].t;
  const pos = Math.min(Math.max(now - settings.delay * 1000, start), end);
  review = { list, start, end, pos, playing: false, speed: 1, last: now };
  scrub.max = String(Math.max(1, Math.round(end - start)));
  scrub.value = String(pos - start);
  $("buffering").hidden = true;
  $("controls").hidden = true;
  $("review-bar").hidden = false;
  $("badge").classList.add("paused");
  setSpeed(1);
  setPlaying(false);
  updateBadge();
}

function exitReview() {
  if (!review) return;
  review = null;
  shown = null;
  $("controls").hidden = false;
  $("review-bar").hidden = true;
  $("badge").classList.remove("paused");
  updateBadge();
}

function tickReview(now) {
  const dt = now - review.last;
  review.last = now;
  if (review.playing && !scrubbing) {
    review.pos += dt * review.speed;
    if (review.pos >= review.end) {
      review.pos = review.end;
      setPlaying(false);
    }
  }
  display(review.list[Math.max(0, frameAt(review.list, review.pos))]);
  if (!scrubbing) scrub.value = String(review.pos - review.start);
  $("review-time").textContent = `${seconds(review.pos - review.start)} / ${seconds(review.end - review.start)}`;
}

function setPlaying(playing) {
  if (!review) return;
  if (playing && review.pos >= review.end) review.pos = review.start;
  review.playing = playing;
  review.last = performance.now();
  $("play-icon").innerHTML = playing ? '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
  $("play-btn").setAttribute("aria-label", playing ? "Pause" : "Lecture");
}

function setSpeed(speed) {
  if (review) review.speed = speed;
  document.querySelectorAll("[data-speed]").forEach((b) => b.classList.toggle("active", Number(b.dataset.speed) === speed));
}

function step(dir) {
  if (!review) return;
  setPlaying(false);
  const i = Math.max(0, frameAt(review.list, review.pos));
  const j = Math.min(review.list.length - 1, Math.max(0, i + dir));
  review.pos = review.list[j].t;
}

function updateBadge() {
  let text = `Différé ${settings.delay} s`;
  if (review) text = "Pause";
  else if (autoReplay) text = `Replay ${speedLabel(settings.replaySpeed)}`;
  else if (settings.auto) text = "Auto · direct";
  $("badge-text").textContent = text;
  $("badge").classList.toggle("replay", Boolean(autoReplay && !review));
}

function speedLabel(speed) {
  return speed === 1 ? "1×" : speed === 0.5 ? "½×" : "¼×";
}

function setDelay(value) {
  settings.delay = clampDelay(value);
  store("delay", settings.delay);
  $("delay-value").textContent = `${settings.delay} s`;
  $("delay-out").textContent = `${settings.delay} s`;
  $("delay-range").value = String(settings.delay);
  $("delay-minus").disabled = settings.delay <= MIN_DELAY;
  $("delay-plus").disabled = settings.delay >= MAX_DELAY;
  updateBadge();
}

function cameraFacing() {
  const track = stream?.getVideoTracks()[0];
  const mode = track?.getSettings().facingMode;
  if (mode) return mode === "environment" ? "environment" : "user";
  return /back|rear|arrière|environment/i.test(track?.label ?? "") ? "environment" : "user";
}

function applyMirror() {
  settings.mirror = settings.mirrorFor[cameraFacing()];
  $("mirror-check").checked = settings.mirror;
  live.classList.toggle("mirror", settings.mirror);
  shown = null;
}

function applyLive() {
  live.classList.toggle("off", !settings.showLive);
}

async function getStream() {
  const [w, h] = QUALITIES[settings.quality];
  const video = { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: settings.fps } };
  if (settings.deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...video, deviceId: { exact: settings.deviceId } } });
    } catch {
      settings.deviceId = "";
      store("deviceId", "");
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: false, video: { ...video, facingMode: { ideal: "user" } } });
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error("insecure"), { name: "InsecureContext" });
  }
  stopCamera();
  exitReview();
  const next = await getStream();
  resetBuffer();
  stream = next;
  live.srcObject = next;
  await live.play();
  applyMirror();
  await listCameras();
}

function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

async function listCameras() {
  const select = $("camera-select");
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
  const current = stream?.getVideoTracks()[0]?.getSettings().deviceId;
  select.replaceChildren(...devices.map((d, i) => new Option(d.label || `Caméra ${i + 1}`, d.deviceId, false, d.deviceId === current)));
  select.disabled = devices.length < 2;
}

async function keepAwake() {
  if (!("wakeLock" in navigator) || document.visibilityState !== "visible") return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

function errorMessage(err) {
  switch (err?.name) {
    case "InsecureContext":
      return "La caméra n'est accessible qu'en HTTPS. Ouvrez l'application depuis une adresse https://.";
    case "NotAllowedError":
      return "L'accès à la caméra a été refusé. Autorisez-le dans les réglages du navigateur, puis réessayez.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "Aucune caméra disponible n'a été trouvée.";
    case "NotReadableError":
      return "La caméra est déjà utilisée par une autre application.";
    default:
      return `Impossible de démarrer la caméra : ${err?.message || err}`;
  }
}

async function start() {
  const button = $("start-btn");
  const error = $("start-error");
  error.hidden = true;
  button.disabled = true;
  try {
    await startCamera();
    started = true;
    $("start").hidden = true;
    keepAwake();
  } catch (err) {
    error.textContent = errorMessage(err);
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function restartCamera() {
  try {
    await startCamera();
  } catch (err) {
    stopCamera();
    $("start-error").textContent = errorMessage(err);
    $("start-error").hidden = false;
    $("start").hidden = false;
  }
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

$("start-btn").addEventListener("click", start);
$("delay-minus").addEventListener("click", () => setDelay(settings.delay - 1));
$("delay-plus").addEventListener("click", () => setDelay(settings.delay + 1));
$("delay-value").addEventListener("click", () => dialog.showModal());
$("settings-btn").addEventListener("click", () => dialog.showModal());
$("review-btn").addEventListener("click", enterReview);
$("resume-btn").addEventListener("click", exitReview);
$("play-btn").addEventListener("click", () => setPlaying(!review?.playing));
$("step-back").addEventListener("click", () => step(-1));
$("step-fwd").addEventListener("click", () => step(1));
document.querySelectorAll("[data-speed]").forEach((b) => b.addEventListener("click", () => setSpeed(Number(b.dataset.speed))));

if (document.documentElement.requestFullscreen) $("fullscreen-btn").addEventListener("click", toggleFullscreen);
else $("fullscreen-btn").hidden = true;

scrub.addEventListener("pointerdown", () => {
  scrubbing = true;
  setPlaying(false);
});
scrub.addEventListener("input", () => {
  if (!review) return;
  scrubbing = true;
  review.pos = review.start + Number(scrub.value);
});
scrub.addEventListener("change", () => {
  scrubbing = false;
});

view.addEventListener("click", () => {
  if (!review) document.body.classList.toggle("clean");
});

live.addEventListener("click", () => {
  settings.showLive = false;
  store("showLive", "0");
  $("live-check").checked = false;
  applyLive();
});

$("delay-range").addEventListener("input", (e) => setDelay(e.target.value));
$("camera-select").addEventListener("change", (e) => {
  settings.deviceId = e.target.value;
  store("deviceId", settings.deviceId);
  restartCamera();
});
$("quality-select").addEventListener("change", (e) => {
  settings.quality = e.target.value;
  store("quality", settings.quality);
  restartCamera();
});
$("fps-select").addEventListener("change", (e) => {
  settings.fps = Number(e.target.value);
  store("fps", settings.fps);
  restartCamera();
});
$("mirror-check").addEventListener("change", (e) => {
  const facing = cameraFacing();
  settings.mirrorFor[facing] = e.target.checked;
  store(`mirror:${facing}`, e.target.checked ? 1 : 0);
  applyMirror();
});
$("auto-check").addEventListener("change", (e) => setAuto(e.target.checked));
$("skeleton-check").addEventListener("change", (e) => setSkeleton(e.target.checked));
$("replay-speed-select").addEventListener("change", (e) => {
  settings.replaySpeed = Number(e.target.value);
  store("replaySpeed", settings.replaySpeed);
  updateBadge();
});
$("live-check").addEventListener("change", (e) => {
  settings.showLive = e.target.checked;
  store("showLive", settings.showLive ? 1 : 0);
  applyLive();
});

document.addEventListener("keydown", (e) => {
  if (!started || dialog.open) return;
  if (e.key === " ") {
    e.preventDefault();
    if (review) setPlaying(!review.playing);
    else enterReview();
  } else if (e.key === "Escape" || e.key === "Enter") {
    exitReview();
  } else if (e.key === "ArrowLeft") {
    step(-1);
  } else if (e.key === "ArrowRight") {
    step(1);
  } else if (e.key === "+" || e.key === "ArrowUp") {
    setDelay(settings.delay + 1);
  } else if (e.key === "-" || e.key === "ArrowDown") {
    setDelay(settings.delay - 1);
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    hiddenAt = performance.now();
    return;
  }
  if (!started) return;
  keepAwake();
  const track = stream?.getVideoTracks()[0];
  if (!track || track.readyState === "ended") restartCamera();
  else if (performance.now() - hiddenAt > 1000) resetBuffer();
});

window.addEventListener("resize", resize);

$("quality-select").value = settings.quality;
$("fps-select").value = String(settings.fps);
$("live-check").checked = settings.showLive;
setDelay(settings.delay);
applyMirror();
applyLive();
resize();
$("skeleton-check").checked = settings.skeleton;
$("replay-speed-select").value = String(settings.replaySpeed);
setAuto(settings.auto);
requestAnimationFrame(tick);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

navigator.permissions
  ?.query({ name: "camera" })
  .then((p) => {
    if (p.state === "granted" && !started) start();
  })
  .catch(() => {});
