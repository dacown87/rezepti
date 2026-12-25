import { describe, expect, it } from "vitest";
import { storeShare, takeShare } from "@/sw/share-target";

function fakeCacheStorage() {
  const caches = new Map<string, Map<string, Response>>();
  return {
    has: async (name: string) => caches.has(name),
    delete: async (name: string) => caches.delete(name),
    open: async (name: string) => {
      const entries = caches.get(name) ?? new Map<string, Response>();
      caches.set(name, entries);
      return {
        put: async (key: string, value: Response) => void entries.set(key, value),
        match: async (key: string) => entries.get(key)?.clone(),
      };
    },
  } as unknown as CacheStorage;
}

function screenshot(name: string) {
  return new File(["x"], name, { type: "image/png" });
}

describe("share target", () => {
  it("hands shared screenshots and text over exactly once", async () => {
    const storage = fakeCacheStorage();
    const form = new FormData();
    form.append("files", screenshot("a.png"));
    form.append("files", screenshot("b.png"));
    form.append("text", "Schau mal");
    form.append("url", "https://example.com/rezept");

    await storeShare(storage, form);
    const shared = await takeShare(storage);

    expect(shared?.files.map((f) => f.type)).toEqual(["image/png", "image/png"]);
    expect(shared?.text).toBe("Schau mal\nhttps://example.com/rezept");
    expect(await takeShare(storage)).toBeNull();
  });

  it("keeps at most five files and drops old shares", async () => {
    const storage = fakeCacheStorage();
    const form = new FormData();
    for (let i = 0; i < 7; i++) form.append("files", screenshot(`${i}.png`));

    await storeShare(storage, form);
    expect((await takeShare(storage))?.files).toHaveLength(5);

    await storeShare(storage, form, 0);
    expect(await takeShare(storage)).toBeNull();
  });
});
