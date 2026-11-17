import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { createOnlineLimit } from "./online-limit.js";

function prismaWith(online: string[]) {
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const prisma = {
    session: {
      findMany: async () => online.map((userId) => ({ userId })),
      updateMany,
    },
  } as unknown as PrismaClient;
  return { prisma, updateMany };
}

describe("createOnlineLimit", () => {
  it("keeps people already online and turns away someone new when full", async () => {
    const { prisma, updateMany } = prismaWith(["a", "b"]);
    const limit = createOnlineLimit(prisma, 2);
    expect(await limit.admit({ id: "s-a", userId: "a" })).toBe(true);
    expect(await limit.admit({ id: "s-c", userId: "c" })).toBe(false);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("admits someone new while there is room", async () => {
    const { prisma } = prismaWith(["a"]);
    const limit = createOnlineLimit(prisma, 2);
    expect(await limit.admit({ id: "s-c", userId: "c" })).toBe(true);
    expect(await limit.admit({ id: "s-d", userId: "d" })).toBe(false);
  });
});
