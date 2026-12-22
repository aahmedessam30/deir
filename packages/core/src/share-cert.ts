// The certificate "deir share" serves on the network. The office's local CA (local-cert.ts) cannot sign it:
// that CA is limited to .test, .localhost and 127.0.0.0/8. So the share has a CA of its own, made the same
// way (Node's crypto only) and limited to private IPv4 ranges and the reserved .invalid name: it can never
// vouch for a real site. Kept in DEIR_HOME/share/tls (keys readable by this user only). Installing its
// ca.crt on the phone is optional; without it the phone's browser warns once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { certPem, makeCert } from './local-cert.js';
import { shareDir } from './share.js';

/** What the share CA may vouch for: private networks and tailnets, no DNS names. */
export const SHARE_CA_RANGES: Array<[string, string]> = [
  ['10.0.0.0', '255.0.0.0'],
  ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'],
  ['100.64.0.0', '255.192.0.0'],
];

export interface ShareCert {
  caCert: string;
  cert: string;
  key: string;
  /** SHA-256 fingerprint of the served certificate (AA:BB:...). */
  fingerprint: string;
}

/** Make (or reuse) the share CA and a certificate for `ips`. Renewed when an address is missing or it expires within 30 days. */
export function ensureShareCert(home: string, ips: string[]): ShareCert {
  const dir = path.join(shareDir(home), 'tls');
  fs.mkdirSync(dir, { recursive: true });
  const f = { caKey: path.join(dir, 'ca-key.pem'), caCert: path.join(dir, 'ca.crt'), key: path.join(dir, 'share-key.pem'), cert: path.join(dir, 'share.crt') };
  let fresh = false;
  if (!fs.existsSync(f.caKey) || !fs.existsSync(f.caCert)) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    const caName = 'Deir share CA';
    const der = makeCert({ subject: caName, spki, issuer: caName, issuerSpki: spki, signer: privateKey, days: 3650, ca: true, permitted: { dns: ['invalid'], ipv4: SHARE_CA_RANGES } });
    fs.writeFileSync(f.caKey, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(f.caCert, certPem(der));
    fresh = true;
  }
  const ca = new crypto.X509Certificate(fs.readFileSync(f.caCert));
  let renew = fresh || !fs.existsSync(f.cert) || !fs.existsSync(f.key);
  if (!renew) {
    const c = new crypto.X509Certificate(fs.readFileSync(f.cert));
    renew = ips.some((ip) => !c.checkIP(ip)) || new Date(c.validTo).getTime() - Date.now() < 30 * 86400_000 || !c.checkIssued(ca);
  }
  if (renew) {
    const caKey = crypto.createPrivateKey(fs.readFileSync(f.caKey));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = makeCert({
      subject: 'Deir share',
      spki: publicKey.export({ type: 'spki', format: 'der' }),
      issuer: 'Deir share CA',
      issuerSpki: ca.publicKey.export({ type: 'spki', format: 'der' }),
      signer: caKey,
      days: 397,
      ca: false,
      ips: [...new Set(ips)],
    });
    fs.writeFileSync(f.key, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(f.cert, certPem(der));
  }
  const fingerprint = new crypto.X509Certificate(fs.readFileSync(f.cert)).fingerprint256;
  return { caCert: f.caCert, cert: f.cert, key: f.key, fingerprint };
}
