/**
 * Hand console over Web Serial.
 *
 * The console's inner-screen sensor strip streams nine-byte frames; `@wmai/gameplay` owns the
 * protocol, this owns the browser: port selection, the sensitivity handshake, the read loop and the
 * diffing that turns whole-panel snapshots into down/up transitions.
 *
 * Both Web Serial and the handshake are secure-context only, so `http://<LAN ip>` silently lacks
 * `navigator.serial` where `http://localhost` has it. `diagnostics()` says which of the two it is.
 */
import { HANDSHAKE, PANEL_SENSORS, PanelParser, type Area } from '@wmai/gameplay';

export type SerialStatus = 'off' | 'connecting' | 'on' | 'error';

export interface SerialDiagnostics {
  secure: boolean;
  supported: boolean;
  reason: string;
}

/** Chrome's serial options for the panel: 8N1, and 115200 unless told otherwise. */
const PORT_OPTIONS: SerialOptions = { baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' };

export function diagnostics(): SerialDiagnostics {
  const secure = window.isSecureContext;
  const supported = 'serial' in navigator && secure;
  const reason = secure
    ? 'serial' in navigator
      ? ''
      : '浏览器不支持 Web Serial（Safari 无，Firefox 需 151+）'
    : '不是安全上下文：用 localhost / 127.0.0.1 打开，或给该来源开 chrome://flags/#unsafely-treat-insecure-origin-as-secure';
  return { secure, supported, reason };
}

export class SerialPanel {
  status: SerialStatus = 'off';
  lastError = '';
  /** Sensors currently down, for the status readout. */
  readonly down = new Set<Area>();
  /** Called on every sensor transition; `at` is the frame's arrival time in ms. */
  onSensor: (area: Area, down: boolean, at: number) => void = () => {};
  onChange: () => void = () => {};

  private port: SerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private keep = false;
  private parser = new PanelParser();
  private frames = 0;
  private last: number[] = [];

  get baud() { return PORT_OPTIONS.baudRate; }
  /** Frames per second over the last window — a dead cable reads 0. */
  private rate = { t0: 0, n: 0, hz: 0 };

  get rateHz() { return this.rate.hz; }
  get junk() { return this.parser.junk; }
  /** Parsed frames so far — the number to watch when nothing else seems to happen. */
  get framesRead() { return this.frames; }
  /** USB ids of the open port, so a wrong picker choice is visible at a glance. */
  get label(): string {
    const info = this.port?.getInfo?.();
    if (!info?.usbVendorId) return '';
    const hex = (n?: number) => (n ?? 0).toString(16).padStart(4, '0');
    return `${hex(info.usbVendorId)}:${hex(info.usbProductId)}`;
  }
  get heldCount() { return this.down.size; }

  private set(status: SerialStatus, error = '') {
    this.status = status;
    this.lastError = error;
    this.onChange();
  }

  async connect(): Promise<boolean> {
    const diag = diagnostics();
    if (!diag.supported) { this.set('error', diag.reason); return false; }
    if (this.port) return true;
    this.set('connecting');
    let port: SerialPort;
    try {
      port = await navigator.serial.requestPort();
    } catch (e) {
      /* the picker was dismissed — not an error worth shouting about */
      this.set('off', (e as Error).message);
      return false;
    }
    try {
      await this.open(port);
      return true;
    } catch (e) {
      this.set('error', (e as Error).message);
      return false;
    }
  }

  /** Reattach a port the browser already granted, without a picker. */
  async connectKnown(): Promise<boolean> {
    if (this.port) return true;
    if (!diagnostics().supported) return false;
    const ports = await navigator.serial.getPorts();
    if (!ports.length) return false;
    try {
      await this.open(ports[0]);
      return true;
    } catch (e) {
      this.set('error', (e as Error).message);
      return false;
    }
  }

  private async open(port: SerialPort) {
    await port.open(PORT_OPTIONS);
    this.port = port;
    this.parser.reset();
    this.down.clear();
    this.last = [];
    await this.handshake(port);
    this.keep = true;
    this.set('on');
    void this.read(port);
  }

  /** `{RSET}` → `{HALT}` → per-sensor sensitivity → `{STAT}`, spaced so the panel keeps up. */
  private async handshake(port: SerialPort) {
    const writer = port.writable?.getWriter();
    if (!writer) return;
    const enc = new TextEncoder();
    try {
      for (const cmd of HANDSHAKE) {
        await writer.write(enc.encode(cmd));
        await new Promise((r) => setTimeout(r, 12));
      }
    } finally {
      writer.releaseLock();
    }
  }

  private async read(port: SerialPort) {
    if (!port.readable) return;
    this.reader = port.readable.getReader();
    try {
      while (this.keep) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) this.feed(value);
      }
    } catch (e) {
      if (this.keep) this.set('error', (e as Error).message);
    } finally {
      try { this.reader?.releaseLock(); } catch { /* already gone */ }
      this.reader = null;
    }
  }

  /** Raw bytes in, sensor transitions out. Public so the parser can be driven without hardware. */
  feed(bytes: Uint8Array) {
    const at = performance.now();
    for (const on of this.parser.push(bytes)) {
      this.frames++;
      const now = performance.now();
      if (!this.rate.t0) this.rate = { t0: now, n: 0, hz: 0 };
      if (++this.rate.n >= 20) {
        this.rate.hz = Math.round((this.rate.n * 1000) / (now - this.rate.t0));
        this.rate = { t0: now, n: 0, hz: this.rate.hz };
      }
      const previous = this.last;
      const current = dedupe(on);
      for (const slot of current) {
        if (previous.includes(slot)) continue;
        const area = PANEL_SENSORS[slot];
        if (!area) continue;
        this.down.add(area);
        this.onSensor(area, true, at);
      }
      for (const slot of previous) {
        if (current.includes(slot)) continue;
        const area = PANEL_SENSORS[slot];
        if (!area) continue;
        this.down.delete(area);
        this.onSensor(area, false, at);
      }
      this.last = current;
    }
  }

  async disconnect() {
    this.keep = false;
    try { await this.reader?.cancel(); } catch { /* already gone */ }
    const port = this.port;
    this.port = null;
    for (const area of this.down) this.onSensor(area, false, performance.now());
    this.down.clear();
    this.last = [];
    this.rate.hz = 0;
    try { await port?.close(); } catch { /* already gone */ }
    this.set('off');
  }

  async toggle(): Promise<boolean> {
    if (this.status === 'on') { await this.disconnect(); return false; }
    return this.connect();
  }
}

/** C1 and C2 are one pad on screen; a frame can carry both. */
function dedupe(slots: number[]): number[] {
  const out: number[] = [];
  for (const slot of slots) {
    const area = PANEL_SENSORS[slot];
    if (!area) continue;
    const key = area[0] === 'C' ? 99 : slot;
    if (!out.some((s) => (PANEL_SENSORS[s]?.[0] === 'C' ? 99 : s) === key)) out.push(slot);
  }
  return out;
}

export const serial = new SerialPanel();
