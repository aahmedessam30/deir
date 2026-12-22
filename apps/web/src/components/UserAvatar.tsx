// The person's initials in a colored circle (the color is picked in Profile). No name: a person icon.
import { initials } from '../lib/format';
import { Icon } from './icons';

export const AVATAR_COLORS = ['gold', 'lapis', 'faience', 'malachite', 'ochre'] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];

/** Background and text of each avatar color, from the theme's tokens (light and dark). */
export const AVATAR_STYLE: Record<AvatarColor, { background: string; color: string }> = {
  gold: { background: 'var(--gold)', color: 'var(--on-gold)' },
  lapis: { background: 'var(--lapis)', color: 'var(--on-lapis)' },
  faience: { background: 'var(--faience)', color: 'var(--on-faience)' },
  malachite: { background: 'var(--malachite)', color: 'var(--on-malachite)' },
  ochre: { background: 'var(--ochre)', color: 'var(--on-ochre)' },
};

export function avatarColor(v: string | null | undefined): AvatarColor {
  return (AVATAR_COLORS as readonly string[]).includes(v ?? '') ? (v as AvatarColor) : 'gold';
}

export function UserAvatar({ name, color, size = 32 }: { name: string; color?: string | null; size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size / 2.6), ...AVATAR_STYLE[avatarColor(color)] }}
      className="flex flex-none items-center justify-center rounded-full font-semibold"
    >
      {name.trim() ? initials(name) : <Icon name="profile" size={Math.round(size / 2)} />}
    </span>
  );
}
