/// <reference types="node" />
// A Transport (what NetClient talks over) on a LatentSocket: a real WebSocket to the in-process server with simulated
// delay / jitter. Lets netsim drive the real NetClient (the browser's client) instead of a protocol bot. Node only.
import type { Transport } from "../Transport";
import { LatentSocket } from "./LatentSocket";
import type { LinkOpts } from "./LatentSocket";

export class LatentTransport implements Transport {
  readonly sock: LatentSocket;
  constructor(url: string, link: LinkOpts, seed = 1) {
    this.sock = new LatentSocket(url, link, seed);
  }
  send(text: string): void {
    this.sock.send(text);
  }
  close(): void {
    this.sock.close();
  }
  onMessage(cb: (text: string) => void): void {
    this.sock.onText = cb;
  }
  onOpen(cb: () => void): void {
    this.sock.onOpen = cb;
  }
  onClose(cb: () => void): void {
    this.sock.onClose = () => cb();
  }
}
