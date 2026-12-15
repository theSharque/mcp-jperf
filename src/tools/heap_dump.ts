import { existsSync, mkdirSync, statSync } from "node:fs";
import { z } from "zod";
import { runJcmd } from "../utils/jdk.js";
import { HEAP_DUMP_PATH, RECORDINGS_DIR } from "../utils/paths.js";
import { formatError } from "../utils/errors.js";

export const heapDumpSchema = z.object({
  pid: z.number().int().positive(),
});

export type HeapDumpInput = z.infer<typeof heapDumpSchema>;

export async function heapDump(input: HeapDumpInput): Promise<string> {
  const { pid } = input;

  if (!existsSync(RECORDINGS_DIR)) {
    mkdirSync(RECORDINGS_DIR, { recursive: true });
  }

  runJcmd(pid, "GC.heap_dump", [HEAP_DUMP_PATH]);

  if (!existsSync(HEAP_DUMP_PATH)) {
    return formatError(
      "Heap dump command completed but file was not found.",
      "HEAP_DUMP_FAILED",
      "Check disk space and write permissions for recordings/."
    );
  }

  const stats = statSync(HEAP_DUMP_PATH);
  return JSON.stringify(
    {
      filepath: HEAP_DUMP_PATH,
      fileSize: stats.size,
      status: "saved",
      hint: "Use parse_hprof_histogram on this file (or any client .hprof). Path to GC Roots still needs Eclipse MAT.",
      matPathToGcRoots: [
        "parse_hprof_histogram for shallow class histogram; optional classPrefix to filter a package.",
        "In Eclipse MAT: Histogram → right-click class → Path to GC Roots → exclude weak/soft references.",
        "This confirms retention chains; profile_memory OldObjectSample only shows allocation sites.",
      ],
      nextSteps: [
        "Run parse_hprof_histogram with filepath heap_dump or the absolute path. For GC roots, use MAT.",
      ],
    },
    null,
    2
  );
}
