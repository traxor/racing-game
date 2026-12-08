// WebGPU health counters (no DOM): uncaptured errors and device loss seen since boot, plus the debug fault flag.
let errors = 0;
let lost = false;
const messages: string[] = [];
let fault: "white" | null = null;

export function noteGpuError(msg: string): void {
  errors++;
  if (messages.length < 5) messages.push(msg.slice(0, 300));
}
export function noteGpuLost(msg: string): void {
  lost = true;
  noteGpuError(`device lost: ${msg}`);
}
export const gpuErrorCount = (): number => errors;
export const gpuDeviceLost = (): boolean => lost;
export const gpuErrorMessages = (): readonly string[] => messages;
export function resetGpuErrors(): void {
  errors = 0;
  lost = false;
  messages.length = 0;
}

/** Debug (?gpufault=white): PostProcessing blows the exposure up while FSR is active, a real broken frame. */
export function setDebugFault(f: "white" | null): void {
  fault = f;
}
export const debugFault = (): "white" | null => fault;
