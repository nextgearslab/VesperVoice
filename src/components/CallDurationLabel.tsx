import { memo } from 'react';
import { useCallDurationSeconds } from '../utils/callDurationStore';
import { formatCallDuration } from '../utils/captions';

interface CallDurationLabelProps {
  format?: (seconds: number) => string;
  className?: string;
  testId?: string;
}

/**
 * Tiny leaf component isolated to 1Hz `callDurationStore` ticks so call duration
 * updates never re-render App.tsx, VoiceStage, LiveCaptions, or open modals.
 */
export const CallDurationLabel = memo(function CallDurationLabel({
  format = formatCallDuration,
  className = 'font-mono tabular-nums',
  testId,
}: CallDurationLabelProps) {
  const seconds = useCallDurationSeconds();
  return (
    <span data-testid={testId} className={className}>
      {format(seconds)}
    </span>
  );
});
