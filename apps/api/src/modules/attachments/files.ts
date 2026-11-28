import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

export type AllowedType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** Detect the type from the file's own bytes. The client's Content-Type is never trusted. */
export function sniffType(buf: Buffer): AllowedType | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const EXT: Record<AllowedType, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/** A safe display name: no path, no control characters, the extension matching the real type. */
export function safeFileName(raw: string | undefined, type: AllowedType): string {
  let name = decodeURIComponentSafe(raw ?? '').split(/[\\/]/).pop() ?? '';
  name = name.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 120);
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, '') || 'attachment';
  return `${base}${EXT[type]}`;
}

function decodeURIComponentSafe(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export const sha256Hex = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

// ------------------------------------------------------------------ storage

export interface FileStore {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
}

/** Local disk store (development and single-server deployments; mount a backed-up volume). */
export class LocalFileStore implements FileStore {
  constructor(private readonly root: string) {}

  private resolve(key: string) {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Error('Invalid storage key');
    return path.join(path.resolve(this.root), key);
  }

  async put(key: string, data: Buffer) {
    const file = this.resolve(key);
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(file, data, { mode: 0o600, flag: 'wx' });
  }

  get(key: string) {
    return fs.readFile(this.resolve(key));
  }
}

// ------------------------------------------------------------------ malware scanning

export type ScanResult = { status: 'clean' | 'infected' | 'error' | 'not_scanned'; detail: string | null };

export interface MalwareScanner {
  readonly name: string;
  scan(data: Buffer): Promise<ScanResult>;
}

export class NoScanner implements MalwareScanner {
  readonly name = 'none';
  async scan(): Promise<ScanResult> {
    return { status: 'not_scanned', detail: null };
  }
}

/** ClamAV daemon over TCP (INSTREAM). */
export class ClamAvScanner implements MalwareScanner {
  readonly name = 'clamav';
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 15_000,
  ) {}

  scan(data: Buffer): Promise<ScanResult> {
    return new Promise((resolve) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      let reply = '';
      const done = (r: ScanResult) => {
        socket.destroy();
        resolve(r);
      };
      socket.setTimeout(this.timeoutMs, () => done({ status: 'error', detail: 'Scanner timed out' }));
      socket.on('error', (e) => done({ status: 'error', detail: `Scanner unavailable: ${e.message}` }));
      socket.on('data', (chunk) => {
        reply += chunk.toString('utf8');
        if (!reply.includes('\0')) return;
        const text = reply.replace(/\0/g, '').trim();
        if (/: OK$/.test(text)) done({ status: 'clean', detail: null });
        else if (/ FOUND$/.test(text)) done({ status: 'infected', detail: text.replace(/^stream: /, '').replace(/ FOUND$/, '') });
        else done({ status: 'error', detail: text.slice(0, 200) });
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < data.length; i += 64 * 1024) {
          const chunk = data.subarray(i, i + 64 * 1024);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(chunk.length);
          socket.write(len);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
