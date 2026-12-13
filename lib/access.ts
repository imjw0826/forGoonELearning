import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const ACCESS_COOKIE = "yoyaku_access";

/** Fewer characters than this is guessable; we warn so the owner rotates it. */
const MIN_CODE_LENGTH = 12;

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Both values must be set in the environment. There is no fallback: if either is
 * missing, nothing can be unlocked (fail closed).
 */
function config(): { secret: string; code: string } | null {
  const secret = process.env.SESSION_SECRET?.trim();
  const code = process.env.ACCESS_CODE?.trim();
  if (!secret || !code) return null;
  return { secret, code };
}

let warnedShortCode = false;

export function accessConfigured() {
  const cfg = config();
  if (cfg && cfg.code.length < MIN_CODE_LENGTH && !warnedShortCode) {
    warnedShortCode = true;
    console.warn(`ACCESS_CODE is shorter than ${MIN_CODE_LENGTH} characters; use a long random value.`);
  }
  return cfg !== null;
}

/** Token is bound to the current access code, so changing ACCESS_CODE revokes old cookies. */
export function accessToken() {
  const cfg = config();
  if (!cfg) throw new HttpError(503, "접근 코드가 서버에 설정되지 않았습니다.");
  return createHmac("sha256", cfg.secret).update(`yoyaku:${cfg.code}`).digest("hex");
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function checkCode(code: string) {
  const cfg = config();
  if (!cfg) return false;
  return safeEqual(code.trim(), cfg.code);
}

export async function isUnlocked() {
  if (!config()) return false;
  const jar = await cookies();
  const value = jar.get(ACCESS_COOKIE)?.value;
  return !!value && safeEqual(value, accessToken());
}

/** Call at the top of every mutating route handler. */
export async function requireUnlocked() {
  if (!(await isUnlocked())) throw new HttpError(401, "접근 코드를 먼저 입력해주세요.");
}
