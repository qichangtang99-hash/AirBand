import { SERIAL_BAUD_RATE } from "./protocol";
import type { ConnectionState } from "../types";

/** Minimal structural types for the Web Serial API (not in every TS DOM lib). */
interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
}

interface SerialLike {
  requestPort(options?: { filters?: Array<{ usbVendorId?: number }> }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

function getSerial(): SerialLike | null {
  const nav = navigator as Navigator & { serial?: SerialLike };
  return nav.serial ?? null;
}

export function isSerialSupported(): boolean {
  return getSerial() !== null;
}

/**
 * Thin, defensive wrapper around Web Serial.
 *
 * The link is intentionally "dumb": it only moves newline separated ASCII
 * lines in and out. All protocol decisions live in protocol.ts, which keeps the
 * hardware contract easy to test and to explain in the report.
 */
export class SerialLink {
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private closing = false;
  private decoder = new TextDecoder();
  private buffer = "";

  onLine: ((line: string) => void) | null = null;
  onStateChange: ((state: ConnectionState, info?: string) => void) | null = null;

  get connected(): boolean {
    return this.port !== null;
  }

  async connect(): Promise<void> {
    const serial = getSerial();
    if (!serial) {
      throw new Error("Web Serial is not available in this browser. Use desktop Chrome or Edge.");
    }
    if (this.port) return;

    this.onStateChange?.("connecting");
    const port = await serial.requestPort();
    await port.open({ baudRate: SERIAL_BAUD_RATE, bufferSize: 4096 });
    this.port = port;
    this.closing = false;
    this.buffer = "";
    this.writer = port.writable?.getWriter() ?? null;
    this.onStateChange?.("connected", `Serial open at ${SERIAL_BAUD_RATE} baud`);
    void this.readLoop(port);
  }

  private async readLoop(port: SerialPortLike) {
    if (!port.readable) {
      this.onStateChange?.("disconnected", "Serial port has no readable stream");
      return;
    }
    this.reader = port.readable.getReader();
    try {
      while (true) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value && value.length) this.pushChunk(value);
      }
    } catch (error) {
      if (!this.closing) {
        const message = error instanceof Error ? error.message : String(error);
        this.onStateChange?.("disconnected", `Read error: ${message}`);
      }
    } finally {
      try {
        this.reader?.releaseLock();
      } catch {
        /* already released */
      }
      this.reader = null;
      if (!this.closing) this.teardown();
    }
  }

  private pushChunk(value: Uint8Array) {
    this.buffer += this.decoder.decode(value, { stream: true });
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r/g, "");
      this.buffer = this.buffer.slice(index + 1);
      if (line.trim().length) this.onLine?.(line);
      index = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > 4096) this.buffer = "";
  }

  async send(line: string): Promise<boolean> {
    if (!this.writer) return false;
    try {
      await this.writer.write(new TextEncoder().encode(`${line}\n`));
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.onStateChange?.("disconnected", `Write error: ${message}`);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.closing = true;
    try {
      await this.reader?.cancel();
    } catch {
      /* ignore */
    }
    try {
      this.writer?.releaseLock();
    } catch {
      /* ignore */
    }
    this.writer = null;
    await this.teardown();
    this.onStateChange?.("disconnected", "Serial closed by user");
  }

  private async teardown() {
    const port = this.port;
    this.port = null;
    if (!port) return;
    try {
      await port.close();
    } catch {
      /* device may already be gone */
    }
  }
}
