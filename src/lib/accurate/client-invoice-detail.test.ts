import { afterEach, describe, expect, it, vi } from "vitest";
import { readSalesInvoiceDetail } from "@/lib/accurate/client";
import { DETAIL_NESTED_ITEM, DETAIL_REJECTED, DETAIL_WITHOUT_LINES } from "@/lib/accurate/invoice-detail.fixtures";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("readSalesInvoiceDetail", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("GETs detail.do by id and returns the parsed lines", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe("https://zeus.accurate.id/accurate/api/sales-invoice/detail.do?id=42");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer token-test");
      expect(headers.get("X-Session-ID")).toBe("session-test");
      return jsonResponse(DETAIL_NESTED_ITEM);
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(readSalesInvoiceDetail("token-test", "https://zeus.accurate.id/", "session-test", "42")).resolves.toEqual([
      { detailId: "501", itemNo: "MIRAI", quantity: 10 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws when the detail response is not usable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(DETAIL_REJECTED)));
    await expect(readSalesInvoiceDetail("token-test", "https://zeus.accurate.id", "session-test", "42")).rejects.toThrow(/tidak ditemukan/);

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(DETAIL_WITHOUT_LINES)));
    await expect(readSalesInvoiceDetail("token-test", "https://zeus.accurate.id", "session-test", "42")).rejects.toThrow(/daftar baris/);

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ s: false }, 500)));
    await expect(readSalesInvoiceDetail("token-test", "https://zeus.accurate.id", "session-test", "42")).rejects.toThrow(/500/);
  });
});
