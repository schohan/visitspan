import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const cwd = process.cwd();
const parentWorkspace = resolve(cwd, "../..");
const inWorkspaceApp = basename(cwd) === "control-plane" && basename(dirname(cwd)) === "apps"
  && existsSync(join(parentWorkspace, "pnpm-workspace.yaml"));
const cwdIsWorkspace = existsSync(join(cwd, "pnpm-workspace.yaml"));

const localRoot = inWorkspaceApp ? parentWorkspace : cwd;

// The env file lives in this app. Relative data paths stay at the workspace root.
const envFile = inWorkspaceApp
  ? join(cwd, ".env")
  : cwdIsWorkspace
    ? join(cwd, "apps/control-plane/.env")
    : join(cwd, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export function resolveLocalPath(path: string): string {
  return isAbsolute(path) ? path : resolve(localRoot, path);
}
