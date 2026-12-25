import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { newTest, signedInUser } from "./test.helpers";

afterEach(() => vi.unstubAllEnvs());

/** Alice and Bob each with a topic "React" holding a section and a page. */
async function setup() {
  const t = newTest();
  const alice = await signedInUser(t, "alice@example.com");
  const bob = await signedInUser(t, "bob@example.com");
  const build = async (who: typeof alice, text: string) => {
    const slug = await who.mutation(api.nodes.createTopic, { title: "React" });
    const { topic } = (await who.query(api.nodes.topicTree, { slug }))!;
    const section = await who.mutation(api.nodes.create, { parentId: topic._id, kind: "section", title: "Hooks" });
    const page = await who.mutation(api.nodes.create, { parentId: section, kind: "page", title: "useEffect" });
    await who.mutation(api.nodes.save, { nodeId: page, markdown: text });
    return { slug, topic: topic._id, section, page };
  };
  const a = await build(alice, "alice's secret");
  const b = await build(bob, "bob's secret");
  return { t, alice, bob, a, b };
}

test("only allowlisted editors can write", async () => {
  const t = newTest();
  await expect(t.mutation(api.nodes.createTopic, { title: "React" })).rejects.toThrow(/Not signed in/);
  const outsider = await signedInUser(t, "eve@example.com");
  await expect(outsider.mutation(api.nodes.createTopic, { title: "React" })).rejects.toThrow(/Not signed in/);

  const bob = await signedInUser(t, "bob@example.com");
  expect(await bob.mutation(api.nodes.createTopic, { title: "React" })).toBe("react");
  expect((await bob.query(api.nodes.topics, {})).map((x) => x.title)).toEqual(["React"]);
});

test("signed-out visitors, and signed-in users off the allowlist, see nothing", async () => {
  const { t, a } = await setup();
  const eve = await signedInUser(t, "eve@example.com");
  for (const who of [t, eve]) {
    expect(await who.query(api.nodes.viewer, {})).toEqual({ canEdit: false });
    expect(await who.query(api.nodes.topics, {})).toEqual([]);
    expect(await who.query(api.nodes.topicTree, { slug: a.slug })).toBeNull();
    expect(await who.query(api.nodes.allPages, {})).toEqual([]);
    expect(await who.query(api.nodes.content, { nodeId: a.page })).toEqual({ markdown: "", updatedAt: null });
  }
});

test("each user sees only their own notes, and slugs are per user", async () => {
  const { alice, bob, a, b } = await setup();
  // Both made "React" and both got the plain slug: slugs only clash within one user.
  expect(a.slug).toBe("react");
  expect(b.slug).toBe("react");
  expect(a.topic).not.toBe(b.topic);

  const aliceTopics = await alice.query(api.nodes.topics, {});
  expect(aliceTopics.map((x) => [x._id, x.pageCount])).toEqual([[a.topic, 1]]);
  const bobTopics = await bob.query(api.nodes.topics, {});
  expect(bobTopics.map((x) => [x._id, x.pageCount])).toEqual([[b.topic, 1]]);

  const aliceTree = await alice.query(api.nodes.topicTree, { slug: "react" });
  expect(aliceTree!.nodes.map((n) => n._id).sort()).toEqual([a.section, a.page].sort());
  const bobTree = await bob.query(api.nodes.topicTree, { slug: "react" });
  expect(bobTree!.topic._id).toBe(b.topic);

  expect((await alice.query(api.nodes.allPages, {})).map((p) => p._id)).toEqual([a.page]);
  expect((await bob.query(api.nodes.allPages, {})).map((p) => p._id)).toEqual([b.page]);

  expect((await alice.query(api.nodes.content, { nodeId: a.page })).markdown).toBe("alice's secret");
  // By-id read of the other user's page gives nothing, same as a page that is empty.
  expect(await alice.query(api.nodes.content, { nodeId: b.page })).toEqual({ markdown: "", updatedAt: null });

  // A topic of one's own with the same name gets -2 only for that user.
  expect(await alice.mutation(api.nodes.createTopic, { title: "React" })).toBe("react-2");
  expect(await bob.mutation(api.nodes.createTopic, { title: "Svelte" })).toBe("svelte");
  expect((await alice.query(api.nodes.topicTree, { slug: "svelte" }))).toBeNull();
});

test("nobody can change another user's nodes by id", async () => {
  const { t, alice, bob, a, b } = await setup();
  const gone = /Not found/;
  await expect(alice.mutation(api.nodes.save, { nodeId: b.page, markdown: "hacked" })).rejects.toThrow(gone);
  await expect(alice.mutation(api.nodes.rename, { id: b.topic, title: "Mine" })).rejects.toThrow(gone);
  await expect(alice.mutation(api.nodes.rename, { id: b.page, title: "Mine" })).rejects.toThrow(gone);
  await expect(alice.mutation(api.nodes.remove, { id: b.topic })).rejects.toThrow(gone);
  await expect(alice.mutation(api.nodes.remove, { id: b.page })).rejects.toThrow(gone);
  // Adding under the other user's section, or moving one's own page into it or out of it.
  await expect(alice.mutation(api.nodes.create, { parentId: b.section, kind: "page", title: "x" })).rejects.toThrow(gone);
  await expect(alice.mutation(api.nodes.move, { id: a.page, parentId: b.section, index: 0 })).rejects.toThrow(gone);
  await expect(alice.mutation(api.nodes.move, { id: b.page, parentId: a.section, index: 0 })).rejects.toThrow(gone);
  // Signed out is refused the same way.
  await expect(t.mutation(api.nodes.save, { nodeId: a.page, markdown: "x" })).rejects.toThrow(/Not signed in/);

  // Bob's notes are untouched.
  expect((await bob.query(api.nodes.content, { nodeId: b.page })).markdown).toBe("bob's secret");
  const tree = await bob.query(api.nodes.topicTree, { slug: "react" });
  expect(tree!.nodes.map((n) => n.title).sort()).toEqual(["Hooks", "useEffect"]);
  expect(tree!.topic.title).toBe("React");
});

test("a user can still edit, move and delete their own notes", async () => {
  const { alice, a } = await setup();
  await alice.mutation(api.nodes.save, { nodeId: a.page, markdown: "updated" });
  expect((await alice.query(api.nodes.content, { nodeId: a.page })).markdown).toBe("updated");
  expect(await alice.mutation(api.nodes.rename, { id: a.topic, title: "Svelte" })).toBe("svelte");
  await alice.mutation(api.nodes.move, { id: a.page, parentId: a.topic, index: 0 });
  await alice.mutation(api.nodes.remove, { id: a.topic });
  expect(await alice.query(api.nodes.topics, {})).toEqual([]);
  expect(await alice.query(api.nodes.allPages, {})).toEqual([]);
});

test("topics can be rearranged, by their owner only", async () => {
  const { t, alice, bob, a, b } = await setup();
  await alice.mutation(api.nodes.createTopic, { title: "Svelte" });
  await alice.mutation(api.nodes.createTopic, { title: "Express" });
  await bob.mutation(api.nodes.createTopic, { title: "Go" });
  const titles = async (who: typeof alice) => (await who.query(api.nodes.topics, {})).map((x) => x.title);

  await alice.mutation(api.nodes.moveTopic, { id: a.topic, index: 1 });
  expect(await titles(alice)).toEqual(["Svelte", "React", "Express"]);
  await alice.mutation(api.nodes.moveTopic, { id: a.topic, index: 99 });
  expect(await titles(alice)).toEqual(["Svelte", "Express", "React"]);
  await alice.mutation(api.nodes.moveTopic, { id: a.topic, index: -1 });
  expect(await titles(alice)).toEqual(["React", "Svelte", "Express"]);

  await expect(alice.mutation(api.nodes.moveTopic, { id: a.page, index: 0 })).rejects.toThrow(/Only topics/);
  await expect(alice.mutation(api.nodes.moveTopic, { id: b.topic, index: 1 })).rejects.toThrow(/Not found/);
  await expect(t.mutation(api.nodes.moveTopic, { id: a.topic, index: 1 })).rejects.toThrow(/Not signed in/);
  expect(await titles(bob)).toEqual(["React", "Go"]);
});
