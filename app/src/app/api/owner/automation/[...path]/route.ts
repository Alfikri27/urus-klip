import { proxyAutomation } from "@/lib/ownerAuth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  return proxyAutomation(req, (await ctx.params).path);
}

export { handle as GET, handle as POST, handle as DELETE };
