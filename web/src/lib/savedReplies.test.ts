import { expect, it, vi } from "vitest";

const list = vi.fn();
vi.mock("@/lib/api/endpoints", () => ({ api: { savedReplies: { list: (q: unknown) => list(q) } } }));

it("reads every page of saved replies, not only the first 100", async () => {
  const { q } = await import("@/lib/queries");
  const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: String(from + i), title: `R${from + i}` }));
  list.mockResolvedValueOnce({ data: page(0, 100), next_cursor: "c1" }).mockResolvedValueOnce({ data: page(100, 3), next_cursor: null });
  const opts = q.savedReplies();
  const replies = await (opts.queryFn as unknown as () => Promise<{ id: string }[]>)();
  expect(replies).toHaveLength(103);
  expect(replies.at(-1)?.id).toBe("102");
  expect(list).toHaveBeenNthCalledWith(1, { limit: 100, cursor: null });
  expect(list).toHaveBeenNthCalledWith(2, { limit: 100, cursor: "c1" });
});
