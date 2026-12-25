import { operations } from "@/server/operations";
import { respond } from "@/web/call";

export async function GET(_: Request, { params }: RouteContext<"/t/[team]/batches/[batchId]/progress">) {
  const { team, batchId } = await params;
  return respond(operations.getBatch, team, { batchId }, ({ status, total, counts }) =>
    Response.json({ status, total, counts }, { headers: { "Cache-Control": "no-store" } }),
  );
}
