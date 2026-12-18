import { useEffect, useRef } from 'react';

interface SnowfallOverlayProps {
  enabled: boolean;
}

interface Snowflake {
  x: number;
  y: number;
  radius: number;
  speedY: number;
  driftX: number;
  phase: number;
  swayFreq: number;
  swayAmp: number;
  opacity: number;
}

function createFlake(width: number, height: number, randomY: boolean): Snowflake {
  const depth = Math.random(); // 0 = far/tiny, 1 = near/soft
  return {
    x: Math.random() * Math.max(1, width),
    y: randomY ? Math.random() * Math.max(1, height) : -8 - Math.random() * 24,
    radius: 0.9 + depth * 1.9,
    speedY: 14 + depth * 28,
    driftX: (Math.random() - 0.5) * 10,
    phase: Math.random() * Math.PI * 2,
    swayFreq: 0.45 + Math.random() * 0.8,
    swayAmp: 6 + depth * 14,
    opacity: 0.14 + depth * 0.34,
  };
}

function computeFlakeCount(width: number, height: number): number {
  const area = Math.max(1, width * height);
  // Keep particle count light & smooth on both mobile PWA and large desktop displays
  return Math.max(26, Math.min(64, Math.round(area / 26_000)));
}

export function SnowfallOverlay({ enabled }: SnowfallOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = Boolean(motionQuery?.matches);

    let width = 0;
    let height = 0;
    let dpr = 1;
    let flakes: Snowflake[] = [];
    let rafId: number | null = null;
    let lastTimeMs = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      const rect = parent ? parent.getBoundingClientRect() : canvas.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const targetCount = computeFlakeCount(width, height);
      if (flakes.length === 0) {
        flakes = Array.from({ length: targetCount }, () => createFlake(width, height, true));
      } else if (flakes.length < targetCount) {
        while (flakes.length < targetCount) {
          flakes.push(createFlake(width, height, true));
        }
      } else if (flakes.length > targetCount) {
        flakes.length = targetCount;
      }
    };

    const drawFrame = (elapsedSec: number, dtSec: number) => {
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < flakes.length; i += 1) {
        const flake = flakes[i];
        if (dtSec > 0) {
          flake.y += flake.speedY * dtSec;
          flake.x +=
            (flake.driftX + Math.sin(elapsedSec * flake.swayFreq + flake.phase) * flake.swayAmp) *
            dtSec;

          if (flake.y - flake.radius > height + 6) {
            flake.y = -flake.radius - 4 - Math.random() * 16;
            flake.x = Math.random() * width;
          }
          if (flake.x < -12) {
            flake.x = width + 10;
          } else if (flake.x > width + 12) {
            flake.x = -10;
          }
        }

        ctx.beginPath();
        ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(224, 238, 255, ${flake.opacity.toFixed(3)})`;
        ctx.fill();
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (nowMs: number) => {
      if (document.hidden || reducedMotion) {
        rafId = null;
        return;
      }
      const dtSec = lastTimeMs > 0 ? Math.min(0.06, Math.max(0, (nowMs - lastTimeMs) / 1000)) : 0.016;
      lastTimeMs = nowMs;
      drawFrame(nowMs / 1000, dtSec);
      rafId = window.requestAnimationFrame(tick);
    };

    const startOrRender = () => {
      stopLoop();
      if (document.hidden) return;
      if (reducedMotion) {
        drawFrame(0, 0);
        return;
      }
      lastTimeMs = 0;
      rafId = window.requestAnimationFrame(tick);
    };

    resize();
    startOrRender();

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startOrRender();
      }
    };

    const handleReducedMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      startOrRender();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    motionQuery?.addEventListener?.('change', handleReducedMotionChange);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
      resizeObserver = new ResizeObserver(() => {
        resize();
        if (reducedMotion && !document.hidden) {
          drawFrame(0, 0);
        }
      });
      resizeObserver.observe(canvas.parentElement);
    } else {
      window.addEventListener('resize', resize);
    }

    return () => {
      stopLoop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      motionQuery?.removeEventListener?.('change', handleReducedMotionChange);
      if (resizeObserver) {
        resizeObserver.disconnect();
      } else {
        window.removeEventListener('resize', resize);
      }
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="snowfall-overlay"
      className="pointer-events-none absolute inset-0 z-[15] h-full w-full select-none"
    />
  );
}
