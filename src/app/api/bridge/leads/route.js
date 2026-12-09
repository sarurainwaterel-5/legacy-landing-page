import { handleBridgeLeads } from "@/lib/bridge-leads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  return handleBridgeLeads(request, {
    // Lazy import: disabled or unsigned requests never reach the database.
    getDb: async () => (await import("@/lib/prisma")).prisma,
  });
}
