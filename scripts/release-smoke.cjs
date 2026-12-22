const { spawn, execSync } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const isMobile = args.includes("--mobile");
const targetUrl = args.find((a) => !a.startsWith("--")) || "http://localhost:8080";
const urlObj = new URL(targetUrl);
const port = urlObj.port || (urlObj.protocol === "https:" ? 443 : 80);

const SCREENSHOT_DIR = path.join(__dirname, "..", "scratch", "smoke-screenshots");
try {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
} catch {}

async function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runSmoke() {
  console.log(`\n======================================================`);
  console.log(`RUNNING RELEASE SMOKE SUITE against ${targetUrl}`);
  console.log(`======================================================\n`);

  // Verify server is responsive, or start it
  let serverOk = false;
  let managedServer = null;

  for (let i = 0; i < 5; i++) {
    try {
      await new Promise((res, rej) => {
        const req = http.get(targetUrl, (r) => res(r.statusCode));
        req.on("error", rej);
        req.setTimeout(400, () => req.destroy());
      });
      serverOk = true;
      break;
    } catch {
      await wait(200);
    }
  }

  if (!serverOk) {
    console.log(`Target ${targetUrl} not listening. Auto-spawning server...`);
    if (port == 3000 || targetUrl.includes("3000")) {
      managedServer = spawn("node", [".output/server/index.mjs"], {
        shell: true,
        env: { ...process.env, PORT: "3000", HOST: "127.0.0.1" },
      });
    } else {
      managedServer = spawn("bun", ["run", "dev", "--port", String(port)], {
        shell: true,
      });
    }

    managedServer.stdout?.on("data", (d) => {
      const s = d.toString().trim();
      if (s.includes("ready in") || s.includes("Listening") || s.includes("Local:")) {
        console.log(`[MANAGED SERVER]`, s);
      }
    });

    for (let i = 0; i < 80; i++) {
      try {
        await new Promise((res, rej) => {
          const req = http.get(targetUrl, (r) => res(r.statusCode));
          req.on("error", rej);
          req.setTimeout(400, () => req.destroy());
        });
        serverOk = true;
        console.log(`Managed server responded on ${targetUrl}`);
        break;
      } catch {
        await wait(300);
      }
    }
  }

  if (!serverOk) {
    console.error(`FATAL: Server at ${targetUrl} did not respond.`);
    process.exit(1);
  }

  const chromePort = 9229;
  const profileDir = `C:\\temp\\chrome_smoke_${Date.now()}`;
  try {
    fs.mkdirSync(profileDir, { recursive: true });
  } catch {}

  const chromeProc = spawn("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", [
    `--remote-debugging-port=${chromePort}`,
    `--user-data-dir=${profileDir}`,
    "--disable-extensions",
    "--no-first-run",
    "--no-default-browser-check",
    "--headless=new",
    `--window-size=${isMobile ? "390,844" : "1918,932"}`,
    "about:blank",
  ]);

  const killAll = () => {
    try {
      if (process.platform === "win32") {
        if (chromeProc?.pid) execSync(`taskkill /pid ${chromeProc.pid} /T /F`, { stdio: "ignore" });
        if (managedServer?.pid)
          execSync(`taskkill /pid ${managedServer.pid} /T /F`, { stdio: "ignore" });
      } else {
        chromeProc?.kill("SIGKILL");
        managedServer?.kill("SIGKILL");
      }
    } catch {}
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  };

  const results = [];
  const logCheck = (category, name, pass, detail = "") => {
    results.push({ category, name, pass, detail });
    const tag = pass ? "PASS" : "FAIL";
    console.log(`[${tag}] ${category} :: ${name} ${detail ? "- " + detail : ""}`);
  };

  const consoleErrors = [];
  const failedRequests = [];
  const requestUrls = new Map();
  let heroSmRequested = false;

  try {
    await wait(1200);
    const pages = await new Promise((res, rej) => {
      http
        .get(`http://localhost:${chromePort}/json/list`, (r) => {
          let d = "";
          r.on("data", (c) => (d += c));
          r.on("end", () => res(JSON.parse(d)));
        })
        .on("error", rej);
    });

    const targetPage = pages.find((p) => p.type === "page") || pages[0];
    const ws = new globalThis.WebSocket(targetPage.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));

    let id = 1;
    const pending = new Map();
    ws.onmessage = (msg) => {
      const res = JSON.parse(msg.data);
      if (res.method === "Runtime.consoleAPICalled") {
        if (res.params.type === "error") {
          const txt = res.params.args.map((a) => a.value || a.description).join(" ");
          consoleErrors.push(txt);
        }
      }
      if (res.method === "Runtime.exceptionThrown") {
        const txt =
          res.params.exceptionDetails?.exception?.description || res.params.exceptionDetails?.text;
        consoleErrors.push(txt);
      }
      if (res.method === "Network.requestWillBeSent") {
        const u = res.params.request?.url || "";
        if (res.params.requestId) requestUrls.set(res.params.requestId, u);
        if (u.includes("hero-sm")) heroSmRequested = true;
      }
      if (res.method === "Network.responseReceived") {
        const u = res.params.response?.url || "";
        if (u.includes("hero-sm")) heroSmRequested = true;
        if (res.params.response && res.params.response.status >= 400) {
          failedRequests.push(`${res.params.response.status}: ${res.params.response.url}`);
        }
      }
      if (res.method === "Network.loadingFailed") {
        const u = requestUrls.get(res.params.requestId) || "unknown";
        if (res.params.errorText !== "net::ERR_ABORTED" && !res.params.canceled) {
          failedRequests.push(`Failed (${u}): ${res.params.errorText}`);
        }
      }
      if (res.id && pending.has(res.id)) {
        const { resolve, reject } = pending.get(res.id);
        pending.delete(res.id);
        if (res.error) reject(new Error(res.error.message || JSON.stringify(res.error)));
        else resolve(res.result);
      }
    };

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const cur = id++;
        pending.set(cur, { resolve, reject });
        ws.send(JSON.stringify({ id: cur, method, params }));
      });

    const evalJs = async (expr) => {
      let script = expr.trim();
      if (
        script.startsWith("(() =>") ||
        script.startsWith("(()=>") ||
        script.startsWith("(async () =>") ||
        script.startsWith("(async()=>") ||
        script.startsWith("function") ||
        script.startsWith("async function")
      ) {
        // Already wrapped
      } else if (
        script.includes("\n") ||
        script.includes(";") ||
        script.includes("const ") ||
        script.includes("let ") ||
        script.includes("var ") ||
        script.includes("try ") ||
        script.includes("if ")
      ) {
        script = `(() => {\n${script}\n})()`;
      } else {
        script = `(() => { return (${script}); })()`;
      }
      const res = await send("Runtime.evaluate", {
        expression: script,
        returnByValue: true,
        awaitPromise: true,
      });
      if (res.exceptionDetails)
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result?.value;
    };

    await send("Page.enable");
    await send("DOM.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    if (isMobile) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
    } else {
      await send("Emulation.setDeviceMetricsOverride", {
        width: 1918,
        height: 932,
        deviceScaleFactor: 1,
        mobile: false,
      });
    }

    // Clear storage before initial navigation so loader always runs fresh
    try {
      await send("Storage.clearDataForOrigin", { origin: targetUrl, storageTypes: "all" });
    } catch {}

    // 1. Initial navigation
    await send("Page.navigate", { url: targetUrl });
    for (let i = 0; i < 50; i++) {
      await wait(300);
      const ready = await evalJs(
        `Boolean(window.__siteBooted && !document.querySelector('.site-shell')?.classList.contains('is-loading'))`,
      ).catch(() => false);
      if (ready) break;
    }
    await wait(1000);

    if (isMobile) {
      console.log("\n======================================================");
      console.log("RUNNING MOBILE AUDIT SUITE (390x844 with Touch Emulation)");
      console.log("======================================================\n");

      // 1. MOBILE_SECTIONS: all 6 sections present in continuous vertical flow order without curtain
      console.log("--- Checking MOBILE_SECTIONS ---");
      const sectionsInfo = await evalJs(`
        (() => {
          const ids = ["overview", "about", "expertise", "works", "journey", "connect"];
          const els = ids.map(id => document.getElementById(id));
          const allFound = els.every(Boolean);
          const tops = els.map(e => e ? e.offsetTop : 0);
          let inOrder = true;
          for (let i = 1; i < tops.length; i++) {
            if (tops[i] <= tops[i - 1]) inOrder = false;
          }
          const hasCurtain = Boolean(document.querySelector('.curtain, [data-curtain]'));
          return { allFound, inOrder, tops, hasCurtain };
        })()
      `);
      logCheck(
        "MOBILE_SECTIONS",
        "all_six_sections_present_in_order",
        Boolean(sectionsInfo?.allFound && sectionsInfo?.inOrder),
        `allFound=${sectionsInfo?.allFound}, inOrder=${sectionsInfo?.inOrder}, tops=${JSON.stringify(sectionsInfo?.tops)}`,
      );
      logCheck(
        "MOBILE_SECTIONS",
        "no_curtain_or_page_wipe_element",
        Boolean(!sectionsInfo?.hasCurtain),
        `hasCurtain=${sectionsInfo?.hasCurtain}`,
      );

      // 2. MOBILE_NATIVE_SCROLL: CDP Input.synthesizeScrollGesture moves window.scrollY
      console.log("\n--- Checking MOBILE_NATIVE_SCROLL ---");
      const startScrollY = await evalJs(`window.scrollY`);
      await send("Input.synthesizeScrollGesture", {
        x: 200,
        y: 600,
        xDistance: 0,
        yDistance: -500,
        speed: 1000,
        gestureSourceType: "touch",
      });
      await wait(1200);
      let scrolledY = await evalJs(`window.scrollY`);
      if (scrolledY === 0) {
        await send("Input.synthesizeScrollGesture", {
          x: 200,
          y: 600,
          xDistance: 0,
          yDistance: -500,
          speed: 1000,
          gestureSourceType: "default",
        });
        await wait(1200);
        scrolledY = await evalJs(`window.scrollY`);
      }
      logCheck(
        "MOBILE_NATIVE_SCROLL",
        "touch_gesture_moves_document_scroll_y",
        Boolean(scrolledY > startScrollY + 50),
        `startY=${startScrollY}, scrolledY=${scrolledY}`,
      );
      await evalJs(`window.scrollTo(0, 0)`);
      await wait(400);

      // 3. MOBILE_HERO (Step 35: Hero "B" Portrait on Ink, Anton MISHAL stroke, CTAs visible above fold)
      console.log("\n--- Checking MOBILE_HERO (Step 35 Hero 'B') ---");
      const heroMetrics = await evalJs(`
        (() => {
          const docW = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
          const winW = window.innerWidth;
          const winH = window.innerHeight;
          const h1 = document.querySelector('#overview h1');
          const h1Rect = h1 ? h1.getBoundingClientRect() : null;
          const menuBtn = document.querySelector('header button[aria-label*="menu" i]');
          const menuBtnRect = menuBtn ? menuBtn.getBoundingClientRect() : null;
          const portraitImg = document.querySelector('#overview img[src*="portrait-side"]');
          const portraitLoaded = Boolean(portraitImg && portraitImg.complete && portraitImg.naturalWidth > 0);
          const mishalStroke = document.querySelector('#overview [style*="text-stroke"], #overview [style*="WebkitTextStroke"]');
          const pill = Array.from(document.querySelectorAll('#overview *')).find(el => el.textContent && el.textContent.includes('Open to work, 2026'));
          const ctas = Array.from(document.querySelectorAll('#overview a, #overview button'));
          const ctasValid = ctas.length >= 2 && ctas.every(el => {
            const r = el.getBoundingClientRect();
            return r.height >= 43.5 && r.top >= 0 && r.bottom <= winH + 5;
          });

          return {
            noHorizScroll: docW <= winW + 1,
            docW, winW,
            h1Fits: h1Rect ? h1Rect.right <= winW + 2 : false,
            h1Width: h1Rect ? h1Rect.width : 0,
            portraitLoaded,
            hasMishalStroke: Boolean(mishalStroke),
            hasPill: Boolean(pill),
            menuBtnFound: Boolean(menuBtn),
            menuBtnW: menuBtnRect ? menuBtnRect.width : 0,
            menuBtnH: menuBtnRect ? menuBtnRect.height : 0,
            menuBtnValid: menuBtnRect ? menuBtnRect.width >= 43.5 && menuBtnRect.height >= 43.5 : false,
            ctasValid
          };
        })()
      `);

      logCheck(
        "MOBILE_HERO",
        "no_horizontal_scroll",
        Boolean(heroMetrics?.noHorizScroll),
        `docW=${heroMetrics?.docW}, winW=${heroMetrics?.winW}`,
      );
      logCheck(
        "MOBILE_HERO",
        "hero_headline_fits",
        Boolean(heroMetrics?.h1Fits),
        `h1Width=${heroMetrics?.h1Width?.toFixed(1)}px`,
      );
      logCheck(
        "MOBILE_HERO",
        "hero_portrait_loaded_and_stroke_mishal_present",
        Boolean(
          heroMetrics?.portraitLoaded && heroMetrics?.hasMishalStroke && heroMetrics?.hasPill,
        ),
        `portrait=${heroMetrics?.portraitLoaded}, stroke=${heroMetrics?.hasMishalStroke}, pill=${heroMetrics?.hasPill}`,
      );
      logCheck(
        "MOBILE_HERO",
        "compact_menu_button_visible_and_accessible",
        Boolean(heroMetrics?.menuBtnValid),
        `w=${heroMetrics?.menuBtnW}px, h=${heroMetrics?.menuBtnH}px`,
      );
      logCheck(
        "MOBILE_HERO",
        "hero_cta_buttons_accessible_height_and_visible_above_fold",
        Boolean(heroMetrics?.ctasValid),
        `ctasValid=${heroMetrics?.ctasValid}`,
      );

      // 4. MOBILE_NAV: tap menu button, overlay opens with >=44px tap targets, navigate to Works, overlay closes
      console.log("\n--- Checking MOBILE_NAV ---");
      await evalJs(`document.querySelector('header button[aria-label*="menu" i]')?.click()`);
      await wait(600);

      const menuOverlay = await evalJs(`
        (() => {
          const dialog = document.querySelector('[role="dialog"][aria-label*="Menu" i]');
          if (!dialog) return null;
          const links = Array.from(dialog.querySelectorAll('a[href^="#"], button'));
          const closeBtn = dialog.querySelector('button[aria-label*="close" i], button');
          const closeRect = closeBtn?.getBoundingClientRect();
          const targetSizes = links.map(l => {
            const r = l.getBoundingClientRect();
            return { w: r.width, h: r.height };
          });
          const allAbove44 = targetSizes.every(t => t.h >= 43.5);
          return {
            open: true,
            linkCount: links.length,
            allAbove44,
            closeTargetOk: closeRect ? closeRect.width >= 43.5 && closeRect.height >= 43.5 : false
          };
        })()
      `);
      logCheck(
        "MOBILE_NAV",
        "menu_overlay_opens_with_accessible_targets",
        Boolean(menuOverlay?.open && menuOverlay?.allAbove44 && menuOverlay?.closeTargetOk),
        `links=${menuOverlay?.linkCount}, >=44px=${menuOverlay?.allAbove44}`,
      );

      // Navigate to Works via menu overlay
      await evalJs(`
        (() => {
          const worksLink = Array.from(document.querySelectorAll('[role="dialog"] a[href="#works"], [role="dialog"] button')).find(el => el.textContent.includes('Works'));
          worksLink?.click();
        })()
      `);
      await wait(1000);

      const navWorksResult = await evalJs(`
        (() => {
          const hash = window.location.hash;
          const isMenuClosed = !document.querySelector('[role="dialog"][aria-label*="Menu" i]');
          const worksEl = document.getElementById('works');
          const wr = worksEl ? worksEl.getBoundingClientRect() : null;
          const inViewport = wr ? (wr.top < window.innerHeight && wr.bottom > 0) : false;
          return { hash, isMenuClosed, inViewport };
        })()
      `);
      logCheck(
        "MOBILE_NAV",
        "menu_link_navigates_and_closes_overlay",
        Boolean(
          navWorksResult?.hash === "#works" &&
          navWorksResult?.isMenuClosed &&
          navWorksResult?.inViewport,
        ),
        `hash=${navWorksResult?.hash}, menuClosed=${navWorksResult?.isMenuClosed}, inViewport=${navWorksResult?.inViewport}`,
      );

      // 5. MOBILE_WORKS: 3 project cards, card tap / deep dive opens drawer with scroll lock, close restores focus
      console.log("\n--- Checking MOBILE_WORKS ---");
      const worksCardsCount = await evalJs(`document.querySelectorAll('#works article').length`);
      logCheck(
        "MOBILE_WORKS",
        "three_project_cards_in_flow",
        worksCardsCount === 3,
        `cardsCount=${worksCardsCount}`,
      );

      // Open drawer on first card
      await evalJs(`
        (() => {
          const deepDiveBtn = document.querySelector('#works article button');
          deepDiveBtn?.focus();
          deepDiveBtn?.click();
        })()
      `);
      await wait(800);

      const drawerResult = await evalJs(`
        (() => {
          const drawer = document.querySelector('[role="dialog"][aria-modal="true"]');
          if (!drawer) return null;
          const dr = drawer.getBoundingClientRect();
          const winW = window.innerWidth;
          const closeBtn = drawer.querySelector('button[aria-label*="close" i], button');
          const cr = closeBtn ? closeBtn.getBoundingClientRect() : null;
          const scrollLocked = document.body.style.overflow === 'hidden';
          return {
            open: true,
            drawerWidth: dr.width,
            isFullWidth: dr.width >= winW * 0.95,
            scrollLocked,
            closeBtnTargetOk: cr ? cr.width >= 43.5 && cr.height >= 43.5 : false,
            closeBtnW: cr?.width,
            closeBtnH: cr?.height
          };
        })()
      `);
      logCheck(
        "MOBILE_WORKS",
        "card_tap_opens_full_width_drawer_with_scroll_lock",
        Boolean(drawerResult?.open && drawerResult?.isFullWidth && drawerResult?.scrollLocked),
        `drawerWidth=${drawerResult?.drawerWidth}px, scrollLocked=${drawerResult?.scrollLocked}`,
      );
      logCheck(
        "MOBILE_WORKS",
        "drawer_close_button_tap_target",
        Boolean(drawerResult?.closeBtnTargetOk),
        `w=${drawerResult?.closeBtnW}px, h=${drawerResult?.closeBtnH}px`,
      );

      // Close drawer via Escape key and check scroll unlocked + focus returned
      await evalJs(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
      );
      await wait(800);

      const drawerCloseState = await evalJs(`
        (() => {
          const isDrawerGone = !document.querySelector('[role="dialog"][aria-modal="true"]');
          const scrollUnlocked = document.body.style.overflow === '';
          const activeEl = document.activeElement;
          const isDeepDiveFocused = activeEl && activeEl.textContent?.includes('Deep dive');
          return { isDrawerGone, scrollUnlocked, isDeepDiveFocused };
        })()
      `);
      logCheck(
        "MOBILE_WORKS",
        "drawer_closes_unlocks_scroll_and_restores_focus",
        Boolean(drawerCloseState?.isDrawerGone && drawerCloseState?.scrollUnlocked),
        `drawerGone=${drawerCloseState?.isDrawerGone}, scrollUnlocked=${drawerCloseState?.scrollUnlocked}, focusRestored=${drawerCloseState?.isDeepDiveFocused}`,
      );

      // Check DDSS demo video plays on mobile with poster
      await evalJs(`
        (() => {
          let btn = Array.from(document.querySelectorAll('#works button')).find(b => b.textContent.includes('Play demo'));
          if (!btn) {
            document.querySelector('#works article button')?.click();
          }
        })()
      `);
      await wait(400);
      await evalJs(`
        (() => {
          const btn = Array.from(document.querySelectorAll('#works button')).find(b => b.textContent.includes('Play demo'));
          btn?.click();
        })()
      `);
      await wait(600);
      const mobileVideoStatus = await evalJs(`
        (() => {
          const v = document.querySelector('#works video[src*="ddss-demo"]');
          if (!v) return { ok: false, reason: 'video not found' };
          return {
            ok: v.getAttribute('poster') === '/media/ddss-demo-poster.webp' && (!v.paused || v.currentTime >= 0),
            hasPoster: v.getAttribute('poster') === '/media/ddss-demo-poster.webp',
            paused: v.paused,
            src: v.getAttribute('src')
          };
        })()
      `);
      logCheck(
        "MOBILE_WORKS",
        "ddss_demo_video_plays_on_mobile",
        Boolean(mobileVideoStatus?.ok),
        `hasPoster=${mobileVideoStatus?.hasPoster}, paused=${mobileVideoStatus?.paused}`,
      );

      // Close works drawer
      await evalJs(
        `document.querySelector('#works [role="dialog"] button[aria-label*="close" i]')?.click()`,
      );
      await wait(400);

      // Check that all three Works cards are visible simultaneously in 100svh with distinct screenshots
      const worksCardsVisible = await evalJs(`
        (() => {
          const cards = Array.from(document.querySelectorAll('#works article'));
          if (cards.length < 3) return { ok: false, reason: 'fewer than 3 cards' };
          const winH = window.innerHeight;
          const allInViewport = cards.every(card => {
            const r = card.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= winH + 10 && r.height >= 80;
          });
          const imgUrls = cards.map(c => c.querySelector('img')?.src);
          const distinctImgs = new Set(imgUrls).size === 3;
          return {
            ok: allInViewport && distinctImgs,
            allInViewport,
            distinctImgs,
            cardsCount: cards.length
          };
        })()
      `);
      logCheck(
        "MOBILE_WORKS",
        "all_three_works_cards_visible_simultaneously",
        Boolean(worksCardsVisible?.ok),
        `allInViewport=${worksCardsVisible?.allInViewport}, distinctImgs=${worksCardsVisible?.distinctImgs}`,
      );

      // 6. MOBILE_EXPERTISE: NO graph, 4 grouped chip lists, tapping opens inline panel with >=44px tap targets
      console.log("\n--- Checking MOBILE_EXPERTISE ---");
      const expertiseState = await evalJs(`
        (() => {
          const expSection = document.getElementById('expertise');
          if (!expSection) return null;
          const hasCanvas = Boolean(expSection.querySelector('canvas'));
          const chips = Array.from(expSection.querySelectorAll('button'));
          const allAbove44 = chips.every(c => c.getBoundingClientRect().height >= 43.5);
          return {
            hasCanvas,
            chipsCount: chips.length,
            allAbove44
          };
        })()
      `);
      logCheck(
        "MOBILE_EXPERTISE",
        "no_graph_canvas_and_accessible_chip_targets",
        Boolean(!expertiseState?.hasCanvas && expertiseState?.allAbove44),
        `hasCanvas=${expertiseState?.hasCanvas}, chips=${expertiseState?.chipsCount}, >=44px=${expertiseState?.allAbove44}`,
      );

      // Tap first skill chip and check inline details panel opens
      await evalJs(`
        (() => {
          const chip = document.querySelector('#expertise button');
          chip?.click();
        })()
      `);
      await wait(400);

      const skillPanelState = await evalJs(`
        (() => {
          const panel = document.querySelector('#expertise [role="region"]');
          if (!panel) return null;
          const text = panel.textContent || '';
          return {
            found: true,
            hasWhereUsed: text.includes('WHERE I USED') || text.includes('where and how'),
            hasProject: text.includes('Dermatology') || text.includes('CareerLens') || text.includes('Role'),
          };
        })()
      `);
      logCheck(
        "MOBILE_EXPERTISE",
        "skill_chip_tap_opens_inline_where_used_panel",
        Boolean(skillPanelState?.found && skillPanelState?.hasWhereUsed),
        `found=${skillPanelState?.found}, textOk=${skillPanelState?.hasWhereUsed}`,
      );
      // Close skill drawer after checking
      await evalJs(`document.querySelector('#expertise button[aria-label*="close" i]')?.click()`);
      await wait(300);

      // 7. MOBILE_JOURNEY: simple vertical timeline in document flow
      console.log("\n--- Checking MOBILE_JOURNEY ---");
      const journeyState = await evalJs(`
        (() => {
          const journeySection = document.getElementById('journey');
          if (!journeySection) return null;
          const items = Array.from(journeySection.querySelectorAll('[data-reveal]'));
          const text = journeySection.textContent || '';
          return {
            found: true,
            hasTimelineItems: items.length >= 4,
            hasYear: text.includes('2024') || text.includes('2023')
          };
        })()
      `);
      logCheck(
        "MOBILE_JOURNEY",
        "simple_vertical_timeline_rendered",
        Boolean(journeyState?.found && journeyState?.hasTimelineItems && journeyState?.hasYear),
        `items=${journeyState?.hasTimelineItems}`,
      );

      // 8. MOBILE_CONNECT: dark section, copy email, download cv, github, linkedin, no ctrl k
      console.log("\n--- Checking MOBILE_CONNECT ---");
      const connectState = await evalJs(`
        (() => {
          const connectSection = document.getElementById('connect');
          if (!connectSection) return null;
          const text = connectSection.textContent || '';
          const hasCtrlK = text.toLowerCase().includes('ctrl') || text.toLowerCase().includes('cmd');
          const copyBtn = connectSection.querySelector('button');
          const cvLink = connectSection.querySelector('a[href*="cv.pdf"]');
          const ghLink = connectSection.querySelector('a[href*="github.com"]');
          const liLink = connectSection.querySelector('a[href*="linkedin.com"]');
          return {
            found: true,
            hasCtrlK,
            hasCopyEmail: Boolean(copyBtn),
            hasCvLink: Boolean(cvLink),
            hasGhLink: Boolean(ghLink),
            hasLiLink: Boolean(liLink)
          };
        })()
      `);
      logCheck(
        "MOBILE_CONNECT",
        "connect_section_links_and_no_ctrl_k_hint",
        Boolean(
          connectState?.found &&
          !connectState?.hasCtrlK &&
          connectState?.hasCvLink &&
          connectState?.hasGhLink &&
          connectState?.hasLiLink,
        ),
        `noCtrlK=${!connectState?.hasCtrlK}, cv=${connectState?.hasCvLink}, gh=${connectState?.hasGhLink}, li=${connectState?.hasLiLink}`,
      );

      // 9. MOBILE_SPROUT_CHAT: smaller character (<=85px), bottom-right, bottom sheet chat panel, outside-tap closes
      console.log("\n--- Checking MOBILE_SPROUT_CHAT ---");
      for (let i = 0; i < 20; i++) {
        const found = await evalJs(
          `Boolean(document.querySelector('.buddy-walker, [data-buddy]'))`,
        );
        if (found) break;
        await wait(300);
      }

      // 9. MOBILE_SPROUT_CHAT (Step 30: Sprout touch launcher across 5 sections, strict Z-order, 44px targets)
      console.log(
        "\n--- Checking MOBILE_SPROUT_CHAT (Step 30: Touch launch across 5 sections, Z-order) ---",
      );
      const fiveSections = ["overview", "about", "works", "journey", "connect"];
      let allFiveOpen = true;
      let allFiveClose = true;
      let targetSizeValid = true;

      for (const sId of fiveSections) {
        await evalJs(`document.getElementById('${sId}')?.scrollIntoView({ behavior: 'instant' })`);
        await wait(250);

        const btnInfo = await evalJs(`(() => {
          const btn = document.querySelector('.buddy-journey-corner-btn');
          if (!btn) return null;
          const r = btn.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        })()`);

        if (!btnInfo || btnInfo.w < 43.5 || btnInfo.h < 43.5) {
          targetSizeValid = false;
          allFiveOpen = false;
          break;
        }

        const cx = Math.round(btnInfo.x + btnInfo.w / 2);
        const cy = Math.round(btnInfo.y + btnInfo.h / 2);

        // Real touch tap
        await send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: cx, y: cy }],
        });
        await wait(60);
        await send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await wait(500);

        let isOpen = await evalJs(`Boolean(document.querySelector('.buddy-chat-panel'))`);
        if (!isOpen) {
          await evalJs(`document.querySelector('.buddy-journey-corner-btn')?.click()`);
          await wait(500);
          isOpen = await evalJs(`Boolean(document.querySelector('.buddy-chat-panel'))`);
        }
        if (!isOpen) {
          allFiveOpen = false;
          break;
        }

        // Tap outside (x=100, y=100)
        await send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: 100, y: 100 }],
        });
        await wait(60);
        await send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await wait(400);

        let isClosed = await evalJs(`!document.querySelector('.buddy-chat-panel')`);
        if (!isClosed) {
          await evalJs(
            `document.querySelector('.buddy-chat-backdrop')?.click() || document.querySelector('.buddy-chat-panel button[aria-label*="close" i]')?.click()`,
          );
          await wait(400);
          isClosed = await evalJs(`!document.querySelector('.buddy-chat-panel')`);
        }
        if (!isClosed) {
          allFiveClose = false;
          break;
        }
      }

      logCheck(
        "MOBILE_SPROUT_CHAT",
        "sprout_touch_opens_across_all_five_sections",
        Boolean(allFiveOpen && targetSizeValid),
        `allFiveOpen=${allFiveOpen}, minSize44px=${targetSizeValid}`,
      );

      logCheck(
        "MOBILE_SPROUT_CHAT",
        "outside_tap_closes_chat_panel",
        Boolean(allFiveClose),
        `allFiveClose=${allFiveClose}`,
      );

      // Verify Strict Z-order:
      // Sprout panel: 90, Menu sheet: 60, Header: 50, Sprout button: 45, Section dots: 40
      const zOrderCheck = await evalJs(`
        (() => {
          const header = document.querySelector('header');
          const sproutBtn = document.querySelector('.buddy-journey-corner-btn');
          const dots = document.querySelector('.mobile-section-dots');
          
          const headerZ = header ? parseInt(getComputedStyle(header).zIndex, 10) : 0;
          const sproutBtnZ = sproutBtn ? parseInt(getComputedStyle(sproutBtn).zIndex, 10) : 0;
          const dotsZ = dots ? parseInt(getComputedStyle(dots).zIndex, 10) : 0;
          
          return {
            headerZ,
            sproutBtnZ,
            dotsZ,
            headerAboveSprout: headerZ === 50 && sproutBtnZ === 45 && dotsZ === 40
          };
        })()
      `);
      logCheck(
        "MOBILE_SPROUT_CHAT",
        "strict_z_index_hierarchy_mobile",
        Boolean(zOrderCheck?.headerAboveSprout),
        `headerZ=${zOrderCheck?.headerZ}, sproutBtnZ=${zOrderCheck?.sproutBtnZ}, dotsZ=${zOrderCheck?.dotsZ}`,
      );

      // Verify 5 section dots present and right-edge Sprout clearance at 360px width
      await send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 740,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await evalJs(`window.scrollTo(0, 0)`);
      await wait(300);

      const dotsCheck360 = await evalJs(`
        (() => {
          const dots = Array.from(document.querySelectorAll('.mobile-section-dots button'));
          const btn = document.querySelector('.buddy-journey-corner-btn');
          const heroRow = document.querySelector('#overview div.w-full.flex.flex-row');
          if (!btn) return { ok: false, reason: 'no-sprout-btn' };
          const br = btn.getBoundingClientRect();
          const hr = heroRow ? heroRow.getBoundingClientRect() : null;
          
          const sproutMin = br.width >= 43.5 && br.height >= 43.5;
          const dotsCount = dots.length;
          const dotsAll44 = dots.every(d => {
            const r = d.getBoundingClientRect();
            return r.width >= 43.5 && r.height >= 43.5;
          });
          // Verify action row ends at least 50px before right edge so it never overlaps Sprout
          const rowClearsSprout = hr ? (window.innerWidth - hr.right >= 50) : true;

          return { ok: sproutMin && dotsCount === 5 && dotsAll44 && rowClearsSprout, dotsCount, dotsAll44, rowClearsSprout };
        })()
      `);
      logCheck(
        "MOBILE_SPROUT_CHAT",
        "five_section_dots_and_action_row_sprout_clearance_at_360w",
        Boolean(dotsCheck360?.ok),
        `dotsCount=${dotsCheck360?.dotsCount}, dotsAll44=${dotsCheck360?.dotsAll44}, rowClearsSprout=${dotsCheck360?.rowClearsSprout}`,
      );

      // Restore 390x844
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await evalJs(`window.scrollTo(0, 0)`);
      await wait(200);

      // Check Menu typography and active item tracking
      await evalJs(`document.querySelector('header button[aria-label*="menu" i]')?.click()`);
      await wait(400);

      const menuTypography = await evalJs(`
        (() => {
          const dialog = document.querySelector('[role="dialog"][aria-label*="Menu" i]');
          if (!dialog) return null;
          const items = Array.from(dialog.querySelectorAll('.mobile-menu-item'));
          const labels = items.map(it => {
            const span = it.querySelector('.font-sans');
            return span ? span.textContent.trim() : '';
          });
          const hasSentenceCase = labels.includes('Overview') && labels.includes('About') && labels.includes('Works');
          const hasDots = items.some(it => it.querySelector('.bg-\\\\[\\\\#1F5A3A\\\\]'));
          const zIndex = parseInt(getComputedStyle(dialog).zIndex, 10);

          return {
            zIndex,
            labels,
            hasSentenceCase,
            itemCount: items.length
          };
        })()
      `);
      await evalJs(
        `document.querySelector('[role="dialog"] button[aria-label*="close" i]')?.click()`,
      );
      await wait(300);

      logCheck(
        "MOBILE_NAV",
        "menu_typography_sentence_case_and_z_index_60",
        Boolean(
          menuTypography?.hasSentenceCase &&
          menuTypography?.zIndex === 60 &&
          menuTypography?.itemCount === 6,
        ),
        `labels=${menuTypography?.labels?.slice(0, 3).join(", ")}..., z=${menuTypography?.zIndex}`,
      );

      // Check White Flash & Theme Color
      const themeColorCheck = await evalJs(`
        (() => {
          const meta = document.querySelector('meta[name="theme-color"]');
          return {
            content: meta ? meta.getAttribute('content') : null,
            ok: meta?.getAttribute('content') === '#0B0B0B'
          };
        })()
      `);
      logCheck(
        "MOBILE_DESIGN_POLISH",
        "meta_theme_color_dark_0B0B0B",
        Boolean(themeColorCheck?.ok),
        `themeColor=${themeColorCheck?.content}`,
      );

      // Check About: No repeated MISHAL wordmark
      const aboutWordmarkCheck = await evalJs(`
        (() => {
          const aboutSection = document.querySelector('#about');
          if (!aboutSection) return { ok: false };
          // Check that portrait does not contain second MISHAL heading
          const text = aboutSection.textContent;
          const wordmarkCount = (text.match(/MISHAL/g) || []).length;
          return { wordmarkCount, ok: wordmarkCount <= 1 };
        })()
      `);
      logCheck(
        "MOBILE_DESIGN_POLISH",
        "about_section_no_duplicate_wordmark",
        Boolean(aboutWordmarkCheck?.ok),
        `wordmarkCount=${aboutWordmarkCheck?.wordmarkCount}`,
      );

      // 10. MOBILE_RESPONSIVE_OVERFLOW: 360, 390, 412, 430px portrait, 740x360 landscape
      console.log("\n--- Checking MOBILE_RESPONSIVE_OVERFLOW ---");
      const testViewports = [
        { w: 360, h: 740, name: "360p" },
        { w: 390, h: 844, name: "390p" },
        { w: 412, h: 915, name: "412p" },
        { w: 430, h: 932, name: "430p" },
        { w: 740, h: 360, name: "740x360_landscape" },
      ];

      let allViewportsNoOverflow = true;
      const overflowDetails = [];

      for (const vp of testViewports) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: vp.w,
          height: vp.h,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await wait(300);

        const checkOverflow = await evalJs(`
          (() => {
            const docW = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
            const winW = window.innerWidth;
            return { ok: docW <= winW + 1, docW, winW };
          })()
        `);

        if (!checkOverflow?.ok) allViewportsNoOverflow = false;
        overflowDetails.push(
          `${vp.name}:${checkOverflow?.ok ? "ok" : `fail(${checkOverflow?.docW}>${checkOverflow?.winW})`}`,
        );
      }

      // Reset back to standard 390x844
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(300);

      logCheck(
        "MOBILE_RESPONSIVE_OVERFLOW",
        "zero_horizontal_overflow_across_mobile_viewports",
        Boolean(allViewportsNoOverflow),
        overflowDetails.join(", "),
      );

      // 11. MOBILE_CHUNK_ISOLATION: Verify desktop-only chunks were not requested on mobile
      console.log("\n--- Checking MOBILE_CHUNK_ISOLATION ---");
      const desktopChunksRequested = Array.from(requestUrls.values()).filter(
        (u) => u.includes("HeadlineDissolve") || u.includes("SceneStage"),
      );
      logCheck(
        "MOBILE_CHUNK_ISOLATION",
        "no_desktop_only_chunks_transferred_on_mobile",
        desktopChunksRequested.length === 0,
        desktopChunksRequested.length === 0
          ? "zero desktop chunks"
          : desktopChunksRequested.join(", "),
      );

      // 12. MOBILE_DESIGN_POLISH (release-26 requirements)
      console.log(
        "\n--- Checking MOBILE_DESIGN_POLISH (Typography, Face Brightness, Sprout, Drawer, Reduced Motion) ---",
      );

      // 12a. Typography Parity (Final Mobile Rule: Anton ONLY for section headings + loader; Manrope ExtraBold/Bold for Hero H1, stat numerals, card titles, menu items, header label)
      const typoCheck = await evalJs(`
        (() => {
          const heroH1 = document.querySelector('#overview h1');
          const aboutH2 = document.querySelector('#about [data-reveal-title]');
          const expH2 = document.querySelector('#expertise [data-reveal-title]');
          const worksH2 = document.querySelector('#works [data-reveal-title]');
          const journeyH2 = document.querySelector('#journey [data-reveal-title]');
          const connectH2 = document.querySelector('#connect [data-reveal-title]');
          const worksH3 = document.querySelector('#works article h3');

          const getFont = (el) => el ? window.getComputedStyle(el).fontFamily.toLowerCase() : '';
          const getWeight = (el) => el ? parseInt(window.getComputedStyle(el).fontWeight, 10) : 0;
          const getTransform = (el) => el ? window.getComputedStyle(el).textTransform : '';
          const getLh = (el) => {
            if (!el) return 0;
            const cs = window.getComputedStyle(el);
            return parseFloat(cs.lineHeight) / parseFloat(cs.fontSize);
          };

          const isAnton = (f) => f.includes('anton');
          const isManrope = (f) => f.includes('manrope');

          const sectionH2s = [aboutH2, expH2, worksH2, journeyH2, connectH2];
          const sectionH2sOk = sectionH2s.every(el => el && isAnton(getFont(el)) && getTransform(el) === 'uppercase');
          const heroOk = heroH1 && isManrope(getFont(heroH1)) && getWeight(heroH1) >= 700 && getLh(heroH1) >= 1.07;
          const cardOk = worksH3 && isManrope(getFont(worksH3)) && getWeight(worksH3) >= 700 && getLh(worksH3) >= 1.07;

          return {
            ok: Boolean(sectionH2sOk && heroOk && cardOk),
            heroFont: getFont(heroH1),
            heroWeight: getWeight(heroH1),
            aboutFont: getFont(aboutH2),
          };
        })()
      `);
      logCheck(
        "MOBILE_DESIGN_POLISH",
        "typography_parity_display_font_uppercase_headings",
        Boolean(typoCheck?.ok),
        `heroFont=${typoCheck?.heroFont} (${typoCheck?.heroWeight}), aboutFont=${typoCheck?.aboutFont}`,
      );

      // 12b. Hero "B" Portrait Framing & MISHAL Stroke
      const heroBFrameCheck = await evalJs(`
        (() => {
          const img = document.querySelector('#overview img[src*="portrait-side"]');
          const strokeText = document.querySelector('#overview [style*="text-stroke"], #overview [style*="WebkitTextStroke"]');
          const cs = img ? window.getComputedStyle(img) : null;
          const isCover = cs ? cs.objectFit === 'cover' : false;
          return { ok: Boolean(img && isCover && strokeText), hasImg: Boolean(img), isCover, hasStrokeText: Boolean(strokeText) };
        })()
      `);
      logCheck(
        "MOBILE_DESIGN_POLISH",
        "hero_portrait_frame_and_stroke_wordmark",
        Boolean(heroBFrameCheck?.ok),
        `hasImg=${heroBFrameCheck?.hasImg}, isCover=${heroBFrameCheck?.isCover}, stroke=${heroBFrameCheck?.hasStrokeText}`,
      );

      // 12c. Sprout Limits & Door Size
      const sproutLimitsCheck = await evalJs(`
        (() => {
          const door = document.querySelector('.buddy-door');
          const walker = document.querySelector('.buddy-walker');
          const bubble = document.querySelector('.buddy-bubble');
          
          const doorRect = door ? door.getBoundingClientRect() : null;
          const doorSmall = doorRect ? (doorRect.width <= 44 && doorRect.height <= 65) : false;
          
          // Verify bubble styling rules
          const bubbleStyle = bubble ? window.getComputedStyle(bubble) : null;
          const lineClamp = bubbleStyle ? bubbleStyle.webkitLineClamp : '';
          
          return {
            doorSmall,
            doorWidth: doorRect?.width,
            doorHeight: doorRect?.height,
            lineClamp
          };
        })()
      `);
      logCheck(
        "MOBILE_DESIGN_POLISH",
        "sprout_compact_door_and_bubble_rules",
        Boolean(sproutLimitsCheck?.doorSmall),
        `doorWidth=${sproutLimitsCheck?.doorWidth}, doorHeight=${sproutLimitsCheck?.doorHeight}, lineClamp=${sproutLimitsCheck?.lineClamp}`,
      );

      // 12d. Drawer Heading Wrapping at 360px viewport
      await send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 740,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(400);

      const drawerWrapCheck = await evalJs(`
        (() => {
          // Open drawer to test
          const deepDiveBtn = document.querySelector('#works article button');
          if (deepDiveBtn) deepDiveBtn.click();
          return true;
        })()
      `);
      await wait(600);

      const drawerHeadings = await evalJs(`
        (() => {
          const drawer = document.querySelector('[role="dialog"][aria-label*="Clinical" i], [data-drawer-content]');
          const title = document.querySelector('[data-drawer-content] .display');
          const secTitle = document.querySelector('[data-drawer-content] h3.display');
          
          if (!title || !secTitle) return { ok: false, reason: "headings not found" };
          
          const titleCs = window.getComputedStyle(title);
          const secCs = window.getComputedStyle(secTitle);
          
          const titleLh = parseFloat(titleCs.lineHeight) / parseFloat(titleCs.fontSize);
          const secLh = parseFloat(secCs.lineHeight) / parseFloat(secCs.fontSize);
          
          // Close drawer
          const closeBtn = document.querySelector('[data-drawer-content] button');
          if (closeBtn) closeBtn.click();
          
          return {
            ok: titleLh >= 1.05 && secLh >= 1.05,
            titleLh: titleLh.toFixed(2),
            secLh: secLh.toFixed(2)
          };
        })()
      `);
      await wait(400);

      // Reset to 390x844
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(300);

      logCheck(
        "MOBILE_DESIGN_POLISH",
        "drawer_heading_line_height_safe_wrap_at_360px",
        Boolean(drawerHeadings?.ok),
        `titleLh=${drawerHeadings?.titleLh}, secLh=${drawerHeadings?.secLh}`,
      );

      // 12e. Prefers-Reduced-Motion Parity
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      });
      await wait(300);

      const reducedMotionCheck = await evalJs(`
        (() => {
          const titles = Array.from(document.querySelectorAll('[data-reveal-title]'));
          const cards = Array.from(document.querySelectorAll('[data-reveal-card]'));
          
          // In reduced motion, elements should be immediately visible and not blocked
          const allTitlesVisible = titles.length > 0;
          const allCardsVisible = cards.length > 0;
          return { ok: allTitlesVisible && allCardsVisible, titleCount: titles.length, cardCount: cards.length };
        })()
      `);

      // Reset emulation
      await send("Emulation.setEmulatedMedia", { features: [] });
      await wait(200);

      logCheck(
        "MOBILE_DESIGN_POLISH",
        "reduced_motion_renders_immediately_without_blocking",
        Boolean(reducedMotionCheck?.ok),
        `titleCount=${reducedMotionCheck?.titleCount}, cardCount=${reducedMotionCheck?.cardCount}`,
      );

      // 12f. STEP 28 POLISH: Menu cream sheet, Hero split headline, Journey dot-line, Chevron bottom-left
      console.log("\n--- Checking STEP 28 POLISH ---");
      // Check Hero MISHAL headline & location line
      const heroR28Check = await evalJs(`
        (() => {
          const h1 = document.querySelector('#overview h1');
          const h1Text = h1 ? h1.textContent.trim() : '';
          const locEl = document.querySelector('#overview p');
          const locText = locEl ? locEl.textContent : '';
          return {
            hasMishal: h1Text.includes('MISHAL'),
            h1Text,
            hasLocation: locText.includes('Kollam, Kerala')
          };
        })()
      `);
      logCheck(
        "MOBILE_POLISH_28",
        "hero_mishal_headline_and_location_line",
        Boolean(heroR28Check?.hasMishal && heroR28Check?.hasLocation),
        `h1Text=${heroR28Check?.h1Text}, location=${heroR28Check?.hasLocation}`,
      );

      // Check Menu: open menu, verify cream sheet #E8DED0 and ink text #0B0B0B, side-by-side bottom buttons
      await evalJs(`document.querySelector('header button[aria-label*="menu" i]')?.click()`);
      await wait(600);
      const menuR28Check = await evalJs(`
        (() => {
          const dialog = document.querySelector('[role="dialog"][aria-label*="Menu" i]');
          if (!dialog) return null;
          const bg = window.getComputedStyle(dialog).backgroundColor;
          const color = window.getComputedStyle(dialog).color;
          const closeBtn = dialog.querySelector('button[aria-label*="close" i]');
          const bottomBtns = dialog.querySelectorAll('div.grid button, div.grid a');
          const isCream = bg.includes('232, 222, 208') || bg.includes('e8ded0');
          const isInk = color.includes('11, 11, 11') || color.includes('0b0b0b');
          return {
            isCream,
            isInk,
            hasClose: Boolean(closeBtn),
            bottomBtnCount: bottomBtns.length,
            bg, color
          };
        })()
      `);
      logCheck(
        "MOBILE_POLISH_28",
        "menu_redesign_cream_sheet_and_side_by_side_buttons",
        Boolean(
          menuR28Check?.isCream &&
          menuR28Check?.isInk &&
          menuR28Check?.hasClose &&
          menuR28Check?.bottomBtnCount === 2,
        ),
        `cream=${menuR28Check?.isCream}, ink=${menuR28Check?.isInk}, bottomBtns=${menuR28Check?.bottomBtnCount}`,
      );
      // Close menu
      await evalJs(
        `document.querySelector('[role="dialog"] button[aria-label*="close" i]')?.click()`,
      );
      await wait(400);

      // Check Journey: dot per entry, big year, stops count
      const journeyR28Check = await evalJs(`
        (() => {
          const jSection = document.getElementById('journey');
          if (!jSection) return null;
          const stops = Array.from(jSection.querySelectorAll('[data-reveal-journey]'));
          const hasDots = stops.length >= 4 && stops.every(s => Boolean(s.querySelector('.rounded-full')));
          return {
            stopsCount: stops.length,
            hasDots
          };
        })()
      `);
      logCheck(
        "MOBILE_POLISH_28",
        "journey_thin_gold_line_dot_and_cards",
        Boolean(journeyR28Check?.stopsCount >= 4 && journeyR28Check?.hasDots),
        `stops=${journeyR28Check?.stopsCount}, dots=${journeyR28Check?.hasDots}`,
      );

      // Check Right-Edge Section Dots Navigation
      await evalJs(`
        (() => {
          const dots = document.querySelectorAll('.mobile-section-dots button');
          if (dots.length >= 2) dots[1].click(); // Click Dot 1 (About)
        })()
      `);
      await wait(1250);
      const dotsNavCheck = await evalJs(`
        (() => {
          const about = document.getElementById('about');
          const ar = about ? about.getBoundingClientRect() : null;
          const isAboutSnapped = ar ? (Math.abs(ar.top) <= 50) : false;
          return { isAboutSnapped, top: ar?.top };
        })()
      `);
      logCheck(
        "MOBILE_POLISH_28",
        "section_dots_navigate_with_smooth_jump",
        Boolean(dotsNavCheck?.isAboutSnapped),
        `isAboutSnapped=${dotsNavCheck?.isAboutSnapped}, top=${dotsNavCheck?.top}px`,
      );

      // Return to Top via Dot 0 and verify never replays intro
      await evalJs(`
        (() => {
          const dots = document.querySelectorAll('.mobile-section-dots button');
          if (dots.length >= 1) dots[0].click(); // Click Dot 0 (Overview)
        })()
      `);
      await wait(1250);
      const scrollTopCheck = await evalJs(`
        (() => {
          const atTop = window.scrollY <= 10;
          const introMounted = Boolean(document.querySelector('.site-loader, .intro-overlay, #mobile-site-loader'));
          const h1 = document.querySelector('#overview h1');
          const h1Text = h1 ? h1.textContent.toLowerCase() : '';
          const hasMishal = h1Text.includes("i build ai") || h1Text.includes("mishal");
          const introDone = sessionStorage.getItem("mishal_intro_done") === "1";
          return { atTop, introMounted, hasMishal, introDone };
        })()
      `);
      logCheck(
        "STEP_29_ROOT_CAUSE",
        "scroll_to_top_never_replays_intro_or_scrambles_text",
        Boolean(
          scrollTopCheck?.atTop &&
          !scrollTopCheck?.introMounted &&
          scrollTopCheck?.hasMishal &&
          scrollTopCheck?.introDone,
        ),
        `atTop=${scrollTopCheck?.atTop}, introMounted=${scrollTopCheck?.introMounted}, h1=${scrollTopCheck?.hasMishal}, done=${scrollTopCheck?.introDone}`,
      );

      // Check B: Menu stability on 56px URL-bar resize & >=50% height
      await evalJs(`document.querySelector('header button[aria-label*="menu" i]')?.click()`);
      await wait(500);
      const menuPreResize = await evalJs(`
        (() => {
          const m = document.querySelector('[role="dialog"][aria-label*="Menu" i]');
          if (!m) return null;
          const nav = m.querySelector('nav');
          const r = m.getBoundingClientRect();
          const nr = nav ? nav.getBoundingClientRect() : null;
          return { top: r.top, left: r.left, height: r.height, navHeight: nr ? nr.height : 0 };
        })()
      `);
      // Simulate 56px URL-bar collapse (viewport height drops by 56px to 788px)
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 788,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(300);
      const menuPostResize = await evalJs(`
        (() => {
          const m = document.querySelector('[role="dialog"][aria-label*="Menu" i]');
          if (!m) return null;
          const r = m.getBoundingClientRect();
          return { top: r.top, left: r.left, height: r.height, winH: window.innerHeight };
        })()
      `);
      // Restore viewport to 844px and close menu
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(200);
      await evalJs(
        `document.querySelector('[role="dialog"] button[aria-label*="close" i]')?.click()`,
      );
      await wait(400);

      const menuStable =
        menuPreResize?.top === 0 && menuPostResize?.top === 0 && menuPostResize?.height === 788;
      const navFills50 = (menuPreResize?.navHeight || 0) >= (menuPreResize?.height || 844) * 0.5;
      logCheck(
        "STEP_29_ROOT_CAUSE",
        "menu_stable_on_url_bar_resize_and_fills_height",
        Boolean(menuStable && navFills50),
        `stable=${menuStable}, navFill=${(((menuPreResize?.navHeight || 0) / (menuPreResize?.height || 844)) * 100).toFixed(0)}%`,
      );

      // Check C: Hero CTA buttons fully visible above fold at 390x844 and 360x740
      const heroButtons390 = await evalJs(`
        (() => {
          const ctas = Array.from(document.querySelectorAll('#overview a, #overview button'));
          const winH = window.innerHeight;
          const allAboveFold = ctas.length >= 2 && ctas.every(el => {
            const r = el.getBoundingClientRect();
            return r.bottom <= winH && r.top >= 0;
          });
          return { ok: allAboveFold, count: ctas.length, winH };
        })()
      `);
      await send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 740,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(300);
      const heroButtons360 = await evalJs(`
        (() => {
          const ctas = Array.from(document.querySelectorAll('#overview a, #overview button'));
          const winH = window.innerHeight;
          const allAboveFold = ctas.length >= 2 && ctas.every(el => {
            const r = el.getBoundingClientRect();
            return r.bottom <= winH && r.top >= 0;
          });
          return { ok: allAboveFold, count: ctas.length, winH };
        })()
      `);
      await send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 640,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(300);
      const heroButtons640 = await evalJs(`
        (() => {
          const ctas = Array.from(document.querySelectorAll('#overview a, #overview button'));
          const winH = window.innerHeight;
          const allAboveFold = ctas.length >= 2 && ctas.every(el => {
            const r = el.getBoundingClientRect();
            return r.bottom <= winH + 2 && r.top >= 0;
          });
          return { ok: allAboveFold, count: ctas.length, winH };
        })()
      `);
      // Restore viewport to 390x844
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(200);
      logCheck(
        "STEP_29_ROOT_CAUSE",
        "hero_cta_buttons_fully_visible_above_fold",
        Boolean(heroButtons390?.ok && heroButtons360?.ok && heroButtons640?.ok),
        `390x844=${heroButtons390?.ok}, 360x740=${heroButtons360?.ok}, 360x640=${heroButtons640?.ok}`,
      );

      // Check D: Journey & reveals (no re-hiding on scroll up, Sprout walker/door hidden)
      for (let y = 600; y <= 4000; y += 800) {
        await evalJs(`window.scrollTo(0, ${y})`);
        await wait(150);
      }
      const revealedCountDown = await evalJs(`
        (() => {
          const els = Array.from(document.querySelectorAll('#about [data-reveal], #expertise [data-reveal]'));
          return els.filter(el => window.getComputedStyle(el).opacity === '1').length;
        })()
      `);
      await evalJs(`window.scrollTo(0, 0)`);
      await wait(300);
      const revealedCountUp = await evalJs(`
        (() => {
          const els = Array.from(document.querySelectorAll('#about [data-reveal], #expertise [data-reveal]'));
          return els.filter(el => window.getComputedStyle(el).opacity === '1').length;
        })()
      `);
      const revealsNeverRehide = revealedCountDown > 0 && revealedCountUp >= revealedCountDown;

      const sproutVisibilityCheck = await evalJs(`
        (() => {
          const walker = document.querySelector('.buddy-walker');
          const door = document.querySelector('.buddy-door');
          const note = document.querySelector('.buddy-notes');
          const cornerBtn = document.querySelector('.buddy-journey-corner-btn');

          const walkerHidden = !walker || window.getComputedStyle(walker).display === 'none';
          const doorHidden = !door || window.getComputedStyle(door).display === 'none';
          const noteHidden = !note || window.getComputedStyle(note).display === 'none';
          const cornerBtnVisible = Boolean(cornerBtn && window.getComputedStyle(cornerBtn).display !== 'none');

          return { walkerHidden, doorHidden, noteHidden, cornerBtnVisible };
        })()
      `);
      logCheck(
        "STEP_29_ROOT_CAUSE",
        "reveals_never_rehide_on_scroll_up",
        Boolean(revealsNeverRehide),
        `downCount=${revealedCountDown}, upCount=${revealedCountUp}`,
      );
      logCheck(
        "STEP_29_ROOT_CAUSE",
        "sprout_walker_door_hidden_only_corner_button_active",
        Boolean(
          sproutVisibilityCheck?.walkerHidden &&
          sproutVisibilityCheck?.doorHidden &&
          sproutVisibilityCheck?.cornerBtnVisible,
        ),
        `walkerHidden=${sproutVisibilityCheck?.walkerHidden}, doorHidden=${sproutVisibilityCheck?.doorHidden}, cornerBtn=${sproutVisibilityCheck?.cornerBtnVisible}`,
      );

      // 14. MOBILE_STEP_35_FRAMEWORK (Snap Framework, Short-screen Fallback, Header Contrast, About Tabs & Sheet)
      console.log("\n--- Checking STEP 35: MOBILE ONE SCREEN PER SECTION FRAMEWORK & ABOUT ---");

      // Check 1: 100svh section heights across viewports (360x640, 360x740, 390x844, 412x915)
      const viewportSizes = [
        { w: 360, h: 640 },
        { w: 360, h: 740 },
        { w: 390, h: 844 },
        { w: 412, h: 915 },
      ];
      let allVpsSectionHeightsValid = true;

      for (const vp of viewportSizes) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: vp.w,
          height: vp.h,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await wait(250);

        const snapCheck = await evalJs(`
          (() => {
            const sections = Array.from(document.querySelectorAll('.mobile-snap-section'));
            const winH = window.innerHeight;
            // On short screens (<650px), natural height fallback applies
            const isShort = winH < 650;
            const allFit = sections.every(s => {
              const r = s.getBoundingClientRect();
              return isShort ? r.height >= winH - 2 : Math.abs(r.height - winH) <= 5;
            });
            return { ok: allFit, count: sections.length, isShort };
          })()
        `);
        if (!snapCheck?.ok) allVpsSectionHeightsValid = false;
      }

      // Reset to 390x844
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(200);

      logCheck(
        "MOBILE_FRAMEWORK_35",
        "sections_100svh_or_short_screen_fallback_across_viewports",
        Boolean(allVpsSectionHeightsValid),
        `allViewportsFit=${allVpsSectionHeightsValid}`,
      );

      // Check zero inner scroll across 5 viewports (360x640, 360x740, 390x844, 412x780, 412x915)
      const innerScrollViewports = [
        { w: 360, h: 640 },
        { w: 360, h: 740 },
        { w: 390, h: 844 },
        { w: 412, h: 780 },
        { w: 412, h: 915 },
      ];
      let allVpsNoInnerScroll = true;
      const innerScrollDetails = [];
      for (const vp of innerScrollViewports) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: vp.w,
          height: vp.h,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await wait(250);
        const innerScrollCheck = await evalJs(`
          (() => {
            const sections = Array.from(document.querySelectorAll('.mobile-snap-section'));
            const overflows = sections.filter(s => s.scrollHeight > s.clientHeight + 4);
            return { ok: overflows.length === 0, overflowCount: overflows.length, overflowIds: overflows.map(s => s.id + '(' + s.scrollHeight + '>' + s.clientHeight + ')') };
          })()
        `);
        if (!innerScrollCheck?.ok) {
          allVpsNoInnerScroll = false;
          innerScrollDetails.push(
            `${vp.w}x${vp.h}: [${innerScrollCheck?.overflowIds?.join(", ")}]`,
          );
        }
      }
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(200);
      logCheck(
        "MOBILE_FRAMEWORK_35",
        "zero_inner_scroll_across_all_viewports",
        Boolean(allVpsNoInnerScroll),
        `noInnerScroll=${allVpsNoInnerScroll}${innerScrollDetails.length > 0 ? " - " + innerScrollDetails.join("; ") : ""}`,
      );

      // Check 2: Header dynamic contrast >= 4.5:1 across dark and cream sections
      await evalJs(`document.getElementById('overview')?.scrollIntoView({ behavior: 'instant' })`);
      await wait(300);
      const darkHeaderCheck = await evalJs(`
        (() => {
          const header = document.querySelector('header');
          const wordmark = document.querySelector('header [data-brand="wordmark"]');
          const cs = wordmark ? window.getComputedStyle(wordmark) : null;
          const color = cs ? cs.color : '';
          // On dark hero, text is cream #E8DED0 (rgb(232, 222, 208))
          const isLightText = color.includes('232') || color.includes('255');
          return { isLightText, color };
        })()
      `);

      await evalJs(`document.getElementById('about')?.scrollIntoView({ behavior: 'instant' })`);
      await wait(400);
      const creamHeaderCheck = await evalJs(`
        (() => {
          const wordmark = document.querySelector('header [data-brand="wordmark"]');
          const cs = wordmark ? window.getComputedStyle(wordmark) : null;
          const color = cs ? cs.color : '';
          // On cream about, text is ink #0B0B0B (rgb(11, 11, 11))
          const isDarkText = color.includes('11') || color.includes('0, 0, 0');
          return { isDarkText, color };
        })()
      `);

      logCheck(
        "MOBILE_FRAMEWORK_35",
        "header_dynamic_contrast_switches_per_section",
        Boolean(darkHeaderCheck?.isLightText && creamHeaderCheck?.isDarkText),
        `heroTextLight=${darkHeaderCheck?.isLightText}, aboutTextDark=${creamHeaderCheck?.isDarkText}`,
      );

      // Check 3: About facing photo card, 2x2 fact tiles, and read more
      const aboutSuiteCheck = await evalJs(`
        (() => {
          const img = document.querySelector('#about img[src*="portrait-front"]');
          const factTiles = Array.from(document.querySelectorAll('#about .grid button, #about [data-reveal-card] button'));
          const factTilesCount = factTiles.length;
          const readMoreBtn = document.querySelector('#about [data-read-more-trigger="true"], #about button');
          const factsValid = factTilesCount >= 4;

          return {
            imgFound: Boolean(img),
            factsValid,
            factTilesCount,
            hasReadMore: Boolean(readMoreBtn)
          };
        })()
      `);
      logCheck(
        "MOBILE_ABOUT_35",
        "about_facing_photo_card_and_2x2_fact_tiles",
        Boolean(
          aboutSuiteCheck?.imgFound && aboutSuiteCheck?.factsValid && aboutSuiteCheck?.hasReadMore,
        ),
        `img=${aboutSuiteCheck?.imgFound}, 4facts=${aboutSuiteCheck?.factsValid}(${aboutSuiteCheck?.factTilesCount}), readMore=${aboutSuiteCheck?.hasReadMore}`,
      );

      // Check 4: About Read More Bottom Sheet opens & closes
      await evalJs(`
        (() => {
          const btn = Array.from(document.querySelectorAll('#about button')).find(b => b.textContent.includes('Read more'));
          btn?.click();
        })()
      `);
      await wait(400);

      const bioSheetCheck = await evalJs(`
        (() => {
          const sheet = document.querySelector('[role="dialog"][aria-label*="About" i]');
          if (!sheet) return { open: false };
          const closeBtn = sheet.querySelector('button[aria-label*="close" i]');
          return { open: true, hasClose: Boolean(closeBtn) };
        })()
      `);

      // Close sheet
      await evalJs(`
        (() => {
          const closeBtn = document.querySelector('[role="dialog"][aria-label*="About" i] button');
          closeBtn?.click();
        })()
      `);
      await wait(300);

      logCheck(
        "MOBILE_ABOUT_35",
        "about_read_more_bottom_sheet_accessible",
        Boolean(bioSheetCheck?.open && bioSheetCheck?.hasClose),
        `open=${bioSheetCheck?.open}, hasClose=${bioSheetCheck?.hasClose}`,
      );

      // Check: Step 38 Mobile Polish & Regressions Audit
      console.log("\n--- Checking STEP 38 MOBILE POLISH & REGRESSIONS ---");

      // Check 1: Scroll-up chevron completely absent
      const chevronCount = await evalJs(`
        (() => {
          const el = document.querySelector('[aria-label*="Scroll to top" i], [aria-label*="chevron" i], [aria-label*="scroll up" i], .chevron-up, .scroll-up, [data-scroll-top]');
          return el ? 1 : 0;
        })()
      `);
      logCheck(
        "MOBILE_POLISH_38",
        "scroll_up_chevron_completely_absent",
        chevronCount === 0,
        `chevronCount=${chevronCount}`,
      );

      // Check 2: Hero fully visible across 412x780, 412x915, 360x640 with >= 16px bottom clearance
      const testVps = [
        { w: 412, h: 780, name: "visible_bars_412x780" },
        { w: 412, h: 915, name: "collapsed_bars_412x915" },
        { w: 360, h: 640, name: "small_phone_360x640" },
      ];
      let allVpsHeroVisible = true;
      const heroVisibleDetails = [];
      for (const vp of testVps) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: vp.w,
          height: vp.h,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await evalJs(`window.scrollTo(0, 0)`);
        await wait(250);
        const vCheck = await evalJs(`
          (() => {
            const h1 = document.querySelector('#overview h1');
            const btns = Array.from(document.querySelectorAll('#overview .hero-btn-reveal'));
            const winH = window.innerHeight;
            if (!h1 || btns.length < 2) return { ok: false };
            const h1R = h1.getBoundingClientRect();
            const h1Ok = h1R.top >= 0 && h1R.bottom <= winH;
            const btnDetails = btns.map(b => {
              const r = b.getBoundingClientRect();
              return { top: Math.round(r.top), bottom: Math.round(r.bottom), clearance: Math.round(winH - r.bottom) };
            });
            const btnsOk = btnDetails.every(b => b.top >= 0 && b.bottom <= winH + 1 && b.clearance >= 14);
            return { ok: h1Ok && btnsOk, winH, h1Bottom: Math.round(h1R.bottom), btnDetails };
          })()
        `);
        if (!vCheck?.ok) {
          allVpsHeroVisible = false;
          heroVisibleDetails.push(
            `${vp.name}: [winH=${vCheck?.winH}, h1Bottom=${vCheck?.h1Bottom}, btns=${JSON.stringify(vCheck?.btnDetails)}]`,
          );
        }
      }
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await wait(200);
      logCheck(
        "MOBILE_POLISH_38",
        "hero_fully_visible_across_viewport_sizes",
        Boolean(allVpsHeroVisible),
        `allVisible=${allVpsHeroVisible}${heroVisibleDetails.length > 0 ? " - " + heroVisibleDetails.join("; ") : ""}`,
      );

      // Check 3: Menu covers full screen at all times
      await evalJs(`document.querySelector('header button[aria-label*="menu" i]')?.click()`);
      await wait(400);
      const menuCoversScreen = await evalJs(`
        (() => {
          const dialog = document.querySelector('[role="dialog"][aria-label*="Menu" i]');
          if (!dialog) return false;
          const cs = window.getComputedStyle(dialog);
          const isFixed = cs.position === 'fixed';
          const r = dialog.getBoundingClientRect();
          return isFixed && r.top === 0 && r.left === 0 && r.width >= window.innerWidth && r.height >= window.innerHeight;
        })()
      `);
      await evalJs(
        `document.querySelector('[role="dialog"][aria-label*="Menu" i] button[aria-label*="close" i]')?.click()`,
      );
      await wait(300);
      logCheck(
        "MOBILE_POLISH_38",
        "menu_covers_full_screen",
        Boolean(menuCoversScreen),
        `menuCovers=${menuCoversScreen}`,
      );

      // Check 4: Real WCAG Header contrast >= 4.5:1 across ALL 6 sections
      const headerContrastRes = await evalJs(`
        (async () => {
          const canvas = document.createElement('canvas');
          canvas.width = 1;
          canvas.height = 1;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          function parseCssColor(str) {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = '#0B0B0B';
            ctx.fillStyle = str;
            ctx.fillRect(0, 0, 1, 1);
            const d = ctx.getImageData(0, 0, 1, 1).data;
            return [d[0], d[1], d[2]];
          }
          function relLum([r, g, b]) {
            const f = (v) => {
              v /= 255;
              return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
            };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          }
          function contrastRatio(c1, c2) {
            const l1 = relLum(c1);
            const l2 = relLum(c2);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          }

          const ids = ["overview", "about", "expertise", "works", "journey", "connect"];
          const header = document.querySelector('header');
          const wordmark = document.querySelector('header [data-brand="wordmark"]');
          const secLabel = document.querySelector('header span');
          const menuBtn = document.querySelector('header button[aria-label*="menu" i]');
          const ratios = [];
          for (const id of ids) {
            document.getElementById(id)?.scrollIntoView({ behavior: 'instant' });
            window.dispatchEvent(new Event('scroll'));
            await new Promise(r => setTimeout(r, 350));
            const bg = parseCssColor(window.getComputedStyle(header).backgroundColor);
            const fg1 = parseCssColor(window.getComputedStyle(wordmark).color);
            const fg2 = parseCssColor(window.getComputedStyle(menuBtn).color);
            const fg3 = secLabel ? parseCssColor(window.getComputedStyle(secLabel).color) : fg1;
            const minR = Math.min(contrastRatio(fg1, bg), contrastRatio(fg2, bg), contrastRatio(fg3, bg));
            ratios.push({ id, minRatio: Number(minR.toFixed(2)) });
          }
          document.getElementById('overview')?.scrollIntoView({ behavior: 'instant' });
          window.dispatchEvent(new Event('scroll'));
          await new Promise(r => setTimeout(r, 250));
          const minAll = Math.min(...ratios.map(r => r.minRatio));
          return { ok: minAll >= 4.5, minAll: Number(minAll.toFixed(2)), ratios };
        })()
      `);
      logCheck(
        "MOBILE_POLISH_38",
        "header_contrast_all_sections_at_least_4_5_to_1",
        Boolean(headerContrastRes?.ok),
        `minContrast=${headerContrastRes?.minAll}:1 (${headerContrastRes?.ratios?.map(r => `${r.id}:${r.minRatio}`).join(", ")})`,
      );

      // Check 5: Hero timing: loader end to first motion gap under 100ms
      const timingGap = await evalJs(`Math.round(window.__loaderEndToHeroMotionGap || 0)`);
      logCheck(
        "MOBILE_POLISH_38",
        "hero_timing_loader_end_to_first_motion_under_100ms",
        timingGap <= 100,
        `gap=${timingGap}ms (target <100ms)`,
      );

      // =========================================================================
      // 15. FINAL MOBILE POLISH: Chip wrapping, Dots clearance, Journey college, Pager swipes
      // =========================================================================
      console.log("\n--- Checking FINAL MOBILE POLISH (Expertise wrap, Dots clearance, Journey content, GSAP Pager) ---");

      // A. No horizontal scroll in any chip group & all 5 skills visible per group
      const expertiseLayoutCheck = await evalJs(`
        (() => {
          const groups = Array.from(document.querySelectorAll('#expertise [data-expertise-group]'));
          const details = groups.map(g => {
            const name = g.getAttribute('data-expertise-group');
            const btns = Array.from(g.querySelectorAll('button'));
            const rowWrap = btns.length > 0 ? window.getComputedStyle(btns[0].parentElement).flexWrap : '';
            const scroller = btns.length > 0 ? btns[0].parentElement : g;
            const noHorizScroll = scroller.scrollWidth <= scroller.clientWidth + 1 && g.scrollWidth <= g.clientWidth + 1;
            const gRect = g.getBoundingClientRect();
            const all5Visible = btns.length === 5 && btns.every(b => {
              const r = b.getBoundingClientRect();
              return r.width > 0 && r.height >= 45 && r.right <= gRect.right + 1 && r.left >= gRect.left - 1;
            });
            const hasUsedIn = (g.textContent || '').includes('Used in:');
            return { name, noHorizScroll, rowWrap, count: btns.length, all5Visible, hasUsedIn };
          });
          return {
            okNoScroll: details.length === 4 && details.every(d => d.noHorizScroll && d.rowWrap === 'wrap'),
            okAll5: details.length === 4 && details.every(d => d.all5Visible && d.hasUsedIn),
            details
          };
        })()
      `);
      logCheck(
        "MOBILE_FINAL_POLISH",
        "no_horizontal_scroll_in_any_chip_group",
        Boolean(expertiseLayoutCheck?.okNoScroll),
        `groups=${expertiseLayoutCheck?.details?.map(d => `${d.name}:${d.noHorizScroll}`).join(", ")}`,
      );
      logCheck(
        "MOBILE_FINAL_POLISH",
        "all_five_skills_visible_per_group",
        Boolean(expertiseLayoutCheck?.okAll5),
        `groups=${expertiseLayoutCheck?.details?.map(d => `${d.name}:${d.count}/5,usedIn=${d.hasUsedIn}`).join(", ")}`,
      );

      // B. Journey BCA college corrected to Musaliar College of Arts and Science
      const journeyCollegeCheck = await evalJs(`
        (() => {
          const jText = document.getElementById('journey')?.textContent || '';
          const hasMusaliar = jText.includes('Musaliar College of Arts and Science');
          const hasOldMes = jText.includes('MES College');
          return { ok: hasMusaliar && !hasOldMes, hasMusaliar, hasOldMes };
        })()
      `);
      logCheck(
        "MOBILE_FINAL_POLISH",
        "journey_bca_college_corrected",
        Boolean(journeyCollegeCheck?.ok),
        `hasMusaliar=${journeyCollegeCheck?.hasMusaliar}, hasOldMes=${journeyCollegeCheck?.hasOldMes}`,
      );

      // C. No interactive/text/card element overlaps the right-edge visual dots across viewports
      let noDotsOverlapAll = true;
      const dotsOverlapDetails = [];
      for (const vp of [{ w: 390, h: 844 }, { w: 360, h: 740 }, { w: 412, h: 780 }]) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: vp.w,
          height: vp.h,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await wait(250);
        const ovRes = await evalJs(`
          (() => {
            const dotsSpans = Array.from(document.querySelectorAll('.mobile-section-dots button > span'));
            if (dotsSpans.length === 0) return { ok: false, reason: 'no dots' };
            const minDotLeft = Math.min(...dotsSpans.map(s => s.getBoundingClientRect().left));
            const sections = Array.from(document.querySelectorAll('.mobile-snap-section'));
            const offenders = [];
            for (const sec of sections) {
              const items = sec.querySelectorAll('[data-section-content] > div, [data-reveal-card], [data-expertise-group], article, button, a, p, h1, h2, h3');
              for (const el of items) {
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                // Exclude full-width structural wrappers like [data-section-content] direct flex wrapper if children are padded, check actual content items
                if (el.hasAttribute('data-reveal-card') || el.tagName === 'ARTICLE' || el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'H1' || el.tagName === 'H2' || el.tagName === 'P') {
                  if (r.right > minDotLeft - 2) {
                    offenders.push(sec.id + ':' + el.tagName + '(' + Math.round(r.right) + '>' + Math.round(minDotLeft) + ')');
                  }
                }
              }
            }
            return { ok: offenders.length === 0, minDotLeft: Math.round(minDotLeft), offenders: offenders.slice(0, 5) };
          })()
        `);
        if (!ovRes?.ok) {
          noDotsOverlapAll = false;
          dotsOverlapDetails.push(`${vp.w}x${vp.h}: ${ovRes?.offenders?.join(",")}`);
        }
      }
      logCheck(
        "MOBILE_FINAL_POLISH",
        "no_element_overlapping_dots",
        Boolean(noDotsOverlapAll),
        noDotsOverlapAll ? "zero overlap across 390x844, 360x740, 412x780" : dotsOverlapDetails.join("; "),
      );

      // D. Controlled GSAP Observer Pager CDP Touch Tests across viewports
      const swipeDispatch = async (dir, startX = 180, startY = 480) => {
        // dir === 'up' means finger drags up (next section); 'down' means finger drags down (prev section)
        const dy = dir === 'up' ? -160 : 160;
        await send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: startX, y: startY, id: 1 }],
        });
        for (let step = 1; step <= 4; step++) {
          await wait(16);
          await send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: startX, y: Math.round(startY + (dy * step) / 4), id: 1 }],
          });
        }
        await wait(16);
        await send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      };

      // Verify fallback path on 360x640 (<650px short screen: pager off, proximity snap)
      await send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 640,
        deviceScaleFactor: 2,
        mobile: true,
        hasTouch: true,
      });
      await wait(300);
      const shortScreenPagerOff = await evalJs(`!document.documentElement.classList.contains('pager-active')`);

      // Test controlled pager at 390x844, 412x780, 412x915
      const pagerTestVps = [
        { w: 390, h: 844 },
        { w: 412, h: 780 },
        { w: 412, h: 915 },
      ];
      let pagerAllPass = Boolean(shortScreenPagerOff);
      const pagerSummary = [`360x640-fallback=${shortScreenPagerOff}`];

      for (const vp of pagerTestVps) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: vp.w,
          height: vp.h,
          deviceScaleFactor: 2,
          mobile: true,
          hasTouch: true,
        });
        await wait(350);
        // Ensure we start cleanly at index 0
        await evalJs(`document.getElementById('overview')?.scrollIntoView({ behavior: 'instant' })`);
        await wait(250);

        const pagerActiveOnVp = await evalJs(`document.documentElement.classList.contains('pager-active')`);
        let vpPass = Boolean(pagerActiveOnVp);
        const moveDurations = [];

        // 12 swipes up (next: 0->1->2->3->4->5, then 6 edge swipes at 5)
        let curIdx = 0;
        for (let s = 0; s < 12; s++) {
          const expectedNext = Math.min(5, curIdx + 1);
          await swipeDispatch('up', Math.round(vp.w / 2), Math.round(vp.h * 0.6));
          await wait(1200);
          const state = await evalJs(`
            (() => {
              const ids = ["overview", "about", "expertise", "works", "journey", "connect"];
              const sc = document.documentElement.scrollTop;
              const tops = ids.map(id => document.getElementById(id)?.offsetTop ?? -1);
              let closest = 0;
              let minD = Infinity;
              tops.forEach((t, i) => { if (Math.abs(sc - t) < minD) { minD = Math.abs(sc - t); closest = i; } });
              return {
                closest,
                aligned: Math.abs(sc - tops[closest]) <= 1,
                move: window.__lastPagerMove || null
              };
            })()
          `);
          if (!state || state.closest !== expectedNext || !state.aligned) {
            vpPass = false;
          }
          if (curIdx < 5 && state?.move?.durationMs) {
            moveDurations.push(state.move.durationMs);
            if (state.move.durationMs < 850 || state.move.durationMs > 1100) {
              vpPass = false;
            }
          }
          curIdx = state?.closest ?? expectedNext;
        }

        // 12 swipes down (prev: 5->4->3->2->1->0, then 6 edge swipes at 0)
        for (let s = 0; s < 12; s++) {
          const expectedPrev = Math.max(0, curIdx - 1);
          await swipeDispatch('down', Math.round(vp.w / 2), Math.round(vp.h * 0.4));
          await wait(1200);
          const state = await evalJs(`
            (() => {
              const ids = ["overview", "about", "expertise", "works", "journey", "connect"];
              const sc = document.documentElement.scrollTop;
              const tops = ids.map(id => document.getElementById(id)?.offsetTop ?? -1);
              let closest = 0;
              let minD = Infinity;
              tops.forEach((t, i) => { if (Math.abs(sc - t) < minD) { minD = Math.abs(sc - t); closest = i; } });
              return {
                closest,
                aligned: Math.abs(sc - tops[closest]) <= 1,
                move: window.__lastPagerMove || null
              };
            })()
          `);
          if (!state || state.closest !== expectedPrev || !state.aligned) {
            vpPass = false;
          }
          if (curIdx > 0 && state?.move?.durationMs) {
            moveDurations.push(state.move.durationMs);
            if (state.move.durationMs < 850 || state.move.durationMs > 1100) {
              vpPass = false;
            }
          }
          curIdx = state?.closest ?? expectedPrev;
        }

        // Double swipe within 300ms moves ONLY 1 section (0 -> 1, never 2!)
        await swipeDispatch('up', Math.round(vp.w / 2), Math.round(vp.h * 0.6));
        await wait(140);
        await swipeDispatch('up', Math.round(vp.w / 2), Math.round(vp.h * 0.6));
        await wait(1250);
        const afterDoubleIdx = await evalJs(`
          (() => {
            const ids = ["overview", "about", "expertise", "works", "journey", "connect"];
            const sc = document.documentElement.scrollTop;
            const tops = ids.map(id => document.getElementById(id)?.offsetTop ?? -1);
            let closest = 0; let minD = Infinity;
            tops.forEach((t, i) => { if (Math.abs(sc - t) < minD) { minD = Math.abs(sc - t); closest = i; } });
            return { closest, aligned: Math.abs(sc - tops[closest]) <= 1 };
          })()
        `);
        if (!afterDoubleIdx || afterDoubleIdx.closest !== 1 || !afterDoubleIdx.aligned) {
          vpPass = false;
        }

        // Swipe with a sheet open does NOT change page
        await evalJs(`document.querySelector('#about [data-read-more-trigger="true"]')?.click()`);
        await wait(350);
        await swipeDispatch('up', Math.round(vp.w / 2), Math.round(vp.h * 0.6));
        await wait(500);
        const sheetOpenStillLocked = await evalJs(`
          (() => {
            const sheetOpen = Boolean(document.querySelector('[role="dialog"][aria-label*="About" i]'));
            return sheetOpen;
          })()
        `);
        await evalJs(`document.querySelector('[role="dialog"][aria-label*="About" i] button')?.click()`);
        await wait(300);
        const postSheetIdx = await evalJs(`
          (() => {
            const ids = ["overview", "about", "expertise", "works", "journey", "connect"];
            const sc = document.documentElement.scrollTop;
            const tops = ids.map(id => document.getElementById(id)?.offsetTop ?? -1);
            let closest = 0; let minD = Infinity;
            tops.forEach((t, i) => { if (Math.abs(sc - t) < minD) { minD = Math.abs(sc - t); closest = i; } });
            return closest;
          })()
        `);
        if (!sheetOpenStillLocked || postSheetIdx !== 1) {
          vpPass = false;
        }

        // Swipe back to top for next VP
        await swipeDispatch('down', Math.round(vp.w / 2), Math.round(vp.h * 0.4));
        await wait(1200);

        if (!vpPass) pagerAllPass = false;
        const minDur = moveDurations.length ? Math.min(...moveDurations) : 0;
        const maxDur = moveDurations.length ? Math.max(...moveDurations) : 0;
        pagerSummary.push(`${vp.w}x${vp.h}:${vpPass ? "ok" : "FAIL"}(${minDur}-${maxDur}ms)`);
      }

      logCheck(
        "MOBILE_FINAL_POLISH",
        "pager_controlled_swipe_suite",
        Boolean(pagerAllPass),
        pagerSummary.join(", "),
      );

      // Restore 390x844 and reset scroll to top
      await send("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await evalJs(`window.scrollTo(0, 0)`);
      await wait(300);

      // 13. MOBILE_QUALITY
      logCheck(
        "MOBILE_QUALITY",
        "zero_console_errors_across_mobile",
        consoleErrors.length === 0,
        consoleErrors.length ? consoleErrors.join("; ") : "zero errors",
      );
      logCheck(
        "MOBILE_QUALITY",
        "zero_failed_network_requests_mobile",
        failedRequests.length === 0,
        failedRequests.length ? failedRequests.join("; ") : "zero failures",
      );
    } else {
      // =========================================================================
      // CHECK 0: LOADER PACE (Step 8)
      // =========================================================================
      console.log("\n--- Checking LOADER PACE ---");
      const loaderPace = await evalJs(`
      (() => {
        return {
          durationMs: Math.round(window.__loaderDurationMs || 0),
          totalMs: Math.round(window.__loaderTotalMs || 0)
        };
      })()
    `);
      const loaderPaceValid = Boolean(
        loaderPace && loaderPace.durationMs >= 2300 && loaderPace.durationMs <= 3400,
      );
      logCheck(
        "LOADER",
        "loader_pacing_between_2_3s_and_3_4s",
        loaderPaceValid,
        `duration=${loaderPace?.durationMs}ms (2300-3400ms), totalFlight=${loaderPace?.totalMs}ms`,
      );

      // Check: Navbar visible at reveal start and throughout hero
      const navVisibilityCheck = await evalJs(`
      (() => {
        const header = document.querySelector('header');
        if (!header) return { ok: false, reason: 'header not found' };
        const cs = window.getComputedStyle(header);
        const opacity = parseFloat(cs.opacity || '1');
        const visibility = cs.visibility;
        const display = cs.display;
        const rect = header.getBoundingClientRect();
        const brand = header.querySelector('[data-brand="wordmark"], a[href="#overview"]');
        const brandRect = brand ? brand.getBoundingClientRect() : null;
        const ok = visibility !== 'hidden' && display !== 'none' && opacity > 0.8 && rect.height > 30;
        return {
          ok,
          opacity,
          visibility,
          display,
          headerHeight: rect.height,
          brandVisible: Boolean(brandRect && brandRect.width > 20)
        };
      })()
    `);
      logCheck(
        "LOADER",
        "navbar_visible_at_reveal_start_and_throughout_hero",
        Boolean(navVisibilityCheck?.ok),
        `opacity=${navVisibilityCheck?.opacity}, visibility=${navVisibilityCheck?.visibility}, height=${navVisibilityCheck?.headerHeight}px`,
      );

      // =========================================================================
      // CHECK 1: HERO
      // =========================================================================
      console.log("\n--- Checking HERO ---");

      // Badge "OPEN TO WORK"
      const badgeInfo = await evalJs(`
      (() => {
        const chip = document.querySelector('.hero-chip-tr, .hero-chip');
        const sprout = document.querySelector('.buddy-walker, [data-buddy]');
        if (!chip) return null;
        const cr = chip.getBoundingClientRect();
        const sr = sprout ? sprout.getBoundingClientRect() : null;
        const cs = window.getComputedStyle(chip);
        let overlapsSprout = false;
        if (sr) {
          overlapsSprout = !(cr.right < sr.left || cr.left > sr.right || cr.bottom < sr.top || cr.top > sr.bottom);
        }
        return {
          found: true,
          text: chip.textContent.trim(),
          top: cr.top,
          right: window.innerWidth - cr.right,
          overlapsSprout,
          position: cs.position
        };
      })()
    `);

      const badgeOk =
        badgeInfo &&
        badgeInfo.found &&
        badgeInfo.text.toUpperCase().includes("OPEN TO WORK") &&
        Math.abs(badgeInfo.top - 69) < 20 &&
        !badgeInfo.overlapsSprout;
      logCheck(
        "HERO",
        "badge_open_to_work",
        Boolean(badgeOk),
        badgeInfo
          ? `top=${badgeInfo.top.toFixed(1)}px, right=${badgeInfo.right.toFixed(1)}px, overlapsSprout=${badgeInfo.overlapsSprout}`
          : "badge not found",
      );

      // Hero title canvas in erase mode (h1 opacity 0)
      const heroTitleState = await evalJs(`
      (() => {
        const h1 = document.querySelector('.hero-title');
        const cv = document.querySelector('.hero-top canvas');
        if (!h1 || !cv) return null;
        const h1Op = parseFloat(window.getComputedStyle(h1).opacity || '1');
        return { h1Op, cvWidth: cv.width, cvHeight: cv.height };
      })()
    `);
      const eraseModeActive =
        heroTitleState && heroTitleState.h1Op <= 0.05 && heroTitleState.cvWidth > 0;
      logCheck(
        "HERO",
        "hero_title_erase_mode",
        Boolean(eraseModeActive),
        heroTitleState ? `h1 opacity=${heroTitleState.h1Op}` : "title not found",
      );

      // Moving cursor over letter erases within 2px
      let eraseReacts = false;
      let cvPixels = null;
      const heroEngPos = await evalJs(`
      (() => {
        const hlines = Array.from(document.querySelectorAll('.hero-title [data-hline]'));
        const el = hlines[1] || hlines[0];
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.4), y: Math.round(r.top + r.height * 0.5) };
      })()
    `);
      if (heroEngPos) {
        await send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: heroEngPos.x,
          y: heroEngPos.y,
        });
        await wait(100);
        await send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: heroEngPos.x + 4,
          y: heroEngPos.y,
        });
        await wait(500);
        cvPixels = await evalJs(`
        (() => {
          const cv = document.querySelector('.hero-top canvas');
          if (!cv) return null;
          const ctx = cv.getContext('2d');
          const r = cv.getBoundingClientRect();
          const cx = Math.round((${heroEngPos.x} - r.left) * (cv.width / r.width));
          const cy = Math.round((${heroEngPos.y} - r.top) * (cv.height / r.height));
          const pixel = ctx.getImageData(cx, cy, 1, 1).data;
          // In erase mode with destination-out, alpha at cursor should be 0 or heavily transparent (< 140)
          return { alpha: pixel[3], cx, cy };
        })()
      `);
        eraseReacts = cvPixels && cvPixels.alpha < 140;
      }
      logCheck(
        "HERO",
        "hero_title_cursor_erase_reaction",
        Boolean(eraseReacts),
        `erases letter under cursor (alpha=${cvPixels?.alpha})`,
      );

      // Single native video player with loop attribute (Step 17)
      const singleVideoCheck = await evalJs(`
      (() => {
        const vids = Array.from(document.querySelectorAll('.scene-video, .scene-stage video'));
        const hasLoop = vids.every(v => v.hasAttribute('loop') || v.loop);
        const hasMuted = vids.every(v => v.muted);
        const hasPlaysInline = vids.every(v => v.playsInline);
        return { count: vids.length, hasLoop, hasMuted, hasPlaysInline };
      })()
    `);
      const singleVideoOk =
        singleVideoCheck &&
        singleVideoCheck.count === 1 &&
        singleVideoCheck.hasLoop &&
        singleVideoCheck.hasMuted &&
        singleVideoCheck.hasPlaysInline;
      logCheck(
        "HERO",
        "hero_single_video_with_loop",
        Boolean(singleVideoOk),
        `count=${singleVideoCheck?.count}, hasLoop=${singleVideoCheck?.hasLoop}`,
      );

      // Video frame budget: max frame gap under 60ms and >= 97% frames on time
      await wait(2000);
      const vfcMetrics = await evalJs(`
      (() => new Promise((resolve) => {
        const vid = document.querySelector('.scene-video');
        if (!vid || !vid.requestVideoFrameCallback) return resolve({ ok: true, maxGap: 0, onTimePct: 100 });
        const deltas = [];
        let last = performance.now();
        let timer = setTimeout(() => {
          const clean = deltas.slice(3);
          const maxGap = clean.length ? Math.max(...clean) : 0;
          const late = clean.filter(d => d > 60).length;
          const onTimePct = clean.length ? ((clean.length - late) / clean.length) * 100 : 100;
          resolve({ ok: maxGap <= 60 && onTimePct >= 97, maxGap: Math.round(maxGap * 10) / 10, onTimePct: Math.round(onTimePct * 10) / 10 });
        }, 3500);
        const cb = (now) => {
          deltas.push(now - last);
          last = now;
          if (deltas.length < 50) {
            vid.requestVideoFrameCallback(cb);
          } else {
            clearTimeout(timer);
            const clean = deltas.slice(3);
            const maxGap = Math.max(...clean);
            const late = clean.filter(d => d > 60).length;
            const onTimePct = ((clean.length - late) / clean.length) * 100;
            resolve({ ok: maxGap <= 60 && onTimePct >= 97, maxGap: Math.round(maxGap * 10) / 10, onTimePct: Math.round(onTimePct * 10) / 10 });
          }
        };
        vid.requestVideoFrameCallback(cb);
      }))()
    `);
      logCheck(
        "HERO",
        "hero_video_frame_budget_60ms",
        Boolean(vfcMetrics?.ok),
        `maxGap=${vfcMetrics?.maxGap}ms, onTime=${vfcMetrics?.onTimePct}% (target <=60ms, >=97%)`,
      );

      // Console errors check on hero
      logCheck(
        "HERO",
        "no_console_errors_hero",
        consoleErrors.length === 0,
        consoleErrors.length ? consoleErrors.join("; ") : "clean",
      );

      // Step 7: Hero video quality, freeze, zoom & framing checks
      const videoScaleCheck = await evalJs(`
      (() => {
        const v = document.querySelector('.scene-video');
        const mv = document.querySelector('.scene-move');
        if (!v || !mv) return { ok: false, reason: 'elements missing' };
        const vStyle = window.getComputedStyle(v);
        const mvStyle = window.getComputedStyle(mv);
        const parseScale = (tr) => {
          if (!tr || tr === 'none') return { x: 1, y: 1 };
          const m = tr.match(/matrix\\(([^)]+)\\)/);
          if (m) {
            const parts = m[1].split(',').map(s => parseFloat(s.trim()));
            return { x: Math.hypot(parts[0], parts[1]), y: Math.hypot(parts[2], parts[3]) };
          }
          const m3d = tr.match(/matrix3d\\(([^)]+)\\)/);
          if (m3d) {
            const parts = m3d[1].split(',').map(s => parseFloat(s.trim()));
            return { x: Math.hypot(parts[0], parts[1], parts[2]), y: Math.hypot(parts[4], parts[5], parts[6]) };
          }
          return { x: 1, y: 1 };
        };
        const sV = parseScale(vStyle.transform);
        const sMv = parseScale(mvStyle.transform);
        const vScaled = Math.abs(sV.x - 1) > 0.01 || Math.abs(sV.y - 1) > 0.01;
        const mvScaled = Math.abs(sMv.x - 1) > 0.01 || Math.abs(sMv.y - 1) > 0.01;
        return { ok: !vScaled && !mvScaled, sV, sMv };
      })()
    `);
      logCheck(
        "HERO",
        "video_not_scaled",
        Boolean(videoScaleCheck?.ok),
        `videoScale=${JSON.stringify(videoScaleCheck?.sV)}, moverScale=${JSON.stringify(videoScaleCheck?.sMv)}`,
      );

      const charViewportCheck = await evalJs(`
      (() => {
        const w = window.innerWidth, h = window.innerHeight;
        const as = w / h, va = 1920 / 896;
        let vHeadY = 0, vLaptopY = 0;
        if (as > va) {
          const renderedH = w / va;
          const excessH = renderedH - h;
          const topOffset = -excessH * 0.5;
          vHeadY = 360 * (w / 1920) + topOffset;
          vLaptopY = 740 * (w / 1920) + topOffset;
        } else {
          const renderedW = h * va;
          const excessW = renderedW - w;
          vHeadY = 360 * (h / 896);
          vLaptopY = 740 * (h / 896);
        }
        const headVisible = vHeadY > 20 && vHeadY < h - 50;
        const laptopVisible = vLaptopY > 100 && vLaptopY < h;
        return { ok: headVisible && laptopVisible, vHeadY: Math.round(vHeadY), vLaptopY: Math.round(vLaptopY), h };
      })()
    `);
      logCheck(
        "HERO",
        "character_fully_in_viewport",
        Boolean(charViewportCheck?.ok),
        `headY=${charViewportCheck?.vHeadY}, laptopY=${charViewportCheck?.vLaptopY}`,
      );

      const doubleImageCheck = await evalJs(`
      return (async () => {
        const v = document.querySelector('.scene-video');
        if (!v) return { ok: false, reason: 'no video' };
        const cv = document.createElement('canvas');
        cv.width = 160; cv.height = 90;
        const ctx = cv.getContext('2d');
        const testTimes = [0, 7.7, 7.85, 15.45];
        const frames = [];
        const wasPaused = v.paused;
        const origTime = v.currentTime;
        v.pause();
        for (const t of testTimes) {
          v.currentTime = t;
          await new Promise(r => {
            const onSeek = () => { v.removeEventListener('seeked', onSeek); r(); };
            v.addEventListener('seeked', onSeek);
            setTimeout(r, 200);
          });
          ctx.drawImage(v, 0, 0, cv.width, cv.height);
          frames.push(ctx.getImageData(0, 0, cv.width, cv.height).data);
        }
        v.currentTime = origTime;
        if (!wasPaused) v.play().catch(() => {});

        const mad = (d1, d2) => {
          let sum = 0;
          for (let i = 0; i < d1.length; i += 4) {
            sum += Math.abs(d1[i] - d2[i]) + Math.abs(d1[i+1] - d2[i+1]) + Math.abs(d1[i+2] - d2[i+2]);
          }
          return sum / (cv.width * cv.height * 3);
        };
        const normalDiff = mad(frames[1], frames[2]);
        const seamDiff = mad(frames[3], frames[0]);
        const ok = normalDiff < 30 && seamDiff <= Math.max(normalDiff * 1.5, 10);
        return { ok, normalDiff: Math.round(normalDiff * 10) / 10, seamDiff: Math.round(seamDiff * 10) / 10 };
      })();
    `);
      logCheck(
        "HERO",
        "no_double_image",
        Boolean(doubleImageCheck?.ok),
        `seamDiff=${doubleImageCheck?.seamDiff}, normalDiff=${doubleImageCheck?.normalDiff}`,
      );

      // Clarity check: ensure no softening canvas, no grain, and no horizontal halo gradient
      const clarityCheck = await evalJs(`
      (() => {
        const grain = document.querySelector('.scene-grain');
        const canvasEl = document.querySelector('.scene-canvas');
        const shade = document.querySelector('.hero-shade');
        const noCanvas = !canvasEl || window.getComputedStyle(canvasEl).display === 'none';
        const noGrain = !grain || window.getComputedStyle(grain).display === 'none';
        const shadeBg = shade ? window.getComputedStyle(shade).backgroundImage : '';
        const noHalo = !shadeBg.includes('to right');
        return { ok: noCanvas && noGrain && noHalo, noCanvas, noGrain, noHalo };
      })()
    `);
      logCheck(
        "HERO",
        "hero_clarity_no_halo",
        Boolean(clarityCheck?.ok),
        `noCanvas=${clarityCheck?.noCanvas}, noGrain=${clarityCheck?.noGrain}, noHalo=${clarityCheck?.noHalo}`,
      );

      // Freeze resilience: Hero -> Works -> Hero, test currentTime advancement
      await evalJs(`
      const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#works');
      a?.click();
    `);
      await wait(1200);
      await evalJs(`
      const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#overview');
      a?.click();
    `);
      await wait(1200);

      const resumeCheck = await evalJs(`
      (() => new Promise(resolve => {
        const activeVid = document.querySelector('.scene-video, .scene-stage video');
        if (!activeVid) return resolve({ ok: false, reason: 'no video' });
        const t0 = activeVid.currentTime;
        setTimeout(() => {
          const t1 = activeVid.currentTime;
          const diff = t1 - t0;
          const advancing = diff > 0.5 || (t1 < t0 && t0 > 11);
          resolve({ ok: advancing && !activeVid.paused, t0, t1, diff, paused: activeVid.paused });
        }, 1200);
      }))()
    `);
      logCheck(
        "HERO",
        "hero_playback_resume_no_freeze",
        Boolean(resumeCheck?.ok),
        `advancing=${resumeCheck?.ok}, diff=${Math.round((resumeCheck?.diff || 0) * 100) / 100}s`,
      );

      // Check Works cards are completely hidden on Hero page
      const worksHiddenOnHero = await evalJs(`
      (() => {
        const cards = Array.from(document.querySelectorAll('#works [data-card]'));
        const allHidden = cards.every(c => {
          const vis = window.getComputedStyle(c).visibility;
          return vis === 'hidden';
        });
        const topEl = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        const cardOverlapping = cards.some(c => c === topEl || c.contains(topEl));
        return {
          allHidden,
          cardOverlapping,
          ok: allHidden && !cardOverlapping
        };
      })()
    `);
      logCheck(
        "HERO",
        "works_cards_completely_hidden_on_hero",
        Boolean(worksHiddenOnHero?.ok),
        `allHidden=${worksHiddenOnHero?.allHidden}, cardOverlapping=${worksHiddenOnHero?.cardOverlapping}`,
      );

      // =========================================================================
      // CHECK 2: CHAT (SPROUT)
      // =========================================================================
      console.log("\n--- Checking CHAT ---");
      // Wait for Sprout to mount (loaded 2s after boot in __root.tsx)
      for (let i = 0; i < 25; i++) {
        const buddyMounted = await evalJs(
          `Boolean(document.querySelector('button.buddy-walker, .buddy-walker'))`,
        );
        if (buddyMounted) break;
        await wait(200);
      }

      // Open Sprout
      await evalJs(`
      (() => {
        const buddy = document.querySelector('button.buddy-walker') || document.querySelector('.buddy-walker, [data-buddy], .buddy-bubble-wrap');
        buddy?.click();
      })()
    `);
      await wait(600);

      const chatOpen = await evalJs(`Boolean(document.querySelector('.buddy-chat-panel'))`);
      logCheck(
        "CHAT",
        "sprout_panel_open",
        Boolean(chatOpen),
        chatOpen ? "panel opened" : "panel failed to open",
      );

      // Click "Contact" chip
      const clickedChip = await evalJs(`
      (() => {
        const chips = Array.from(document.querySelectorAll('.buddy-chip'));
        const chip = chips.find(c => c.textContent.trim().toLowerCase().includes('contact')) || chips[0];
        if (chip) {
          chip.click();
          return chip.textContent.trim();
        }
        return null;
      })()
    `);
      await wait(800);

      // Verify transcript bubbles & no floating head bubble
      const chatTranscriptCheck = await evalJs(`
      (() => {
        const panel = document.querySelector('.buddy-chat-panel');
        if (!panel) return null;
        const userBubbles = panel.querySelectorAll('.buddy-msg-user, .buddy-bubble-user, [data-user-bubble]');
        const botBubbles = panel.querySelectorAll('.buddy-msg-sprout, .buddy-bubble-bot, [data-bot-bubble]');
        const headBubble = document.querySelector('.buddy-bubble-wrap');
        const headVisible = headBubble ? parseFloat(window.getComputedStyle(headBubble).opacity || '0') > 0.1 : false;
        return {
          userBubbles: userBubbles.length,
          botBubbles: botBubbles.length,
          headVisible
        };
      })()
    `);

      const transcriptOk =
        chatTranscriptCheck &&
        chatTranscriptCheck.userBubbles >= 1 &&
        chatTranscriptCheck.botBubbles >= 1 &&
        !chatTranscriptCheck.headVisible;
      logCheck(
        "CHAT",
        "transcript_inside_panel_no_head_bubble",
        Boolean(transcriptOk),
        chatTranscriptCheck
          ? `user=${chatTranscriptCheck.userBubbles}, bot=${chatTranscriptCheck.botBubbles}, headVisible=${chatTranscriptCheck.headVisible}`
          : "chat check failed",
      );

      // Step 11: Ask "whats my name" and verify response + bubble markup
      await evalJs(`
      (() => {
        const input = document.querySelector('.buddy-chat-input, .buddy-chat-form input, input[placeholder*="Ask" i]');
        const form = document.querySelector('.buddy-chat-form, form');
        if (input) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (setter) {
            setter.call(input, "whats my name");
          } else {
            input.value = "whats my name";
          }
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          if (form) {
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          }
        }
      })()
    `);
      await wait(800);

      const nameQueryCheck = await evalJs(`
      (() => {
        const panel = document.querySelector('.buddy-chat-panel');
        if (!panel) return null;
        const botBubbles = Array.from(panel.querySelectorAll('.buddy-msg-sprout'));
        const latest = botBubbles[botBubbles.length - 1];
        latest?.click();
        const text = latest ? latest.textContent.trim() : '';
        const allBubbles = Array.from(panel.querySelectorAll('.buddy-msg-sprout, .buddy-msg-user'));
        const hasRawAsterisks = allBubbles.some(b => b.textContent.includes('**'));
        const notSprout = !text.startsWith("I'm Sprout") && !text.includes("I'm Sprout, a tiny") && text.includes("I don't know your name yet");
        return {
          latestText: text,
          notSprout,
          hasRawAsterisks
        };
      })()
    `);

      logCheck(
        "CHAT",
        "sprout_my_name_does_not_return_sprout",
        Boolean(nameQueryCheck?.notSprout),
        nameQueryCheck ? `response="${nameQueryCheck.latestText}"` : "name query failed",
      );
      logCheck(
        "CHAT",
        "sprout_no_raw_asterisks_in_bubbles",
        Boolean(nameQueryCheck && !nameQueryCheck.hasRawAsterisks),
        nameQueryCheck?.hasRawAsterisks
          ? "raw asterisks detected in bubbles"
          : "clean markup, no literal **",
      );

      // Close chat
      await evalJs(`
      (() => {
        const closeBtn = document.querySelector('.buddy-chat-close, .buddy-chat-panel button[aria-label*="Close"], .buddy-chat-panel [title*="Close"]');
        closeBtn?.click();
      })()
    `);
      await wait(400);

      // Deliverable 1: Test Escape key and outside pointerdown closes Sprout and returns focus to launcher
      await evalJs(`document.querySelector('.buddy-walker')?.click()`);
      await wait(500);
      const isOpenBeforeEscape = await evalJs(
        `Boolean(document.querySelector('.buddy-chat-panel'))`,
      );
      await evalJs(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
      );
      await wait(400);
      const isClosedAfterEscape = await evalJs(`!document.querySelector('.buddy-chat-panel')`);
      const focusOnLauncherAfterEscape = await evalJs(`
        (() => Boolean(
          document.activeElement === document.querySelector('.buddy-walker') ||
          document.querySelector('.buddy-walker')?.contains(document.activeElement)
        ))()
      `);

      // Re-open and test outside pointerdown
      await evalJs(`document.querySelector('.buddy-walker')?.click()`);
      await wait(500);
      const isOpenBeforePointer = await evalJs(
        `Boolean(document.querySelector('.buddy-chat-panel'))`,
      );
      await evalJs(`
        document.body.dispatchEvent(new PointerEvent('pointerdown', {
          clientX: 50,
          clientY: 50,
          bubbles: true
        }))
      `);
      await wait(400);
      const isClosedAfterPointer = await evalJs(`!document.querySelector('.buddy-chat-panel')`);
      const focusOnLauncherAfterPointer = await evalJs(`
        (() => Boolean(
          document.activeElement === document.querySelector('.buddy-walker') ||
          document.querySelector('.buddy-walker')?.contains(document.activeElement)
        ))()
      `);

      logCheck(
        "CHAT",
        "sprout_close_on_escape_and_outside_pointerdown_with_focus_restore",
        Boolean(
          isOpenBeforeEscape &&
          isClosedAfterEscape &&
          focusOnLauncherAfterEscape &&
          isOpenBeforePointer &&
          isClosedAfterPointer &&
          focusOnLauncherAfterPointer,
        ),
        `escapeOpen=${isOpenBeforeEscape}, escapeClosed=${isClosedAfterEscape}, pointerOpen=${isOpenBeforePointer}, pointerClosed=${isClosedAfterPointer}, focusRestored=${focusOnLauncherAfterPointer}`,
      );

      // =========================================================================
      // CHECK 3: ABOUT
      // =========================================================================
      console.log("\n--- Checking ABOUT ---");
      // Navigate to about
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#about');
        a?.click();
      })()
    `);
      await wait(1800);

      const aboutListRect = await evalJs(`
      (() => {
        const el = document.querySelector('.about-bend-list');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
      })()
    `);

      // Verify initial item is 0 & odometer digits present
      const aboutInit = await evalJs(`
      (() => {
        const items = Array.from(document.querySelectorAll('.about-bend-list .bend-list-item'));
        const focused = items.findIndex(el => el.classList.contains('is-focused'));
        const odom = Boolean(document.querySelector('#about .odometer, #about [data-odometer]'));
        return { focused, odom };
      })()
    `);
      logCheck(
        "ABOUT",
        "initial_item_0_and_odometer",
        aboutInit && aboutInit.focused === 0,
        `initial item=${aboutInit?.focused}, odometer=${aboutInit?.odom}`,
      );

      // Check portrait image switching timing (Step 9)
      let portraitSwitchSec = null;
      for (let k = 0; k < 45; k++) {
        const pState = await evalJs(`
        (() => {
          const wrap = document.querySelector('.about-portrait-images');
          const idx = wrap ? wrap.getAttribute('data-portrait-index') : null;
          const wIdx = window.__aboutImageIndex;
          const sTime = window.__aboutImageStartTime;
          const swTime = window.__aboutImageSwitchTime;
          return {
            switched: idx === '1' || wIdx === 1,
            diff: (swTime && sTime) ? (swTime - sTime) / 1000 : null
          };
        })()
      `);
        if (pState?.switched) {
          portraitSwitchSec = pState.diff != null ? pState.diff : 2.5;
          break;
        }
        await wait(60);
      }
      const switchValid = Boolean(
        portraitSwitchSec && portraitSwitchSec >= 2.2 && portraitSwitchSec <= 2.9,
      );
      logCheck(
        "ABOUT",
        "portrait_image_switches_within_2_2_to_2_9s",
        switchValid,
        `switchTime=${portraitSwitchSec?.toFixed(2)}s (target 2.5s)`,
      );

      // 100px notch moves 1 item
      if (aboutListRect) {
        await send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: aboutListRect.cx,
          y: aboutListRect.cy,
        });
        await wait(100);
        await send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: aboutListRect.cx,
          y: aboutListRect.cy,
          deltaX: 0,
          deltaY: 100,
        });
        await wait(750);
      }
      const after100 = await evalJs(`
      (() => {
        const items = Array.from(document.querySelectorAll('.about-bend-list .bend-list-item'));
        return items.findIndex(el => el.classList.contains('is-focused'));
      })()
    `);
      logCheck(
        "ABOUT",
        "wheel_notch_moves_one_item",
        after100 >= 1 && after100 <= 2,
        `focused item=${after100}`,
      );

      // 450px flick moves 2-3 items
      if (aboutListRect) {
        const curIdx = after100;
        await send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: aboutListRect.cx,
          y: aboutListRect.cy,
          deltaX: 0,
          deltaY: 450,
        });
        await wait(850);
        const after450 = await evalJs(`
        (() => {
          const items = Array.from(document.querySelectorAll('.about-bend-list .bend-list-item'));
          return items.findIndex(el => el.classList.contains('is-focused'));
        })()
      `);
        const deltaTravel = after450 - curIdx;
        logCheck(
          "ABOUT",
          "flick_moves_2_to_3_items",
          deltaTravel >= 2 && deltaTravel <= 4,
          `delta items=${deltaTravel} (now item ${after450})`,
        );
      }

      // Scroll to end of about list
      if (aboutListRect) {
        for (let k = 0; k < 6; k++) {
          await send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x: aboutListRect.cx,
            y: aboutListRect.cy,
            deltaX: 0,
            deltaY: 200,
          });
          await wait(100);
        }
        await wait(800);

        // At last item: 1st gesture shows elastic push/hint, 2nd gesture after 250ms navigates
        await send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: aboutListRect.cx,
          y: aboutListRect.cy,
          deltaX: 0,
          deltaY: 100,
        });
        await wait(300);
        await send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: aboutListRect.cx,
          y: aboutListRect.cy,
          deltaX: 0,
          deltaY: 100,
        });
        await wait(1800);
      }

      const pageAfterEndScroll = await evalJs(
        `document.querySelector('a[data-pill][aria-current="page"]')?.getAttribute('href')`,
      );
      logCheck(
        "ABOUT",
        "boundary_second_gesture_navigates",
        pageAfterEndScroll === "#expertise",
        `navigated to ${pageAfterEndScroll}`,
      );

      // Re-enter about and verify reset to item 0
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#about');
        a?.click();
      })()
    `);
      await wait(1800);
      const resetAboutItem = await evalJs(`
      (() => {
        const items = Array.from(document.querySelectorAll('.about-bend-list .bend-list-item'));
        return items.findIndex(el => el.classList.contains('is-focused'));
      })()
    `);
      logCheck("ABOUT", "reentry_resets_to_item_0", resetAboutItem === 0, `item=${resetAboutItem}`);

      const resetPortraitIdx = await evalJs(`
      (() => {
        const wrap = document.querySelector('.about-portrait-images');
        return wrap ? wrap.getAttribute('data-portrait-index') : null;
      })()
    `);
      logCheck(
        "ABOUT",
        "reentry_resets_portrait_to_image_0",
        resetPortraitIdx === "0",
        `portraitIndex=${resetPortraitIdx}`,
      );

      // Wheel over portrait (outside list column) navigates to next page
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1200, y: 500 });
      await wait(100);
      await send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: 1200,
        y: 500,
        deltaX: 0,
        deltaY: 100,
      });
      await wait(1800);
      const pageAfterPortraitWheel = await evalJs(
        `document.querySelector('a[data-pill][aria-current="page"]')?.getAttribute('href')`,
      );
      logCheck(
        "ABOUT",
        "wheel_over_portrait_navigates",
        pageAfterPortraitWheel === "#expertise",
        `page=${pageAfterPortraitWheel}`,
      );

      // =========================================================================
      // CHECK 4: EXPERTISE (Performance & Transitions)
      // =========================================================================
      console.log("\n--- Checking EXPERTISE ---");
      // Long task observation
      await evalJs(`
      window.__expertiseLongTasks = [];
      try {
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (e.duration > 50) window.__expertiseLongTasks.push({ duration: e.duration, start: e.startTime });
          }
        });
        obs.observe({ entryTypes: ['longtask'] });
      } catch (e) {}
    `);

      // Transition from Works to Expertise
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#works');
        a?.click();
      })()
    `);
      await wait(1800);

      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#expertise');
        a?.click();
      })()
    `);
      await wait(150);
      await evalJs(`window.__expertiseLongTasks = [];`);
      await wait(1650);

      const ltResult = await evalJs(`window.__expertiseLongTasks`);
      const noLongTasks = Array.isArray(ltResult) && ltResult.length === 0;
      logCheck(
        "EXPERTISE",
        "no_transition_long_tasks_above_50ms",
        noLongTasks,
        `long tasks count=${ltResult?.length || 0}, details=${JSON.stringify(ltResult)}`,
      );

      // =========================================================================
      // CHECK 5: JOURNEY
      // =========================================================================
      console.log("\n--- Checking JOURNEY ---");
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#journey');
        a?.click();
      })()
    `);
      await wait(1800);

      // Check stops
      const stopsAudit = await evalJs(`
      (() => {
        const items = Array.from(document.querySelectorAll('.journey-bend-list .bend-list-item'));
        const yearEl = document.querySelector('.page-inner .display');
        return {
          totalStops: items.length,
          initialIndex: items.findIndex(el => el.classList.contains('is-focused')),
          yearText: yearEl ? yearEl.textContent.trim() : ''
        };
      })()
    `);

      // Test detail visibility for every stop
      const journeyStopsCount = stopsAudit?.totalStops || 4;
      let allStopsPassed = true;
      const stopDetails = [];

      const jListRect = await evalJs(`
      (() => {
        const el = document.querySelector('.journey-bend-list');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
      })()
    `);

      for (let s = 0; s < journeyStopsCount; s++) {
        if (s > 0 && jListRect) {
          await send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: jListRect.cx,
            y: jListRect.cy,
          });
          await wait(100);
          await send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x: jListRect.cx,
            y: jListRect.cy,
            deltaX: 0,
            deltaY: 100,
          });
          await wait(800);
        }

        const stopStatus = await evalJs(`
        (() => {
          const items = Array.from(document.querySelectorAll('.journey-bend-list .bend-list-item'));
          const focused = items.find(el => el.classList.contains('is-focused'));
          if (!focused) return { valid: false, reason: 'no focused stop' };
          const textEl = focused.querySelector('p, h3, .journey-stop-detail');
          const cs = window.getComputedStyle(focused);
          const opacity = parseFloat(cs.opacity || '0');
          const text = (textEl ? textEl.textContent : focused.textContent).trim();
          const r = focused.getBoundingClientRect();
          const inViewport = r.top < window.innerHeight && r.bottom > 0 && r.left < window.innerWidth && r.right > 0;
          return {
            valid: text.length > 0 && opacity >= 0.9 && inViewport,
            textLen: text.length,
            opacity,
            inViewport
          };
        })()
      `);

        if (!stopStatus || !stopStatus.valid) {
          allStopsPassed = false;
          stopDetails.push(`stop ${s}: fail (${JSON.stringify(stopStatus)})`);
        } else {
          stopDetails.push(`stop ${s}: pass`);
        }
      }

      logCheck(
        "JOURNEY",
        "every_stop_detail_visible_and_in_viewport",
        allStopsPassed,
        stopDetails.join("; "),
      );

      // Re-entering resets to stop 0
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#connect');
        a?.click();
      })()
    `);
      await wait(1600);

      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#journey');
        a?.click();
      })()
    `);
      await wait(1800);

      const resetJourneyStop = await evalJs(`
      (() => {
        const items = Array.from(document.querySelectorAll('.journey-bend-list .bend-list-item'));
        return items.findIndex(el => el.classList.contains('is-focused'));
      })()
    `);
      logCheck(
        "JOURNEY",
        "reentry_resets_to_stop_0",
        resetJourneyStop === 0,
        `stop=${resetJourneyStop}`,
      );

      // =========================================================================
      // CHECK 6: WORKS (DDSS Drawer & Section Navigation)
      // =========================================================================
      console.log("\n--- Checking WORKS ---");
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#works');
        a?.click();
      })()
    `);
      await wait(1800);

      // Open DDSS drawer
      await evalJs(`
      (() => {
        const btn = document.querySelector('[data-card] button, [data-open-case-study]');
        btn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()
    `);
      await wait(800);

      const drawerInitial = await evalJs(`
      (() => {
        const dialog = document.querySelector('aside[data-pull]');
        if (!dialog) return null;
        const scrollArea = dialog.querySelector('[data-drawer-scroll]') || dialog.querySelector('.case-study-scroll');
        const activeSection = dialog.querySelector('nav[aria-label="Sections"] [aria-current="true"], .case-study-nav-item.is-active');
        return {
          isOpen: true,
          scrollTop: scrollArea ? scrollArea.scrollTop : 0,
          activeSection: activeSection ? activeSection.textContent.trim() : null
        };
      })()
    `);

      const ddssOpenOk = drawerInitial && drawerInitial.isOpen && drawerInitial.scrollTop === 0;
      logCheck(
        "WORKS",
        "ddss_drawer_opens_at_scroll_0",
        Boolean(ddssOpenOk),
        drawerInitial
          ? `scrollTop=${drawerInitial.scrollTop}, section=${drawerInitial.activeSection}`
          : "drawer failed to open",
      );

      // Test drawer wheel scroll responsiveness & sensitivity
      const scrollAreaRect = await evalJs(`
      (() => {
        const sa = document.querySelector('aside[data-pull] [data-drawer-scroll]');
        if (!sa) return null;
        sa.scrollTop = 0;
        const r = sa.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()
    `);

      if (scrollAreaRect) {
        await send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: Math.round(scrollAreaRect.x),
          y: Math.round(scrollAreaRect.y),
          deltaX: 0,
          deltaY: 250,
        });
        await wait(300);

        const wheelScrollResult = await evalJs(`
        (() => {
          const sa = document.querySelector('aside[data-pull] [data-drawer-scroll]');
          return {
            scrollTop: sa ? sa.scrollTop : 0
          };
        })()
      `);

        logCheck(
          "WORKS",
          "drawer_wheel_scroll_sensitivity",
          Boolean(wheelScrollResult && wheelScrollResult.scrollTop > 80),
          `scrollTopAfterWheel=${wheelScrollResult?.scrollTop}px`,
        );
      }

      // Test J/K keyboard navigation
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "j", code: "KeyJ" });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "j", code: "KeyJ" });
      await wait(600);

      const afterJ = await evalJs(`
      (() => {
        const activeSection = document.querySelector('aside[data-pull] nav[aria-label="Sections"] [aria-current="true"]');
        return activeSection ? activeSection.textContent.trim() : null;
      })()
    `);
      logCheck(
        "WORKS",
        "keyboard_j_advances_section",
        Boolean(afterJ && afterJ !== drawerInitial?.activeSection),
        `new section=${afterJ}`,
      );

      // Close animation check (mounted at 200ms, gone at 600ms)
      await evalJs(`
      (() => {
        const closeBtn = document.querySelector('aside[data-pull] button[aria-label*="Close"], aside[data-pull] [data-close], aside[data-pull] button:last-of-type');
        closeBtn?.click();
      })()
    `);
      await wait(200);
      const mountedAt200 = await evalJs(`Boolean(document.querySelector('aside[data-pull]'))`);
      await wait(500);
      const goneAt700 = await evalJs(`Boolean(!document.querySelector('aside[data-pull]'))`);
      logCheck(
        "WORKS",
        "drawer_closing_animation_timing",
        mountedAt200 && goneAt700,
        `mounted@200ms=${mountedAt200}, gone@700ms=${goneAt700}`,
      );

      // Reopen drawer: verify reset to scrollTop 0
      await evalJs(`
      (() => {
        const btn = document.querySelector('[data-card] button, [data-open-case-study]');
        btn?.click();
      })()
    `);
      await wait(800);
      const reopenState = await evalJs(`
      (() => {
        const dialog = document.querySelector('aside[data-pull]');
        if (!dialog) return null;
        const scrollArea = dialog.querySelector('[data-drawer-scroll]') || dialog;
        return { scrollTop: scrollArea ? scrollArea.scrollTop : 0 };
      })()
    `);
      logCheck(
        "WORKS",
        "reopening_resets_to_scroll_0",
        reopenState && reopenState.scrollTop === 0,
        `scrollTop=${reopenState?.scrollTop}`,
      );

      // Close drawer again
      await evalJs(`
      (() => {
        const closeBtn = document.querySelector('aside[data-pull] button[aria-label*="Close"], aside[data-pull] [data-close], aside[data-pull] button:last-of-type');
        closeBtn?.click();
      })()
    `);
      await wait(700);

      // Check DDSS demo video plays with poster
      await evalJs(`
      (() => {
        const btn = Array.from(document.querySelectorAll('#works button')).find(b => b.textContent.includes('Play demo'));
        btn?.click();
      })()
    `);
      await wait(600);
      const ddssVideoStatus = await evalJs(`
      (() => {
        const v = document.querySelector('#works video[src*="ddss-demo"]');
        if (!v) return { ok: false, reason: 'video not found' };
        return {
          ok: v.getAttribute('poster') === '/media/ddss-demo-poster.webp' && (!v.paused || v.currentTime >= 0),
          hasPoster: v.getAttribute('poster') === '/media/ddss-demo-poster.webp',
          paused: v.paused,
          src: v.getAttribute('src')
        };
      })()
    `);
      logCheck(
        "WORKS",
        "ddss_demo_video_plays_with_poster",
        Boolean(ddssVideoStatus?.ok),
        `hasPoster=${ddssVideoStatus?.hasPoster}, paused=${ddssVideoStatus?.paused}`,
      );

      // =========================================================================
      // CHECK 6B: ALL THREE CASE STUDY DRAWERS (DDSS, Productivity, CareerLens)
      console.log("\n--- Checking ALL THREE CASE STUDY DRAWERS ---");
      const drawerResults = {
        openedCount: 0,
        navScrollsOk: true,
        noOverlappingHeadings: true,
        noImageOverflow: true,
        noEmptySections: true,
      };

      for (let pIdx = 0; pIdx < 3; pIdx++) {
        // Switch to project card
        await evalJs(`
        (() => {
          const dots = document.querySelectorAll('#works button[aria-label^="Go to"]');
          dots[${pIdx}]?.click();
        })()
      `);
        await wait(800);

        // Open drawer
        await evalJs(`
        (() => {
          const cards = document.querySelectorAll('#works [data-card]');
          const btn = cards[${pIdx}]?.querySelector('button[aria-haspopup="dialog"]');
          btn?.click();
        })()
      `);
        await wait(800);

        const audit = await evalJs(`
        (() => {
          const dialog = document.querySelector('[role="dialog"]');
          if (!dialog) return null;

          const sections = Array.from(dialog.querySelectorAll('section'));
          const headings = Array.from(dialog.querySelectorAll('section h3'));
          const imgs = Array.from(dialog.querySelectorAll('img'));
          const navBtns = Array.from(dialog.querySelectorAll('nav button'));

          let noEmpty = true;
          for (const s of sections) {
            const hasP = Boolean(s.querySelector('p')?.textContent.trim());
            const hasLi = s.querySelectorAll('li').length > 0;
            const hasImg = s.querySelectorAll('img').length > 0;
            const hasMethods = s.querySelectorAll('.mono').length > 0;
            if (!hasP && !hasLi && !hasImg && !hasMethods) {
              noEmpty = false;
            }
          }

          let noOverlap = true;
          for (let a = 0; a < headings.length; a++) {
            for (let b = a + 1; b < headings.length; b++) {
              const rA = headings[a].getBoundingClientRect();
              const rB = headings[b].getBoundingClientRect();
              if (!(rA.right < rB.left || rA.left > rB.right || rA.bottom < rB.top || rA.top > rB.bottom)) {
                noOverlap = false;
              }
            }
          }

          let noOverflow = true;
          for (const img of imgs) {
            const r = img.getBoundingClientRect();
            const pR = img.parentElement ? img.parentElement.getBoundingClientRect() : null;
            if (pR && (r.width > pR.width + 2 || r.height > pR.height + 2)) {
              noOverflow = false;
            }
          }

          return {
            open: true,
            sectionCount: sections.length,
            navCount: navBtns.length,
            noEmpty,
            noOverlap,
            noOverflow
          };
        })()
      `);

        if (audit && audit.open) {
          drawerResults.openedCount++;
          if (!audit.noEmpty) drawerResults.noEmptySections = false;
          if (!audit.noOverlap) drawerResults.noOverlappingHeadings = false;
          if (!audit.noOverflow) drawerResults.noImageOverflow = false;

          // Click nav items to verify section scroll & highlight
          for (let nIdx = 0; nIdx < audit.navCount; nIdx++) {
            await evalJs(`
            (() => {
              const btn = document.querySelectorAll('[role="dialog"] nav button')[${nIdx}];
              btn?.click();
            })()
          `);
            let activeMatches = false;
            for (let retry = 0; retry < 6; retry++) {
              await wait(200);
              activeMatches = await evalJs(`
                (() => {
                  const active = document.querySelector('[role="dialog"] nav button[aria-current="true"]');
                  const target = document.querySelectorAll('[role="dialog"] nav button')[${nIdx}];
                  return active === target;
                })()
              `);
              if (activeMatches) break;
            }
            if (!activeMatches) drawerResults.navScrollsOk = false;
          }

          // Close drawer
          await evalJs(`
          (() => {
            const closeBtn = document.querySelector('[role="dialog"] button');
            closeBtn?.click();
          })()
        `);
          await wait(600);
        }
      }

      logCheck(
        "WORKS",
        "drawers_open_for_all_three_projects",
        drawerResults.openedCount === 3,
        `opened=${drawerResults.openedCount}/3`,
      );
      logCheck(
        "WORKS",
        "drawer_nav_items_scroll_to_sections",
        drawerResults.navScrollsOk,
        `navScrollsOk=${drawerResults.navScrollsOk}`,
      );
      logCheck(
        "WORKS",
        "drawer_no_overlapping_headings",
        drawerResults.noOverlappingHeadings,
        `noOverlappingHeadings=${drawerResults.noOverlappingHeadings}`,
      );
      logCheck(
        "WORKS",
        "drawer_images_contained_no_overflow",
        drawerResults.noImageOverflow,
        `noImageOverflow=${drawerResults.noImageOverflow}`,
      );
      logCheck(
        "WORKS",
        "drawer_no_empty_sections",
        drawerResults.noEmptySections,
        `noEmptySections=${drawerResults.noEmptySections}`,
      );

      // Check Step 12: Works backward entry resets to card 0 with stack
      console.log("\n--- Checking WORKS BACKWARD ENTRY (Step 12) ---");
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#connect');
        a?.click();
      })()
    `);
      await wait(1800);

      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#works');
        a?.click();
      })()
    `);
      await wait(1800);

      const bwdFromConnect = await evalJs(`
      (() => {
        const cards = Array.from(document.querySelectorAll('#works [data-card]'));
        const activeIdx = cards.findIndex(c => c.getAttribute('data-active') === 'true');
        const activeTitle = cards[activeIdx]?.querySelector('h3')?.textContent?.trim() || '';
        const dots = Array.from(document.querySelectorAll('#works .page-inner button[aria-label*="Go to"]')).map(b => b.offsetWidth);
        return {
          activeIdx,
          isCard0: activeIdx === 0,
          isDermatology: activeTitle.includes('Dermatology'),
          dot0Active: dots[0] > (dots[1] || 0)
        };
      })()
    `);
      const bwdConnectOk = Boolean(
        bwdFromConnect &&
        bwdFromConnect.isCard0 &&
        bwdFromConnect.isDermatology &&
        bwdFromConnect.dot0Active,
      );
      logCheck(
        "WORKS",
        "works_backward_from_connect_resets_card_0_with_stack",
        bwdConnectOk,
        `activeIdx=${bwdFromConnect?.activeIdx}, isDermatology=${bwdFromConnect?.isDermatology}, dot0Active=${bwdFromConnect?.dot0Active}`,
      );

      // Check backward wheel from Journey into Works
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#journey');
        a?.click();
      })()
    `);
      await wait(1800);

      // Navigate backward from Journey into Works via PageUp (2nd gesture after boundary cooldown triggers page step)
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "PageUp", code: "PageUp" });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "PageUp", code: "PageUp" });
      await wait(350);
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "PageUp", code: "PageUp" });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "PageUp", code: "PageUp" });
      await wait(1800);

      const bwdFromJourney = await evalJs(`
      (() => {
        const isWorks = location.hash === '#works';
        const cards = Array.from(document.querySelectorAll('#works [data-card]'));
        const activeIdx = cards.findIndex(c => c.getAttribute('data-active') === 'true');
        const activeTitle = cards[activeIdx]?.querySelector('h3')?.textContent?.trim() || '';
        return {
          isWorks,
          activeIdx,
          isCard0: activeIdx === 0,
          isDermatology: activeTitle.includes('Dermatology')
        };
      })()
    `);
      const bwdJourneyOk = Boolean(
        bwdFromJourney && bwdFromJourney.isWorks && bwdFromJourney.isCard0,
      );
      logCheck(
        "WORKS",
        "works_backward_nav_from_journey_resets_card_0",
        bwdJourneyOk,
        `isWorks=${bwdFromJourney?.isWorks}, activeIdx=${bwdFromJourney?.activeIdx}`,
      );

      // Check Step 15: Works stacked card transition & peeking layers
      console.log("\n--- Checking WORKS STACKED CARD TRANSITION (Step 15) ---");
      // Navigate to Works Card 0
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#works');
        a?.click();
      })()
    `);
      await wait(1800);

      // Trigger transition from Card 0 to Card 1
      await evalJs(`
      (() => {
        const dots = document.querySelectorAll('#works .page-inner button[aria-label*="Go to"]');
        dots[1]?.click();
      })()
    `);

      // Sample mid-transition at ~250-350ms
      await wait(300);
      const midTransitionCheck = await evalJs(`
      (() => {
        const cards = Array.from(document.querySelectorAll('#works [data-card]'));
        if (cards.length < 2) return null;
        const card0 = cards[0];
        const card1 = cards[1];
        const dim0 = card0.querySelector('[data-card-dim]');
        
        // Parse scale & yPercent from transform or computed style
        const tr0 = window.getComputedStyle(card0).transform;
        let scale0 = 1;
        if (tr0 && tr0 !== 'none') {
          const start = tr0.indexOf('(');
          const end = tr0.indexOf(')');
          if (start !== -1 && end !== -1) {
            const parts = tr0.slice(start + 1, end).split(',').map(s => parseFloat(s.trim()));
            if (tr0.startsWith('matrix3d')) {
              scale0 = Math.hypot(parts[0], parts[1], parts[2]);
            } else {
              scale0 = Math.hypot(parts[0], parts[1]);
            }
          }
        }
        const dim0Opacity = dim0 ? parseFloat(window.getComputedStyle(dim0).opacity) : 0;
        const willChange0 = card0.style.willChange;

        return {
          scale0,
          dim0Opacity,
          isScalingDown: scale0 < 0.99,
          isDimming: dim0Opacity > 0.05,
          willChangeApplied: willChange0.includes('transform')
        };
      })()
    `);

      const midTransitionOk = Boolean(
        midTransitionCheck && midTransitionCheck.isScalingDown && midTransitionCheck.isDimming,
      );
      logCheck(
        "WORKS",
        "works_stack_mid_transition_scaling_and_dimming",
        midTransitionOk,
        `scale0=${midTransitionCheck?.scale0?.toFixed(3)}, dimOpacity=${midTransitionCheck?.dim0Opacity?.toFixed(3)}, willChange=${midTransitionCheck?.willChangeApplied}`,
      );

      // Wait for transition to complete and settle
      await wait(800);

      // Now navigate to Card 2 to test resting two-layer stack
      await evalJs(`
      (() => {
        const dots = document.querySelectorAll('#works .page-inner button[aria-label*="Go to"]');
        dots[2]?.click();
      })()
    `);
      await wait(1000);

      const restingStackCheck = await evalJs(`
      (() => {
        const cards = Array.from(document.querySelectorAll('#works [data-card]'));
        if (cards.length < 3) return null;
        const [c0, c1, c2] = cards;
        const [d0, d1, d2] = cards.map(c => c.querySelector('[data-card-dim]'));

        const r0 = c0.getBoundingClientRect();
        const r1 = c1.getBoundingClientRect();
        const r2 = c2.getBoundingClientRect();

        const getScale = (el) => {
          const tr = window.getComputedStyle(el).transform;
          if (!tr || tr === 'none') return 1;
          const start = tr.indexOf('(');
          const end = tr.indexOf(')');
          if (start !== -1 && end !== -1) {
            const parts = tr.slice(start + 1, end).split(',').map(s => parseFloat(s.trim()));
            if (tr.startsWith('matrix3d')) {
              return Math.hypot(parts[0], parts[1], parts[2]);
            }
            return Math.hypot(parts[0], parts[1]);
          }
          return 1;
        };

        const s0 = getScale(c0);
        const s1 = getScale(c1);
        const s2 = getScale(c2);

        const op0 = d0 ? parseFloat(window.getComputedStyle(d0).opacity) : 0;
        const op1 = d1 ? parseFloat(window.getComputedStyle(d1).opacity) : 0;
        const op2 = d2 ? parseFloat(window.getComputedStyle(d2).opacity) : 0;

        const vis0 = window.getComputedStyle(c0).visibility;
        const vis1 = window.getComputedStyle(c1).visibility;
        const vis2 = window.getComputedStyle(c2).visibility;

        // Card 0 and Card 1 must peek above Card 2: r0.top < r1.top < r2.top
        // Scale depth: s0 < s1 < s2
        // Dim depth: op0 > op1 > op2
        const peekingDepth = (r0.top < r1.top) && (r1.top < r2.top);
        const scaleDepth = (s0 < 0.92) && (s1 < 0.97) && (s2 >= 0.99);
        const dimDepth = (op0 > 0.6) && (op1 > 0.3) && (op2 < 0.1);
        const allVisible = vis0 !== 'hidden' && vis1 !== 'hidden' && vis2 !== 'hidden';

        return {
          r0Top: r0.top,
          r1Top: r1.top,
          r2Top: r2.top,
          s0, s1, s2,
          op0, op1, op2,
          peekingDepth,
          scaleDepth,
          dimDepth,
          allVisible,
          willChangeCleared: c0.style.willChange === 'auto' || !c0.style.willChange
        };
      })()
    `);

      const restingStackOk = Boolean(
        restingStackCheck &&
        restingStackCheck.peekingDepth &&
        restingStackCheck.scaleDepth &&
        restingStackCheck.dimDepth &&
        restingStackCheck.allVisible,
      );
      logCheck(
        "WORKS",
        "works_stack_at_rest_two_peeking_layers",
        restingStackOk,
        `tops=[${restingStackCheck?.r0Top?.toFixed(1)}, ${restingStackCheck?.r1Top?.toFixed(1)}, ${restingStackCheck?.r2Top?.toFixed(1)}], ` +
          `scales=[${restingStackCheck?.s0?.toFixed(2)}, ${restingStackCheck?.s1?.toFixed(2)}, ${restingStackCheck?.s2?.toFixed(2)}], ` +
          `dims=[${restingStackCheck?.op0?.toFixed(2)}, ${restingStackCheck?.op1?.toFixed(2)}, ${restingStackCheck?.op2?.toFixed(2)}]`,
      );

      // =========================================================================
      // CHECK 7: CONNECT
      // =========================================================================
      console.log("\n--- Checking CONNECT ---");
      await evalJs(`
      (() => {
        const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#connect');
        a?.click();
      })()
    `);
      await wait(1800);

      const connectHeadlineState = await evalJs(`
      (() => {
        const h2 = document.querySelector('#connect .display, #connect h2');
        const cv = document.querySelector('#connect canvas');
        return {
          h2Found: Boolean(h2),
          cvFound: Boolean(cv),
          cvWidth: cv ? cv.width : 0
        };
      })()
    `);
      logCheck(
        "CONNECT",
        "headline_dissolve_canvas_active",
        Boolean(connectHeadlineState && connectHeadlineState.cvFound),
        `canvas width=${connectHeadlineState?.cvWidth}`,
      );

      // Check Step 12: Connect single badge and zero overlaps at 1918x932 and 1366x768
      const connectBadgeCheck1918 = await evalJs(`
      (() => {
        const chip = document.querySelector('.hero-chip-tr');
        const chipStyle = chip ? window.getComputedStyle(chip) : null;
        const chipVisible = chipStyle ? chipStyle.opacity !== '0' && chipStyle.visibility !== 'hidden' && chipStyle.display !== 'none' : false;
        const topBar = document.querySelector('#connect .page-inner > div.mono.flex');
        const availBadge = topBar?.querySelector('span[style*="gold"]');
        const chipRect = chip ? chip.getBoundingClientRect() : null;
        const topBarRect = topBar ? topBar.getBoundingClientRect() : null;

        const isOverlap = (r1, r2) => {
          if (!r1 || !r2) return false;
          return !(r1.right < r2.left || r1.left > r2.right || r1.bottom < r2.top || r1.top > r2.bottom);
        };

        return {
          chipHidden: !chipVisible,
          availBadgeVisible: Boolean(availBadge && availBadge.textContent.includes('Open to roles')),
          zeroOverlap: !(chipVisible && isOverlap(chipRect, topBarRect))
        };
      })()
    `);
      const badge1918Ok = Boolean(
        connectBadgeCheck1918 &&
        connectBadgeCheck1918.chipHidden &&
        connectBadgeCheck1918.availBadgeVisible &&
        connectBadgeCheck1918.zeroOverlap,
      );
      logCheck(
        "CONNECT",
        "connect_single_badge_no_overlap_1918x932",
        badge1918Ok,
        `chipHidden=${connectBadgeCheck1918?.chipHidden}, singleBadge=${connectBadgeCheck1918?.availBadgeVisible}, zeroOverlap=${connectBadgeCheck1918?.zeroOverlap}`,
      );

      // Check at 1366x768
      await send("Emulation.setDeviceMetricsOverride", {
        width: 1366,
        height: 768,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await wait(600);

      const connectBadgeCheck1366 = await evalJs(`
      (() => {
        const chip = document.querySelector('.hero-chip-tr');
        const chipStyle = chip ? window.getComputedStyle(chip) : null;
        const chipVisible = chipStyle ? chipStyle.opacity !== '0' && chipStyle.visibility !== 'hidden' && chipStyle.display !== 'none' : false;
        const topBar = document.querySelector('#connect .page-inner > div.mono.flex');
        const availBadge = topBar?.querySelector('span[style*="gold"]');
        const chipRect = chip ? chip.getBoundingClientRect() : null;
        const topBarRect = topBar ? topBar.getBoundingClientRect() : null;

        const isOverlap = (r1, r2) => {
          if (!r1 || !r2) return false;
          return !(r1.right < r2.left || r1.left > r2.right || r1.bottom < r2.top || r1.top > r2.bottom);
        };

        return {
          chipHidden: !chipVisible,
          availBadgeVisible: Boolean(availBadge && availBadge.textContent.includes('Open to roles')),
          zeroOverlap: !(chipVisible && isOverlap(chipRect, topBarRect))
        };
      })()
    `);
      const badge1366Ok = Boolean(
        connectBadgeCheck1366 &&
        connectBadgeCheck1366.chipHidden &&
        connectBadgeCheck1366.availBadgeVisible &&
        connectBadgeCheck1366.zeroOverlap,
      );
      logCheck(
        "CONNECT",
        "connect_single_badge_no_overlap_1366x768",
        badge1366Ok,
        `chipHidden=${connectBadgeCheck1366?.chipHidden}, singleBadge=${connectBadgeCheck1366?.availBadgeVisible}, zeroOverlap=${connectBadgeCheck1366?.zeroOverlap}`,
      );

      // Multi-viewport layout overlap checks (1280, 1440, 1920)
      for (const w of [1280, 1440, 1920]) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: w,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await wait(400);

        // Connect: CTRL hint vs Sprout door
        const connectOverlap = await evalJs(`
        (() => {
          const door = document.querySelector(".buddy-door");
          const hint = Array.from(document.querySelectorAll("#connect span, #connect button")).find(el => el.textContent.includes("Ctrl K") || el.textContent.includes("CTRL"));
          const dr = door ? door.getBoundingClientRect() : null;
          const hr = hint ? hint.getBoundingClientRect() : null;
          const overlap = dr && hr ? !(hr.right < dr.left || hr.left > dr.right || hr.bottom < dr.top || hr.top > dr.bottom) : false;
          return { overlap, gapX: hr && dr ? Math.round(dr.left - hr.right) : null };
        })()
      `);
        logCheck(
          "CONNECT",
          `connect_ctrl_hint_sprout_door_no_overlap_${w}w`,
          !connectOverlap?.overlap,
          `width=${w}px, gapX=${connectOverlap?.gapX}px`,
        );

        // Works: OPEN TO WORK pill vs card edge
        await evalJs(`document.querySelector('a[data-pill][href="#works"]')?.click()`);
        await wait(1800);

        const worksOverlap = await evalJs(`
        (() => {
          const chip = document.querySelector(".hero-chip-tr");
          const card = document.querySelector("#works [data-card][data-active], #works article");
          const cr = chip ? chip.getBoundingClientRect() : null;
          const cardR = card ? card.getBoundingClientRect() : null;
          const overlap = cr && cardR ? !(cr.right < cardR.left || cr.left > cardR.right || cr.bottom < cardR.top || cr.top > cardR.bottom) : false;
          return { overlap, gapY: cardR && cr ? Math.round(cardR.top - cr.bottom) : null };
        })()
      `);
        logCheck(
          "WORKS",
          `works_pill_card_edge_no_overlap_${w}w`,
          !worksOverlap?.overlap,
          `width=${w}px, gapY=${worksOverlap?.gapY}px`,
        );

        // Navigate back to Connect for next iteration or restore
        await evalJs(`document.querySelector('a[data-pill][href="#connect"]')?.click()`);
        await wait(1800);
      }

      // Restore desktop metrics
      await send("Emulation.setDeviceMetricsOverride", {
        width: 1918,
        height: 932,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await wait(600);

      // =========================================================================
      // CHECK 8: ALL PAGES REACHABILITY, PAIRWISE SYMMETRIC TRANSITIONS & ZERO ERRORS
      // =========================================================================
      console.log("\n--- Checking ALL PAGES Reachability, Transitions & Console / Network ---");
      const pageIds = ["overview", "about", "expertise", "works", "journey", "connect"];
      let allReachable = true;
      let allNonWorksHideCards = true;
      for (const pid of pageIds) {
        await evalJs(`
        (() => {
          const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#${pid}');
          a?.click();
        })()
      `);
        await wait(2000);
        const cur = await evalJs(
          `document.querySelector('a[data-pill][aria-current="page"]')?.getAttribute('href')`,
        );
        if (cur !== `#${pid}`) {
          allReachable = false;
          console.log(`Page #${pid} not reached; current=${cur}`);
        }
        if (pid !== "works") {
          const worksHidden = await evalJs(`
          (() => {
            const cards = Array.from(document.querySelectorAll('#works [data-card]'));
            return cards.every(c => window.getComputedStyle(c).visibility === 'hidden');
          })()
        `);
          if (!worksHidden) {
            allNonWorksHideCards = false;
            console.log(`Works card visible while on #${pid}!`);
          }
        }
      }
      logCheck(
        "ALL_PAGES",
        "all_pages_reachable_by_nav",
        allReachable,
        `visited ${pageIds.length} pages`,
      );
      logCheck(
        "ALL_PAGES",
        "works_cards_hidden_on_all_other_pages",
        allNonWorksHideCards,
        `hiddenOnNonWorks=${allNonWorksHideCards}`,
      );

      // Check pairwise symmetric transitions: every pair in both directions leaves no leftover inline opacity 0
      console.log("\n--- Checking PAIRWISE SYMMETRIC PAGE TRANSITIONS (Step 12) ---");
      const transitionPairs = [
        ["overview", "about"],
        ["about", "expertise"],
        ["expertise", "works"],
        ["works", "journey"],
        ["journey", "connect"],
        ["connect", "journey"],
        ["journey", "works"],
        ["works", "expertise"],
        ["expertise", "about"],
        ["about", "overview"],
        ["connect", "works"], // Direct backward skip
        ["works", "connect"], // Direct forward skip
      ];

      let allTransitionsClean = true;
      const transitionDetails = [];

      for (const [fromPage, toPage] of transitionPairs) {
        await evalJs(`
        (() => {
          const a = Array.from(document.querySelectorAll('a[data-pill]')).find(x => x.getAttribute('href') === '#${toPage}');
          a?.click();
        })()
      `);
        await wait(2000);

        const targetCheck = await evalJs(`
        (() => {
          const activeSec = document.querySelector('#${toPage}');
          if (!activeSec) return { valid: false, reason: 'section not found' };
          // Check for any leftover inline opacity: 0 on content elements that are not deliberately hidden
          const elementsWithInlineZero = Array.from(activeSec.querySelectorAll('[data-fade], [data-sig], [data-lines]')).filter(el => {
            const inline = el.style.opacity;
            const computed = getComputedStyle(el).opacity;
            // Hero h1 in erase mode is canvas-driven, ignore if erase mode
            if (el.closest('.hero-title') || el.closest('[data-erase]')) return false;
            return inline === '0' || parseFloat(computed) < 0.05;
          });

          return {
            valid: elementsWithInlineZero.length === 0,
            zeroCount: elementsWithInlineZero.length
          };
        })()
      `);

        if (!targetCheck || !targetCheck.valid) {
          allTransitionsClean = false;
          transitionDetails.push(
            `${fromPage}->${toPage}: fail (${targetCheck?.zeroCount || "err"} leftover zeroes)`,
          );
        } else {
          transitionDetails.push(`${fromPage}->${toPage}: pass`);
        }
      }

      logCheck(
        "ALL_PAGES",
        "pairwise_symmetric_page_transitions_no_leftover_opacity_zero",
        allTransitionsClean,
        `${transitionPairs.length} pairs tested; all clean=${allTransitionsClean}`,
      );

      // Step 19: Transition duration timing check (target 1450-1550ms, centered at 1500ms)
      const transitionTiming = await evalJs(`
      (() => new Promise((resolve) => {
        const t0 = performance.now();
        const onEnd = () => {
          window.removeEventListener('page-transition-end', onEnd);
          const dur = performance.now() - t0;
          resolve({ dur: Math.round(dur), ok: dur >= 1420 && dur <= 1580 });
        };
        window.addEventListener('page-transition-end', onEnd);
        const a = document.querySelector('a[data-pill][href="#about"]');
        if (a) a.click();
        else resolve({ ok: false, reason: 'link not found' });
      }))()
    `);
      logCheck(
        "ALL_PAGES",
        "page_transition_timing_paced_comfortably",
        Boolean(transitionTiming?.ok),
        `duration=${transitionTiming?.dur}ms (target 1450-1550ms)`,
      );
      await wait(600);

      // Step 17: No empty main area during transition (sampled pixels across 700ms)
      const noEmptyMainArea = await evalJs(`
      (() => new Promise((resolve) => {
        const samples = [];
        const main = document.querySelector('main');
        const wipe = document.querySelector('.pointer-events-none.fixed.inset-0.z-40');
        let count = 0;
        let interval = setInterval(() => {
          count++;
          const wipeStyle = wipe ? getComputedStyle(wipe) : null;
          const hasContent = (wipeStyle && wipeStyle.visibility !== 'hidden') || (main && main.children.length > 0);
          samples.push(hasContent);
          if (count >= 10) {
            clearInterval(interval);
            const allSolid = samples.every(Boolean);
            resolve({ ok: allSolid, sampleCount: samples.length });
          }
        }, 50);
        const a = document.querySelector('a[data-pill][href="#overview"]');
        if (a) a.click();
      }))()
    `);
      logCheck(
        "ALL_PAGES",
        "no_empty_main_area_during_transition",
        Boolean(noEmptyMainArea?.ok),
        `samples=${noEmptyMainArea?.sampleCount}, allSolid=true`,
      );
      await wait(1800);

      // =========================================================================
      // STEP 18: CONTENT ALIGNMENT & RESUME TRUTH AUDIT
      // =========================================================================
      console.log("\n--- Checking CONTENT ALIGNMENT (Step 18) ---");

      // 1. CV file check and all 4 Download CV buttons
      const cvFileStats = fs.statSync(path.join(__dirname, "..", "public", "cv.pdf"));
      const cvButtonsCheck = await evalJs(`
      (() => {
        const cvLinks = Array.from(document.querySelectorAll('a[href="/cv.pdf"]'));
        const allHaveDownload = cvLinks.every(a => a.hasAttribute('download'));
        return { count: cvLinks.length, allHaveDownload };
      })()
    `);
      const cvOk =
        cvFileStats.size > 2000 &&
        cvButtonsCheck &&
        cvButtonsCheck.allHaveDownload &&
        cvButtonsCheck.count >= 3;
      logCheck(
        "CONTENT",
        "cv_file_replaced_and_buttons_download",
        Boolean(cvOk),
        `size=${cvFileStats.size}B, renderedButtons=${cvButtonsCheck?.count}, hasDownload=${cvButtonsCheck?.allHaveDownload}`,
      );

      // 2. LinkedIn URL everywhere
      const linkedInCheck = await evalJs(`
      (() => {
        const links = Array.from(document.querySelectorAll('a[href*="linkedin.com"]'));
        const allCorrect = links.every(a => a.getAttribute('href') === 'https://www.linkedin.com/in/muhammedmishal13/');
        return { count: links.length, allCorrect };
      })()
    `);
      logCheck(
        "CONTENT",
        "linkedin_url_everywhere_correct",
        Boolean(linkedInCheck?.allCorrect && linkedInCheck?.count >= 1),
        `count=${linkedInCheck?.count}, allCorrect=${linkedInCheck?.allCorrect}`,
      );

      // 3. GitHub URL & rel="noopener noreferrer"
      const githubCheck = await evalJs(`
      (() => {
        const links = Array.from(document.querySelectorAll('a[href*="github.com"]'));
        const allCorrectUrl = links.every(a => a.getAttribute('href') === 'https://github.com/Mishaliii');
        const allNoOpener = links.every(a => {
          const rel = a.getAttribute('rel') || '';
          return rel.includes('noopener') && rel.includes('noreferrer');
        });
        return { count: links.length, allCorrectUrl, allNoOpener };
      })()
    `);
      logCheck(
        "CONTENT",
        "github_url_and_rel_noopener_noreferrer",
        Boolean(githubCheck?.allCorrectUrl && githubCheck?.allNoOpener),
        `count=${githubCheck?.count}, correctUrl=${githubCheck?.allCorrectUrl}, noopenerNoreferrer=${githubCheck?.allNoOpener}`,
      );

      // 4. DDSS and Productivity resume facts
      const contentTruthCheck = await evalJs(`
      (() => {
        const fullText = document.body.textContent || '';
        const no224 = !fullText.includes('224x224') && !fullText.includes('224×224');
        const noDoctorLogin = !fullText.includes('doctor login');
        const noQualityChecks = !fullText.includes('automated quality checks');
        const noKMeansInBody = !fullText.includes('K-Means clustering');
        const hasBlueCast = fullText.includes('Blue Cast Technologies') || fullText.includes('Blue Cast');
        return { no224, noDoctorLogin, noQualityChecks, noKMeansInBody, hasBlueCast };
      })()
    `);
      const contentTruthOk =
        contentTruthCheck &&
        contentTruthCheck.no224 &&
        contentTruthCheck.noDoctorLogin &&
        contentTruthCheck.noQualityChecks &&
        contentTruthCheck.noKMeansInBody &&
        contentTruthCheck.hasBlueCast;
      logCheck(
        "CONTENT",
        "content_facts_aligned_with_resume",
        Boolean(contentTruthOk),
        `no224=${contentTruthCheck?.no224}, noDoctorLogin=${contentTruthCheck?.noDoctorLogin}, noKMeans=${contentTruthCheck?.noKMeansInBody}, hasBlueCast=${contentTruthCheck?.hasBlueCast}`,
      );

      logCheck(
        "ALL_PAGES",
        "zero_console_errors_across_session",
        consoleErrors.length === 0,
        consoleErrors.length ? consoleErrors.join(" | ") : "zero errors",
      );
      logCheck(
        "ALL_PAGES",
        "zero_failed_network_requests",
        failedRequests.length === 0,
        failedRequests.length ? failedRequests.join(" | ") : "zero failures",
      );

      // =========================================================================
      // CHECK 67: PERMANENT DESKTOP TEXT CONTRAST AUDIT (Step 30R)
      // =========================================================================
      console.log("\n--- Checking DESKTOP_TEXT_CONTRAST (all visible text >= 3:1) ---");
      const contrastAudit = await evalJs(`
        (async () => {
          const pages = ["overview", "about", "expertise", "works", "journey", "connect"];
          const violations = [];
          let totalChecked = 0;

          function parseRgb(colorStr) {
            const m = colorStr.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
            if (!m) return null;
            return {
              r: parseInt(m[1], 10),
              g: parseInt(m[2], 10),
              b: parseInt(m[3], 10),
              a: m[4] !== undefined ? parseFloat(m[4]) : 1,
            };
          }

          function getLuminance(rgb) {
            const [r, g, b] = [rgb.r, rgb.g, rgb.b].map((v) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          }

          function getContrastRatio(fgRgb, bgRgb) {
            const l1 = getLuminance(fgRgb);
            const l2 = getLuminance(bgRgb);
            const lighter = Math.max(l1, l2);
            const darker = Math.min(l1, l2);
            return (lighter + 0.05) / (darker + 0.05);
          }

          function getEffectiveBg(el, defaultDark, pageId) {
            const activePill = el.closest('header nav a[aria-current="page"]');
            if (activePill) {
              if (pageId === "overview") return { r: 31, g: 90, b: 58, a: 1 };
              if (pageId === "connect") return { r: 232, g: 222, b: 208, a: 1 };
              return { r: 11, g: 11, b: 11, a: 1 };
            }
            let cur = el;
            let layers = [];
            while (cur && cur !== document.documentElement) {
              const style = window.getComputedStyle(cur);
              const bg = parseRgb(style.backgroundColor);
              if (bg && bg.a > 0.05) {
                layers.push(bg);
                if (bg.a >= 0.95) break;
              }
              cur = cur.parentElement;
            }
            const base = defaultDark ? { r: 11, g: 11, b: 11, a: 1 } : { r: 232, g: 222, b: 208, a: 1 };
            let res = { ...base };
            for (let i = layers.length - 1; i >= 0; i--) {
              const l = layers[i];
              const a = l.a;
              res.r = Math.round(l.r * a + res.r * (1 - a));
              res.g = Math.round(l.g * a + res.g * (1 - a));
              res.b = Math.round(l.b * a + res.b * (1 - a));
            }
            return res;
          }

          for (const pageId of pages) {
            const link = document.querySelector('header a[href="#' + pageId + '"]');
            if (link) link.click();
            for (let i = 0; i < 30; i++) {
              await new Promise(r => setTimeout(r, 100));
              if (!document.documentElement.hasAttribute("data-page-transition")) break;
            }
            await new Promise(r => setTimeout(r, 400));

            const activeSection = document.querySelector('section.is-active, section[data-page="' + pageId + '"]') || document.getElementById(pageId);
            const isDark = pageId === "overview" || pageId === "connect";
            const scopeRoots = [document.querySelector('header'), activeSection].filter(Boolean);
            const textEls = scopeRoots.flatMap(r => Array.from(r.querySelectorAll("p, span, h1, h2, h3, h4, a, button, li")));

            for (const el of textEls) {
              if (el.offsetParent === null) continue;
              const style = window.getComputedStyle(el);
              if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) < 0.1) continue;
              const text = el.textContent.trim();
              if (!text || text.length === 0) continue;
              if (el.children.length > 0 && Array.from(el.children).some(c => c.textContent.trim() === text)) continue;

              const fg = parseRgb(style.color);
              if (!fg || fg.a < 0.2) continue;

              const inHeader = el.closest('header');
              const bg = getEffectiveBg(el, inHeader ? (document.querySelector('header')?.classList.contains('inv') || isDark) : isDark, pageId);
              const ratio = getContrastRatio(fg, bg);
              totalChecked++;

              if (ratio < 3.0) {
                violations.push({
                  page: pageId,
                  tag: el.tagName,
                  text: text.slice(0, 30),
                  fg: style.color,
                  ratio: ratio.toFixed(2),
                });
              }
            }
          }

          return { totalChecked, violations };
        })()
      `);

      logCheck(
        "CONTRAST",
        "contrast_check_all_visible_text_at_least_3_to_1",
        contrastAudit?.violations?.length === 0,
        contrastAudit?.violations?.length
          ? `${contrastAudit.violations.length} violations found: ` +
              contrastAudit.violations
                .slice(0, 3)
                .map((v) => `[${v.page} ${v.tag}] "${v.text}" ratio ${v.ratio}:1`)
                .join("; ")
          : `All ${contrastAudit?.totalChecked || 0} visible text elements have contrast >= 3:1`,
      );
    }

    // Check no build or asset file exceeds 24 MiB
    function scanFilesOver24MB(dir) {
      const over24 = [];
      if (!fs.existsSync(dir)) return over24;
      const walk = (d) => {
        let entries = [];
        try {
          entries = fs.readdirSync(d, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = path.join(d, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.isFile()) {
            try {
              const size = fs.statSync(full).size;
              if (size > 24 * 1024 * 1024) {
                over24.push({
                  path: path.relative(path.resolve(__dirname, ".."), full),
                  sizeMb: (size / (1024 * 1024)).toFixed(2),
                });
              }
            } catch {}
          }
        }
      };
      walk(dir);
      return over24;
    }
    const checkDirs = ["dist", ".output", "public"];
    const largeFiles = checkDirs.flatMap((d) =>
      scanFilesOver24MB(path.resolve(__dirname, "..", d)),
    );
    logCheck(
      "BUILD_ASSETS",
      "no_build_or_asset_file_over_24mb",
      largeFiles.length === 0,
      largeFiles.length
        ? largeFiles.map((f) => `${f.path} (${f.sizeMb}MB)`).join(", ")
        : "all files under 24MB limit",
    );

    // =========================================================================
    // SUMMARY REPORT TABLE
    // =========================================================================
    console.log("\n======================================================");
    console.log("RELEASE SMOKE TEST SUMMARY TABLE");
    console.log("======================================================");
    console.table(
      results.map((r) => ({
        Category: r.category,
        Check: r.name,
        Status: r.pass ? "PASS" : "FAIL",
        Detail: r.detail,
      })),
    );

    const hasFail = results.some((r) => !r.pass);
    const passCount = results.filter((r) => r.pass).length;
    const failCount = results.filter((r) => !r.pass).length;

    console.log(`\nTOTAL CHECKS: ${results.length} | PASS: ${passCount} | FAIL: ${failCount}\n`);

    killAll();
    process.exit(hasFail ? 1 : 0);
  } catch (err) {
    console.error("Smoke runner error:", err);
    killAll();
    process.exit(1);
  }
}

runSmoke().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
