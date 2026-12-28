import { handoffJson, handoffRedirect } from "@/lib/jadwal-handoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return handoffRedirect(req);
}

export function POST(req: Request) {
  return handoffJson(req);
}
