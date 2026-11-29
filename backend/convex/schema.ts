import { defineSchema, defineTable } from "convex/server";
import { authTables } from "@convex-dev/auth/server";
import { v } from "convex/values";

export default defineSchema({
  ...authTables,
  // The content tree, one tree per user. Topics (React, Svelte...) are top-level
  // sections with a slug and no parent; everything below them carries its topic's id.
  // userId is optional only until migrations:assignOwnerlessNotes has run on prod
  // (it owns the rows written before notes were per user); then make it required.
  nodes: defineTable({
    userId: v.optional(v.id("users")),
    kind: v.union(v.literal("section"), v.literal("page")),
    title: v.string(),
    parentId: v.optional(v.id("nodes")),
    topicId: v.optional(v.id("nodes")),
    slug: v.optional(v.string()),
    order: v.number(),
    updatedAt: v.number(),
  })
    .index("by_parent", ["parentId", "order"])
    .index("by_topic", ["topicId"])
    // A user's topics: parentId undefined. Slugs are unique per user, not globally.
    .index("by_user_parent", ["userId", "parentId", "order"])
    .index("by_user_slug", ["userId", "slug"])
    .searchIndex("search_title", { searchField: "title", filterFields: ["kind", "userId"] }),

  // Page bodies, kept apart so saving a page does not re-send the tree.
  contents: defineTable({
    // Same owner as the node; repeated here so text search can filter by user.
    userId: v.optional(v.id("users")),
    nodeId: v.id("nodes"),
    markdown: v.string(),
    updatedAt: v.number(),
  })
    .index("by_node", ["nodeId"])
    .index("by_user", ["userId"])
    .searchIndex("search_markdown", { searchField: "markdown", filterFields: ["userId"] }),
});
