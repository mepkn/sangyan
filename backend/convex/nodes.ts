import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { currentEditorId, getOwnedNode, requireEditor } from "./lib/access";

const kind = v.union(v.literal("section"), v.literal("page"));

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "topic"
  );
}

function cleanTitle(title: string): string {
  const t = title.trim();
  if (!t) throw new ConvexError("Title cannot be empty.");
  if (t.length > 200) throw new ConvexError("Title is too long.");
  return t;
}

/** Children of a node the caller already owns (everything below a node has its owner). */
function children(ctx: QueryCtx, parentId: Id<"nodes">) {
  return ctx.db
    .query("nodes")
    .withIndex("by_parent", (q) => q.eq("parentId", parentId))
    .collect();
}

/** The user's topics, in order. */
function topicsOf(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db
    .query("nodes")
    .withIndex("by_user_parent", (q) => q.eq("userId", userId).eq("parentId", undefined))
    .collect();
}

async function uniqueSlug(ctx: QueryCtx, userId: Id<"users">, title: string, except?: Id<"nodes">) {
  const base = slugify(title);
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const taken = await ctx.db
      .query("nodes")
      .withIndex("by_user_slug", (q) => q.eq("userId", userId).eq("slug", slug))
      .first();
    if (taken === null || taken._id === except) return slug;
  }
}

export const viewer = query({
  args: {},
  handler: async (ctx) => ({ canEdit: (await currentEditorId(ctx)) !== null }),
});

export const topics = query({
  args: {},
  handler: async (ctx) => {
    const userId = await currentEditorId(ctx);
    if (userId === null) return [];
    const topics = await topicsOf(ctx, userId);
    return Promise.all(
      topics.map(async (t) => ({
        ...t,
        pageCount: (
          await ctx.db
            .query("nodes")
            .withIndex("by_topic", (q) => q.eq("topicId", t._id))
            .collect()
        ).filter((n) => n.kind === "page").length,
      })),
    );
  },
});

/** A topic and every node below it, flat; the client builds the tree. */
export const topicTree = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const userId = await currentEditorId(ctx);
    if (userId === null) return null;
    const topic = await ctx.db
      .query("nodes")
      .withIndex("by_user_slug", (q) => q.eq("userId", userId).eq("slug", slug))
      .first();
    if (topic === null) return null;
    const nodes = await ctx.db
      .query("nodes")
      .withIndex("by_topic", (q) => q.eq("topicId", topic._id))
      .collect();
    return { topic, nodes };
  },
});

/** Every page title, for the Ctrl+K finder. */
export const allPages = query({
  args: {},
  handler: async (ctx) => {
    const userId = await currentEditorId(ctx);
    if (userId === null) return [];
    const nodes = await ctx.db
      .query("nodes")
      .withIndex("by_user_parent", (q) => q.eq("userId", userId))
      .collect();
    const byId = new Map(nodes.map((n) => [n._id, n]));
    return nodes
      .filter((n) => n.kind === "page")
      .map((n) => {
        const trail: string[] = [];
        for (let p = n.parentId && byId.get(n.parentId); p; p = p.parentId && byId.get(p.parentId)) {
          trail.unshift(p.title);
        }
        const topic = n.topicId ? byId.get(n.topicId) : undefined;
        return { _id: n._id, title: n.title, trail, topicSlug: topic?.slug ?? "" };
      });
  },
});

export const content = query({
  args: { nodeId: v.id("nodes") },
  handler: async (ctx, { nodeId }) => {
    const userId = await currentEditorId(ctx);
    const node = await ctx.db.get(nodeId);
    // Someone else's page reads as an empty one, the same as a missing page.
    if (userId === null || node === null || node.userId !== userId) return { markdown: "", updatedAt: null };
    const row = await ctx.db
      .query("contents")
      .withIndex("by_node", (q) => q.eq("nodeId", nodeId))
      .first();
    return { markdown: row?.markdown ?? "", updatedAt: row?.updatedAt ?? null };
  },
});

export const createTopic = mutation({
  args: { title: v.string() },
  handler: async (ctx, { title }) => {
    const userId = await requireEditor(ctx);
    title = cleanTitle(title);
    const siblings = await topicsOf(ctx, userId);
    const slug = await uniqueSlug(ctx, userId, title);
    await ctx.db.insert("nodes", {
      userId,
      kind: "section",
      title,
      slug,
      order: siblings.length,
      updatedAt: Date.now(),
    });
    return slug;
  },
});

/** Adds a section or page at the end of `parent`, which `userId` must own; shared with kunji's add_note. */
export async function insertNode(
  ctx: MutationCtx,
  userId: Id<"users">,
  parent: Doc<"nodes">,
  kind: Doc<"nodes">["kind"],
  title: string,
): Promise<Id<"nodes">> {
  if (parent.userId !== userId) throw new ConvexError("Not found.");
  if (parent.kind !== "section") throw new ConvexError("Pages cannot contain other items.");
  const siblings = await children(ctx, parent._id);
  return ctx.db.insert("nodes", {
    userId,
    kind,
    title: cleanTitle(title),
    parentId: parent._id,
    topicId: parent.topicId ?? parent._id,
    order: siblings.length,
    updatedAt: Date.now(),
  });
}

export const create = mutation({
  args: { parentId: v.id("nodes"), kind, title: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireEditor(ctx);
    return insertNode(ctx, userId, await getOwnedNode(ctx, userId, args.parentId), args.kind, args.title);
  },
});

export const rename = mutation({
  args: { id: v.id("nodes"), title: v.string() },
  handler: async (ctx, { id, title }) => {
    const userId = await requireEditor(ctx);
    const node = await getOwnedNode(ctx, userId, id);
    title = cleanTitle(title);
    const patch: Partial<Doc<"nodes">> = { title, updatedAt: Date.now() };
    if (node.parentId === undefined) patch.slug = await uniqueSlug(ctx, userId, title, id);
    await ctx.db.patch(id, patch);
    return patch.slug ?? null;
  },
});

async function removeTree(ctx: MutationCtx, id: Id<"nodes">) {
  for (const child of await children(ctx, id)) await removeTree(ctx, child._id);
  const rows = await ctx.db
    .query("contents")
    .withIndex("by_node", (q) => q.eq("nodeId", id))
    .collect();
  for (const row of rows) await ctx.db.delete(row._id);
  await ctx.db.delete(id);
}

export const remove = mutation({
  args: { id: v.id("nodes") },
  handler: async (ctx, { id }) => {
    const userId = await requireEditor(ctx);
    await getOwnedNode(ctx, userId, id);
    await removeTree(ctx, id);
  },
});

/** Moves a node under `parentId` (a section in the same topic) at `index`. */
export const move = mutation({
  args: { id: v.id("nodes"), parentId: v.id("nodes"), index: v.number() },
  handler: async (ctx, { id, parentId, index }) => {
    const userId = await requireEditor(ctx);
    const node = await getOwnedNode(ctx, userId, id);
    const parent = await getOwnedNode(ctx, userId, parentId);
    if (node.parentId === undefined) throw new ConvexError("Topics cannot be moved.");
    if (parent.kind !== "section") throw new ConvexError("Pages cannot contain other items.");
    if ((parent.topicId ?? parent._id) !== node.topicId) throw new ConvexError("Cannot move between topics.");
    // Refuse to move a section into itself or its own descendants.
    for (let p: Doc<"nodes"> | null = parent; p; p = p.parentId ? await ctx.db.get(p.parentId) : null) {
      if (p._id === id) throw new ConvexError("Cannot move a section into itself.");
    }
    const siblings = (await children(ctx, parentId)).filter((n) => n._id !== id);
    siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, node);
    for (const [i, s] of siblings.entries()) {
      if (s._id === id) await ctx.db.patch(id, { parentId, order: i });
      else if (s.order !== i) await ctx.db.patch(s._id, { order: i });
    }
  },
});

/** Moves a topic to `index` among the user's topics on the home page. */
export const moveTopic = mutation({
  args: { id: v.id("nodes"), index: v.number() },
  handler: async (ctx, { id, index }) => {
    const userId = await requireEditor(ctx);
    const topic = await getOwnedNode(ctx, userId, id);
    if (topic.parentId !== undefined) throw new ConvexError("Only topics can be moved here.");
    const topics = (await topicsOf(ctx, userId)).filter((t) => t._id !== id);
    topics.splice(Math.max(0, Math.min(index, topics.length)), 0, topic);
    for (const [i, t] of topics.entries()) {
      if (t.order !== i) await ctx.db.patch(t._id, { order: i });
    }
  },
});

export const MAX_PAGE = 500_000;

/** Replaces the markdown of a page `userId` owns; shared with kunji's add_note and append_to_note. */
export async function writePage(ctx: MutationCtx, userId: Id<"users">, nodeId: Id<"nodes">, markdown: string): Promise<number> {
  const node = await getOwnedNode(ctx, userId, nodeId);
  if (node.kind !== "page") throw new ConvexError("Only pages have content.");
  if (markdown.length > MAX_PAGE) throw new ConvexError("Page is too large.");
  const now = Date.now();
  const row = await ctx.db
    .query("contents")
    .withIndex("by_node", (q) => q.eq("nodeId", nodeId))
    .first();
  if (row === null) await ctx.db.insert("contents", { userId, nodeId, markdown, updatedAt: now });
  else if (row.markdown !== markdown) await ctx.db.patch(row._id, { markdown, updatedAt: now });
  await ctx.db.patch(nodeId, { updatedAt: now });
  return now;
}

export const save = mutation({
  args: { nodeId: v.id("nodes"), markdown: v.string() },
  handler: async (ctx, { nodeId, markdown }) => {
    const userId = await requireEditor(ctx);
    return writePage(ctx, userId, nodeId, markdown);
  },
});
