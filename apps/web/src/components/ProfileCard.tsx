// Profile, local mode (no login): the name the office calls you by, the color of your initials, the
// dashboard's language and the agents' persona. One Save; the greeting, the sidebar and the language change
// at once. Left empty, the name falls back to git's user.name, then the OS account's name, then "Boss".
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { api, errorMessage } from '../lib/api';
import { displayName, ownerLabel } from '../lib/format';
import { currentLocale, setLocale, t, type Locale } from '../lib/i18n';
import { toast } from '../lib/toast';
import { PhoneNote } from './PhoneNote';
import { cn } from '../lib/cn';
import { AVATAR_COLORS, AVATAR_STYLE, avatarColor, UserAvatar, type AvatarColor } from './UserAvatar';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Card, CardHeader } from './ui/card';

interface Prefs {
  language: Locale;
  persona: boolean;
  name: string;
  avatar_color: string;
}
interface NameInfo {
  shown: string;
  source: 'given' | 'git' | 'os' | 'none';
  suggestion: string;
  fallback: string;
  fallback_source: 'git' | 'os' | 'none';
}

const COLOR_NAMES: Record<AvatarColor, string> = { gold: 'Gold', lapis: 'Lapis blue', faience: 'Faience green', malachite: 'Malachite', ochre: 'Ochre' };

export function ProfileCard() {
  const { refresh, phone } = useAuth();
  const ids = { name: useId(), lang: useId() };
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [info, setInfo] = useState<NameInfo | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState<AvatarColor>('gold');
  const [lang, setLang] = useState<Locale>(currentLocale());
  const [persona, setPersona] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const [p, n] = await Promise.all([api<Prefs>('/api/preferences'), api<NameInfo>('/api/profile/name')]);
    setPrefs(p);
    setInfo(n);
    setName(p.name);
    setColor(avatarColor(p.avatar_color));
    setLang(currentLocale());
    setPersona(p.persona);
  };
  useEffect(() => {
    load().catch((e) => setError(errorMessage(e)));
  }, []);

  const fallback = info?.fallback ?? '';
  const preview = name.trim() || fallback;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/preferences', { method: 'POST', body: { name, avatar_color: color, language: lang, persona } });
      await refresh();
      // A new language draws the page again, so it goes last: the page itself in the new language says it saved.
      if (lang !== currentLocale()) return setLocale(lang);
      await load();
      toast({ kind: 'success', text: t('Saved.') });
    } catch (err) {
      toast({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title={t('Your profile')} note={t('On this computer, no sign-in.')} />
      {!prefs ? (
        error ? <p role="alert" className="m-0 text-[13px] text-ochre">{error}</p> : <p className="m-0 text-muted">{t('Loading…')}</p>
      ) : (
        <form onSubmit={(e) => void save(e)}>
          <fieldset disabled={phone} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <PhoneNote>{t('Change your profile from the computer. The language is in Settings here too.')}</PhoneNote>
          <div className="flex items-center gap-4">
            <UserAvatar name={preview} color={color} size={64} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-lg font-semibold"><bdi>{displayName(preview)}</bdi></span>
              <span className="text-[13px] text-muted">{ownerLabel()}</span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.name} className="text-[13px] font-semibold">{t('Display name')}</label>
            <Input
              id={ids.name}
              value={name}
              maxLength={60}
              autoComplete="name"
              placeholder={fallback}
              onChange={(e) => setName(e.target.value)}
              className="max-w-sm"
            />
            <p className="m-0 text-xs text-muted">
              {fallback
                ? t('Left empty, the office uses {name} (from {where}).', { name: fallback, where: t(info?.fallback_source === 'os' ? 'your computer account' : 'git') })
                : t('Left empty, the office calls you "Boss".')}
            </p>
          </div>

          <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
            <legend className="mb-1 p-0 text-[13px] font-semibold">{t('Avatar color')}</legend>
            <div className="flex flex-wrap gap-2">
              {AVATAR_COLORS.map((c) => (
                <label key={c} className="cursor-pointer" title={t(COLOR_NAMES[c])}>
                  <input type="radio" name="avatar-color" value={c} checked={color === c} onChange={() => setColor(c)} className="peer sr-only" />
                  <span
                    className={cn('block size-9 rounded-full border-2 border-transparent outline-offset-2 peer-checked:border-ink peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-lapis')}
                    style={{ background: AVATAR_STYLE[c].background }}
                  />
                  <span className="sr-only">{t(COLOR_NAMES[c])}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
            <legend className="mb-1 p-0 text-[13px] font-semibold">{t('Language')}</legend>
            <div className="flex flex-wrap gap-2">
              {(['ar', 'en'] as const).map((l) => (
                <label key={l} className={cn('flex min-h-9 cursor-pointer items-center gap-2 rounded-full border px-3.5 text-[13px] font-semibold has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lapis', lang === l ? 'border-ink bg-ink text-bg' : 'border-line-strong bg-surface')}>
                  <input type="radio" name="language" value={l} checked={lang === l} onChange={() => setLang(l)} className="sr-only" />
                  <span lang={l}>{l === 'ar' ? 'العربية' : 'English'}</span>
                </label>
              ))}
            </div>
            <p className="m-0 text-xs text-muted">{t('The dashboard and the agents both use it.')}</p>
          </fieldset>

          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" role="switch" checked={persona} onChange={(e) => setPersona(e.target.checked)} className="mt-0.5 size-5 accent-lapis" />
            <span className="text-[13px]">
              <span className="font-semibold">{t('Agent persona')}</span>
              <small className="block text-xs text-muted">{t('On: Horus introduces himself once and names the agent behind each message. Off: plain messages.')}</small>
            </span>
          </label>

          {phone ? null : (
            <div>
              <Button type="submit" variant="primary" disabled={busy}>{t('Save')}</Button>
            </div>
          )}
          </fieldset>
        </form>
      )}
    </Card>
  );
}
