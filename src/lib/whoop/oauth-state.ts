import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const whoopStateCookie = "whoop_oauth_state";
export const whoopStateCookiePath = "/api/whoop/callback";
export const whoopStateLifetimeSeconds = 600;

function sign(payload: string, secret: string) {
  return createHmac("sha256", secret).update("health-tracker-whoop-oauth:" + payload).digest();
}

export function createWhoopOAuthState(userId: string, secret: string, now = Date.now()) {
  const state = randomBytes(32).toString("base64url");
  const expires = now + whoopStateLifetimeSeconds * 1000;
  const payload = Buffer.from(JSON.stringify({ state, userId, expires })).toString("base64url");
  return { state, cookie: payload + "." + sign(payload, secret).toString("base64url") };
}

export function checkWhoopOAuthState(
  cookie: string | undefined,
  state: string | null,
  userId: string | undefined,
  secret: string,
  now = Date.now(),
): boolean {
  if (!cookie || !state || !userId) return false;
  const [payload, mac, trailing] = cookie.split(".");
  if (!payload || !mac || trailing !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(mac)) return false;
  const actual = Buffer.from(mac, "base64url");
  if (!timingSafeEqual(sign(payload, secret), actual)) return false;
  try {
    const saved = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return saved.state === state && saved.userId === userId && Number.isFinite(saved.expires) &&
      saved.expires > now && saved.expires <= now + whoopStateLifetimeSeconds * 1000;
  } catch {
    return false;
  }
}
