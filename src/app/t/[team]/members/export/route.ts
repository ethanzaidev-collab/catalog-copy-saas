import { operations } from "@/server/operations";
import { download, respond } from "@/web/call";

export async function GET(_: Request, { params }: RouteContext<"/t/[team]/members/export">) {
  const { team } = await params;
  return respond(operations.exportTeam, team, {}, ({ filename, json }) => download(filename, "application/json", json));
}
