/// <reference types="node" />
// Minimal RFC 6455 WebSocket server on node:http + node:crypto (the `ws` package is not a dependency).
// Supports what the game needs: the upgrade handshake, masked client text frames (16/64-bit lengths, continuation
// frames), ping/pong, the close handshake and size limits. Server frames are unmasked text frames.
// Node only; GameServer talks to the WsConnection interface and never to sockets.
import { createHash } from "node:crypto";
import { BUILD_INFO } from "../buildInfo";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { MAX_CLIENT_MESSAGE_BYTES, PROTOCOL_VERSION } from "../net/protocol";
import { AddressCounter, clientKey, type ClientAddressHeader } from "./clientAddress";
import { isOriginAllowed } from "./origin";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** Most frames one fragmented message may have (with MAX_CLIENT_MESSAGE_BYTES: empty continuation frames add no bytes,
 *  so the byte cap alone would let the fragment list grow without bound). */
const MAX_FRAGMENTS = 64;

/** What GameServer needs from a client connection (sockets, or an in-memory pair in tests). */
export interface WsConnection {
  readonly id: number;
  /** The peer's IP address as Node reports it ("127.0.0.1", "::1", "::ffff:127.0.0.1", ...); undefined for in-memory
   *  connections. Used by the debug-channel trust check. */
  readonly remoteAddress?: string;
  /** Sends one text message (no-op once closed). */
  send(text: string): void;
  /** Starts the close handshake (default code 1000). */
  close(code?: number): void;
  /** One complete text message. */
  onMessage(cb: (text: string) => void): void;
  /** Fired once when the connection is gone (either side). */
  onClose(cb: (code: number) => void): void;
  /** Protocol-level misbehaviour (binary frame, bad frame); the connection may stay open for binary frames. */
  onViolation(cb: (reason: string) => void): void;
  /** Bytes queued for sending but not yet written to the network. */
  readonly bufferedBytes: number;
}

export interface WsServer {
  readonly port: number;
  /** TCP connections the listener holds right now (accepted WebSockets, rejected upgrades still lingering, plain HTTP). */
  openConnections(): Promise<number>;
  close(): Promise<void>;
}

/** How long a closing socket may linger for the peer's side of the close handshake before the TCP connection is destroyed. */
const CLOSE_GRACE_MS = 1000;

/** Default cap on open sockets: 8 players + up to 7 server bots + spectators/lobby clients, with headroom. */
export const DEFAULT_MAX_CONNECTIONS = 32;

let nextConnId = 1;

/** Buffer.concat, spelled out: @types/node 20's Buffer does not satisfy TypeScript 7's Uint8Array. */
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

/** Encodes one unmasked server frame. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return concat([head, payload]);
}

class SocketConnection implements WsConnection {
  readonly id = nextConnId++;
  readonly remoteAddress: string | undefined;
  private buf: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentBytes = 0;
  private closing = false;
  private closed = false;
  private messageCb: (text: string) => void = () => {};
  private closeCb: (code: number) => void = () => {};
  private violationCb: (reason: string) => void = () => {};
  private closeCode = 1006;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });

  constructor(
    private readonly socket: Duplex & {
      setNoDelay?: (v: boolean) => void;
      writableLength: number;
      remoteAddress?: string;
    },
  ) {
    this.remoteAddress = socket.remoteAddress;
    socket.setNoDelay?.(true);
    socket.on("data", (chunk: Buffer) => this.feed(chunk));
    socket.on("error", () => socket.destroy());
    // the peer went away without a close frame (process killed, tab closed): Node keeps an upgraded socket
    // half-open after the FIN, so 'close' would never fire on its own
    socket.on("end", () => socket.destroy());
    socket.on("close", () => this.finish());
  }

  get bufferedBytes(): number {
    return this.socket.writableLength;
  }

  onMessage(cb: (text: string) => void): void {
    this.messageCb = cb;
  }
  onClose(cb: (code: number) => void): void {
    this.closeCb = cb;
  }
  onViolation(cb: (reason: string) => void): void {
    this.violationCb = cb;
  }

  send(text: string): void {
    if (this.closing || this.closed) return;
    this.socket.write(encodeFrame(1, Buffer.from(text, "utf8")));
  }

  close(code = 1000): void {
    if (this.closed) return;
    if (this.closing) {
      // already closing (the peer sent its close frame first): make sure the TCP connection cannot outlive the grace
      this.armDestroy();
      return;
    }
    this.closing = true;
    this.closeCode = code;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    this.socket.write(encodeFrame(8, payload));
    // Wait briefly for the peer's close frame, then drop the TCP connection.
    this.armDestroy();
  }

  /** Destroys the socket after the grace period unless it closed by then. A peer that sent a close frame (or never
   *  answers ours) and keeps its TCP connection open would otherwise stay "connected" for ever: no 'end', no 'close',
   *  so its seat and the host role could never be freed. */
  private armDestroy(): void {
    if (this.closeTimer || this.closed) return;
    this.closeTimer = setTimeout(() => this.socket.destroy(), CLOSE_GRACE_MS);
    this.closeTimer.unref();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing = true;
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeCb(this.closeCode);
  }

  private fail(code: number, reason: string): void {
    this.violationCb(reason);
    this.close(code);
    this.buf = Buffer.alloc(0);
  }

  private feed(chunk: Buffer): void {
    if (this.closing || this.closed) return;
    this.buf = this.buf.length === 0 ? chunk : concat([this.buf, chunk]);
    while (!this.closing && this.parseFrame()) {
      /* keep parsing */
    }
  }

  /** Parses and handles one complete frame from the buffer; false when more bytes are needed. */
  private parseFrame(): boolean {
    const b = this.buf;
    if (b.length < 2) return false;
    const fin = (b[0]! & 0x80) !== 0;
    const rsv = b[0]! & 0x70;
    const opcode = b[0]! & 0x0f;
    const masked = (b[1]! & 0x80) !== 0;
    let len = b[1]! & 0x7f;
    let off = 2;
    if (rsv !== 0) return (this.fail(1002, "reserved bits"), false);
    if (!masked) return (this.fail(1002, "unmasked client frame"), false);
    if (len === 126) {
      if (b.length < 4) return false;
      len = b.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (b.length < 10) return false;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(MAX_CLIENT_MESSAGE_BYTES)) return (this.fail(1009, "frame too large"), false);
      len = Number(big);
      off = 10;
    }
    const isControl = opcode >= 8;
    if (isControl && (len > 125 || !fin)) return (this.fail(1002, "bad control frame"), false);
    if (!isControl && this.fragmentBytes + len > MAX_CLIENT_MESSAGE_BYTES)
      return (this.fail(1009, "message too large"), false);
    if (b.length < off + 4 + len) return false;
    const mask = b.subarray(off, off + 4);
    const payload = Buffer.alloc(len);
    for (let i = 0; i < len; i++) payload[i] = b[off + 4 + i]! ^ mask[i & 3]!;
    this.buf = b.subarray(off + 4 + len);
    this.handleFrame(fin, opcode, payload);
    return true;
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    switch (opcode) {
      case 0: // continuation
        if (this.fragments.length === 0) return this.fail(1002, "unexpected continuation");
        if (payload.length === 0 && !fin) return this.fail(1002, "empty continuation");
        if (this.fragments.length >= MAX_FRAGMENTS) return this.fail(1009, "too many fragments");
        this.fragments.push(payload);
        this.fragmentBytes += payload.length;
        if (fin) this.deliver();
        return;
      case 1: // text
        if (this.fragments.length > 0) return this.fail(1002, "interleaved data frames");
        this.fragments.push(payload);
        this.fragmentBytes = payload.length;
        if (fin) this.deliver();
        return;
      case 2: // binary: not part of the protocol
        this.fragments = [];
        this.fragmentBytes = 0;
        this.violationCb("binary frame");
        return;
      case 8: {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        if (!this.closing) {
          this.closing = true;
          this.closeCode = code;
          this.socket.write(encodeFrame(8, payload.subarray(0, 2)));
        }
        this.socket.end();
        this.armDestroy();
        return;
      }
      case 9:
        this.socket.write(encodeFrame(10, payload));
        return;
      case 10:
        return;
      default:
        this.fail(1002, "unknown opcode");
    }
  }

  private deliver(): void {
    const data = this.fragments.length === 1 ? this.fragments[0]! : concat(this.fragments);
    this.fragments = [];
    this.fragmentBytes = 0;
    let text: string;
    try {
      text = this.decoder.decode(data);
    } catch {
      this.fail(1007, "invalid utf-8");
      return;
    }
    try {
      this.messageCb(text);
    } catch {
      // the handler (GameServer) logs and drops its client itself; this only keeps a throw out of the socket's 'data'
      // event, where it would be an uncaught exception that takes every session down
      this.close(1011);
    }
  }
}

/** Starts listening; `onConnection` runs once per accepted WebSocket (handlers are registered synchronously there). */
export function startWsServer(opts: {
  port: number;
  host: string;
  onConnection: (conn: WsConnection) => void;
  /** Parsed ALLOWED_ORIGINS (server/origin.ts); null/absent = any Origin. A request without an Origin header (netbot,
   *  netsim, server-side bot seats) is always allowed. */
  allowedOrigins?: string[] | null;
  /** Open WebSocket cap (default DEFAULT_MAX_CONNECTIONS); further upgrades get 503. Server-side bot seats connect
   *  through this listener too, so keep it well above MAX_PLAYERS. */
  maxConnections?: number;
  /** Open WebSockets per client address (MAX_CONNECTIONS_PER_IP); further upgrades get 429. 0/absent = no cap. */
  maxConnectionsPerIp?: number;
  /** The server runs behind a proxy that names the client address in this header (TRUST_FLY_CLIENT_IP,
   *  TRUST_CF_CONNECTING_IP). Never set it on a directly exposed server: a client could write any address into it. */
  trustedAddressHeader?: ClientAddressHeader | null;
}): Promise<WsServer> {
  const allowed = opts.allowedOrigins ?? null;
  const maxConnections = opts.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  const http: Server = createServer((req, res) => {
    if (req.method === "GET" && (req.url ?? "").split("?")[0] === "/healthz") {
      const body = JSON.stringify({
        ok: true,
        protocol: PROTOCOL_VERSION,
        version: BUILD_INFO.version,
        commit: BUILD_INFO.commit,
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(426, { "Content-Type": "text/plain", Connection: "close", Upgrade: "websocket" });
    res.end("racing-game server: connect with a WebSocket\n");
  });
  const sockets = new Set<Duplex>();
  const perIp = new AddressCounter(opts.maxConnectionsPerIp ?? 0);
  /** Rejected upgrades still lingering (not in `sockets`): destroyed on close() too. */
  const rejected = new Set<Duplex>();
  /** Answers a rejected upgrade and makes sure the socket goes away: `end` alone leaves a half-open peer (no FIN, no
   *  reset) holding the file descriptor for ever. */
  const reject = (socket: Duplex, status: string): void => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    rejected.add(socket);
    socket.once("close", () => rejected.delete(socket));
    setTimeout(() => socket.destroy(), CLOSE_GRACE_MS).unref();
  };
  http.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    // after 'upgrade' Node no longer handles this socket's errors: a reset on a rejected upgrade would otherwise be an
    // uncaught exception (SocketConnection adds its own listener on the accepted path)
    socket.on("error", () => socket.destroy());
    const origin = req.headers.origin;
    if (allowed !== null && typeof origin === "string" && !isOriginAllowed(origin, allowed)) {
      return reject(socket, "403 Forbidden");
    }
    const key = clientKey(
      (socket as { remoteAddress?: string }).remoteAddress,
      req.headers,
      opts.trustedAddressHeader ?? null,
    );
    if (!perIp.tryAdd(key)) return reject(socket, "429 Too Many Requests");
    const refuse = (status: string): void => {
      perIp.remove(key);
      reject(socket, status);
    };
    if (sockets.size >= maxConnections) return refuse("503 Service Unavailable");
    const wsKey = req.headers["sec-websocket-key"];
    const version = req.headers["sec-websocket-version"];
    if (typeof wsKey !== "string" || version !== "13" || (req.headers.upgrade ?? "").toLowerCase() !== "websocket")
      return refuse("400 Bad Request");
    const accept = createHash("sha1")
      .update(wsKey + GUID)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      perIp.remove(key);
    });
    opts.onConnection(new SocketConnection(socket as ConstructorParameters<typeof SocketConnection>[0]));
  });
  return new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port, opts.host, () => {
      const addr = http.address();
      const port = typeof addr === "object" && addr ? addr.port : opts.port;
      resolve({
        port,
        openConnections: () => new Promise((res) => http.getConnections((_e, n) => res(n))),
        close: () =>
          new Promise<void>((res) => {
            for (const s of sockets) s.destroy();
            for (const s of rejected) s.destroy();
            http.close(() => res());
          }),
      });
    });
  });
}
