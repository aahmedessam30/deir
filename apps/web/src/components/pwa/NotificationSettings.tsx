// Settings, "Notifications": a new approval (or work handed to you) and a blocked agent. Server mode, and a
// phone paired with this computer's office: push to this device, which reaches a phone with the app closed,
// and a test notification. This computer in local mode, or a browser without push: notifications from the
// open tab, and a note on how a phone gets them.
import { Bell } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { errorMessage } from '../../lib/api';
import { t } from '../../lib/i18n';
import { isIos } from '../../pwa/register';
import {
  currentSubscription, disablePush, enablePush, notificationsSupported, permission, pushApi, pushSupported, setTabNotifications, showFromTab,
  subscribeTabNotifications, tabNotificationsOn,
} from '../../pwa/notify';
import { Button } from '../ui/button';
import { FormMessage } from '../ui/input';

type Msg = { kind: 'error' | 'success'; text: string } | null;

function Toggle({ checked, disabled, onChange, label, hint }: { checked: boolean; disabled?: boolean; onChange: (on: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-5 flex-none accent-lapis" />
      <span className="text-[13px]">
        <span className="font-semibold">{label}</span>
        <small className="block text-xs text-muted">{hint}</small>
      </span>
    </label>
  );
}

export function NotificationSettings({ mode, phone }: { mode: 'local' | 'server' | undefined; phone: boolean }) {
  const canPush = (mode === 'server' || phone) && pushSupported();
  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4">
      <p className="m-0 flex items-center gap-2 text-[13px] text-ink-2">
        <Bell size={16} aria-hidden="true" className="flex-none text-gold-ink" />
        {t('Deir tells you when something waits on you (a new approval, or work handed to you) and when an agent is blocked.')}
      </p>
      {canPush ? <PushToggle /> : <TabToggle mode={mode} phone={phone} />}
    </div>
  );
}

/** Server mode with push: this device's subscription. */
function PushToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  useEffect(() => {
    let live = true;
    void currentSubscription()
      .then((s) => live && setOn(Boolean(s)))
      .catch(() => live && setOn(false));
    return () => {
      live = false;
    };
  }, []);

  const change = async (next: boolean) => {
    setBusy(true);
    setMsg(null);
    try {
      if (next) {
        const status = await pushApi.status();
        if (!status.public_key) throw new Error(t('Push notifications are not available on this office.'));
        await enablePush(status.public_key);
      } else await disablePush();
      setOn(next);
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await pushApi.test();
      setMsg(r.sent ? { kind: 'success', text: t('Sent. It should arrive in a few seconds.') } : { kind: 'error', text: t('The push service did not take the notification. Turn notifications off and on again.') });
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Toggle
        checked={on === true}
        disabled={busy || on === null || permission() === 'denied'}
        onChange={(v) => void change(v)}
        label={t('Notify this device')}
        hint={t('Works with the app closed. Each phone or browser is turned on here, on that device.')}
      />
      {permission() === 'denied' ? <FormMessage kind="error">{t('Notifications are blocked for this site. Allow them in the browser settings, then try again.')}</FormMessage> : null}
      {on ? (
        <div>
          <Button size="sm" onClick={() => void test()} disabled={busy}>
            {t('Send a test notification')}
          </Button>
        </div>
      ) : null}
      <FormMessage kind={msg?.kind ?? 'success'}>{msg?.text}</FormMessage>
    </>
  );
}

/** Local mode, or no push here: notifications from the open tab. */
function TabToggle({ mode, phone }: { mode: 'local' | 'server' | undefined; phone: boolean }) {
  const on = useSyncExternalStore(subscribeTabNotifications, tabNotificationsOn, tabNotificationsOn);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const supported = notificationsSupported();

  const change = async (next: boolean) => {
    setBusy(true);
    setMsg(null);
    try {
      await setTabNotifications(next);
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setMsg(null);
    try {
      await showFromTab(t('Test notification'), t('Notifications from Deir reach this device.'), '/settings', 'deir-test');
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
    }
  };

  return (
    <>
      {supported ? (
        <Toggle
          checked={on}
          disabled={busy || permission() === 'denied'}
          onChange={(v) => void change(v)}
          label={t('Notify me from this tab')}
          hint={t('While a Deir tab is open in this browser, and you are looking at another tab or window.')}
        />
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('This browser does not show notifications.')}</p>
      )}
      {permission() === 'denied' ? <FormMessage kind="error">{t('Notifications are blocked for this site. Allow them in the browser settings, then try again.')}</FormMessage> : null}
      {on ? (
        <div>
          <Button size="sm" onClick={() => void test()}>
            {t('Send a test notification')}
          </Button>
        </div>
      ) : null}
      <FormMessage kind={msg?.kind ?? 'success'}>{msg?.text}</FormMessage>
      <p className="m-0 rounded-card border border-line bg-subtle p-3 text-[13px] text-ink-2">
        {mode === 'server' || phone || isIos()
          ? isIos()
            ? t('On iPhone and iPad, push needs Deir on the Home Screen: add it from Safari (see Phone app above), open it from there, then turn notifications on.')
            : t('This browser cannot take push notifications here. Push needs HTTPS and a browser that supports it.')
          : t('On this computer, notifications show while a Deir tab is open. For your phone, run "deir share --keep" in a terminal here, pair the phone, then turn notifications on in Settings on the phone.')}
      </p>
    </>
  );
}
