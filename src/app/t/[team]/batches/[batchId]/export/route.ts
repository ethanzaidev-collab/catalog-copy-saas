import { operations } from "@/server/operations";
import { download, respond } from "@/web/call";

export async function GET(request: Request, { params }: RouteContext<"/t/[team]/batches/[batchId]/export">) {
  const { team, batchId } = await params;
  const format = new URL(request.url).searchParams.get("format") === "google" ? "google" : "csv";
  return respond(operations.exportBatch, team, { batchId, format }, ({ filename, type, text }) => download(filename, type, text));
}
