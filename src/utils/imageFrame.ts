import {
  buildDisplayMediaOptions,
  buildFallbackDisplayMediaOptions,
} from './screenAudio';

export const MAX_VISION_DIMENSION = 768;
export const VISION_JPEG_QUALITY = 0.75;
export const THUMBNAIL_MAX_DIMENSION = 180;
export const WATCH_SCREEN_INTERVAL_MS = 8000; // 0.125 FPS (1 frame every 8 seconds)

export const VISION_ZOOM_MIN = 1;
export const VISION_ZOOM_MAX = 4;
export const VISION_ZOOM_STEP = 0.25;
export const VISION_ZOOM_PRESETS = [1, 1.5, 2] as const;

export interface VisionPanOffset {
  x: number;
  y: number;
}

export function clampVisionZoom(scale: number): number {
  if (!Number.isFinite(scale)) return VISION_ZOOM_MIN;
  const clamped = Math.max(VISION_ZOOM_MIN, Math.min(VISION_ZOOM_MAX, scale));
  return Math.round(clamped * 100) / 100;
}

export function stepVisionZoom(
  current: number,
  direction: 'in' | 'out',
  step = VISION_ZOOM_STEP
): number {
  const safeCurrent = clampVisionZoom(current);
  const safeStep = Number.isFinite(step) && step > 0 ? step : VISION_ZOOM_STEP;
  return clampVisionZoom(direction === 'in' ? safeCurrent + safeStep : safeCurrent - safeStep);
}

/**
 * Clamps pan offsets relative to the fitted lightbox viewport so zoomed media
 * stays reachable and automatically centers when zoomed back to Fit (1x).
 */
export function clampVisionPan(
  pan: VisionPanOffset,
  scale: number,
  viewport: { width: number; height: number }
): VisionPanOffset {
  const safeScale = clampVisionZoom(scale);
  if (
    safeScale <= VISION_ZOOM_MIN ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return { x: 0, y: 0 };
  }
  const maxX = ((safeScale - 1) * viewport.width) / 2;
  const maxY = ((safeScale - 1) * viewport.height) / 2;
  const x = Number.isFinite(pan.x) ? Math.max(-maxX, Math.min(maxX, pan.x)) : 0;
  const y = Number.isFinite(pan.y) ? Math.max(-maxY, Math.min(maxY, pan.y)) : 0;
  return { x, y };
}

export function formatVisionZoomPercent(scale: number): string {
  return `${Math.round(clampVisionZoom(scale) * 100)}%`;
}

export type VisionWatchSource = 'screen' | 'camera';
export type CameraFacingMode = 'user' | 'environment';

export interface ScaledDimensions {
  width: number;
  height: number;
}

export interface CapturedVisionFrame {
  base64: string;
  dataUrl: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
  byteSize: number;
}

export interface TransmittedVisionFrame {
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
  sentAt: number;
  seq: number;
}

/**
 * Estimates exact decoded byte size from a base64 string (or data URL).
 */
export function estimateBase64ByteSize(base64OrDataUrl: string): number {
  if (!base64OrDataUrl) return 0;
  const commaIdx = base64OrDataUrl.indexOf(',');
  const raw = (commaIdx >= 0 ? base64OrDataUrl.slice(commaIdx + 1) : base64OrDataUrl).replace(
    /\s+/g,
    ''
  );
  if (!raw) return 0;
  let padding = 0;
  if (raw.endsWith('==')) {
    padding = 2;
  } else if (raw.endsWith('=')) {
    padding = 1;
  }
  return Math.max(0, Math.floor((raw.length * 3) / 4) - padding);
}

/**
 * Formats byte size into a compact KB readout (e.g. "42.5 KB", "118 KB").
 */
export function formatByteSizeKb(byteSize: number): string {
  const safe = Number.isFinite(byteSize) && byteSize > 0 ? byteSize : 0;
  const kb = safe / 1024;
  if (kb >= 100) {
    return `${Math.round(kb)} KB`;
  }
  return `${kb.toFixed(1)} KB`;
}

/**
 * Builds MediaTrackConstraints for desktop/mobile camera sharing with front/rear facingMode.
 */
export function buildCameraTrackConstraints(
  facingMode: CameraFacingMode = 'user'
): MediaTrackConstraints {
  return {
    facingMode: { ideal: facingMode },
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 15, max: 30 },
  };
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
  const base64 = stripDataUrlPrefix(full.dataUrl);
  return {
    base64,
    dataUrl: full.dataUrl,
    thumbnailDataUrl: thumb.dataUrl,
    width: full.width,
    height: full.height,
    byteSize: estimateBase64ByteSize(base64),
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

interface WatchRuntimeOptions {
  onFrame: (frame: CapturedVisionFrame, isFirstFrame: boolean) => void;
  onStopped: () => void;
  onAudioTrackEnded?: () => void;
  intervalMs: number;
  quality: number;
  includeAudio: boolean;
}

/**
 * Configurable Screen/Camera Watch controller: defaults to 1 scaled 768px JPEG frame every 8s
 * (0.125 FPS for Live 1), or 1 FPS (1000ms, quality 0.7) when configured for Duplex 1.
 */
export class ScreenWatchController {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private intervalId: number | null = null;
  private onStoppedCallback: (() => void) | null = null;
  private source: VisionWatchSource | null = null;
  private facingMode: CameraFacingMode = 'user';
  private activeOptions: WatchRuntimeOptions | null = null;

  private async acquireStream(
    source: VisionWatchSource,
    facingMode: CameraFacingMode,
    includeAudio = false
  ): Promise<MediaStream> {
    if (source === 'camera') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Camera capture is not supported in this browser.');
      }
      return navigator.mediaDevices.getUserMedia({
        video: buildCameraTrackConstraints(facingMode),
        audio: false,
      });
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('Screen capture is not supported in this browser.');
    }

    const displayOptions = buildDisplayMediaOptions(includeAudio);
    try {
      return await navigator.mediaDevices.getDisplayMedia(displayOptions);
    } catch (err) {
      // Retry once with standard { video, audio: true } ONLY if browser rejects Chromium-specific constraints
      const isConstraintRejection =
        includeAudio &&
        (err instanceof TypeError ||
          (err instanceof DOMException && err.name === 'OverconstrainedError'));
      if (isConstraintRejection) {
        return navigator.mediaDevices.getDisplayMedia(buildFallbackDisplayMediaOptions());
      }
      throw err;
    }
  }

  private clearActiveMediaOnly(): void {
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
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
      }
      stopStreamTracks(this.stream);
      this.stream = null;
    }
  }

  private async bindStreamAndCapture(
    stream: MediaStream,
    source: VisionWatchSource,
    facingMode: CameraFacingMode,
    runtime: WatchRuntimeOptions,
    emitAsFirstFrame: boolean
  ): Promise<void> {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    this.stream = stream;
    this.video = video;
    this.source = source;
    this.facingMode = facingMode;
    this.onStoppedCallback = runtime.onStopped;
    this.activeOptions = runtime;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        if (this.stream === stream) {
          this.stop();
        }
      };
    }

    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.onended = () => {
        if (
          this.stream === stream &&
          stream.getVideoTracks().some((track) => track.readyState === 'live')
        ) {
          runtime.onAudioTrackEnded?.();
        }
      };
    }

    try {
      await video.play();
      await waitForVideoReady(video);
      const firstFrame = encodeSourceToVisionFrame(
        video,
        video.videoWidth,
        video.videoHeight,
        runtime.quality
      );
      runtime.onFrame(firstFrame, emitAsFirstFrame);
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
          runtime.quality
        );
        runtime.onFrame(frame, false);
      } catch {
        // Ignore transient frame draw errors
      }
    }, runtime.intervalMs);
  }

  async start(options: {
    onFrame: (frame: CapturedVisionFrame, isFirstFrame: boolean) => void;
    onStopped: () => void;
    onAudioTrackEnded?: () => void;
    intervalMs?: number;
    quality?: number;
    source?: VisionWatchSource;
    facingMode?: CameraFacingMode;
    includeAudio?: boolean;
  }): Promise<void> {
    this.stop();

    const source: VisionWatchSource = options.source ?? 'screen';
    const facingMode: CameraFacingMode = options.facingMode ?? this.facingMode;
    const includeAudio = source === 'screen' && Boolean(options.includeAudio);
    const intervalMs =
      typeof options.intervalMs === 'number' && options.intervalMs >= 250
        ? options.intervalMs
        : WATCH_SCREEN_INTERVAL_MS;
    const quality =
      typeof options.quality === 'number' && options.quality > 0 && options.quality <= 1
        ? options.quality
        : VISION_JPEG_QUALITY;

    const stream = await this.acquireStream(source, facingMode, includeAudio);
    await this.bindStreamAndCapture(
      stream,
      source,
      facingMode,
      {
        onFrame: options.onFrame,
        onStopped: options.onStopped,
        onAudioTrackEnded: options.onAudioTrackEnded,
        intervalMs,
        quality,
        includeAudio,
      },
      true
    );
  }

  /**
   * Acquires a new screen/window stream first; if the user cancels the picker,
   * the existing screen share (and any attached audio track) continues uninterrupted.
   */
  async switchScreen(includeAudioOverride?: boolean): Promise<void> {
    if (this.source !== 'screen' || !this.activeOptions) {
      return;
    }
    const runtime = this.activeOptions;
    const nextIncludeAudio =
      includeAudioOverride !== undefined ? Boolean(includeAudioOverride) : runtime.includeAudio;
    const nextStream = await this.acquireStream('screen', this.facingMode, nextIncludeAudio);
    this.clearActiveMediaOnly();
    await this.bindStreamAndCapture(
      nextStream,
      'screen',
      this.facingMode,
      { ...runtime, includeAudio: nextIncludeAudio },
      false
    );
  }

  /**
   * Flips between front ('user') and rear ('environment') camera.
   * Stops the active camera track before opening the opposite lens to avoid mobile hardware locks.
   */
  async flipCamera(nextFacingMode?: CameraFacingMode): Promise<CameraFacingMode> {
    if (this.source !== 'camera' || !this.activeOptions) {
      return this.facingMode;
    }
    const prevFacing = this.facingMode;
    const targetFacing: CameraFacingMode =
      nextFacingMode ?? (prevFacing === 'user' ? 'environment' : 'user');
    const runtime = this.activeOptions;

    this.clearActiveMediaOnly();
    try {
      const nextStream = await this.acquireStream('camera', targetFacing);
      await this.bindStreamAndCapture(nextStream, 'camera', targetFacing, runtime, false);
      return targetFacing;
    } catch (err) {
      // Attempt to restore previous camera if flip failed (e.g. single-camera device)
      try {
        const fallbackStream = await this.acquireStream('camera', prevFacing);
        await this.bindStreamAndCapture(fallbackStream, 'camera', prevFacing, runtime, false);
      } catch {
        this.stop();
      }
      throw err;
    }
  }

  isWatching(): boolean {
    return this.stream !== null;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  getSource(): VisionWatchSource | null {
    return this.stream ? this.source : null;
  }

  getFacingMode(): CameraFacingMode {
    return this.facingMode;
  }

  getTrackLabel(): string {
    return this.stream?.getVideoTracks()[0]?.label?.trim() || '';
  }

  getAudioTrack(): MediaStreamTrack | null {
    const tracks = this.stream?.getAudioTracks() ?? [];
    return tracks.find((track) => track.readyState === 'live') ?? null;
  }

  hasAudioTrack(): boolean {
    return this.getAudioTrack() !== null;
  }

  stop(): void {
    const hadStream = this.stream !== null;
    this.clearActiveMediaOnly();
    this.source = null;
    this.activeOptions = null;

    const cb = this.onStoppedCallback;
    this.onStoppedCallback = null;
    if (hadStream && cb) {
      cb();
    }
  }
}
