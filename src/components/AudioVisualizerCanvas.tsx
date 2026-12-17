import { useCallback, useEffect, useRef } from 'react';
import {
  computeMirroredBarLevels,
  hasActiveVisualizerEnergy,
  hexToRgba,
} from '../utils/visualizerMath';

interface AudioVisualizerCanvasProps {
  analyser: AnalyserNode | null;
  active: boolean;
  isAwake: boolean;
  level: number;
  color: string;
  barCount?: number;
  ariaLabel: string;
  testId?: string;
  meterZone?: string;
  className?: string;
}

/**
 * Smooth 60fps <canvas> mirrored waveform/bar visualizer backed by Web Audio AnalyserNode.
 * Automatically decays to a crisp flat baseline and cancels requestAnimationFrame when idle or muted.
 */
export function AudioVisualizerCanvas({
  analyser,
  active,
  isAwake,
  level,
  color,
  barCount = 29,
  ariaLabel,
  testId,
  meterZone,
  className = 'mt-2 h-7 w-full',
}: AudioVisualizerCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const barsRef = useRef<number[]>(new Array<number>(barCount).fill(0));
  const freqBufferRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });

  const latestPropsRef = useRef({
    analyser,
    active,
    isAwake,
    level,
    color,
    barCount,
  });
  latestPropsRef.current = { analyser, active, isAwake, level, color, barCount };

  const drawFrame = useCallback((levels: number[]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const { color: tintColor, active: isActiveNow } = latestPropsRef.current;
    const count = levels.length;
    const midY = height / 2;
    const maxBarHeight = Math.max(4, height - 4);
    const minBarHeight = 2.5;
    const gap = width < 180 ? 2 : 2.5;
    const barWidth = Math.max(2, (width - gap * (count - 1)) / count);
    const radius = Math.min(barWidth / 2, 2);

    // Subtle resting center axis
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.fillRect(0, midY - 0.5, width, 1);

    for (let i = 0; i < count; i += 1) {
      const amp = levels[i] ?? 0;
      const barH = minBarHeight + amp * (maxBarHeight - minBarHeight);
      const x = i * (barWidth + gap);
      const y = midY - barH / 2;

      if (amp > 0.015) {
        const alpha = Math.min(1, 0.44 + amp * 0.56);
        ctx.fillStyle = hexToRgba(tintColor, alpha);
      } else {
        ctx.fillStyle = isActiveNow
          ? hexToRgba(tintColor, 0.22)
          : 'rgba(63, 66, 74, 0.65)';
      }

      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, barWidth, barH, radius);
      } else {
        ctx.rect(x, y, barWidth, barH);
      }
      ctx.fill();
    }

    ctx.restore();
  }, []);

  // Mount-once ResizeObserver so 60fps loop never tears down on audio level updates
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const syncSize = () => {
      const rect = container.getBoundingClientRect();
      sizeRef.current = { width: rect.width, height: rect.height };
      drawFrame(barsRef.current);
    };

    syncSize();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(syncSize);
      resizeObserver.observe(container);
    }

    return () => {
      resizeObserver?.disconnect();
    };
  }, [drawFrame]);

  // Drive 60fps animation only while awake or decaying back to flat resting baseline
  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const stopLoop = () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };

    if (prefersReducedMotion) {
      stopLoop();
      barsRef.current = computeMirroredBarLevels(null, barCount, undefined, {
        attack: 1,
        decay: 1,
        fallbackLevel: active && isAwake ? Math.min(1, latestPropsRef.current.level * 1.4) : 0,
      });
      drawFrame(barsRef.current);
      return;
    }

    const step = () => {
      rafIdRef.current = null;
      const {
        analyser: currentAnalyser,
        active: isActiveNow,
        isAwake: awakeNow,
        level: rmsLevel,
        barCount: count,
      } = latestPropsRef.current;

      if (barsRef.current.length !== count) {
        barsRef.current = new Array<number>(count).fill(0);
      }

      if (isActiveNow && awakeNow && currentAnalyser) {
        const binCount = currentAnalyser.frequencyBinCount;
        if (!freqBufferRef.current || freqBufferRef.current.length !== binCount) {
          freqBufferRef.current = new Uint8Array(new ArrayBuffer(binCount));
        }
        currentAnalyser.getByteFrequencyData(freqBufferRef.current);
        barsRef.current = computeMirroredBarLevels(
          freqBufferRef.current,
          count,
          barsRef.current,
          { attack: 0.58, decay: 0.22, fallbackLevel: rmsLevel }
        );
        drawFrame(barsRef.current);
        rafIdRef.current = window.requestAnimationFrame(step);
        return;
      }

      if (hasActiveVisualizerEnergy(barsRef.current)) {
        barsRef.current = computeMirroredBarLevels(null, count, barsRef.current, {
          attack: 0.4,
          decay: 0.28,
          fallbackLevel: 0,
        });
        drawFrame(barsRef.current);
        if (hasActiveVisualizerEnergy(barsRef.current)) {
          rafIdRef.current = window.requestAnimationFrame(step);
        } else {
          barsRef.current.fill(0);
          drawFrame(barsRef.current);
        }
      } else {
        barsRef.current.fill(0);
        drawFrame(barsRef.current);
      }
    };

    stopLoop();
    if ((active && isAwake && analyser) || hasActiveVisualizerEnergy(barsRef.current)) {
      rafIdRef.current = window.requestAnimationFrame(step);
    } else {
      if (barsRef.current.length !== barCount) {
        barsRef.current = new Array<number>(barCount).fill(0);
      } else {
        barsRef.current.fill(0);
      }
      drawFrame(barsRef.current);
    }

    return stopLoop;
  }, [active, analyser, barCount, color, drawFrame, isAwake]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
      data-meter-zone={meterZone}
      className={`overflow-hidden rounded-lg bg-[#141518]/80 px-1.5 py-0.5 ${className}`}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
