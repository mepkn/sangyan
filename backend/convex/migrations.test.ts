/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => vi.stubEnv("ALLOWED_EMAILS", " First@Example.com , second@example.com"));
afterEach(() => vi.unstubAllEnvs());

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const first = await ctx.db.insert("users", { email: "first@example.com", emailVerificationTime: 1 });
    const second = await ctx.db.insert("users", { email: "second@example.com", emailVerificationTime: 1 });
    // Ownerless rows, as written before notes were per user.
    const react = await ctx.db.insert("nodes", { kind: "section", title: "React", slug: "react", order: 0, updatedAt: 1 });
    const hooks = await ctx.db.insert("nodes", { kind: "section", title: "Hooks", parentId: react, topicId: react, order: 0, updatedAt: 1 });
    const page = await ctx.db.insert("nodes", { kind: "page", title: "useEffect", parentId: hooks, topicId: react, order: 0, updatedAt: 1 });
    await ctx.db.insert("contents", { nodeId: page, markdown: "hello", updatedAt: 1 });
    // A row that already has an owner must stay with it.
    await ctx.db.insert("nodes", { userId: second, kind: "section", title: "Mine", slug: "mine", order: 0, updatedAt: 1 });
    return { first, second };
  });
  return { t, ...ids };
}

it("assigns every ownerless node and page body to the first email in ALLOWED_EMAILS", async () => {
  const { t, first, second } = await setup();
  const result = await t.action(internal.migrations.assignOwnerlessNotes, {});
  expect(result).toEqual({ userId: first, nodes: 3, contents: 1 });

  const { nodes, contents } = await t.run(async (ctx) => ({
    nodes: await ctx.db.query("nodes").collect(),
    contents: await ctx.db.query("contents").collect(),
  }));
  expect(nodes.filter((n) => n.title !== "Mine").every((n) => n.userId === first)).toBe(true);
  expect(nodes.find((n) => n.title === "Mine")!.userId).toBe(second);
  expect(contents.every((c) => c.userId === first)).toBe(true);
});

it("can run again, and changes nothing the second time", async () => {
  const { t, first } = await setup();
  await t.action(internal.migrations.assignOwnerlessNotes, {});
  expect(await t.action(internal.migrations.assignOwnerlessNotes, {})).toEqual({ userId: first, nodes: 0, contents: 0 });
});

it("handles more rows than one batch", async () => {
  const { t, first } = await setup();
  await t.run(async (ctx) => {
    for (let i = 0; i < 450; i++) await ctx.db.insert("nodes", { kind: "section", title: `T${i}`, slug: `t${i}`, order: i, updatedAt: 1 });
    const nodeId = (await ctx.db.query("nodes").first())!._id;
    for (let i = 0; i < 45; i++) await ctx.db.insert("contents", { nodeId, markdown: `m${i}`, updatedAt: 1 });
  });
  expect(await t.action(internal.migrations.assignOwnerlessNotes, {})).toEqual({ userId: first, nodes: 453, contents: 46 });
  const left = await t.run(async (ctx) => (await ctx.db.query("nodes").collect()).filter((n) => n.userId === undefined).length);
  expect(left).toBe(0);
});

it("refuses when ALLOWED_EMAILS is empty or the owner has no verified account, and changes nothing", async () => {
  const { t } = await setup();
  vi.stubEnv("ALLOWED_EMAILS", "");
  await expect(t.action(internal.migrations.assignOwnerlessNotes, {})).rejects.toThrow(/ALLOWED_EMAILS is empty/);
  vi.stubEnv("ALLOWED_EMAILS", "nobody@example.com");
  await expect(t.action(internal.migrations.assignOwnerlessNotes, {})).rejects.toThrow(/Expected one verified user/);
  // An unverified sign-up alone does not count.
  await t.run(async (ctx) => void (await ctx.db.insert("users", { email: "nobody@example.com" })));
  await expect(t.action(internal.migrations.assignOwnerlessNotes, {})).rejects.toThrow(/found 0 \(1 rows/);
  const unowned = await t.run(async (ctx) => (await ctx.db.query("nodes").collect()).filter((n) => n.userId === undefined).length);
  expect(unowned).toBe(3);
});
