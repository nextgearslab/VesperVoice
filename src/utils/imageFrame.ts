export const MAX_VISION_DIMENSION = 768;
export const VISION_JPEG_QUALITY = 0.75;
export const THUMBNAIL_MAX_DIMENSION = 180;
export const WATCH_SCREEN_INTERVAL_MS = 8000; // 0.125 FPS (1 frame every 8 seconds)

export interface ScaledDimensions {
  width: number;
  height: number;
}

export interface CapturedVisionFrame {
  base64: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
}

/**
 * Scales width/height proportionally so the longest edge never exceeds maxDimension,
 * while never upscaling images smaller than maxDimension.
 */
export function computeScaledDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxDimension = MAX_VISION_DIMENSION
): ScaledDimensions {
  const safeW = Math.max(1, Math.round(sourceWidth));
  const safeH = Math.max(1, Math.round(sourceHeight));
  const maxEdge = Math.max(safeW, safeH);
  if (maxEdge <= maxDimension) {
    return { width: safeW, height: safeH };
  }
  const scale = maxDimension / maxEdge;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

function drawScaledJpegDataUrl(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
  quality: number
): { dataUrl: string; width: number; height: number } {
  const { width, height } = computeScaledDimensions(srcWidth, srcHeight, maxDimension);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable.');
  }
  ctx.drawImage(source, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, width, height };
}

function stripDataUrlPrefix(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

function encodeSourceToVisionFrame(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  quality = VISION_JPEG_QUALITY
): CapturedVisionFrame {
  const full = drawScaledJpegDataUrl(
    source,
    srcWidth,
    srcHeight,
    MAX_VISION_DIMENSION,
    quality
  );
  const thumb = drawScaledJpegDataUrl(source, srcWidth, srcHeight, THUMBNAIL_MAX_DIMENSION, 0.65);
  return {
    base64: stripDataUrlPrefix(full.dataUrl),
    thumbnailDataUrl: thumb.dataUrl,
    width: full.width,
    height: full.height,
  };
}

/**
 * Converts a pasted or uploaded image File/Blob into a 768px max-edge JPEG frame
 * plus a compact thumbnail data URL for Live Captions.
 */
export async function imageBlobToVisionFrame(blob: Blob): Promise<CapturedVisionFrame> {
  if (!blob.type.startsWith('image/')) {
    throw new Error('Selected file is not an image.');
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image.'));
      el.src = objectUrl;
    });
    return encodeSourceToVisionFrame(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function waitForVideoReady(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      reject(new Error('Timed out waiting for screen video frame.'));
    }, 5000);
    const onReady = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        window.clearTimeout(timeout);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('playing', onReady);
        resolve();
      }
    };
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('playing', onReady);
  });
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore stop errors
    }
  }
}

/**
 * Prompts getDisplayMedia, grabs 1 single 768px JPEG frame, and IMMEDIATELY stops
 * the screen capture track for zero ongoing token burn.
 */
export async function captureSingleScreenFrame(options?: {
  quality?: number;
}): Promise<CapturedVisionFrame> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    throw new Error('Screen capture is not supported in this browser.');
  }

  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 1, max: 5 } },
      audio: false,
    });
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await waitForVideoReady(video);
    const frame = encodeSourceToVisionFrame(
      video,
      video.videoWidth,
      video.videoHeight,
      options?.quality ?? VISION_JPEG_QUALITY
    );
    video.pause();
    video.srcObject = null;
    return frame;
  } finally {
    // CRITICAL: immediately stop screen capture track after 1 single frame
    stopStreamTracks(stream);
  }
}

/**
 * Configurable Screen Watch controller: defaults to 1 scaled 768px JPEG frame every 8s
 * (0.125 FPS for Live 1), or 1 FPS (1000ms, quality 0.7) when configured for Duplex 1.
 */
export class ScreenWatchController {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private intervalId: number | null = null;
  private onStoppedCallback: (() => void) | null = null;

  async start(options: {
    onFrame: (frame: CapturedVisionFrame, isFirstFrame: boolean) => void;
    onStopped: () => void;
    intervalMs?: number;
    quality?: number;
  }): Promise<void> {
    this.stop();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('Screen capture is not supported in this browser.');
    }

    const intervalMs =
      typeof options.intervalMs === 'number' && options.intervalMs >= 250
        ? options.intervalMs
        : WATCH_SCREEN_INTERVAL_MS;
    const quality =
      typeof options.quality === 'number' && options.quality > 0 && options.quality <= 1
        ? options.quality
        : VISION_JPEG_QUALITY;

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 1, max: 5 } },
      audio: false,
    });

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    this.stream = stream;
    this.video = video;
    this.onStoppedCallback = options.onStopped;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        this.stop();
      };
    }

    try {
      await video.play();
      await waitForVideoReady(video);
      const firstFrame = encodeSourceToVisionFrame(
        video,
        video.videoWidth,
        video.videoHeight,
        quality
      );
      options.onFrame(firstFrame, true);
    } catch (err) {
      this.stop();
      throw err;
    }

    this.intervalId = window.setInterval(() => {
      if (!this.video || this.video.videoWidth === 0 || this.video.videoHeight === 0) {
        return;
      }
      try {
        const frame = encodeSourceToVisionFrame(
          this.video,
          this.video.videoWidth,
          this.video.videoHeight,
          quality
        );
        options.onFrame(frame, false);
      } catch {
        // Ignore transient frame draw errors
      }
    }, intervalMs);
  }

  isWatching(): boolean {
    return this.stream !== null;
  }

  stop(): void {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.video) {
      try {
        this.video.pause();
        this.video.srcObject = null;
      } catch {
        // Ignore video teardown errors
      }
      this.video = null;
    }
    const hadStream = this.stream !== null;
    stopStreamTracks(this.stream);
    this.stream = null;

    const cb = this.onStoppedCallback;
    this.onStoppedCallback = null;
    if (hadStream && cb) {
      cb();
    }
  }
}
