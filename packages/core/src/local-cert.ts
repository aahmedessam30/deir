// A local certificate authority and one certificate for the office's local domain (https://deir.test),
// made with Node's crypto alone: no openssl, mkcert, Laragon or any other program. Kept in
// DEIR_HOME/office/tls (keys readable by this user only). The CA key never leaves this machine and the CA
// is limited to the names it signed (it signs one certificate, then is only used again to renew it).
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

// ---- minimal DER encoder (only what X.509 needs) ----
function derLen(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, body: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
const seq = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]): Buffer => tlv(0x31, Buffer.concat(parts));
const explicit = (n: number, body: Buffer): Buffer => tlv(0xa0 + n, body);
const octets = (b: Buffer): Buffer => tlv(0x04, b);
const bool = (v: boolean): Buffer => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const utf8 = (s: string): Buffer => tlv(0x0c, Buffer.from(s, 'utf8'));
function int(b: Buffer): Buffer {
  let v = b;
  while (v.length > 1 && v[0] === 0 && (v[1] ?? 0) < 0x80) v = v.subarray(1);
  return tlv(0x02, (v[0] ?? 0) >= 0x80 ? Buffer.concat([Buffer.from([0]), v]) : v);
}
function bits(b: Buffer, unused = 0): Buffer {
  return tlv(0x03, Buffer.concat([Buffer.from([unused]), b]));
}
function oid(dotted: string): Buffer {
  const arcs = dotted.split('.').map(Number);
  const out: number[] = [40 * (arcs[0] ?? 0) + (arcs[1] ?? 0)];
  for (const arc of arcs.slice(2)) {
    const enc: number[] = [arc & 0x7f];
    for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) enc.unshift((v & 0x7f) | 0x80);
    out.push(...enc);
  }
  return tlv(0x06, Buffer.from(out));
}
function time(d: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, '0');
  const body = `${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  const y = d.getUTCFullYear();
  return y < 2050 ? tlv(0x17, Buffer.from(`${String(y).slice(2)}${body}`)) : tlv(0x18, Buffer.from(`${y}${body}`));
}

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2',
  cn: '2.5.4.3',
  org: '2.5.4.10',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
  san: '2.5.29.17',
  ski: '2.5.29.14',
  aki: '2.5.29.35',
  nameConstraints: '2.5.29.30',
};

const name = (cn: string): Buffer => seq(set(seq(oid(OID.org), utf8('Deir local'))), set(seq(oid(OID.cn), utf8(cn))));
const ext = (id: string, critical: boolean, value: Buffer): Buffer => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));
const keyId = (spki: Buffer): Buffer => crypto.createHash('sha1').update(spki).digest();

/** What one certificate says; a CA's name constraints default to the local names below. */
export interface CertSpec {
  subject: string;
  spki: Buffer;
  issuer: string;
  issuerSpki: Buffer;
  signer: crypto.KeyObject;
  days: number;
  ca: boolean;
  dns?: string[];
  ips?: string[];
  /** A CA only: the names and IPv4 ranges ([address, mask]) it may vouch for, instead of the local ones. */
  permitted?: { dns: string[]; ipv4: Array<[string, string]> };
}

const ipBytes = (ip: string): number[] => ip.split('.').map(Number);

/** One DER certificate, signed by `signer`. */
export function makeCert(s: CertSpec): Buffer {
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] ?? 0) & 0x7f;
  const now = Date.now();
  const sigAlg = seq(oid(OID.ecdsaSha256));
  const exts: Buffer[] = [
    ext(OID.basicConstraints, true, s.ca ? seq(bool(true), int(Buffer.from([0]))) : seq()),
    // CA: digitalSignature + keyCertSign + cRLSign; leaf: digitalSignature.
    ext(OID.keyUsage, true, s.ca ? bits(Buffer.from([0x86]), 1) : bits(Buffer.from([0x80]), 7)),
    ext(OID.ski, false, octets(keyId(s.spki))),
  ];
  if (s.ca) {
    // Name constraints: this CA can only vouch for the local names below, never for a real site.
    const allow = s.permitted ?? { dns: ['test', 'localhost'], ipv4: [['127.0.0.0', '255.0.0.0']] };
    const permitted = allow.dns.map((d) => seq(tlv(0x82, Buffer.from(d))));
    const ips = allow.ipv4.map(([addr, mask]) => seq(tlv(0x87, Buffer.from([...ipBytes(addr), ...ipBytes(mask)]))));
    exts.push(ext(OID.nameConstraints, true, seq(tlv(0xa0, Buffer.concat([...permitted, ...ips])))));
  } else {
    exts.push(ext(OID.aki, false, seq(tlv(0x80, keyId(s.issuerSpki)))));
    exts.push(ext(OID.extKeyUsage, false, seq(oid(OID.serverAuth))));
    const alt = [
      ...(s.dns ?? []).map((d) => tlv(0x82, Buffer.from(d))),
      ...(s.ips ?? []).map((ip) => tlv(0x87, Buffer.from(ipBytes(ip)))),
    ];
    exts.push(ext(OID.san, false, seq(...alt)));
  }
  const tbs = seq(
    explicit(0, int(Buffer.from([2]))),
    int(serial),
    sigAlg,
    name(s.issuer),
    seq(time(new Date(now - 86400_000)), time(new Date(now + s.days * 86400_000))),
    name(s.subject),
    s.spki,
    explicit(3, seq(...exts)),
  );
  const sig = crypto.sign('sha256', tbs, s.signer);
  return seq(tbs, sigAlg, bits(sig));
}

/** A DER certificate as PEM. */
export const certPem = (der: Buffer): string => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/.{1,64}/g, '$&\n')}-----END CERTIFICATE-----\n`;
const pem = certPem;

export interface LocalCert {
  dir: string;
  caCert: string;
  cert: string;
  key: string;
  domain: string;
  /** True when this call made the files (false: they existed and still cover the domain). */
  created: boolean;
}

export function tlsDir(home: string): string {
  return path.join(home, 'office', 'tls');
}

/** A label for a local domain: one or more labels under .test or .localhost (deir.test, office.deir.test). */
export function isLocalDomain(domain: string): boolean {
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:test|localhost)$/.test(domain);
}

/**
 * Make (or reuse) the local CA and a certificate for `domain` (also valid for localhost and 127.0.0.1).
 * The certificate is renewed when it no longer covers the domain or expires within 30 days.
 */
export function ensureLocalCert(home: string, domain: string): LocalCert {
  if (!isLocalDomain(domain)) throw new Error(`"${domain}" is not a local domain: use a name ending in .test (deir.test) or .localhost`);
  const dir = tlsDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const f = { caKey: path.join(dir, 'ca-key.pem'), caCert: path.join(dir, 'ca.crt'), key: path.join(dir, 'office-key.pem'), cert: path.join(dir, 'office.crt') };
  let created = false;
  if (!fs.existsSync(f.caKey) || !fs.existsSync(f.caCert)) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    const caName = `Deir local CA (${process.env.USERNAME ?? process.env.USER ?? 'this machine'})`;
    const der = makeCert({ subject: caName, spki, issuer: caName, issuerSpki: spki, signer: privateKey, days: 3650, ca: true });
    fs.writeFileSync(f.caKey, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(f.caCert, pem(der));
    created = true;
  }
  const caCert = new crypto.X509Certificate(fs.readFileSync(f.caCert));
  let renew = created || !fs.existsSync(f.cert) || !fs.existsSync(f.key);
  if (!renew) {
    const c = new crypto.X509Certificate(fs.readFileSync(f.cert));
    renew = !c.checkHost(domain) || !c.checkHost('deir.localhost') || new Date(c.validTo).getTime() - Date.now() < 30 * 86400_000 || !c.checkIssued(caCert);
  }
  if (renew) {
    const caKey = crypto.createPrivateKey(fs.readFileSync(f.caKey));
    const caSpki = caCert.publicKey.export({ type: 'spki', format: 'der' });
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = makeCert({
      subject: domain,
      spki: publicKey.export({ type: 'spki', format: 'der' }),
      issuer: caCert.subject.split('\n').find((l) => l.startsWith('CN='))?.slice(3) ?? 'Deir local CA',
      issuerSpki: caSpki,
      signer: caKey,
      days: 825,
      ca: false,
      dns: [...new Set([domain, 'deir.localhost', 'localhost'])],
      ips: ['127.0.0.1'],
    });
    fs.writeFileSync(f.key, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(f.cert, pem(der));
    created = true;
  }
  return { dir, caCert: f.caCert, cert: f.cert, key: f.key, domain, created };
}

const HOSTS_FILE = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts') : '/etc/hosts';

export interface HostsStatus {
  file: string;
  /** The domain already points at 127.0.0.1. */
  present: boolean;
  /** This user can change the file (usually not: it needs admin or sudo). */
  writable: boolean;
  /** The line Deir adds. */
  line: string;
}

export function hostsStatus(domain: string, file = HOSTS_FILE): HostsStatus {
  const line = `127.0.0.1 ${domain} # added by deir (deir service domain --remove takes it out)`;
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    // no hosts file
  }
  const re = new RegExp(`^\\s*127\\.0\\.0\\.1\\s+(?:\\S+\\s+)*${domain.replace(/\./g, '\\.')}(?:\\s|#|$)`, 'm');
  let writable = false;
  try {
    fs.accessSync(file, fs.constants.W_OK);
    const fd = fs.openSync(file, 'r+');
    fs.closeSync(fd);
    writable = true;
  } catch {
    writable = false;
  }
  return { file, present: re.test(text), writable, line };
}

/** Add (or remove) the domain's line in the hosts file. Throws when the file needs admin rights. */
export function setHostsEntry(domain: string, on: boolean, file = HOSTS_FILE): HostsStatus {
  const st = hostsStatus(domain, file);
  if (on === st.present && on) return st;
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const next = on
    ? `${text}${text.endsWith('\n') || !text ? '' : eol}${st.line}${eol}`
    : text
        .split(/\r?\n/)
        .filter((l) => !(l.includes('# added by deir') && l.split(/\s+/).includes(domain)))
        .join(eol);
  fs.writeFileSync(file, next);
  return hostsStatus(domain, file);
}

/** True when something accepts connections on the port (127.0.0.1). */
export function portInUse(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
    s.setTimeout(800, () => {
      s.destroy();
      resolve(false);
    });
  });
}
