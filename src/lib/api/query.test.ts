import { describe, expect, it } from "vitest";
import { dashboardQuery } from "@/lib/api/query";

describe("dashboardQuery", () => {
  it("keeps Exclude PPN only when it is exactly true", () => {
    expect(dashboardQuery({ excludePpn: true }).excludePpn).toBe(true);
    expect(dashboardQuery({}).excludePpn).toBe(false);
    expect(dashboardQuery(null).excludePpn).toBe(false);
    expect(dashboardQuery({ excludePpn: "1" as unknown as boolean }).excludePpn).toBe(false);
  });

  it("does not turn a status choice into returns on its own", () => {
    const query = dashboardQuery({ statuses: ["RETURNED"], includeReturns: true });
    expect(query.statuses).toEqual(["RETURNED"]);
    expect(query.includeReturns).toBe(true);
    expect(dashboardQuery({ statuses: ["COMPLETED"] }).includeReturns).toBe(false);
  });
});
