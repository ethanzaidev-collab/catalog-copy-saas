import { operations } from "@/server/operations";
import { respondToKey } from "@/web/call";

export async function GET(request: Request, { params }: RouteContext<"/api/v1/copy/[sku]">) {
  return respondToKey(operations.getApproved, request, { sku: (await params).sku });
}
