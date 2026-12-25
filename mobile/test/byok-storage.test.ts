import { describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void store.set(key, value)),
    removeItem: vi.fn(async (key: string) => void store.delete(key)),
  },
}));

describe("BYOK key storage on web", () => {
  it("saves, reads and removes the key without expo-secure-store", async () => {
    const { getGroqKey, removeGroqKey, saveGroqKey } = await import("@/utils/byok-storage");

    await saveGroqKey("gsk_test");
    expect(await getGroqKey()).toBe("gsk_test");
    await removeGroqKey();
    expect(await getGroqKey()).toBeNull();
  });
});
