import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SessionSchema, type Session } from "./types.js";

export const HARNESS_DIR = ".harness";
export const MANIFEST_PATH = join(HARNESS_DIR, "manifest.json");
export const SESSION_PATH = join(HARNESS_DIR, "session.json");

export async function readSession(cwd: string = process.cwd()): Promise<Session | null> {
  const path = join(cwd, SESSION_PATH);
  try {
    const raw = await readFile(path, "utf8");
    return SessionSchema.parse(JSON.parse(raw));
  } catch (err: unknown) {
    if (isNodeError(err) && err.code === "ENOENT") return null;
    throw err;
  }
}

export async function writeSession(
  session: Session,
  cwd: string = process.cwd(),
): Promise<void> {
  const path = join(cwd, SESSION_PATH);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(session, null, 2), "utf8");
}

function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}
