export type ScenarioNameMatch = { id: string };

export type ScenarioSaveDecision =
  | { action: "update"; id: string }
  | { action: "create" }
  | { action: "reject"; message: string };

/** Chooses update vs insert. Name comparison is case-insensitive and exact. */
export function decideScenarioSave(input: {
  mode: "update" | "create";
  name: string;
  loaded: { id: string; owned: boolean } | null;
  sameName: ScenarioNameMatch[];
}): ScenarioSaveDecision {
  const name = input.name.trim();
  if (!name || name.length > 160) return { action: "reject", message: "Nama skenario 1–160 karakter." };
  const others = input.sameName.filter((row) => row.id !== input.loaded?.id);
  if (input.mode === "create") {
    if (input.sameName.length) {
      return { action: "reject", message: "Nama sudah dipakai skenario Anda. Ubah nama, atau pakai Simpan perubahan." };
    }
    return { action: "create" };
  }
  if (input.loaded) {
    if (!input.loaded.owned) return { action: "reject", message: "Hanya pembuat skenario yang boleh mengubah." };
    if (others.length) return { action: "reject", message: "Nama sudah dipakai skenario Anda yang lain. Ubah nama." };
    return { action: "update", id: input.loaded.id };
  }
  if (input.sameName.length === 1) return { action: "update", id: input.sameName[0].id };
  if (input.sameName.length > 1) {
    return { action: "reject", message: "Ada lebih dari satu skenario dengan nama ini. Ganti nama atau hapus duplikatnya dulu." };
  }
  return { action: "reject", message: "Tidak ada skenario tersimpan dengan nama ini. Pakai Simpan sebagai baru." };
}

/** A save may attach its id only when Muat or Reset did not run while the request was in flight. */
export function attachSavedScenario(startedGeneration: number, currentGeneration: number): boolean {
  return startedGeneration === currentGeneration;
}
