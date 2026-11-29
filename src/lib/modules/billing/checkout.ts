import { jsonError } from "@/lib/errors";
import { runTenant, withRequest } from "@/lib/middleware/tenant";
import { resolveFlag } from "@/lib/modules/flags/flags";

export function startCheckout(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "billing.manage", async (tenant) => {
      const enabled = await resolveFlag(tenant.db, "enableBillingCheckout", tenant.orgId, tenant.org.plan);
      if (enabled !== true) {
        return jsonError(403, "Billing checkout is disabled", "BILLING_CHECKOUT_DISABLED");
      }
      return jsonError(501, "Billing checkout is not configured", "CHECKOUT_NOT_CONFIGURED");
    }),
  );
}
