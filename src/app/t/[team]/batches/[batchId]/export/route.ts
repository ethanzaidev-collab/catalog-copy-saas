import { operations } from "@/server/operations";
import { respond } from "@/web/call";

export async function GET(_: Request, { params }: RouteContext<"/t/[team]/batches/[batchId]/export">) {
  const { team, batchId } = await params;
  return respond(
    operations.exportBatch,
    team,
    { batchId },
    ({ filename, csv }) =>
      new Response(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        },
      }),
  );
}
