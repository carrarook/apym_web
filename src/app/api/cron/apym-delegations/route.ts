import { NextRequest, NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/cron-auth";
import { ApiErrors } from "@/lib/api-handler";
import { dispatchApymWorkoutDelegationOutbox } from "@/lib/apym/workout-delegation-dispatcher";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!verifyCronRequest(request)) return ApiErrors.unauthorized();
  try {
    const result = await dispatchApymWorkoutDelegationOutbox(20);
    return NextResponse.json({ success: result.failed === 0, ...result }, { status: result.failed === 0 ? 200 : 207 });
  } catch {
    return NextResponse.json({ success: false, code: "delegation_dispatch_unavailable" }, { status: 503 });
  }
}
