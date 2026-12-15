import { isAbsolute, join, resolve } from "node:path";

export const RECORDINGS_DIR = join(process.cwd(), "recordings");
export const OLD_PROFILE_PATH = join(RECORDINGS_DIR, "old_profile.jfr");
export const NEW_PROFILE_PATH = join(RECORDINGS_DIR, "new_profile.jfr");
export const HEAP_DUMP_PATH = join(RECORDINGS_DIR, "heap_dump.hprof");

export const JFR_FILEPATH_DESCRIBE =
  "Path to a .jfr file. Shortcuts: new_profile (default), old_profile. Absolute or cwd-relative path to an existing client recording is fine.";

export const HPROF_FILEPATH_DESCRIBE =
  "Path to a .hprof file. Shortcut: heap_dump (recordings/heap_dump.hprof). Absolute or cwd-relative path to a client dump is fine.";

export const JFR_FILE_NOT_FOUND_HINT =
  "Pass an existing .jfr path (absolute or cwd-relative), or shortcuts new_profile/old_profile after start_profiling/stop_profiling.";

export const HPROF_FILE_NOT_FOUND_HINT =
  "Pass an existing .hprof path, shortcut heap_dump, or create one with the heap_dump tool on a live PID.";

export function resolveProfilePath(filepath: string): string {
  const trimmed = filepath.trim();
  const key = trimmed.toLowerCase().replace(/\.(jfr|hprof)$/, "");
  if (key === "new_profile") return NEW_PROFILE_PATH;
  if (key === "old_profile") return OLD_PROFILE_PATH;
  if (key === "heap_dump") return HEAP_DUMP_PATH;
  return isAbsolute(trimmed) ? trimmed : resolve(process.cwd(), trimmed);
}
