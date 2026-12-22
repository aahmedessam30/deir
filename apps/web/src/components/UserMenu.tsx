// The account button at the bottom of the sidebar, opening upwards: Profile, Settings, Sign out.
import { ChevronUp } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth, useUser } from '../auth/AuthProvider';
import { displayName, ownerLabel, ROLE_LABELS } from '../lib/format';
import { UserAvatar } from './UserAvatar';
import { cn } from '../lib/cn';
import { paths } from '../lib/paths';
import { Icon } from './icons';
import { t } from '../lib/i18n';

export function UserMenu() {
  const user = useUser();
  const { mode, signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const roleLabel = user.workspaceOwner ? t('Owner') : (() => {
    const roles = Object.values(user.roles);
    const top = (['owner', 'admin', 'member', 'viewer'] as const).find((r) => roles.includes(r));
    return top ? t(ROLE_LABELS[top]) : t('Member');
  })();
  const item = 'flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg border-0 bg-transparent px-2.5 text-start text-[13px] text-ink-2 no-underline hover:bg-band hover:text-ink';

  return (
    <div ref={box} className="flex flex-col gap-3">
      {open ? (
        <ul id={menuId} aria-label={t('Account')} className="m-0 flex list-none flex-col gap-0.5 rounded-[10px] border border-line bg-surface p-1.5 shadow-card">
          <li>
            <Link to={paths.profile()} className={item} onClick={() => setOpen(false)}>
              <Icon name="profile" size={16} />
              <span>{t('Profile')}</span>
            </Link>
          </li>
          <li>
            <Link to={paths.settings()} className={item} onClick={() => setOpen(false)}>
              <Icon name="settings" size={16} />
              <span>{t('Settings')}</span>
            </Link>
          </li>
          {mode === 'server' ? (
            <li>
              <button
                type="button"
                className={item}
                onClick={() => {
                  setOpen(false);
                  void signOut().then(() => navigate(paths.login(), { replace: true }));
                }}
              >
                <Icon name="signOut" size={16} />
                <span>{t('Sign out')}</span>
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      <button
        type="button"
        aria-label={t('Account menu, {name}', { name: displayName(user.name) })}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-12 w-full cursor-pointer items-center gap-2.5 rounded-[10px] border-0 bg-active p-1.5 text-start text-ink"
      >
        <UserAvatar name={user.name} color={user.color} size={32} />
        <span className="flex min-w-0 flex-col gap-px">
          <span className="truncate text-[13px] font-semibold"><bdi>{displayName(user.name)}</bdi></span>
          <span className="text-xs text-muted">{mode === 'local' ? ownerLabel() : roleLabel}</span>
        </span>
        <ChevronUp size={16} aria-hidden="true" className={cn('ms-auto flex-none text-muted transition-transform', !open && 'rotate-180')} />
      </button>
    </div>
  );
}
