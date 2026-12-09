// A-005: before any model download, say whether it fits, is tight, or is too big for this machine.
import { freemem, totalmem } from "node:os";
import { statfs } from "node:fs/promises";

export type Fit = "fits" | "tight" | "too_big";
export interface MachineInfo { ramBytes: number; freeRamBytes: number; freeDiskBytes: number }
export interface FitReport { fit: Fit; canDownload: boolean; needRamBytes: number; reasons: string[]; machine: MachineInfo }

/** Runtime overhead on top of the weights (context, activations). */
const OVERHEAD = 1.2;
const GB = 1024 ** 3;
const gb = (n: number) => `${(n / GB).toFixed(1)} GB`;

export async function readMachine(dataDir: string): Promise<MachineInfo> {
  const fs = await statfs(dataDir).catch(() => null);
  return { ramBytes: totalmem(), freeRamBytes: freemem(), freeDiskBytes: fs ? fs.bavail * fs.bsize : 0 };
}

export function assessModelFit(modelBytes: number, machine: MachineInfo): FitReport {
  if (!Number.isFinite(modelBytes) || modelBytes <= 0) throw new RangeError("modelBytes must be a positive number");
  const need = Math.ceil(modelBytes * OVERHEAD);
  const reasons: string[] = [];
  let fit: Fit = "fits";
  if (need > machine.ramBytes * 0.9) { fit = "too_big"; reasons.push(`Needs about ${gb(need)} of memory; this machine has ${gb(machine.ramBytes)}.`); }
  if (modelBytes > machine.freeDiskBytes) { fit = "too_big"; reasons.push(`Needs ${gb(modelBytes)} of disk; ${gb(machine.freeDiskBytes)} is free.`); }
  if (fit !== "too_big") {
    if (need > machine.ramBytes * 0.6) { fit = "tight"; reasons.push(`Uses most of the ${gb(machine.ramBytes)} memory; other apps may slow down.`); }
    if (modelBytes * 2 > machine.freeDiskBytes) { fit = "tight"; reasons.push(`Leaves little free disk (${gb(machine.freeDiskBytes - modelBytes)} after download).`); }
  }
  if (fit === "fits") reasons.push(`Fits: about ${gb(need)} of ${gb(machine.ramBytes)} memory.`);
  return { fit, canDownload: fit !== "too_big", needRamBytes: need, reasons, machine };
}
