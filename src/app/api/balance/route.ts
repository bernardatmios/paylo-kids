import { NextResponse } from "next/server";
import { getLoggedInKid } from "@/lib/auth";
import { fetchAccountView } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const kid = await getLoggedInKid();
  if (!kid) {
    return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  }

  try {
    const view = await fetchAccountView(kid.accountId);
    return NextResponse.json({
      name: kid.name,
      balance: view.balance,
      transactions: view.transactions,
    });
  } catch (err) {
    console.error("Failed to load account view:", err);
    return NextResponse.json(
      { error: "Could not load your account right now. Please try again." },
      { status: 502 },
    );
  }
}
