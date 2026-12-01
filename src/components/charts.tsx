"use client";

import { formatSharePct } from "@/lib/domain/dashboard-share";
import { rp, rpCompact } from "@/lib/format";

const PAL = ["#4f46e5", "#0ea5e9", "#f59e0b", "#10b981", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#84cc16", "#f97316"];

/** Scale that keeps zero on the axis when a series goes below zero. */
export function chartExtent(values: number[]): { min: number; max: number } {
  const finite = values.filter((value) => Number.isFinite(value));
  const rawMax = Math.max(0, ...finite);
  const rawMin = Math.min(0, ...finite);
  const span = Math.max(rawMax - rawMin, 1);
  const pad = span * 0.08;
  return { min: rawMin < 0 ? rawMin - pad : 0, max: rawMax + pad };
}

/** Bar rectangle in SVG space. Negative values hang below the zero baseline. */
export function barBox(value: number, min: number, max: number, top: number, height: number): { y: number; height: number } {
  const range = max - min || 1;
  const yOf = (point: number) => top + height - ((point - min) / range) * height;
  const zero = yOf(0);
  const yValue = yOf(value);
  return { y: Math.min(zero, yValue), height: Math.abs(zero - yValue) };
}

export function BarChart({
  labels,
  series,
  line,
}: {
  labels: string[];
  series: { name: string; values: number[]; color: string }[];
  line?: { name: string; values: number[]; color: string };
}) {
  const W = 720;
  const H = 250;
  const pl = 62;
  const pr = 12;
  const pt = 14;
  const pb = 34;
  const iw = W - pl - pr;
  const ih = H - pt - pb;
  const extent = chartExtent(series.flatMap((item) => item.values));
  const range = extent.max - extent.min || 1;
  const yOf = (value: number) => pt + ih - ((value - extent.min) / range) * ih;
  const n = Math.max(labels.length, 1);
  const gw = iw / n;
  const bw = Math.min(46, (gw * 0.72) / Math.max(series.length, 1));
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img">
        {[0, 1, 2, 3, 4].map((i) => {
          const value = extent.min + (range * i) / 4;
          const y = yOf(value);
          return (
            <g key={i}>
              <line x1={pl} x2={W - pr} y1={y} y2={y} stroke={value === 0 ? "#d5d9e6" : "#eef0f5"} />
              <text x={pl - 8} y={y + 4} textAnchor="end" fontSize="11" fill="#8a91a3">{rpCompact(value)}</text>
            </g>
          );
        })}
        {extent.min < 0 ? <line x1={pl} x2={W - pr} y1={yOf(0)} y2={yOf(0)} stroke="#c5cad8" /> : null}
        {labels.map((label, i) => {
          const x0 = pl + gw * i + (gw - bw * series.length) / 2;
          return (
            <g key={label + i}>
              {series.map((item, j) => {
                const value = item.values[i] ?? 0;
                const box = barBox(value, extent.min, extent.max, pt, ih);
                return <rect key={item.name} x={x0 + j * bw + 1} y={box.y} width={Math.max(bw - 2, 1)} height={box.height} rx="3" fill={item.color}><title>{`${label} · ${item.name}: ${rp(value)}`}</title></rect>;
              })}
              <text x={pl + gw * i + gw / 2} y={H - 12} textAnchor="middle" fontSize="11" fill="#5b6375">{label}</text>
            </g>
          );
        })}
        {line ? (
          <polyline
            fill="none"
            stroke={line.color}
            strokeWidth="2"
            strokeDasharray="4 3"
            points={line.values.map((value, i) => `${pl + gw * i + gw / 2},${yOf(value)}`).join(" ")}
          />
        ) : null}
      </svg>
      <div className="legend">
        {series.map((item) => <span key={item.name}><i style={{ background: item.color }} />{item.name}</span>)}
        {line ? <span><i style={{ background: line.color }} />{line.name} (garis)</span> : null}
      </div>
    </div>
  );
}

export function HBars({ items, qty = false }: { items: { label: string; value: number; color?: string }[]; qty?: boolean }) {
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <table>
      <tbody>
        {items.map((item, index) => (
          <tr key={item.label}>
            <td className="small" style={{ width: "38%", border: 0 }}>{item.label}</td>
            <td style={{ border: 0 }}>
              <div style={{ height: 16, borderRadius: 4, background: item.color || PAL[index % PAL.length], width: `${Math.max(1, (item.value / max) * 100)}%` }} />
            </td>
            <td className="n small" style={{ border: 0, width: 96 }}>{qty ? `${Math.round(item.value).toLocaleString("id-ID")} pcs` : rpCompact(item.value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Donut({ items }: { items: { label: string; value: number; color: string }[] }) {
  const total = items.reduce((sum, item) => sum + item.value, 0) || 1;
  let angle = -Math.PI / 2;
  const cx = 90;
  const cy = 90;
  const r = 78;
  const ri = 48;
  const paths = items.map((item) => {
    const next = angle + (item.value / total) * Math.PI * 2;
    const large = next - angle > Math.PI ? 1 : 0;
    const p = (a: number, radius: number) => [cx + radius * Math.cos(a), cy + radius * Math.sin(a)];
    const [x0, y0] = p(angle, r);
    const [x1, y1] = p(next - 1e-4, r);
    const [x2, y2] = p(next - 1e-4, ri);
    const [x3, y3] = p(angle, ri);
    const d = `M${x0},${y0}A${r},${r} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${ri},${ri} 0 ${large} 0 ${x3},${y3}Z`;
    angle = next;
    return <path key={item.label} d={d} fill={item.color}><title>{`${item.label}: ${rp(item.value)}`}</title></path>;
  });
  return (
    <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
      <svg viewBox="0 0 180 180" width="160" style={{ flex: "none" }}>
        {paths}
        <text x="90" y="86" textAnchor="middle" fontSize="11" fill="#8a91a3">Total</text>
        <text x="90" y="104" textAnchor="middle" fontSize="13" fontWeight="700">{rpCompact(total)}</text>
      </svg>
      <table style={{ flex: 1 }}>
        <tbody>
          {items.map((item) => (
            <tr key={item.label}>
              <td className="nowrap" style={{ border: 0 }}><i className="pdot" style={{ background: item.color }} /> {item.label}</td>
              <td className="n small" style={{ border: 0 }}>{rpCompact(item.value)}</td>
              <td className="n small mut" style={{ border: 0 }}>{((item.value / total) * 100).toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const CHART_PAL = PAL;

const OTHERS_COLOR = "#94a3b8";

export type DonutSlice = {
  key: string;
  label: string;
  value: number;
  share: number;
  href?: string;
  color: string;
  others?: boolean;
};

function ringPath(start: number, end: number, cx: number, cy: number, r: number, ri: number): { d: string; evenOdd: boolean } {
  const span = end - start;
  if (span >= Math.PI * 2 - 0.001) {
    return {
      evenOdd: true,
      d: [
        `M ${cx} ${cy - r}`,
        `A ${r} ${r} 0 1 1 ${cx} ${cy + r}`,
        `A ${r} ${r} 0 1 1 ${cx} ${cy - r}`,
        `M ${cx} ${cy - ri}`,
        `A ${ri} ${ri} 0 1 0 ${cx} ${cy + ri}`,
        `A ${ri} ${ri} 0 1 0 ${cx} ${cy - ri}`,
        "Z",
      ].join(" "),
    };
  }
  const large = span > Math.PI ? 1 : 0;
  const point = (angle: number, radius: number) => [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  const [x0, y0] = point(start, r);
  const [x1, y1] = point(end, r);
  const [x2, y2] = point(end, ri);
  const [x3, y3] = point(start, ri);
  return {
    evenOdd: false,
    d: `M${x0},${y0}A${r},${r} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${ri},${ri} 0 ${large} 0 ${x3},${y3}Z`,
  };
}

/** Contribution donut. Each slice links the same way as the matching row. Percent sits on slices large enough to read. */
export function ShareDonut({ slices, centerLabel }: { slices: DonutSlice[]; centerLabel: string }) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0) || 1;
  const cx = 110;
  const cy = 110;
  const r = 96;
  const ri = 58;
  let angle = -Math.PI / 2;
  const drawn = slices.map((slice) => {
    const next = angle + (slice.value / total) * Math.PI * 2;
    const path = ringPath(angle, next, cx, cy, r, ri);
    const mid = (angle + next) / 2;
    const labelRadius = (r + ri) / 2;
    const showLabel = slice.share >= 0.08;
    const text = showLabel
      ? { x: cx + labelRadius * Math.cos(mid), y: cy + labelRadius * Math.sin(mid), fill: slice.color === OTHERS_COLOR ? "#1d2433" : "#fff" }
      : null;
    const node = { slice, path, text, title: `${slice.label}: ${rp(slice.value)} (${formatSharePct(slice.share)})` };
    angle = next;
    return node;
  });
  return (
    <div className="share-donut">
      <svg viewBox="0 0 220 220" width="200" role="img" aria-label={`Porsi ${centerLabel}`}>
        {drawn.map((item) => {
          const body = (
            <>
              <path d={item.path.d} fill={item.slice.color} fillRule={item.path.evenOdd ? "evenodd" : "nonzero"}>
                <title>{item.title}</title>
              </path>
              {item.text ? (
                <text x={item.text.x} y={item.text.y} textAnchor="middle" dominantBaseline="middle" fontSize="12" fontWeight="700" fill={item.text.fill} pointerEvents="none">
                  {(item.slice.share * 100).toFixed(0)}%
                </text>
              ) : null}
            </>
          );
          return item.slice.href
            ? <a key={item.slice.key} href={item.slice.href}>{body}</a>
            : <g key={item.slice.key}>{body}</g>;
        })}
        <text x="110" y="104" textAnchor="middle" fontSize="11" fill="#8a91a3">{centerLabel}</text>
        <text x="110" y="124" textAnchor="middle" fontSize="13" fontWeight="700" fill="#1d2433">{rpCompact(total)}</text>
      </svg>
      <div className="share-legend">
        {slices.map((slice) => {
          const pct = formatSharePct(slice.share);
          const body = (
            <>
              <i style={{ background: slice.color }} />
              <span className="share-name">{slice.label}</span>
              <b>{pct}</b>
              <span className="mut">{rpCompact(slice.value)}</span>
            </>
          );
          return slice.href
            ? <a key={slice.key} href={slice.href}>{body}</a>
            : <span key={slice.key}>{body}</span>;
        })}
      </div>
    </div>
  );
}

export { OTHERS_COLOR };
