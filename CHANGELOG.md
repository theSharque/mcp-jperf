# Changelog

## 1.5.0 - 2026-12-15

### Features

- `parse_hprof_histogram`: shallow class histogram from an existing `.hprof` (`filepath`, optional `topN`, `classPrefix`).
- `list_offline_files`: list `.jfr` / `.hprof` on disk (optional `dir`).
- JFR and HPROF tools accept absolute or cwd-relative client paths, not only files under `recordings/`.

### Publishing

- GitHub Actions publishes to npm with OIDC trusted publishing (no `NPM_TOKEN`).

## 1.4.3 - 2026-11-24

### Security

- Refresh transitive dependencies (`npm audit fix`).

## 1.4.2 - 2026-09-27

### Security

- Run `jps` and `jcmd` via `execFileSync` with an argv array (no shell), so MCP tool arguments cannot inject shell commands.
- Refresh transitive dependencies (`npm audit fix`) and bump `tsx` to 4.23.15 so `esbuild` is no longer in the vulnerable 0.27.3–0.28.0 range.

## 1.4.1

- Patch bump after npm audit dependency fixes.
