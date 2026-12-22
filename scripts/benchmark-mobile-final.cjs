const { spawn, execSync } = require("child_process");
const http = require("http");
const fs = require("fs");

const targetUrl = process.argv[2] || "http://localhost:8080";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function runBenchmark() {
  console.log("======================================================");
  console.log("FINAL MOBILE POLISH: 4x CPU THROTTLE MOTION BENCHMARK");
  console.log("======================================================\n");

  const chromePort = 9298;
  const profileDir = `C:\\temp\\chrome_final_bench_${Date.now()}`;
  fs.mkdirSync(profileDir, { recursive: true });

  const chromeProc = spawn("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", [
    `--remote-debugging-port=${chromePort}`,
    `--user-data-dir=${profileDir}`,
    "--disable-extensions",
    "--headless=new",
    "--window-size=390,844",
    "about:blank",
  ]);

  const killChrome = () => {
    try { execSync(`taskkill /pid ${chromeProc.pid} /T /F`, { stdio: "ignore" }); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  };

  try {
    await wait(1500);
    const pages = await new Promise((resolve, reject) => {
      http.get(`http://localhost:${chromePort}/json/list`, (r) => {
        let d = ""; r.on("data", (c) => (d += c)); r.on("end", () => resolve(JSON.parse(d)));
      }).on("error", reject);
    });
    const p = pages.find((x) => x.type === "page") || pages[0];
    const ws = new globalThis.WebSocket(p.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));

    let id = 1;
    const pending = new Map();
    ws.onmessage = (msg) => {
      const d = JSON.parse(msg.data);
      if (d.id && pending.has(d.id)) {
        const { resolve, reject } = pending.get(d.id);
        pending.delete(d.id);
        if (d.error) reject(new Error(d.error.message || JSON.stringify(d.error)));
        else resolve(d.result);
      }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const cur = id++;
      pending.set(cur, { resolve, reject });
      ws.send(JSON.stringify({ id: cur, method, params }));
    });
    const evalJs = async (expr) => {
      const r = await send("Runtime.evaluate", {
        expression: `(() => { ${expr} })()`,
        returnByValue: true,
        awaitPromise: true,
      });
      return r.result?.value;
    };

    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
      hasTouch: true,
    });
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await send("Emulation.setCPUThrottlingRate", { rate: 4 });

    // Inject RAF frame gap monitor for hero entrance vs pager move
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__heroGaps = [];
        window.__pagerGaps = [];
        window.__clsScore = 0;
        window.__capturePhase = 'none';
        let lastT = performance.now();
        function tick(now) {
          const dt = now - lastT;
          lastT = now;
          if (window.__capturePhase === 'hero') window.__heroGaps.push({ dt: Math.round(dt * 10) / 10, t: Math.round(now) });
          else if (window.__capturePhase === 'pager') window.__pagerGaps.push({ dt: Math.round(dt * 10) / 10, t: Math.round(now) });
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
        window.addEventListener('site-hero-start', () => {
          window.__capturePhase = 'hero';
          setTimeout(() => { window.__capturePhase = 'none'; }, 1600);
        });
        try {
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) {
              if (!e.hadRecentInput) window.__clsScore += e.value;
            }
          }).observe({ type: 'layout-shift', buffered: true });
        } catch {}
      `
    });

    await send("Page.navigate", { url: targetUrl });
    for (let i = 0; i < 60; i++) {
      await wait(300);
      const ready = await evalJs(`return Boolean(window.__siteBooted && window.__loaderEndExactTime)`).catch(() => false);
      if (ready) break;
    }
    await wait(2000);

    // Trigger a page move under 4x CPU throttle
    await evalJs(`window.__capturePhase = 'pager'; window.__pagerGaps = [];`);
    await send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: 195, y: 550, id: 1 }],
    });
    for (let s = 1; s <= 4; s++) {
      await wait(16);
      await send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: 195, y: 550 - s * 40, id: 1 }],
      });
    }
    await wait(16);
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await wait(1300);
    await evalJs(`window.__capturePhase = 'none';`);

    const metrics = await evalJs(`
      const hero = window.__heroGaps || [];
      const pager = window.__pagerGaps || [];
      const maxHero = hero.length ? Math.max(...hero.map(x => x.dt)) : 0;
      const maxPager = pager.length ? Math.max(...pager.map(x => x.dt)) : 0;
      const heroOver50 = hero.filter(x => x.dt > 50);
      const pagerOver50 = pager.filter(x => x.dt > 50);
      return {
        heroFrames: hero.length,
        maxHeroGapMs: maxHero,
        heroOver50,
        pagerFrames: pager.length,
        maxPagerGapMs: maxPager,
        pagerOver50,
        cls: Math.round((window.__clsScore || 0) * 10000) / 10000,
        motionGapMs: Math.round(window.__loaderEndToHeroMotionGap || 0),
        lastMove: window.__lastPagerMove || null,
      };
    `);

    killChrome();
    console.log("Measured Metrics (4x CPU Throttle at 390x844):");
    console.log(JSON.stringify(metrics, null, 2));
  } catch (e) {
    killChrome();
    console.error("Benchmark error:", e);
    process.exit(1);
  }
}

runBenchmark();
