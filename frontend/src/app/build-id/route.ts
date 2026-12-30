import { BUILD_ID } from "@/lib/build-version";

export const dynamic = "force-static";

export function GET() {
  return Response.json({ buildId: BUILD_ID });
}
