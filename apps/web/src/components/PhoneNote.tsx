// On a paired phone the office takes only a few changes (the server's list: modules/share/phone-routes.ts).
// A control the phone may not use is not drawn; where one is missing, this line says where to go.
import { Monitor } from 'lucide-react';
import type { ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { t } from '../lib/i18n';
import { Card } from './ui/card';
import { EmptyState } from './work/ui';

export function PhoneNote({ children }: { children: ReactNode }) {
  const { phone } = useAuth();
  if (!phone) return null;
  return (
    <p className="m-0 flex items-center gap-2 rounded-btn bg-lapis-bg px-3 py-2.5 text-[13px] text-lapis-ink">
      <Monitor size={16} className="flex-none" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** A whole screen that works on the computer only (adding a project or an organization). */
export function ComputerOnly({ children }: { children: ReactNode }) {
  const { phone } = useAuth();
  if (!phone) return children;
  return (
    <Card>
      <EmptyState title={t('Open this on the computer')}>{t('A phone can look at the office and decide approvals. This screen changes files on the computer, so it works there only.')}</EmptyState>
    </Card>
  );
}
