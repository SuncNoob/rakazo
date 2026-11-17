import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";

/** Someone who used the app this recently counts as online. */
const ONLINE_WINDOW_MS = 5 * 60_000;
/** A session's activity stamp is written at most this often. */
const TOUCH_INTERVAL_MS = 60_000;
/** How long one read of who is online is reused. */
const COUNT_TTL_MS = 10_000;

/**
 * Admits at most `max` people at once: anyone already online stays in, and someone new waits
 * while `max` others used the app in the last few minutes. Activity is the session's updatedAt,
 * so every API instance sees the same count.
 */
export function createOnlineLimit(prisma: PrismaClient, max: number) {
  let cached: { at: number; users: Set<string> } | undefined;
  const touched = new Map<string, number>();

  async function onlineUsers(now: number) {
    if (cached && now - cached.at < COUNT_TTL_MS) return cached.users;
    const rows = await runAsSystem("count who is online", () =>
      prisma.session.findMany({
        where: {
          updatedAt: { gt: new Date(now - ONLINE_WINDOW_MS) },
          expiresAt: { gt: new Date(now) },
        },
        select: { userId: true },
        distinct: ["userId"],
      }),
    );
    cached = { at: now, users: new Set(rows.map((row) => row.userId)) };
    return cached.users;
  }

  async function touch(sessionId: string, now: number) {
    if (now - (touched.get(sessionId) ?? 0) < TOUCH_INTERVAL_MS) return;
    touched.set(sessionId, now);
    if (touched.size > 10_000) touched.delete(touched.keys().next().value!);
    await runAsSystem("mark a session active", () =>
      prisma.session.updateMany({
        where: { id: sessionId, updatedAt: { lt: new Date(now - TOUCH_INTERVAL_MS) } },
        data: { updatedAt: new Date(now) },
      }),
    );
  }

  return {
    /** False when this person would be one more than the limit. */
    async admit(session: { id: string; userId: string }) {
      const now = Date.now();
      const users = await onlineUsers(now);
      if (!users.has(session.userId) && users.size >= max) return false;
      users.add(session.userId);
      await touch(session.id, now);
      return true;
    },
  };
}
