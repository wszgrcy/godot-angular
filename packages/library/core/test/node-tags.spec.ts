import { describe, expect, it } from "vitest";
import { provideGodotNodeTags, GODOT_NODE_TAGS } from "../node-tags";

describe("provideGodotNodeTags", () => {
  it("在 GODOT_NODE_TAGS 上提供单张注册表（非 multi）", () => {
    class A {}
    const map = { "ui-card": A as never };
    const providers = provideGodotNodeTags(map as never);
    // EnvironmentProviders 的已展开 provider 列表在 ɵproviders 上
    const list = (providers as unknown as {
      "ɵproviders": { provide: unknown; useValue?: unknown; multi?: boolean }[];
    })["ɵproviders"];
    expect(list).toHaveLength(1);
    expect(list[0].provide).toBe(GODOT_NODE_TAGS);
    expect(list[0].useValue).toBe(map);
    expect(list[0].multi).toBeUndefined();
  });
});
