import { NextResponse } from "next/server";
import { findKidByPassword, setLoginCookie, clearLoginCookie } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let password = "";
  try {
    const body = await req.json();
    password = typeof body?.password === "string" ? body.password : "";
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const kid = findKidByPassword(password);
  if (!kid) {
    return NextResponse.json({ error: "Wrong password" }, { status: 401 });
  }

  await setLoginCookie(kid);
  return NextResponse.json({ name: kid.name });
}

export async function DELETE() {
  await clearLoginCookie();
  return NextResponse.json({ ok: true });
}
