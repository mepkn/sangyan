import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { allowedEmails } from "./lib/allowlist";

// One-off: notes used to be one shared tree with no owner. This gives every
// ownerless topic, section, page and page body to the user whose email comes
// first in ALLOWED_EMAILS. Run it once per deployment right after deploying
// per-user notes, then delete this file:
//   npx convex run migrations:assignOwnerlessNotes
// Safe to run again (it only touches rows without an owner).

const NODE_BATCH = 200;
// Page bodies can be large (500,000 characters at most); keep a batch well under the 16 MiB read limit.
const CONTENT_BATCH = 20;

export const ownerId = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"users">> => {
    const email = allowedEmails()[0];
    if (!email) throw new ConvexError("ALLOWED_EMAILS is empty; there is no owner to assign.");
    const users = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .take(10);
    // An unverified sign-up can leave a second row with the same email; only a verified one counts.
    const verified = users.filter((u) => u.emailVerificationTime !== undefined);
    if (verified.length !== 1) {
      throw new ConvexError(
        `Expected one verified user for ${email}, found ${verified.length} (${users.length} rows with that email). Sign up first, or fix the duplicates.`,
      );
    }
    return verified[0]._id;
  },
});

export const assignBatch = internalMutation({
  args: { userId: v.id("users"), table: v.union(v.literal("nodes"), v.literal("contents")) },
  handler: async (ctx, { userId, table }): Promise<number> => {
    // Ownerless rows have no userId, so each batch finds the next ones until none are left.
    const rows =
      table === "nodes"
        ? await ctx.db.query("nodes").withIndex("by_user_parent", (q) => q.eq("userId", undefined)).take(NODE_BATCH)
        : await ctx.db.query("contents").withIndex("by_user", (q) => q.eq("userId", undefined)).take(CONTENT_BATCH);
    for (const row of rows) await ctx.db.patch(row._id, { userId });
    return rows.length;
  },
});

export const assignOwnerlessNotes = internalAction({
  args: {},
  handler: async (ctx): Promise<{ userId: Id<"users">; nodes: number; contents: number }> => {
    const userId = await ctx.runQuery(internal.migrations.ownerId, {});
    const counts = { nodes: 0, contents: 0 };
    for (const table of ["nodes", "contents"] as const) {
      for (;;) {
        const n = await ctx.runMutation(internal.migrations.assignBatch, { userId, table });
        counts[table] += n;
        if (n === 0) break;
      }
    }
    console.log(`Assigned ${counts.nodes} nodes and ${counts.contents} page bodies to ${userId}.`);
    return { userId, ...counts };
  },
});
