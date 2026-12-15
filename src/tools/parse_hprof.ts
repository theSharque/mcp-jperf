import { existsSync } from "node:fs";
import { z } from "zod";
import { parseHprofHistogram } from "../utils/hprof-histogram.js";
import { formatError } from "../utils/errors.js";
import { HPROF_FILE_NOT_FOUND_HINT, resolveProfilePath } from "../utils/paths.js";

export const parseHprofHistogramSchema = z.object({
  filepath: z.string().describe("Path to .hprof. Shortcut heap_dump, or absolute/cwd-relative client dump."),
  topN: z.number().int().min(1).max(200).optional().default(20),
  classPrefix: z
    .string()
    .optional()
    .describe("Optional package or class filter, e.g. global.appsec or java.lang.String."),
});

export type ParseHprofHistogramInput = z.infer<typeof parseHprofHistogramSchema>;

type ProgressAwareRequest = {
  _meta?: { progressToken?: string | number };
  notify?: (notification: {
    method: "notifications/progress";
    params: { progressToken: string | number; progress: number; message?: string };
  }) => Promise<void>;
};

export async function parseHprofHistogramTool(
  input: ParseHprofHistogramInput,
  context?: unknown
): Promise<string> {
  const filepath = resolveProfilePath(input.filepath);
  if (!existsSync(filepath)) {
    return formatError(`File not found: ${filepath}`, "FILE_NOT_FOUND", HPROF_FILE_NOT_FOUND_HINT);
  }

  const mcpReq = (context as { mcpReq?: ProgressAwareRequest } | undefined)?.mcpReq;
  const progressToken = mcpReq?._meta?.progressToken;

  try {
    const result = await parseHprofHistogram(filepath, {
      topN: input.topN,
      classPrefix: input.classPrefix,
      onProgress: (bytesRead, fileSize) => {
        if (progressToken === undefined || mcpReq?.notify === undefined) return;
        const pct = fileSize > 0 ? Math.min(99, Math.floor((bytesRead / fileSize) * 100)) : 1;
        void mcpReq.notify({
          method: "notifications/progress",
          params: {
            progressToken,
            progress: Math.max(pct, 1),
            message: `Parsed ${bytesRead} / ${fileSize} bytes of HPROF`,
          },
        });
      },
    });
    return JSON.stringify(result, null, 2);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return formatError(message, "PARSE_ERROR", "Ensure the file is a HotSpot HPROF 1.0.1 or 1.0.2 dump.");
  }
}
