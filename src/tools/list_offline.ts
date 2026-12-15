import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { z } from "zod";
import { RECORDINGS_DIR } from "../utils/paths.js";

export const listOfflineFilesSchema = z.object({
  dir: z
    .string()
    .optional()
    .describe("Directory to scan. Default: recordings/ under the MCP process cwd."),
});

export type ListOfflineFilesInput = z.infer<typeof listOfflineFilesSchema>;

const ARTIFACT_EXT = new Set([".jfr", ".hprof"]);

export async function listOfflineFiles(input: ListOfflineFilesInput): Promise<string> {
  const dir = input.dir?.trim() ? resolve(input.dir.trim()) : RECORDINGS_DIR;
  if (!existsSync(dir)) {
    return JSON.stringify(
      {
        dir,
        files: [],
        hint: "Directory does not exist. Pass dir to a folder with .jfr/.hprof, or create recordings via start_profiling/heap_dump.",
      },
      null,
      2
    );
  }

  const names = readdirSync(dir);
  const files = names
    .filter((name) => ARTIFACT_EXT.has(extname(name).toLowerCase()))
    .map((name) => {
      const filepath = join(dir, name);
      const st = statSync(filepath);
      return {
        name,
        filepath,
        fileSize: st.size,
        mtimeMs: st.mtimeMs,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  return JSON.stringify({ dir, files }, null, 2);
}
