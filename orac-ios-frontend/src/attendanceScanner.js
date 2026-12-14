// Camera frames are decoded on the device. Only recognized attendance codes reach the caller.
import jsQR from "jsqr";
import { acceptScannedPayload } from "./attendanceModel.js";

function cameraDecoder(env, video) {
  let detector;
  try {
    if (typeof env.BarcodeDetector === "function") {
      detector = new env.BarcodeDetector({ formats: ["qr_code"] });
    }
  } catch {
    // Some browsers expose the API without offering QR decoding.
  }

  let canvas;
  let context;
  return async () => {
    if (detector) {
      try {
        return (await detector.detect(video))[0]?.rawValue;
      } catch (error) {
        // The stream may still be opening. Retry the native reader on the next frame.
        if (error?.name === "InvalidStateError") return undefined;
        detector = null;
      }
    }

    if (!video.videoWidth || !video.videoHeight) return undefined;
    if (!context) {
      canvas = env.document.createElement("canvas");
      context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Cannot read a camera frame.");
    }
    const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.drawImage(video, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    return jsQR(data, width, height, { inversionAttempts: "dontInvert" })?.data;
  };
}

export async function startBadgeScan({ video, onToken, onUnreadable, onError, acceptPayload = acceptScannedPayload, env = globalThis }) {
  const read = cameraDecoder(env, video);
  const stream = await env.navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  let stopped = false;
  let timer = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) env.clearTimeout(timer);
    for (const track of stream.getTracks()) track.stop();
    if (video.srcObject === stream) {
      video.pause?.();
      video.srcObject = null;
    }
  };

  video.srcObject = stream;
  video.setAttribute?.("playsinline", "true");
  try { await video.play?.(); } catch (error) { stop(); throw error; }

  const tick = async () => {
    if (stopped) return;
    try {
      const raw = await read();
      if (stopped) return;
      if (raw) {
        const accepted = acceptPayload(raw);
        if (accepted.ok) { stop(); onToken(accepted.token); return; }
        onUnreadable?.();
      }
    } catch (error) {
      if (!stopped) {
        stop();
        onError?.(error);
      }
    }
    if (!stopped) timer = env.setTimeout(tick, 250);
  };
  timer = env.setTimeout(tick, 250);
  return stop;
}

export function scanFailureMessage(error) {
  const name = error?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Camera access was not allowed. Allow camera access in your browser or enter the code manually.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found. Enter the badge code manually instead.";
  if (name === "NotReadableError") return "The camera may be in use. Close other camera apps or enter the code manually.";
  return "The camera could not scan. Enter the badge code manually instead.";
}
