import {
  Bot,
  Brain,
  Cat,
  Coffee,
  Compass,
  Crown,
  Flame,
  Gamepad2,
  Ghost,
  Headphones,
  Heart,
  Moon,
  Music,
  Rocket,
  Shield,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { PersonaAvatarIconId } from '../utils/personaAvatar';
import { hexToRgba } from '../utils/visualizerMath';

export const PERSONA_ICON_COMPONENTS: Record<PersonaAvatarIconId, LucideIcon> = {
  sparkles: Sparkles,
  flame: Flame,
  headphones: Headphones,
  terminal: Terminal,
  'gamepad-2': Gamepad2,
  coffee: Coffee,
  moon: Moon,
  zap: Zap,
  brain: Brain,
  ghost: Ghost,
  music: Music,
  shield: Shield,
  crown: Crown,
  compass: Compass,
  heart: Heart,
  bot: Bot,
  cat: Cat,
  rocket: Rocket,
};

export type PersonaAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface PersonaAvatarProps {
  name: string;
  avatarColor: string;
  avatarIcon?: PersonaAvatarIconId | null;
  avatarImageUrl?: string | null;
  size?: PersonaAvatarSize;
  showRing?: boolean;
  className?: string;
}

const SIZE_STYLES: Record<
  PersonaAvatarSize,
  { container: string; text: string; icon: string }
> = {
  xs: { container: 'h-[18px] w-[18px]', text: 'text-[10px] leading-none', icon: 'h-2.5 w-2.5' },
  sm: { container: 'h-9 w-9', text: 'text-sm', icon: 'h-4 w-4' },
  md: { container: 'h-11 w-11', text: 'text-base', icon: 'h-5 w-5' },
  lg: { container: 'h-14 w-14', text: 'text-lg', icon: 'h-6 w-6' },
  xl: { container: 'h-[68px] w-[68px]', text: 'text-2xl', icon: 'h-7 w-7' },
};

export function PersonaAvatar({
  name,
  avatarColor,
  avatarIcon = null,
  avatarImageUrl = null,
  size = 'sm',
  showRing = true,
  className = '',
}: PersonaAvatarProps) {
  const styles = SIZE_STYLES[size];
  const initial = (name.trim()[0] || '?').toUpperCase();
  const IconComponent = avatarIcon ? PERSONA_ICON_COMPONENTS[avatarIcon] : null;
  const ringShadow = showRing
    ? size === 'xs'
      ? `0 0 0 1px ${hexToRgba(avatarColor, 0.55)}`
      : `0 0 0 1.5px ${hexToRgba(avatarColor, 0.55)}, 0 4px 12px ${hexToRgba(avatarColor, 0.18)}`
    : undefined;

  if (avatarImageUrl) {
    return (
      <div
        className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#1E1F22] ${styles.container} ${className}`}
        style={{ boxShadow: ringShadow }}
      >
        <img
          src={avatarImageUrl}
          alt={name ? `${name} avatar` : 'Persona avatar'}
          className="h-full w-full object-cover"
          draggable={false}
        />
      </div>
    );
  }

  return (
    <div
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold tracking-tight text-white select-none ${styles.container} ${styles.text} ${className}`}
      style={{
        background: `radial-gradient(circle at 30% 25%, ${hexToRgba('#FFFFFF', 0.22)}, transparent 62%), linear-gradient(145deg, ${avatarColor}, ${hexToRgba(avatarColor, 0.78)})`,
        boxShadow: ringShadow,
      }}
    >
      {IconComponent ? (
        <IconComponent className={styles.icon} strokeWidth={2.1} aria-hidden="true" />
      ) : (
        <span>{initial}</span>
      )}
    </div>
  );
}
