// Pictures of a page for the design agents ("deir shot"): the installed Chrome, Edge or Chromium, driven over its
// DevTools protocol with Node's own WebSocket, so nothing is installed. One picture per view of the whole page, and
// of its parts when it is long, since a very tall picture is not readable once an agent opens it.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pageFaults, READ_PAGE, READ_WIDTH, type PageReading, type PageWidth } from './design-page.js';
import { measurePage, READ_BOXES, type PageBox, type TypeFacts } from './design-type.js';

/** The screens a page is pictured on. */
export const SHOT_VIEWS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;
export type ShotView = keyof typeof SHOT_VIEWS;

/** The narrowest phone a page must fit (WCAG 1.4.10). */
const NARROW = 320;

/** Tallest picture; a longer page is cut there and the result says so. */
const MAX_HEIGHT = 12000;
const PART_HEIGHT = 1500;

/** One picture of a page, and of its parts when it is long. */
export interface Shot {
  file: string;
  /** Exactly what a visitor sees before they scroll, when the page is longer than the screen. */
  first?: string;
  view?: ShotView;
  parts: string[];
  width: number;
  height: number;
  /** The page's own width when it is wider than the screen (it scrolls sideways). */
  overflow?: number;
  /** The page's own height when the picture stops before its end. */
  cutAt?: number;
  /** What the site answered, when that is an error (403, 404). */
  answered?: number;
  /** What was measured on it: the sizes of its text, and what else breaks a limit. */
  type?: TypeFacts;
}

/** Thrown when no browser is installed: the agent asks the human for a screenshot instead. */
export class NoBrowserError extends Error {
  constructor() {
    super('no Chrome, Edge or Chromium found on this computer. Install one, set DEIR_BROWSER to its program file, or ask the human for a screenshot.');
  }
}

const BROWSERS: Partial<Record<NodeJS.Platform, string[]>> = {
  win32: ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe'],
  darwin: ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Chromium.app/Contents/MacOS/Chromium'],
};
const BROWSER_COMMANDS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];

/** The program file of an installed browser, or null. DEIR_BROWSER names one and wins. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (env.DEIR_BROWSER) return fs.existsSync(env.DEIR_BROWSER) ? env.DEIR_BROWSER : null;
  const folders =
    platform === 'win32' ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
    : platform === 'darwin' ? ['/Applications', env.HOME && path.join(env.HOME, 'Applications')]
    : (env.PATH ?? '').split(path.delimiter);
  for (const name of BROWSERS[platform] ?? BROWSER_COMMANDS) {
    for (const folder of folders) if (folder && fs.existsSync(path.join(folder, name))) return path.join(folder, name);
  }
  return null;
}

type Send = (method: string, params?: Record<string, unknown>, session?: string) => Promise<Record<string, unknown>>;

/** A running headless browser with its own empty profile: no logins, no history. */
class Browser {
  private constructor(private readonly process: ChildProcess, private readonly profile: string, private readonly socket: WebSocket, readonly send: Send, readonly once: (event: string, session: string, ms: number) => Promise<void>) {}

  static async start(): Promise<Browser> {
    const program = findBrowser();
    if (!program) throw new NoBrowserError();
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-shot-'));
    // Chrome does not start its sandbox for root (a container).
    const root = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
    const child = spawn(program, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', ...root, `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    try {
      const socket = new WebSocket(await debugAddress(child));
      await new Promise((ok, bad) => {
        socket.onopen = ok;
        socket.onerror = () => bad(new Error('the browser refused the connection'));
      });
      const waiting = new Map<number, { ok: (v: Record<string, unknown>) => void; bad: (e: Error) => void }>();
      const events = new Set<(m: { method?: string; sessionId?: string }) => void>();
      socket.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as { id?: number; method?: string; sessionId?: string; result?: Record<string, unknown>; error?: { message: string } };
        const call = m.id === undefined ? undefined : waiting.get(m.id);
        if (!call) return events.forEach((f) => f(m));
        waiting.delete(m.id ?? 0);
        if (m.error) call.bad(new Error(m.error.message));
        else call.ok(m.result ?? {});
      };
      socket.onclose = () => waiting.forEach((w) => w.bad(new Error('the browser closed')));
      let id = 0;
      const send: Send = (method, params = {}, sessionId) =>
        new Promise((ok, bad) => {
          waiting.set(++id, { ok, bad });
          socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
      const once = (event: string, session: string, ms: number): Promise<void> =>
        new Promise((ok) => {
          const done = () => (clearTimeout(timer), events.delete(seen), ok());
          const timer = setTimeout(done, ms);
          const seen = (m: { method?: string; sessionId?: string }) => { if (m.method === event && m.sessionId === session) done(); };
          events.add(seen);
        });
      return new Browser(child, profile, socket, send, once);
    } catch (e) {
      await stop(child, profile);
      throw e;
    }
  }

  async close(): Promise<void> {
    await this.send('Browser.close').catch(() => undefined);
    this.socket.close();
    await stop(this.process, this.profile);
  }
}

function debugAddress(child: ChildProcess): Promise<string> {
  return new Promise((ok, bad) => {
    const timer = setTimeout(() => bad(new Error('the browser did not start in 20 seconds')), 20000);
    const end = (f: () => void) => (clearTimeout(timer), f());
    let text = '';
    child.stderr?.on('data', (d: Buffer) => {
      text += d.toString();
      const m = /listening on (ws:\S+)/.exec(text);
      if (m?.[1]) end(() => ok(m[1]!));
    });
    child.on('error', (e) => end(() => bad(e)));
    child.on('exit', (code) => end(() => bad(new Error(`the browser stopped (exit ${code})`))));
  });
}

/** Wait for the browser to end (it holds its profile open until then), or end it, and delete the profile. */
async function stop(child: ChildProcess, profile: string): Promise<void> {
  if (child.exitCode === null && child.signalCode === null && child.pid) {
    await new Promise<void>((ok) => {
      const timer = setTimeout(() => child.kill(), 5000);
      child.once('exit', () => (clearTimeout(timer), ok()));
    });
  }
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // A file of the temporary profile is still held; the system's own cleanup removes it.
  }
}

/** Runs in the page: scrolls it once so pictures that load on scroll are there, then waits for fonts and images. */
const SETTLE = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // A page that scrolls softly would still be on its way back.
  document.documentElement.style.scrollBehavior = 'auto';
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, ${MAX_HEIGHT}); y += innerHeight) { scrollTo(0, y); await wait(60); }
  scrollTo(0, 0);
  const images = [...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; }));
  await Promise.race([Promise.all([document.fonts.ready, ...images]), wait(8000)]);
  await wait(300);
  return [document.documentElement.scrollWidth, document.documentElement.scrollHeight, performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0];
})()`;

async function picture(browser: Browser, url: string, screen: { width: number; height: number; view?: ShotView }, file: string, partHeight: number): Promise<Shot> {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const session = String((await browser.send('Target.attachToTarget', { targetId, flatten: true })).sessionId);
  const send = (method: string, params?: Record<string, unknown>) => browser.send(method, params, session);
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: screen.width, height: screen.height, deviceScaleFactor: 1, mobile: screen.view === 'phone' });
  // Motion is off, so nothing is caught half way through its entrance.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const loaded = browser.once('Page.loadEventFired', session, 20000);
  const { errorText } = await send('Page.navigate', { url });
  if (errorText) throw new Error(`${url} did not open (${String(errorText)})`);
  await loaded;
  const read = async <T>(expression: string, none: T): Promise<T> => {
    const { result } = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as { result?: { value?: T } };
    return result?.value ?? none;
  };
  const [pageWidth = screen.width, pageHeight = screen.height, answered = 0] = await read<number[]>(SETTLE, []);
  const height = Math.min(pageHeight, MAX_HEIGHT);
  const capture = async (to: string, how: Record<string, unknown> = {}) => {
    const { data } = await send('Page.captureScreenshot', how);
    fs.writeFileSync(to, Buffer.from(String(data), 'base64'));
    return to;
  };
  const save = (to: string, y: number, h: number) => capture(to, { captureBeyondViewport: true, clip: { x: 0, y, width: screen.width, height: h, scale: 1 } });
  const base = file.replace(/\.png$/, '');
  fs.rmSync(`${base}-first.png`, { force: true });
  // Before the whole page: that picture makes the screen as tall as the page.
  const first = screen.view && pageHeight > screen.height ? await capture(`${base}-first.png`) : undefined;
  const boxes = screen.view ? await read<PageBox[] | null>(READ_BOXES, null) : null;
  const reading = screen.view ? await read<PageReading | null>(READ_PAGE, null) : null;
  const widths = screen.view ? [{ at: screen.width, width: await read<PageWidth>(READ_WIDTH, { over: 0 }) }] : [];
  await save(file, 0, height);
  // Parts of an earlier, longer version of the page.
  for (let i = 1; fs.existsSync(`${base}-${i}.png`); i++) fs.rmSync(`${base}-${i}.png`);
  const parts: string[] = [];
  if (height > partHeight * 1.3) {
    for (let y = 0; y < height; y += partHeight) parts.push(await save(`${base}-${parts.length + 1}.png`, y, Math.min(partHeight, height - y)));
  }
  if (screen.view === 'phone') {
    await send('Emulation.setDeviceMetricsOverride', { width: NARROW, height: screen.height, deviceScaleFactor: 1, mobile: true });
    await read('new Promise((r) => setTimeout(r, 200))', null);
    widths.push({ at: NARROW, width: await read<PageWidth>(READ_WIDTH, { over: 0 }) });
  }
  await browser.send('Target.closeTarget', { targetId });
  return {
    file, parts, width: screen.width, height,
    ...(first ? { first } : {}), ...(screen.view ? { view: screen.view } : {}), ...(answered >= 400 ? { answered } : {}),
    ...(boxes && screen.view ? { type: { ...measurePage({ screen: screen.height, height: pageHeight, boxes }), ...(reading ? { faults: pageFaults(reading, widths, screen.view), unsure: reading.unsure, ...(reading.field ? { field: reading.field } : {}) } : {}) } } : {}),
    ...(pageWidth > screen.width ? { overflow: pageWidth } : {}), ...(pageHeight > height ? { cutAt: pageHeight } : {}),
  };
}

/** The address of what to picture: a web address, or a file of this computer (with its own ?query and #hash). */
function pageUrl(target: string): { url: string; file?: string } {
  if (/^https?:\/\//i.test(target)) return { url: target };
  const at = fs.existsSync(target) ? -1 : target.search(/[?#]/);
  const file = path.resolve(at < 0 ? target : target.slice(0, at));
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`no such file: ${target}`);
  return { url: pathToFileURL(file).href + (at < 0 ? '' : target.slice(at)), file };
}

/** The place of a picture: `<folder>/<name>`, with the folder made. */
function pictureBase(folder: string, name: string): string {
  if (!name || /[\\/]/.test(name)) throw new Error(`"${name}" is not a file name`);
  fs.mkdirSync(folder, { recursive: true });
  return path.join(path.resolve(folder), name);
}

/** Picture a page on each view: `<out>/<name>-desktop.png` and `<name>-phone.png`. */
export async function shoot(target: string, opts: { out?: string; name?: string; views?: ShotView[] } = {}): Promise<Shot[]> {
  const { url, file } = pageUrl(target);
  const base = pictureBase(opts.out ?? (file ? path.dirname(file) : '.'), opts.name ?? (file ? path.parse(file).name : 'page'));
  const browser = await Browser.start();
  try {
    const shots: Shot[] = [];
    for (const view of opts.views ?? (Object.keys(SHOT_VIEWS) as ShotView[])) {
      shots.push(await picture(browser, url, { ...SHOT_VIEWS[view], view }, `${base}-${view}.png`, PART_HEIGHT));
    }
    return shots;
  } finally {
    await browser.close();
  }
}

/** Put a picture of the example and one of the design next to each other: `<out>/side-<name>.png`. */
export async function shootSide(example: string, design: string, opts: { out?: string; name?: string } = {}): Promise<Shot> {
  const column = (title: string, file: string) => `<div><p>${title}</p><img src="${pageUrl(file).url}"></div>`;
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff;display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start}p{margin:0;font:600 18px/32px sans-serif}img{display:block;width:100%}</style>${column('EXAMPLE', example)}${column('THIS DESIGN', design)}`;
  const base = pictureBase(opts.out ?? path.dirname(design), `side-${(opts.name ?? path.parse(design).name).replace(/^side-/, '')}`);
  const page = `${base}.tmp.html`;
  fs.writeFileSync(page, html);
  const browser = await Browser.start().catch((e: unknown) => {
    fs.rmSync(page);
    throw e;
  });
  try {
    return await picture(browser, pathToFileURL(page).href, SHOT_VIEWS.desktop, `${base}.png`, 1300);
  } finally {
    fs.rmSync(page);
    await browser.close();
  }
}
