export const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";

const WASM_PATH = new URL("./vendor/mediapipe/wasm", import.meta.url).href;
const FACE = [0, 2, 5, 7, 8];
const MIN_VISIBILITY = 0.5;

export async function createPoseDetector(delegate = "GPU") {
  const { FilesetResolver, PoseLandmarker } = await import("./vendor/mediapipe/vision_bundle.mjs");
  const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
  const options = (target) => ({
    baseOptions: { modelAssetPath: MODEL_URL, delegate: target },
    runningMode: "VIDEO",
    numPoses: 1,
  });
  let landmarker;
  let used = delegate;
  try {
    landmarker = await PoseLandmarker.createFromOptions(fileset, options(delegate));
  } catch (err) {
    if (delegate === "CPU") throw err;
    used = "CPU";
    landmarker = await PoseLandmarker.createFromOptions(fileset, options("CPU"));
  }
  const connections = PoseLandmarker.POSE_CONNECTIONS.filter(({ start, end }) => start > 10 && end > 10);
  return { landmarker, connections, delegate: used };
}

export function compactPose(landmarks) {
  return landmarks.map((p) => [p.x, p.y, p.visibility ?? 1]);
}

export function headYaw(pose) {
  const nose = pose[0];
  const leftEar = pose[7];
  const rightEar = pose[8];
  if (nose[2] < MIN_VISIBILITY || (pose[2][2] < MIN_VISIBILITY && pose[5][2] < MIN_VISIBILITY)) return null;
  const span = rightEar[0] - leftEar[0];
  const ratio = Math.abs(span) < 1e-4 ? Infinity : (nose[0] - leftEar[0]) / span;
  return Math.min(90, Math.abs(ratio - 0.5) * 180);
}

export function drawPose(ctx, pose, connections, x, y, w, h, scale) {
  const px = (p) => x + p[0] * w;
  const py = (p) => y + p[1] * h;
  const side = (i) => (i % 2 ? "#ffcc29" : "#4cc9f0");
  ctx.lineCap = "round";
  ctx.lineWidth = 4 * scale;
  for (const { start, end } of connections) {
    const a = pose[start];
    const b = pose[end];
    if (a[2] < MIN_VISIBILITY || b[2] < MIN_VISIBILITY) continue;
    ctx.strokeStyle = start % 2 === end % 2 ? side(start) : "rgba(255,255,255,0.9)";
    ctx.beginPath();
    ctx.moveTo(px(a), py(a));
    ctx.lineTo(px(b), py(b));
    ctx.stroke();
  }
  for (let i = 0; i < pose.length; i++) {
    const p = pose[i];
    if (p[2] < MIN_VISIBILITY || (i <= 10 && !FACE.includes(i))) continue;
    ctx.fillStyle = i === 0 ? "#ffffff" : side(i);
    ctx.beginPath();
    ctx.arc(px(p), py(p), (i <= 10 ? 4 : 5) * scale, 0, Math.PI * 2);
    ctx.fill();
  }
}
