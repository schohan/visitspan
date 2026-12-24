import { closeMongo, getMongoDb } from "../lib/db-config";
import { runSeeds } from "../lib/boot";
import { isMigrated, migrationStatus, runMigrations } from "../lib/db/migrate";
import { safeErrorMessage } from "../lib/errors";
import { localDatabaseProblem, settings } from "../lib/settings";

const say = (line: string) => console.log(line);

async function migrate(): Promise<void> {
  const ran = await runMigrations(await getMongoDb(), { report: say });
  say(ran.length > 0 ? `Ran ${ran.length} ${ran.length === 1 ? "migration" : "migrations"}.` : "Nothing to migrate.");
}

async function seed(): Promise<void> {
  const db = await getMongoDb();
  if (!(await isMigrated(db))) throw new Error("Run `pnpm db:migrate` first.");
  await runSeeds(db);
  say("Roles, permissions, plan limits and the first superadmin are in place.");
}

/** Reads only, so it may look at any environment. */
async function status(): Promise<void> {
  const { known, newer } = await migrationStatus(await getMongoDb());
  for (const { id, appliedAt } of known) say(`${appliedAt ? appliedAt.toISOString() : "waiting                 "}  ${id}`);
  for (const id of newer) say(`from a newer version      ${id}`);
  const waiting = known.filter((item) => !item.appliedAt).length;
  say(waiting > 0 ? `${waiting} waiting. Run \`pnpm db:migrate\`.` : "Up to date.");
}

const commands: Record<string, () => Promise<void>> = {
  init: async () => { await migrate(); await seed(); },
  migrate,
  seed,
  status,
};

try {
  const name = process.argv[2] ?? "";
  const command = commands[name];
  if (!command) throw new Error(`Usage: db.ts ${Object.keys(commands).join("|")}`);
  say(`Environment ${settings.environment}, database ${settings.mongoDb}`);
  const problem = name === "status" ? null : localDatabaseProblem();
  if (problem) throw new Error(problem);
  await command();
} catch (error) {
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
} finally {
  await closeMongo();
}
