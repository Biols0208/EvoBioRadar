// Serialized atomic file writes to prevent same-millisecond .tmp collisions and stale snapshot overwrites.
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

let writeSeq = 0;

export async function atomicWriteText(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  writeSeq = (writeSeq + 1) % 1_000_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${writeSeq}.tmp`;
  try {
    await writeFile(tmpPath, content, "utf8");
    await rename(tmpPath, filePath);
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      // Ignore cleanup error if temp file was never created.
    }
    throw err;
  }
}

/**
 * Single-flight coalescing runner for disk snapshot backups.
 * If called again while running, runs one trailing pass after the current pass finishes
 * so the newest DB state is always persisted without overlapping temp-file writes.
 */
export function createSerializedTask(fn: () => Promise<void>): () => Promise<void> {
  let active: Promise<void> | null = null;
  let dirty = false;

  const runLoop = async (): Promise<void> => {
    try {
      do {
        dirty = false;
        await fn();
      } while (dirty);
    } finally {
      active = null;
    }
  };

  return () => {
    if (active) {
      dirty = true;
      return active;
    }
    active = runLoop();
    return active;
  };
}
