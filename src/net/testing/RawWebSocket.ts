/// <reference types="node" />
// A minimal RFC 6455 client on node:http's upgrade, with a WebSocket-like surface (onopen/onmessage/onclose, send,
// close, readyState). Why not Node's global WebSocket: the test bots must be able to STOP READING (pause()), so the
// server's send buffer fills up for real (kernel buffers, then Node's writableLength). The global WebSocket has no way
// to pause its socket. Text/binary frames out (masked), text/ping/close frames in. Node only.
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import type { Duplex } from "node:stream";

/** Buffer.concat, spelled out (see wsServer.ts). */
function concat(parts: readonly Buffer[]): Buffer {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = Buffer.alloc(n);
  let off = 0;
  for (const p of parts) {
    out.set(p as unknown as Uint8Array, off);
    off += p.length;
  }
  return out;
}

function maskedFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) head = Buffer.from([0x80 | opcode, 0x80 | len]);
  else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = randomBytes(4);
  const body = Buffer.alloc(len);
  for (let i = 0; i < len; i++) body[i] = payload[i]! ^ mask[i & 3]!;
  return concat([head, mask, body]);
}

export class RawWebSocket {
  /** 0 connecting, 1 open, 2 closing, 3 closed. */
  readyState = 0;
  onopen: () => void = () => {};
  onmessage: (text: string) => void = () => {};
  onclose: (code: number) => void = () => {};
  private socket: Duplex | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private closeCode = 1006;
  private closeFired = false;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(url: string) {
    const u = new URL(url);
    const req = request({
      host: u.hostname,
      port: Number(u.port || 80),
      path: u.pathname + u.search,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        "Sec-WebSocket-Version": "13",
      },
    });
    req.on("upgrade", (_res, socket: Duplex, head: Buffer) => {
      this.socket = socket;
      this.readyState = 1;
      socket.on("data", (chunk: Buffer) => this.feed(chunk));
      socket.on("error", () => socket.destroy());
      socket.on("end", () => socket.destroy());
      socket.on("close", () => this.fireClose());
      this.onopen();
      if (head.length > 0) this.feed(head);
    });
    req.on("response", (res) => {
      res.resume();
      this.fireClose();
    });
    req.on("error", () => this.fireClose());
    req.end();
  }

  /** Text for strings, a binary frame for byte arrays. */
  send(data: string | Uint8Array): void {
    if (this.readyState !== 1 || !this.socket) return;
    const payload = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    this.socket.write(maskedFrame(typeof data === "string" ? 1 : 2, payload) as unknown as Uint8Array);
  }

  /** Starts the close handshake. */
  close(code = 1000): void {
    if (this.readyState >= 2 || !this.socket) return;
    this.readyState = 2;
    this.closeCode = code;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code, 0);
    this.socket.write(maskedFrame(8, p) as unknown as Uint8Array);
    this.closeTimer = setTimeout(() => this.socket?.destroy(), 1000);
    this.closeTimer.unref();
  }

  /** Drops the TCP connection without a close frame. */
  destroy(): void {
    this.readyState = 3;
    this.socket?.destroy();
    if (!this.socket) this.fireClose();
  }

  /** Stops reading from the socket: unread data piles up in the kernel and then in the server's send buffer. */
  pause(): void {
    this.socket?.pause();
  }
  resume(): void {
    this.socket?.resume();
  }

  private fireClose(): void {
    if (this.closeFired) return;
    this.closeFired = true;
    this.readyState = 3;
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.onclose(this.closeCode);
  }

  private feed(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : concat([this.buf, chunk]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0]! & 0x80) !== 0;
      const opcode = b[0]! & 0x0f;
      let len = b[1]! & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        len = Number(b.readBigUInt64BE(2));
        off = 10;
      }
      if (b.length < off + len) return;
      const payload = concat([b.subarray(off, off + len)]);
      this.buf = b.subarray(off + len);
      switch (opcode) {
        case 0:
        case 1:
          this.fragments.push(payload);
          if (fin) {
            const text = concat(this.fragments).toString("utf8");
            this.fragments = [];
            if (this.readyState === 1) this.onmessage(text);
          }
          break;
        case 8: {
          if (payload.length >= 2) this.closeCode = payload.readUInt16BE(0);
          else if (this.readyState < 2) this.closeCode = 1005;
          if (this.readyState < 2 && this.socket) {
            this.readyState = 2;
            this.socket.write(maskedFrame(8, payload.subarray(0, 2)) as unknown as Uint8Array);
          }
          this.socket?.end();
          return;
        }
        case 9:
          this.socket?.write(maskedFrame(10, payload) as unknown as Uint8Array);
          break;
        default:
          break;
      }
    }
  }
}
