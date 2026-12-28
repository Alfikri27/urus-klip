import { cookies } from "next/headers";
import { OwnerLogin } from "@/components/OwnerLogin";
import { UrusKlipApp } from "@/components/UrusKlipApp";
import { hasSession } from "@/lib/ownerAuth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const jar = await cookies();
  const cookieHeader = jar
    .getAll()
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  const req = new Request("https://urus-klip.local/", {
    headers: cookieHeader ? { cookie: cookieHeader } : {},
  });
  if (!hasSession(req)) return <OwnerLogin />;
  return <UrusKlipApp />;
}
