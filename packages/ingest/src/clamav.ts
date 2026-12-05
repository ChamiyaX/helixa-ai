/**
 * Minimal clamd client (INSTREAM over TCP). The file is streamed in chunks of
 * <4-byte big-endian length><bytes>, terminated by a zero-length chunk; clamd
 * answers "stream: OK" or "stream: <signature> FOUND".
 */
import { Socket } from "node:net";

export type ScanResult = { clean: true } | { clean: false; signature: string };

export class ScannerUnavailableError extends Error {
  constructor(message = "The malware scanner is unavailable.") {
    super(message);
    this.name = "ScannerUnavailableError";
  }
}

export type ClamdOptions = { host: string; port: number; timeoutMs?: number; chunkSize?: number };

function exchange(opts: ClamdOptions, write: (socket: Socket) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    const parts: Buffer[] = [];
    let settled = false;
    const done = (err: Error | null, value?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(value!);
    };
    socket.setTimeout(opts.timeoutMs ?? 60_000, () =>
      done(new ScannerUnavailableError("The malware scanner timed out.")),
    );
    socket.on("error", () => done(new ScannerUnavailableError()));
    socket.on("data", (d) => parts.push(d));
    socket.on("end", () =>
      done(null, Buffer.concat(parts).toString("utf8").replace(/\0/g, "").trim()),
    );
    socket.connect(opts.port, opts.host, () => write(socket));
  });
}

export async function clamdPing(opts: ClamdOptions): Promise<boolean> {
  try {
    return (await exchange(opts, (s) => s.end("zPING\0"))) === "PONG";
  } catch {
    return false;
  }
}

export async function clamdScan(opts: ClamdOptions, bytes: Uint8Array): Promise<ScanResult> {
  const chunkSize = opts.chunkSize ?? 64 * 1024;
  const reply = await exchange(opts, (socket) => {
    socket.write("zINSTREAM\0");
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const chunk = bytes.subarray(i, i + chunkSize);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(chunk.length, 0);
      socket.write(len);
      socket.write(chunk);
    }
    socket.end(Buffer.alloc(4)); // zero-length terminator
  });
  if (/^stream: OK$/.test(reply)) return { clean: true };
  const found = reply.match(/^stream: (.+) FOUND$/);
  if (found) return { clean: false, signature: found[1]!.slice(0, 120) };
  // "INSTREAM size limit exceeded", "... ERROR", or anything unexpected.
  throw new ScannerUnavailableError(
    /size limit/i.test(reply)
      ? "The file is larger than the scanner accepts."
      : "The malware scanner returned an error.",
  );
}
