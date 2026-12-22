// The share routes: the owner's /share page (on this computer) and pairing (on the phone).
import { api } from '../../lib/api';

export interface ShareAddress {
  kind: 'lan' | 'tailscale';
  host: string;
  url: string;
}

export interface PhoneInfo {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
  /** True when the phone turned notifications on. */
  notifications?: boolean;
}

export interface ShareStatus {
  sharing: boolean;
  /** "deir share --keep": the office shares whenever it runs. */
  kept?: boolean;
  /** The addresses the office shared on before this computer's address changed. */
  moved_from?: string[];
  port?: number;
  started_at?: string;
  fingerprint?: string;
  addresses: ShareAddress[];
  phones: PhoneInfo[];
}

export interface PairingLink {
  kind: 'lan' | 'tailscale';
  host: string;
  url: string;
  /** The QR code, row by row: "1" dark, "0" light. */
  qr: string[];
}

export const share = {
  status: () => api<ShareStatus>('/api/share'),
  pairingCode: () => api<{ expires_at: string; links: PairingLink[] }>('/api/share/pairing-code', { method: 'POST', body: {} }),
  stop: () => api<{ stopped: boolean }>('/api/share/stop', { method: 'POST', body: {} }),
  testPhone: (id: string) => api<{ sent: number; failed: number }>(`/api/share/phones/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} }),
  revoke: (id: string) => api<null>(`/api/share/phones/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  pair: (code: string, name: string) => api<{ phone: { id: string; name: string } }>('/api/share/pair', { method: 'POST', body: { code, name }, quiet401: true }),
};
