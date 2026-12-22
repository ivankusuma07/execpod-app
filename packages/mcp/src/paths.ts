import { mkdir, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export class PathError extends Error {
  readonly code = "PATH_NOT_ALLOWED";
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(`..${sep}`));
}

/** Reads a file under `workdir` (symlinks resolved, so they cannot escape), at most `maxBytes`. */
export async function readInside(workdir: string, p: string, maxBytes: number): Promise<Uint8Array> {
  const root = await realpath(workdir);
  let real: string;
  try {
    real = await realpath(resolve(root, p));
  } catch {
    throw new PathError(`input_path not found: ${p}`);
  }
  if (!inside(root, real)) throw new PathError("input_path must be inside the working directory.");
  const h = await open(real, "r");
  try {
    const { size } = await h.stat();
    if (size > maxBytes) throw new PathError(`input_path is ${size} bytes; the limit is ${maxBytes}.`);
    const buf = Buffer.alloc(size);
    await h.read(buf, 0, size, 0);
    return new Uint8Array(buf);
  } finally {
    await h.close();
  }
}

/** Writes a file under `workdir`. The parent directory must resolve inside it (no symlink escape). */
export async function writeInside(workdir: string, p: string, data: Uint8Array): Promise<string> {
  const root = await realpath(workdir);
  const target = resolve(root, p);
  if (!inside(root, target)) throw new PathError("save_to must be inside the working directory.");
  await mkdir(dirname(target), { recursive: true });
  const parent = await realpath(dirname(target));
  if (!inside(root, parent)) throw new PathError("save_to must be inside the working directory.");
  // An existing target that is a symlink must not point outside either.
  const existing = await realpath(target).catch(() => null);
  if (existing && !inside(root, existing))
    throw new PathError("save_to must be inside the working directory.");
  const h = await open(resolve(parent, relative(dirname(target), target)), "w", 0o644);
  try {
    await h.writeFile(data);
  } finally {
    await h.close();
  }
  return relative(root, target) || ".";
}
