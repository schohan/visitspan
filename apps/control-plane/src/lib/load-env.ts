import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const cwd = process.cwd();
const workspaceRoot = resolve(cwd, "../..");
const inWorkspaceApp = basename(cwd) === "control-plane" && basename(dirname(cwd)) === "apps"
  && existsSync(join(workspaceRoot, "pnpm-workspace.yaml"));

const localRoot = inWorkspaceApp ? workspaceRoot : cwd;

const envFile = join(localRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export function resolveLocalPath(path: string): string {
  return isAbsolute(path) ? path : resolve(localRoot, path);
}
