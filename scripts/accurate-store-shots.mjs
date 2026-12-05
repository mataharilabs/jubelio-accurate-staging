// Dev-only. Needs playwright-core and Google Chrome on PATH or CHROME_PATH.
// Opens /dev/tangkapan-accurate (404 in production) with dummy data and writes public/accurate-store/*.png.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdir, copyFile } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = process.cwd();
const outDir = path.join(root, "public", "accurate-store");
const artifactDir = "/opt/cursor/artifacts";
const base = process.env.SHOT_BASE ?? "http://127.0.0.1:3847";

const shots = [
  { layar: "dashboard", file: "dashboard.png", ready: "Penjualan Kotor" },
  { layar: "pesanan", file: "pesanan.png", ready: "SO-CONTOH-1001" },
  { layar: "sync", file: "sync-accurate.png", ready: "SO-CONTOH-2001", preview: true },
  { layar: "produk", file: "master-produk.png", ready: "SKU-CONTOH-01" },
];

function waitForServer(url) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const response = await fetch(url);
        if (response.status < 500) return resolve();
      } catch {
        // server still booting
      }
      if (Date.now() - started > 90000) return reject(new Error("Dev server tidak menjawab."));
      setTimeout(tick, 500);
    };
    tick();
  });
}

async function scale(source, target) {
  await exec("ffmpeg", ["-y", "-i", source, "-vf", "scale=850:450:flags=lanczos", target]);
}

async function main() {
  let child = null;
  try {
    await fetch(base);
  } catch {
    child = spawn("npm", ["run", "dev"], { cwd: root, stdio: "ignore", detached: false });
    await waitForServer(`${base}/dev/tangkapan-accurate?layar=dashboard`);
  }
  await mkdir(outDir, { recursive: true });
  await mkdir(artifactDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/local/bin/google-chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1700, height: 900 }, deviceScaleFactor: 1 });
  try {
    for (const shot of shots) {
      await page.goto(`${base}/dev/tangkapan-accurate?layar=${shot.layar}`, { waitUntil: "networkidle" });
      await page.getByText(shot.ready, { exact: false }).first().waitFor({ timeout: 20000 });
      if (shot.preview) {
        await page.getByRole("button", { name: "Sync", exact: true }).first().click();
        await page.getByText("Pratinjau faktur").waitFor({ timeout: 10000 });
      }
      await page.evaluate(() => document.fonts.ready);
      const raw = path.join(outDir, `${shot.file}.raw.png`);
      const dest = path.join(outDir, shot.file);
      await page.screenshot({ path: raw });
      await scale(raw, dest);
      await exec("rm", ["-f", raw]);
      await copyFile(dest, path.join(artifactDir, shot.file));
      console.log(dest);
    }
    await page.setViewportSize({ width: 512, height: 512 });
    await page.setContent(`<!doctype html><html><body style="margin:0;width:512px;height:512px;background:#141a2e;display:grid;place-items:center;font-family:Inter,Segoe UI,sans-serif">
      <div style="text-align:center;color:#fff">
        <div style="width:220px;height:220px;margin:0 auto 28px;border-radius:48px;background:#4f46e5;display:grid;place-items:center;font-size:92px;font-weight:700;letter-spacing:-2px">JA</div>
        <div style="font-size:28px;font-weight:700">Jubelio → Accurate</div>
        <div style="margin-top:8px;color:#d6b36a;letter-spacing:.14em;font-size:14px">ASIACOMMERCE</div>
      </div>
    </body></html>`);
    const icon = path.join(outDir, "ikon-512.png");
    await page.screenshot({ path: icon });
    await copyFile(icon, path.join(artifactDir, "ikon-512.png"));
    console.log(icon);
  } finally {
    await browser.close();
    if (child) child.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
