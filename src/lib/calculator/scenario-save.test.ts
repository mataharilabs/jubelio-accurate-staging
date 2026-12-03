import { describe, expect, it } from "vitest";
import { attachSavedScenario, decideScenarioSave } from "@/lib/calculator/scenario-save";

const loaded = { id: "mine", owned: true };

describe("decideScenarioSave", () => {
  it("updates the loaded scenario instead of creating another row", () => {
    expect(decideScenarioSave({
      mode: "update",
      name: "Promo 11.11",
      loaded,
      sameName: [{ id: "mine" }],
    })).toEqual({ action: "update", id: "mine" });
  });

  it("updates an owned scenario with the same name when nothing is loaded", () => {
    expect(decideScenarioSave({
      mode: "update",
      name: "  promo 11.11 ",
      loaded: null,
      sameName: [{ id: "mine" }],
    })).toEqual({ action: "update", id: "mine" });
  });

  it("creates a new scenario only when the name is not already owned", () => {
    expect(decideScenarioSave({
      mode: "create",
      name: "Salinan promo",
      loaded,
      sameName: [],
    })).toEqual({ action: "create" });
  });

  it("rejects a new scenario that would duplicate an owned name", () => {
    const decision = decideScenarioSave({
      mode: "create",
      name: "Promo 11.11",
      loaded,
      sameName: [{ id: "mine" }],
    });
    expect(decision.action).toBe("reject");
    if (decision.action === "reject") expect(decision.message).toContain("Simpan perubahan");
  });

  it("rejects an update that renames onto another owned scenario", () => {
    const decision = decideScenarioSave({
      mode: "update",
      name: "Nama lain",
      loaded,
      sameName: [{ id: "other" }],
    });
    expect(decision.action).toBe("reject");
  });

  it("tells the user to rename or delete when two owned scenarios share a name", () => {
    const decision = decideScenarioSave({
      mode: "update",
      name: "Promo",
      loaded: null,
      sameName: [{ id: "a" }, { id: "b" }],
    });
    expect(decision).toEqual({
      action: "reject",
      message: "Ada lebih dari satu skenario dengan nama ini. Ganti nama atau hapus duplikatnya dulu.",
    });
  });

  it("keeps a saved id only when the editor was not reloaded", () => {
    expect(attachSavedScenario(3, 3)).toBe(true);
    expect(attachSavedScenario(3, 4)).toBe(false);
  });

  it("rejects an update of someone else's scenario", () => {
    const decision = decideScenarioSave({
      mode: "update",
      name: "Milik orang lain",
      loaded: { id: "theirs", owned: false },
      sameName: [],
    });
    expect(decision).toEqual({ action: "reject", message: "Hanya pembuat skenario yang boleh mengubah." });
  });
});
