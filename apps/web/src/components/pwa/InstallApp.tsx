// Settings, "Phone app": install the dashboard as an app (Android and desktop Chrome or Edge show their install
// prompt; iPhone and iPad add it from Safari's Share menu), or see that it is installed.
import { CheckCircle2, Download, Share } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { installState, promptInstall, subscribeInstall } from '../../pwa/register';
import { t } from '../../lib/i18n';
import { rich } from '../../lib/rich';
import { Button } from '../ui/button';

export function InstallApp({ mode, phone }: { mode: 'local' | 'server' | undefined; phone: boolean }) {
  const state = useSyncExternalStore(subscribeInstall, installState, installState);
  const [busy, setBusy] = useState(false);

  const install = async () => {
    setBusy(true);
    try {
      await promptInstall();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      {state === 'installed' ? (
        <p role="status" className="m-0 flex items-center gap-2 text-[13px] text-malachite">
          <CheckCircle2 size={16} aria-hidden="true" />
          {t('Deir is installed on this device. It opens in its own window.')}
        </p>
      ) : state === 'prompt' ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={() => void install()} disabled={busy}>
            <Download size={16} aria-hidden="true" />
            {t('Install Deir')}
          </Button>
          <span className="text-[13px] text-muted">{t('Adds Deir to your home screen or app list, with its own window.')}</span>
        </div>
      ) : state === 'ios' ? (
        <p className="m-0 flex flex-wrap items-center gap-1.5 text-[13px]">
          {rich(t('In Safari, tap {share} Share, then Add to Home Screen.'), { share: <Share size={16} aria-label={t('Share')} className="inline" /> })}
        </p>
      ) : (
        <ul className="m-0 flex list-disc flex-col gap-1.5 ps-5 text-[13px] text-ink-2">
          <li>{t('Android: open this page in Chrome, open the menu, then Install app (or Add to Home screen).')}</li>
          <li>{t('iPhone and iPad: open this page in Safari, tap Share, then Add to Home Screen.')}</li>
          <li>{t('Computer: Chrome and Edge show an install button in the address bar.')}</li>
        </ul>
      )}
      {mode === 'local' && !phone ? (
        <p className="m-0 text-[13px] text-muted">
          {t('This office runs in local mode and answers this computer only. To use Deir on your phone, run "deir share --keep" in a terminal here and scan the code with the phone.')}
        </p>
      ) : null}
    </div>
  );
}
