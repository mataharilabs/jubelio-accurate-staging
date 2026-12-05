/** Offline sales-invoice/detail.do bodies. No live Accurate calls. */

/** Nested item.no and a numeric quantity. */
export const DETAIL_NESTED_ITEM = {
  s: true,
  d: {
    id: 42,
    number: "SO-1",
    detailItem: [
      { id: 501, quantity: 10, item: { id: 9, no: "MIRAI", name: "Mirai" } },
    ],
  },
};

/** itemNo on the line, quantity as a decimal string, plus a second line that uses detailId and qty. */
export const DETAIL_ITEM_NO_AND_QTY = {
  s: true,
  d: {
    detailItem: [
      { id: "502", itemNo: "MIRAI", quantity: "5.0000" },
      { detailId: 503, item: { itemNo: "LAIN" }, qty: 1 },
    ],
  },
};

/** detail.do sometimes wraps the invoice in a list. */
export const DETAIL_WRAPPED_LIST = {
  s: true,
  d: [
    {
      id: 7,
      detailItem: [
        { id: 504, itemNo: "MIRAI", quantity: "2,5" },
      ],
    },
  ],
};

export const DETAIL_EMPTY_LINES = {
  s: true,
  d: { id: 8, detailItem: [] as unknown[] },
};

export const DETAIL_REJECTED = {
  s: false,
  d: ["Data tidak ditemukan"],
};

export const DETAIL_WITHOUT_LINES = {
  s: true,
  d: { id: 9, number: "SO-9" },
};
