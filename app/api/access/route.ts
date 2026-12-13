import { NextResponse } from "next/server";
import { ACCESS_COOKIE, accessConfigured, accessToken, checkCode, isUnlocked } from "@/lib/access";
import { handle, readJson } from "@/lib/http";
import { clientIp, createFailureLimiter } from "@/lib/rate-limit";

// 5 wrong codes per IP and 50 across all clients per 15 minutes (per server instance).
const limiter = createFailureLimiter({ windowMs: 15 * 60 * 1000, maxPerKey: 5, maxGlobal: 50 });

export const GET = handle(async () => NextResponse.json({ unlocked: await isUnlocked() }));

export const POST = handle(async (req: Request) => {
  if (!accessConfigured()) {
    return NextResponse.json({ error: "접근 코드가 서버에 설정되지 않았습니다." }, { status: 503 });
  }

  const ip = clientIp(req.headers);
  const wait = limiter.blockedFor(ip);
  if (wait > 0) {
    return NextResponse.json(
      { error: "시도 횟수가 너무 많습니다. 잠시 후 다시 시도해주세요." },
      { status: 429, headers: { "Retry-After": String(wait) } },
    );
  }

  const { code } = await readJson<{ code?: string }>(req);
  if (typeof code !== "string" || !checkCode(code)) {
    limiter.recordFailure(ip);
    // Slow down guessing a little.
    await new Promise((r) => setTimeout(r, 800));
    return NextResponse.json({ error: "코드가 올바르지 않습니다." }, { status: 401 });
  }
  limiter.reset(ip);
  const res = NextResponse.json({ unlocked: true });
  res.cookies.set(ACCESS_COOKIE, accessToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
});

export const DELETE = handle(async () => {
  const res = NextResponse.json({ unlocked: false });
  res.cookies.delete(ACCESS_COOKIE);
  return res;
});
