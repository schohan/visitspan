import type { Db } from "mongodb";
import { platformIndexes } from "./0001-platform-indexes";
import { videoProcessingIndexes } from "./0002-video-processing-indexes";
import { premisesIndexes } from "./0003-premises-indexes";
import { reportingAssistant } from "./0004-reporting-assistant";
import { diagnosticIndexes } from "./0005-diagnostic-indexes";
import { removeAuditInviteLinks } from "./0006-remove-audit-invite-links";
import { discountCodes } from "./0007-discount-codes";
import { assumedRoles } from "./0008-assumed-roles";
import { userHistory } from "./0009-user-history";
import { auditSearch } from "./0010-audit-search";
import { jobSearch } from "./0011-job-search";

export type Migration = { id: string; run: (db: Db) => Promise<void> };

/**
 * In the order they run. Add new ones at the end, each in its own file named after its id.
 * Never change one that has been released: databases that already ran it will not run it again.
 * See docs/migrations.md.
 */
export const MIGRATIONS: readonly Migration[] = [
  { id: "0001-platform-indexes", run: platformIndexes },
  { id: "0002-video-processing-indexes", run: videoProcessingIndexes },
  { id: "0003-premises-indexes", run: premisesIndexes },
  { id: "0004-reporting-assistant", run: reportingAssistant },
  { id: "0005-diagnostic-indexes", run: diagnosticIndexes },
  { id: "0006-remove-audit-invite-links", run: removeAuditInviteLinks },
  { id: "0007-discount-codes", run: discountCodes },
  { id: "0008-assumed-roles", run: assumedRoles },
  { id: "0009-user-history", run: userHistory },
  { id: "0010-audit-search", run: auditSearch },
  { id: "0011-job-search", run: jobSearch },
];
