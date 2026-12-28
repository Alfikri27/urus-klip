import { proxyGeminiBilling } from "@/lib/ownerAuth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function POST(req: Request) {
  return proxyGeminiBilling(req);
}
