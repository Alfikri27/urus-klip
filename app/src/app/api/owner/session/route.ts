import { login, logout, sessionStatus } from "@/lib/ownerAuth";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return sessionStatus(req);
}

export function POST(req: Request) {
  return login(req);
}

export function DELETE(req: Request) {
  return logout(req);
}
