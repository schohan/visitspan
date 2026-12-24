import { closeMongo, getMongoDb } from "@/lib/db-config";
import { safeErrorMessage } from "@/lib/errors";
import { logAudit } from "@/lib/middleware/audit";
import { isSuperadmin } from "@/lib/middleware/tenant";
import { grantSuperadmin, removeSuperadmin, superadminIds } from "@/lib/modules/admin/superadmins";
import { settings } from "@/lib/settings";
import type { UserDoc } from "@/lib/types";
import { requireEmail } from "@/lib/validate";

const USAGE = `Usage:
  superadmin list
  superadmin add <email>
  superadmin remove <email>

A superadmin manages every tenant and user. The account must already exist.
The last superadmin cannot be removed.
`;

async function main([command, address, ...rest]: string[]): Promise<void> {
  const change = command === "add" || command === "remove";
  if (rest.length > 0 || (change ? !address : command !== "list" || address)) {
    process.stdout.write(USAGE);
    if (command !== undefined && command !== "--help" && command !== "-h") process.exitCode = 1;
    return;
  }
  console.log(`Environment ${settings.environment}, database ${settings.mongoDb}`);
  const db = await getMongoDb();
  const users = db.collection<UserDoc>("users");
  if (!change) {
    for (const user of await users.find({ _id: { $in: await superadminIds(db) } }).sort({ email: 1 }).toArray()) console.log(user.email);
    return;
  }

  const email = requireEmail(address);
  const user = await users.findOne({ email, deletedAt: null });
  if (!user) throw new Error(`No account found for ${email}.`);
  if (command === "add" && user.suspendedAt) throw new Error(`${email} is suspended. Reactivate the account first.`);
  const before = await isSuperadmin(db, user._id);
  if (before === (command === "add")) {
    console.log(`${email} ${before ? "is already" : "is not"} a superadmin.`);
    return;
  }
  await (command === "add" ? grantSuperadmin : removeSuperadmin)(db, user._id);
  await logAudit(db, {
    organizationId: null,
    actor: { userId: user._id.toHexString(), type: "system" },
    action: command === "add" ? "user.superadmin_add" : "user.superadmin_remove",
    resourceType: "user",
    resourceId: user._id.toHexString(),
    before: { superadmin: before },
    after: { superadmin: !before },
    metadata: { ip: "", userAgent: "superadmin.ts", correlationId: "superadmin-cli" },
  });
  console.log(`${email} is ${before ? "no longer" : "now"} a superadmin.`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
} finally {
  await closeMongo();
}
