import { useState, useEffect, useRef, useCallback, useMemo, memo } from "react";
import { gsap } from "gsap";
import { Observer } from "gsap/Observer";
import { ScrollToPlugin } from "gsap/ScrollToPlugin";
import {
  site,
  about,
  expertise,
  works,
  journey,
  connect,
  PROJECTS,
  roleCaseStudy,
  careerlensCaseStudy,
  type CaseStudyData,
  ui,
} from "@/content";
import { MobileIntro } from "@/components/mobile/MobileIntro";
import { introMode } from "@/lib/intro";
import { CaseStudy } from "@/components/site/CaseStudy";
import sideImg from "@/assets/portrait-side-composited.webp";
import frontImg from "@/assets/portrait-front-composited.webp";
import ddssScreenImg from "@/assets/ddss-screen.webp";
import ddss2ScreenImg from "@/assets/ddss-2-screen.webp";
import ddss3ScreenImg from "@/assets/ddss-3-screen.webp";
import { Menu, X, Download, Copy, Check, ExternalLink, Play, ArrowUpRight } from "lucide-react";

gsap.registerPlugin(Observer, ScrollToPlugin);

const SECTION_IDS = ["overview", "about", "expertise", "works", "journey", "connect"] as const;

const NAV_ITEMS = [
  { id: "overview", num: "00", label: "Overview" },
  { id: "about", num: "01", label: "About" },
  { id: "expertise", num: "02", label: "Expertise" },
  { id: "works", num: "03", label: "Works" },
  { id: "journey", num: "04", label: "Journey" },
  { id: "connect", num: "05", label: "Connect" },
];

const DOT_SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "about", label: "About" },
  { id: "expertise", label: "Expertise" },
  { id: "works", label: "Works" },
  { id: "connect", label: "Connect" },
];

const FACT_TILES = [
  { num: "8.33", unit: "/10", caption: "MCA GPA · TKMCE" },
  { num: "Blue Cast", unit: "", caption: "AI/ML Intern · 2026" },
  { num: "768", unit: "-d", caption: "DINOv2 embeddings" },
  { num: "198", unit: "", caption: "198 classes · SD-198" },
];

const WORKS_OUTCOMES = [
  "198 classes · sub-second retrieval",
  "~87% accuracy · Streamlit & joblib",
  "Backend built · MiniLM & Gemini",
];

let mobileIntroCompleted = false;

function checkMobileIntroDone(): boolean {
  if (mobileIntroCompleted) return true;
  try {
    return sessionStorage.getItem("mishal_intro_done") === "1";
  } catch {
    return false;
  }
}

interface ViewportSnapshot {
  innerH: number;
  visualH: number;
  svh100: number;
  screenH: string;
}

let globalAtLoadSnapshot: ViewportSnapshot | null = null;
let globalAtLoaderEndSnapshot: ViewportSnapshot | null = null;
let globalAfterCollapseSnapshot: ViewportSnapshot | null = null;

function MobileDebugOverlay() {
  const [data, setData] = useState<{
    innerH: number;
    visualH: number;
    svh100: number;
    screenH: string;
    scrollerTag: string;
    snapType: string;
    pagerActive: boolean;
    sections: Array<{ id: string; offsetH: number; scrollH: number; clientH: number; top: number }>;
    snappedId: string;
    atLoad: ViewportSnapshot | null;
    atLoaderEnd: ViewportSnapshot | null;
    afterCollapse: ViewportSnapshot | null;
  } | null>(null);

  useEffect(() => {
    const testEl = document.createElement("div");
    testEl.style.cssText =
      "position:fixed;top:0;left:0;height:100svh;width:1px;pointer-events:none;visibility:hidden;z-index:-999;";
    document.body.appendChild(testEl);

    const getSnap = (): ViewportSnapshot => {
      const innerH = window.innerHeight;
      const visualH = window.visualViewport ? window.visualViewport.height : innerH;
      const svh100 = testEl.getBoundingClientRect().height;
      const screenH =
        document.documentElement.style.getPropertyValue("--screen-h") || `${innerH}px`;
      return { innerH, visualH, svh100, screenH };
    };

    if (!globalAtLoadSnapshot) {
      globalAtLoadSnapshot = getSnap();
    }

    const update = () => {
      const cur = getSnap();
      const scroller = document.scrollingElement || document.documentElement;
      const scrollerTag =
        scroller.tagName.toLowerCase() +
        (scroller.className ? `.${scroller.className.split(" ")[0]}` : "");
      const snapType = window.getComputedStyle(scroller).scrollSnapType || "none";
      const pagerActive = document.documentElement.classList.contains("pager-active");

      const sectionEls = Array.from(document.querySelectorAll("section[id]")) as HTMLElement[];
      const sections = sectionEls.map((s) => ({
        id: s.id,
        offsetH: s.offsetHeight,
        scrollH: s.scrollHeight,
        clientH: s.clientHeight,
        top: Math.round(s.getBoundingClientRect().top),
      }));

      let snappedId = "none";
      let minDiff = Infinity;
      sections.forEach((s) => {
        const diff = Math.abs(s.top);
        if (diff < minDiff && diff < cur.innerH / 2) {
          minDiff = diff;
          snappedId = s.id;
        }
      });

      if (
        globalAtLoadSnapshot &&
        cur.visualH >= globalAtLoadSnapshot.visualH + 50 &&
        !globalAfterCollapseSnapshot
      ) {
        globalAfterCollapseSnapshot = cur;
      }

      const snapshotsObj = {
        atLoad: globalAtLoadSnapshot,
        atLoaderEnd: globalAtLoaderEndSnapshot,
        afterCollapse: globalAfterCollapseSnapshot,
      };
      if (typeof window !== "undefined") {
        (window as any).__mobileViewportSnapshots = snapshotsObj;
      }

      setData({
        innerH: cur.innerH,
        visualH: cur.visualH,
        svh100: cur.svh100,
        screenH: cur.screenH,
        scrollerTag,
        snapType,
        pagerActive,
        sections,
        snappedId,
        atLoad: globalAtLoadSnapshot,
        atLoaderEnd: globalAtLoaderEndSnapshot,
        afterCollapse: globalAfterCollapseSnapshot,
      });
    };

    const onLoaderDone = () => {
      globalAtLoaderEndSnapshot = getSnap();
      update();
    };
    window.addEventListener("site-loader-done", onLoaderDone);

    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);

    return () => {
      window.removeEventListener("site-loader-done", onLoaderDone);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
      testEl.remove();
    };
  }, []);

  if (!data) return null;

  return (
    <div
      id="mobile-debug-overlay"
      className="fixed bottom-2 left-2 z-[9999] bg-black/90 text-green-400 font-mono text-[9px] p-2 rounded border border-green-500/30 pointer-events-none max-w-[95vw] shadow-lg leading-tight select-none"
    >
      <div className="font-bold text-yellow-400 border-b border-white/20 pb-0.5 mb-1">
        MOBILE DEBUG (Final Pager)
      </div>
      <div>
        innerH: {data.innerH}px | visualH: {Math.round(data.visualH)}px
      </div>
      <div>
        100svh: {Math.round(data.svh100)}px | --screen-h: {data.screenH}
      </div>
      <div className="text-white/80">
        Scroller: {data.scrollerTag} | Pager: {data.pagerActive ? "GSAP" : data.snapType}
      </div>
      <div className="text-yellow-300 font-bold">Snapped: {data.snappedId}</div>
    </div>
  );
}

const MobileChrome = memo(function MobileChrome({
  activeHash,
  isDarkSection,
  menuOpen,
  progressBarRef,
  onScrollToSection,
  onOpenMenu,
}: {
  activeHash: string;
  isDarkSection: boolean;
  menuOpen: boolean;
  progressBarRef: React.RefObject<HTMLDivElement | null>;
  onScrollToSection: (id: string, duration?: number) => void;
  onOpenMenu: () => void;
}) {
  return (
    <>
      <header
        className={`fixed top-0 left-0 right-0 z-[50] px-4 py-2 flex items-center justify-between transition-colors duration-200 ${
          isDarkSection
            ? "bg-[#0B0B0B]/95 text-[#E8DED0] border-b border-[#E8DED0]/15"
            : "bg-[#E8DED0]/95 text-[#0B0B0B] border-b border-[#0B0B0B]/12"
        }`}
        style={{ minHeight: "50px" }}
      >
        <button
          type="button"
          data-brand="wordmark"
          onClick={() => onScrollToSection("overview", 0.95)}
          className="font-sans font-extrabold tracking-[-0.02em] text-[20px] uppercase select-none cursor-pointer focus:outline-none"
          aria-label="Scroll to overview"
        >
          {site.wordmark}
        </button>

        <div className="flex items-center gap-2.5">
          <span
            className={`font-sans font-bold text-[11px] uppercase tracking-[0.14em] transition-colors ${
              isDarkSection ? "text-[#C9A24A]" : "text-[#1F5A3A]"
            }`}
          >
            {activeHash.toUpperCase()}
          </span>

          <button
            type="button"
            onClick={onOpenMenu}
            className={`min-h-[44px] min-w-[44px] px-3.5 py-1.5 rounded-full font-mono text-[12px] uppercase tracking-[0.12em] font-bold border transition-colors flex items-center justify-center gap-1.5 cursor-pointer focus:outline-none ${
              isDarkSection
                ? "border-[#E8DED0]/35 text-[#E8DED0] hover:bg-[#E8DED0]/10"
                : "border-[#0B0B0B]/35 text-[#0B0B0B] hover:bg-[#0B0B0B]/10"
            }`}
            aria-label="Open navigation menu"
            aria-expanded={menuOpen}
          >
            <Menu className="w-4 h-4" aria-hidden="true" />
            <span>MENU</span>
          </button>
        </div>
      </header>

      <div
        className="fixed top-[50px] left-0 right-0 h-[2px] z-[51] bg-transparent pointer-events-none"
        aria-hidden="true"
      >
        <div ref={progressBarRef} className="h-full bg-[#C9A24A] origin-left scale-x-0" />
      </div>

      <nav aria-label="Section navigation" className="mobile-section-dots">
        {DOT_SECTIONS.map((dot) => {
          const isCurrent =
            activeHash === dot.id || (dot.id === "connect" && activeHash === "journey");
          return (
            <button
              key={dot.id}
              type="button"
              onClick={() => onScrollToSection(dot.id, 0.95)}
              aria-label={`Jump to ${dot.label}`}
              aria-current={isCurrent ? "true" : undefined}
              className="w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 flex items-center justify-end pr-1 cursor-pointer focus:outline-none"
            >
              <span
                className={`transition-all duration-300 rounded-full ${
                  isCurrent
                    ? isDarkSection
                      ? "w-2 h-6 bg-[#E8DED0]"
                      : "w-2 h-6 bg-[#1F5A3A]"
                    : isDarkSection
                      ? "w-2 h-2 bg-[#E8DED0]/40"
                      : "w-2 h-2 bg-[#1F5A3A]/40"
                }`}
              />
            </button>
          );
        })}
      </nav>
    </>
  );
});

export function MobileSite() {
  const isIntroDone = checkMobileIntroDone();
  const [booted, setBooted] = useState(isIntroDone);
  const [loaderMode, setLoaderMode] = useState<"full" | "short" | "none">(
    isIntroDone ? "none" : "full"
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeHash, setActiveHash] = useState("overview");
  const [isDarkSection, setIsDarkSection] = useState(true);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [sproutOpen, setSproutOpen] = useState(false);
  const [isShortScreen, setIsShortScreen] = useState(
    () => typeof window !== "undefined" && window.innerHeight < 650
  );

  // Bottom sheets & Drawers state
  const [aboutSheetOpen, setAboutSheetOpen] = useState(false);
  const [skillSheet, setSkillSheet] = useState<{ open: boolean; skill?: string }>({ open: false });
  const [workSheet, setWorkSheet] = useState<{ open: boolean; projectIndex: number }>({
    open: false,
    projectIndex: 0,
  });
  const [selectedCaseStudy, setSelectedCaseStudy] = useState<{
    open: boolean;
    data: CaseStudyData | null;
    sourceEl?: HTMLElement;
  }>({
    open: false,
    data: null,
  });
  const [activeVideoDemo, setActiveVideoDemo] = useState(false);

  // Refs
  const containerRef = useRef<HTMLDivElement>(null);
  const menuOverlayRef = useRef<HTMLDivElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);

  const scrollPosRef = useRef(0);
  const sectionTopsRef = useRef<number[]>([0, 0, 0, 0, 0, 0]);
  const maxScrollRef = useRef(0);
  const currentIndexRef = useRef(0);
  const isMovingRef = useRef(false);
  const isLockedRef = useRef(false);
  const navigatingFromOverlayRef = useRef(false);
  const moveTweenRef = useRef<gsap.core.Tween | null>(null);
  const lockTimerRef = useRef<number | null>(null);
  const delayColorRef = useRef<gsap.core.Tween | null>(null);
  const delayRevealRef = useRef<gsap.core.Tween | null>(null);
  const observerRef = useRef<Observer | null>(null);
  const revealedSectionsRef = useRef<Set<string>>(new Set(["overview"]));

  // Hero refs
  const heroImgRef = useRef<HTMLImageElement>(null);
  const heroLettersRef = useRef<HTMLSpanElement[]>([]);
  const heroPillRef = useRef<HTMLDivElement>(null);
  const heroRoleRef = useRef<HTMLParagraphElement>(null);
  const heroUnderlineRef = useRef<HTMLDivElement>(null);
  const heroBottomBlockRef = useRef<HTMLDivElement>(null);
  const embersContainerRef = useRef<HTMLDivElement>(null);
  const heroTlRef = useRef<gsap.core.Timeline | null>(null);
  const emberTweensRef = useRef<gsap.core.Tween[]>([]);

  const twoSentencesBio = useMemo(() => {
    const matches = about.bio.match(/[^.!?]+[.!?]+/g);
    return matches ? matches.slice(0, 2).join("").trim() : about.bio;
  }, []);

  const clusterUsedProjects = useMemo(() => {
    return expertise.clusters.map((_, clusterIdx) => {
      const skillNames = new Set(
        expertise.skills.filter((s) => s.cluster === clusterIdx).map((s) => s.name)
      );
      return Object.entries(PROJECTS)
        .filter(([, proj]) => proj.skills.some((sk) => skillNames.has(sk)))
        .map(([title]) => title);
    });
  }, []);

  const anySheetOpen =
    aboutSheetOpen || skillSheet.open || workSheet.open || selectedCaseStudy.open;
  const pagerDisabled = menuOpen || anySheetOpen || sproutOpen || isShortScreen;
  const pagerDisabledRef = useRef(pagerDisabled);
  pagerDisabledRef.current = pagerDisabled;

  // Ensure Manrope 800 font is loaded on mobile without affecting desktop
  useEffect(() => {
    if (typeof document !== "undefined" && !document.getElementById("mobile-manrope-800")) {
      const link = document.createElement("link");
      link.id = "mobile-manrope-800";
      link.rel = "stylesheet";
      link.href = "https://fonts.googleapis.com/css2?family=Manrope:wght@800&display=swap";
      document.head.appendChild(link);
    }
  }, []);

  // Watch body class for Sprout panel state
  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncSprout = () => {
      setSproutOpen(document.body.classList.contains("sprout-panel-open"));
    };
    syncSprout();
    const mo = new MutationObserver(syncSprout);
    mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);

  // Mount setup: add html.mobile-site-active class
  useEffect(() => {
    document.documentElement.classList.add("mobile-site-active");
    document.documentElement.classList.remove("paged");
    document.body.style.overflow = "";
    document.documentElement.style.overflow = "";

    if (checkMobileIntroDone()) {
      setBooted(true);
      setLoaderMode("none");
      (window as any).__siteBooted = true;
      return;
    }

    let seen = false;
    try {
      seen = Boolean(sessionStorage.getItem("mishal_loader_seen"));
    } catch {}
    const m = introMode(seen, window.location.hash);
    if (m === "none") {
      mobileIntroCompleted = true;
      try {
        sessionStorage.setItem("mishal_intro_done", "1");
        sessionStorage.setItem("mishal_loader_seen", "1");
      } catch {}
      setBooted(true);
      setLoaderMode("none");
      (window as any).__siteBooted = true;
      window.dispatchEvent(new CustomEvent("site-loader-done"));
    } else {
      setLoaderMode(m);
    }

    return () => {
      document.documentElement.classList.remove("mobile-site-active", "pager-active");
    };
  }, []);

  // Trigger once-only entrance reveal for a section
  const triggerSectionEntrance = useCallback((id: string, immediate = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    const isReduced =
      immediate ||
      (typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);

    const headers = el.querySelectorAll("[data-reveal-header]");
    const cards = el.querySelectorAll("[data-reveal-card]");
    const journeyStops = el.querySelectorAll("[data-reveal-journey]");

    if (revealedSectionsRef.current.has(id)) {
      // Never re-hide an already revealed section
      if (headers.length) gsap.set(headers, { opacity: 1, y: 0 });
      if (cards.length) gsap.set(cards, { opacity: 1, y: 0 });
      if (journeyStops.length) gsap.set(journeyStops, { opacity: 1, x: 0 });
      return;
    }

    revealedSectionsRef.current.add(id);

    if (isReduced) {
      if (headers.length) gsap.set(headers, { opacity: 1, y: 0 });
      if (cards.length) gsap.set(cards, { opacity: 1, y: 0 });
      if (journeyStops.length) gsap.set(journeyStops, { opacity: 1, x: 0 });
      return;
    }

    if (headers.length) {
      gsap.fromTo(
        headers,
        { opacity: 0, y: 20 },
        { opacity: 1, y: 0, duration: 0.4, ease: "power2.out", overwrite: "auto" }
      );
    }
    if (cards.length) {
      gsap.fromTo(
        cards,
        { opacity: 0, y: 16 },
        {
          opacity: 1,
          y: 0,
          duration: 0.4,
          stagger: 0.06,
          ease: "power2.out",
          delay: 0.06,
          overwrite: "auto",
        }
      );
    }
    if (journeyStops.length) {
      gsap.fromTo(
        journeyStops,
        { opacity: 0, x: -12 },
        {
          opacity: 1,
          x: 0,
          duration: 0.4,
          stagger: 0.06,
          ease: "power2.out",
          delay: 0.06,
          overwrite: "auto",
        }
      );
    }
  }, []);

  const updateProgressBar = useCallback(() => {
    if (isLockedRef.current || !progressBarRef.current) return;
    const scrollY = window.scrollY;
    const maxScroll = maxScrollRef.current;
    const progress = maxScroll > 0 ? scrollY / maxScroll : 0;
    gsap.set(progressBarRef.current, { scaleX: Math.min(Math.max(progress, 0), 1) });
  }, []);

  // Controlled Pager navigation
  const goTo = useCallback(
    (targetIdx: number, duration = 0.95) => {
      const nextIdx = Math.max(0, Math.min(SECTION_IDS.length - 1, targetIdx));
      if (isMovingRef.current) return;

      const fromIdx = currentIndexRef.current;
      if (nextIdx === fromIdx) return;

      const fromId = SECTION_IDS[fromIdx];
      const toId = SECTION_IDS[nextIdx];
      const fromEl = document.getElementById(fromId);
      const toEl = document.getElementById(toId);
      if (!toEl) return;

      const targetTop = sectionTopsRef.current[nextIdx] ?? toEl.offsetTop;

      const isReduced =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const fromContent = fromEl?.querySelector("[data-section-content]") as HTMLElement | null;
      const toContent = toEl.querySelector("[data-section-content]") as HTMLElement | null;

      if (isReduced || isShortScreen) {
        currentIndexRef.current = nextIdx;
        document.documentElement.scrollTop = targetTop;
        setActiveHash(toId);
        setIsDarkSection(toId === "overview" || toId === "connect");
        try {
          window.history.replaceState(null, "", `#${toId}`);
        } catch {}
        triggerSectionEntrance(toId, true);
        if (toContent) gsap.set(toContent, { yPercent: 0, opacity: 1 });
        if (progressBarRef.current) {
          gsap.set(progressBarRef.current, { scaleX: nextIdx / (SECTION_IDS.length - 1) });
        }
        return;
      }

      isMovingRef.current = true;
      currentIndexRef.current = nextIdx;
      const moveStart = performance.now();

      if (lockTimerRef.current) {
        clearTimeout(lockTimerRef.current);
        lockTimerRef.current = null;
      }
      moveTweenRef.current?.kill();
      delayColorRef.current?.kill();
      delayRevealRef.current?.kill();

      if (fromContent) {
        gsap.to(fromContent, {
          yPercent: -4,
          opacity: 0.7,
          duration: duration * 0.85,
          ease: "power2.out",
          overwrite: "auto",
        });
      }
      if (toContent) {
        gsap.to(toContent, {
          yPercent: 0,
          opacity: 1,
          duration: duration * 0.65,
          ease: "power2.out",
          overwrite: "auto",
        });
      }
      if (progressBarRef.current) {
        gsap.to(progressBarRef.current, {
          scaleX: nextIdx / (SECTION_IDS.length - 1),
          duration,
          ease: "power3.inOut",
          overwrite: "auto",
        });
      }

      // Header colour switches at 50% of move
      delayColorRef.current = gsap.delayedCall(duration * 0.5, () => {
        setActiveHash(toId);
        setIsDarkSection(toId === "overview" || toId === "connect");
        try {
          window.history.replaceState(null, "", `#${toId}`);
        } catch {}
      });

      // Incoming section starts once-only entrance at 60% of move
      delayRevealRef.current = gsap.delayedCall(duration * 0.6, () => {
        triggerSectionEntrance(toId);
      });

      moveTweenRef.current = gsap.to(document.documentElement, {
        scrollTo: { y: targetTop, autoKill: false },
        duration,
        ease: "power3.inOut",
        onComplete: () => {
          const moveEnd = performance.now();
          document.documentElement.scrollTop = targetTop;
          if (fromContent) {
            gsap.set(fromContent, { yPercent: 0, opacity: 1 });
          }
          if (toContent) {
            gsap.set(toContent, { yPercent: 0, opacity: 1 });
          }
          if (typeof window !== "undefined") {
            (window as any).__lastPagerMove = {
              from: fromId,
              to: toId,
              durationMs: Math.round(moveEnd - moveStart),
              scrollTop: Math.round(document.documentElement.scrollTop),
              targetTop,
            };
          }
          lockTimerRef.current = window.setTimeout(() => {
            isMovingRef.current = false;
            lockTimerRef.current = null;
          }, 120);
        },
      });
    },
    [isShortScreen, triggerSectionEntrance]
  );

  // Start Hero entrance in the exact same frame loader fades
  const startHeroEntrance = useCallback(() => {
    if (typeof window !== "undefined") {
      const now = performance.now();
      (window as any).__firstHeroMotionTime = now;
      const loaderEndExact = (window as any).__loaderEndExactTime || now;
      (window as any).__loaderEndToHeroMotionGap = Math.max(0, now - loaderEndExact);
      window.dispatchEvent(new CustomEvent("site-hero-start"));
    }

    const isReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (isReduced) {
      if (heroImgRef.current) gsap.set(heroImgRef.current, { opacity: 1, scale: 1 });
      if (heroLettersRef.current.length) gsap.set(heroLettersRef.current, { opacity: 1, y: 0 });
      if (heroPillRef.current) gsap.set(heroPillRef.current, { opacity: 1, y: 0 });
      if (heroRoleRef.current) gsap.set(heroRoleRef.current, { opacity: 1, y: 0 });
      gsap.set(".hero-headline-line", { opacity: 1, y: 0 });
      if (heroUnderlineRef.current) gsap.set(heroUnderlineRef.current, { scaleX: 1 });
      gsap.set(".hero-btn-reveal", { opacity: 1, y: 0 });
      return;
    }

    const tl = gsap.timeline();
    heroTlRef.current = tl;

    // 1. Outlined MISHAL letters stagger upward
    if (heroLettersRef.current.length) {
      tl.to(
        heroLettersRef.current,
        {
          y: 0,
          opacity: 1,
          duration: 0.45,
          stagger: 0.045,
          ease: "power3.out",
        },
        0
      );
    }

    // 2. Hero portrait fades in and settles scale
    if (heroImgRef.current) {
      tl.to(
        heroImgRef.current,
        {
          opacity: 1,
          scale: 1,
          duration: 0.8,
          ease: "power2.out",
        },
        0.08
      );
    }

    // 3. Open to work pill fades in
    if (heroPillRef.current) {
      tl.to(
        heroPillRef.current,
        {
          opacity: 1,
          y: 0,
          duration: 0.35,
          ease: "power2.out",
        },
        0.25
      );
    }

    // 4. Role line slides in
    if (heroRoleRef.current) {
      tl.to(
        heroRoleRef.current,
        {
          opacity: 1,
          y: 0,
          duration: 0.35,
          ease: "power2.out",
        },
        0.35
      );
    }

    // 5. Headline lines slide up from mask
    tl.to(
      ".hero-headline-line",
      {
        y: 0,
        opacity: 1,
        duration: 0.55,
        stagger: 0.08,
        ease: "power3.out",
      },
      0.45
    );

    // 6. Gold sweep underline under "ships."
    if (heroUnderlineRef.current) {
      tl.to(
        heroUnderlineRef.current,
        {
          scaleX: 1,
          duration: 0.45,
          ease: "power2.inOut",
        },
        0.85
      );
    }

    // 7. Side-by-side CTA buttons slide up
    tl.to(
      ".hero-btn-reveal",
      {
        opacity: 1,
        y: 0,
        duration: 0.42,
        stagger: 0.08,
        ease: "power2.out",
      },
      1.0
    );

    // Ambient embers floating loop (6 lightweight composited particles starting after entrance)
    if (embersContainerRef.current) {
      const emberEls = embersContainerRef.current.querySelectorAll(".hero-ember");
      emberTweensRef.current = Array.from(emberEls).map((el, i) =>
        gsap.to(el, {
          y: -110 - (i % 3) * 20,
          x: (i % 2 === 0 ? 1 : -1) * (12 + (i % 3) * 8),
          opacity: 0.55,
          duration: 4.0 + (i % 3) * 0.9,
          repeat: -1,
          yoyo: true,
          ease: "sine.inOut",
          force3D: true,
          delay: 1.5 + i * 0.25,
        })
      );
    }
  }, []);

  const handleLoaderDone = useCallback(() => {
    mobileIntroCompleted = true;
    try {
      sessionStorage.setItem("mishal_intro_done", "1");
      sessionStorage.setItem("mishal_loader_seen", "1");
    } catch {}
    setBooted(true);
    setLoaderMode("none");
    (window as any).__siteBooted = true;
    window.dispatchEvent(new CustomEvent("site-loader-done"));
  }, []);

  // Viewport height (--screen-h): measure on load, after first paint, 400ms later,
  // and on every resize & orientationchange (debounced 150ms) with NO ignore <60px rule.
  useEffect(() => {
    const measureH = () => {
      const visualH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      return Math.round(Math.min(window.innerHeight, visualH));
    };

    const applyHeight = () => {
      const h = measureH();
      document.documentElement.style.setProperty("--screen-h", `${h}px`);
      setIsShortScreen(window.innerHeight < 650);
      requestAnimationFrame(() => {
        sectionTopsRef.current = SECTION_IDS.map(
          (id) => document.getElementById(id)?.offsetTop ?? 0
        );
        maxScrollRef.current = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        if (!isLockedRef.current && !isMovingRef.current) {
          const targetTop = sectionTopsRef.current[currentIndexRef.current] ?? 0;
          if (Math.abs(document.documentElement.scrollTop - targetTop) > 1) {
            document.documentElement.scrollTop = targetTop;
          }
        }
      });
    };

    applyHeight();
    const rafId = requestAnimationFrame(applyHeight);
    const t400 = window.setTimeout(applyHeight, 400);

    let debounceTimer: number | null = null;
    const onResize = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(applyHeight, 150);
    };
    const onOrientation = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(applyHeight, 150);
    };

    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onOrientation);
    window.visualViewport?.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(t400);
      if (debounceTimer) clearTimeout(debounceTimer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onOrientation);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, []);

  // GSAP Observer Pager registration & lifecycle (register once on mount to avoid mid-hero stall)
  useEffect(() => {
    if (isShortScreen) {
      document.documentElement.classList.remove("pager-active");
      observerRef.current?.kill();
      observerRef.current = null;
      return;
    }

    try {
      document.documentElement.classList.add("pager-active");
      const obs = Observer.create({
        target: window,
        type: "touch,wheel,pointer",
        wheelSpeed: -1,
        tolerance: 40,
        preventDefault: true,
        allowClicks: true,
        ignore:
          "[data-drawer-content], [role='dialog'], .buddy-chat-panel, .buddy-journey-corner-btn, [data-pager-ignore]",
        onUp: () => {
          if (isMovingRef.current || pagerDisabledRef.current) return;
          goTo(currentIndexRef.current + 1, 0.95);
        },
        onDown: () => {
          if (isMovingRef.current || pagerDisabledRef.current) return;
          goTo(currentIndexRef.current - 1, 0.95);
        },
      });
      observerRef.current = obs;
      if (!booted || pagerDisabledRef.current) {
        obs.disable();
      }
    } catch {
      document.documentElement.classList.remove("pager-active");
    }

    return () => {
      observerRef.current?.kill();
      observerRef.current = null;
      document.documentElement.classList.remove("pager-active");
    };
  }, [isShortScreen, goTo]);

  // Enable / disable Observer when boot completes or overlays/Sprout open/close
  useEffect(() => {
    const obs = observerRef.current;
    if (!obs) return;
    if (!booted || pagerDisabled) {
      obs.disable();
    } else {
      obs.enable();
    }
  }, [booted, pagerDisabled]);

  // Scroll lock for Menu and Bottom Sheets (restores exact scroll position & body classes)
  useEffect(() => {
    const isLocked = menuOpen || anySheetOpen || sproutOpen;
    isLockedRef.current = isLocked;
    document.body.classList.toggle("menu-open", menuOpen);
    document.body.classList.toggle("sheet-open", anySheetOpen);

    if (menuOpen || anySheetOpen) {
      scrollPosRef.current = window.scrollY || document.documentElement.scrollTop;
      document.body.style.top = `-${scrollPosRef.current}px`;
      document.body.style.position = "fixed";
      document.body.style.width = "100%";
      document.body.style.overflow = "hidden";
      document.documentElement.classList.add("scroll-locked");
    } else {
      const shouldRestore = !navigatingFromOverlayRef.current;
      navigatingFromOverlayRef.current = false;
      document.body.style.position = "";
      document.body.style.top = "";
      document.body.style.width = "";
      document.body.style.overflow = "";
      document.documentElement.classList.remove("scroll-locked");
      if (shouldRestore) {
        window.scrollTo(0, scrollPosRef.current);
      }
    }
  }, [menuOpen, anySheetOpen, sproutOpen]);

  // Sync state if scrolled programmatically or on short-screen fallback
  useEffect(() => {
    if (!booted) return;
    const onScroll = () => {
      if (isLockedRef.current || isMovingRef.current) return;
      updateProgressBar();

      const viewMid = (document.documentElement.scrollTop || window.scrollY) + window.innerHeight * 0.45;
      let nearestIdx = 0;
      let bestDist = Infinity;
      SECTION_IDS.forEach((id, idx) => {
        const el = document.getElementById(id);
        if (!el) return;
        const center = el.offsetTop + el.offsetHeight * 0.5;
        const dist = Math.abs(center - viewMid);
        if (dist < bestDist) {
          bestDist = dist;
          nearestIdx = idx;
        }
      });

      const activeId = SECTION_IDS[nearestIdx];
      currentIndexRef.current = nearestIdx;
      setActiveHash(activeId);
      setIsDarkSection(activeId === "overview" || activeId === "connect");
      triggerSectionEntrance(activeId);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [booted, triggerSectionEntrance, updateProgressBar]);

  // Back gesture / Popstate closes active sheet or menu
  useEffect(() => {
    const onPopState = () => {
      if (aboutSheetOpen) {
        setAboutSheetOpen(false);
      } else if (skillSheet.open) {
        setSkillSheet({ open: false });
      } else if (workSheet.open) {
        setWorkSheet({ open: false, projectIndex: 0 });
      } else if (selectedCaseStudy.open) {
        setSelectedCaseStudy({ open: false, data: null });
      } else if (menuOpen) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [aboutSheetOpen, skillSheet.open, workSheet.open, selectedCaseStudy.open, menuOpen]);

  const handleCopyEmail = useCallback(() => {
    navigator.clipboard
      ?.writeText(site.email)
      .then(() => {
        setCopiedEmail(true);
        setTimeout(() => setCopiedEmail(false), 2000);
      })
      .catch(() => {});
  }, []);

  const openDrawer = useCallback((data: CaseStudyData, sourceEl?: HTMLElement) => {
    setSelectedCaseStudy({ open: true, data, sourceEl });
  }, []);

  const closeDrawer = useCallback(() => {
    setSelectedCaseStudy({ open: false, data: null });
  }, []);

  const openMenu = useCallback(() => {
    setMenuOpen(true);
  }, []);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  // Menu entrance animation
  useEffect(() => {
    if (menuOpen && menuOverlayRef.current) {
      const isReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!isReduced) {
        gsap.fromTo(
          menuOverlayRef.current,
          { opacity: 0, scale: 0.98 },
          { opacity: 1, scale: 1, duration: 0.25, ease: "power2.out" },
        );
        const menuItems = menuOverlayRef.current.querySelectorAll(".mobile-menu-item");
        if (menuItems.length) {
          gsap.fromTo(
            menuItems,
            { opacity: 0, y: 16 },
            { opacity: 1, y: 0, duration: 0.28, stagger: 0.04, ease: "power2.out", delay: 0.05 },
          );
        }
      }
    }
  }, [menuOpen]);

  const scrollToSection = useCallback(
    (id: string, duration = 0.95) => {
      const idx = SECTION_IDS.indexOf(id as (typeof SECTION_IDS)[number]);
      if (idx === -1) return;

      const wasLocked = menuOpen || anySheetOpen;
      if (wasLocked) {
        navigatingFromOverlayRef.current = true;
        // Synchronously clear fixed body lock before starting animated ScrollTo tween
        document.body.style.position = "";
        document.body.style.top = "";
        document.body.style.width = "";
        document.body.style.overflow = "";
        document.documentElement.classList.remove("scroll-locked");
        window.scrollTo(0, scrollPosRef.current);
      }

      closeMenu();
      setAboutSheetOpen(false);
      setSkillSheet({ open: false });
      setWorkSheet({ open: false, projectIndex: 0 });
      setSelectedCaseStudy({ open: false, data: null });

      requestAnimationFrame(() => {
        goTo(idx, duration);
      });
    },
    [anySheetOpen, closeMenu, goTo, menuOpen]
  );

  // Pause Hero animations & embers when off-screen, tab hidden, or overlay open
  useEffect(() => {
    const syncPause = () => {
      const shouldPause =
        document.hidden || menuOpen || anySheetOpen || sproutOpen || activeHash !== "overview";
      if (shouldPause) {
        heroTlRef.current?.pause();
        emberTweensRef.current.forEach((t) => t.pause());
      } else {
        heroTlRef.current?.resume();
        emberTweensRef.current.forEach((t) => t.resume());
      }
    };
    syncPause();
    document.addEventListener("visibilitychange", syncPause);
    return () => document.removeEventListener("visibilitychange", syncPause);
  }, [menuOpen, anySheetOpen, sproutOpen, activeHash]);

  // Keyboard navigation: ArrowDown, ArrowUp, PageDown, PageUp, Space, Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (aboutSheetOpen) {
          setAboutSheetOpen(false);
        } else if (skillSheet.open) {
          setSkillSheet({ open: false });
        } else if (workSheet.open) {
          setWorkSheet({ open: false, projectIndex: 0 });
        } else if (selectedCaseStudy.open) {
          closeDrawer();
        } else if (menuOpen) {
          closeMenu();
        }
        return;
      }

      if (pagerDisabledRef.current || !booted) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
        return;
      }

      if (e.key === "ArrowDown" || e.key === "PageDown") {
        e.preventDefault();
        goTo(currentIndexRef.current + 1, 0.95);
      } else if (e.key === "ArrowUp" || e.key === "PageUp") {
        e.preventDefault();
        goTo(currentIndexRef.current - 1, 0.95);
      } else if (e.key === " " && tag !== "button" && tag !== "a") {
        e.preventDefault();
        goTo(currentIndexRef.current + 1, 0.95);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    aboutSheetOpen,
    booted,
    closeDrawer,
    closeMenu,
    goTo,
    menuOpen,
    selectedCaseStudy.open,
    skillSheet.open,
    workSheet.open,
  ]);

  return (
    <div
      ref={containerRef}
      className="mobile-site w-full min-h-screen text-[#0B0B0B] bg-[#E8DED0] selection:bg-[#1F5A3A] selection:text-[#E8DED0] font-sans"
    >
      {typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("debug") === "1" && <MobileDebugOverlay />}

      {/* 1. Mobile Liquid Intro Loader (Anton ONLY here + section headings) */}
      {!booted && loaderMode !== "none" && (
        <MobileIntro mode={loaderMode} onReveal={startHeroEntrance} onDone={handleLoaderDone} />
      )}

      {/* 2. Fixed Top Navigation Bar, Progress Bar & Dots */}
      <MobileChrome
        activeHash={activeHash}
        isDarkSection={isDarkSection}
        menuOpen={menuOpen}
        progressBarRef={progressBarRef}
        onScrollToSection={scrollToSection}
        onOpenMenu={openMenu}
      />

      {/* 4. Full-Screen Menu Overlay: covers full visible screen at all times */}
      {menuOpen && (
        <div
          ref={menuOverlayRef}
          role="dialog"
          aria-modal="true"
          aria-label="Navigation Menu"
          className="fixed inset-0 z-[60] bg-[#E8DED0] text-[#0B0B0B] flex flex-col justify-between p-5 sm:p-7 overflow-y-auto"
          style={{
            position: "fixed",
            inset: 0,
            width: "100%",
            height: "100%",
            willChange: "transform",
          }}
        >
          <div className="flex items-center justify-between border-b border-[#C9A24A]/40 pb-3">
            <span className="font-sans font-extrabold text-[24px] tracking-[-0.02em] uppercase text-[#0B0B0B]">
              {site.wordmark}
            </span>
            <button
              type="button"
              onClick={closeMenu}
              className="min-h-[44px] min-w-[44px] px-3.5 py-1.5 rounded-full border border-[#0B0B0B]/30 font-mono text-[12px] uppercase tracking-[0.12em] font-semibold text-[#0B0B0B] hover:bg-[#0B0B0B]/5 active:bg-[#0B0B0B]/10 flex items-center justify-center gap-1.5 cursor-pointer"
              aria-label="Close menu"
            >
              <X className="w-4 h-4" aria-hidden="true" />
              <span>CLOSE</span>
            </button>
          </div>

          <nav
            className="flex flex-col justify-evenly min-h-[50%] flex-1 py-4 my-auto"
            aria-label="Mobile Navigation"
          >
            {NAV_ITEMS.map((item, index) => {
              const isActive = activeHash === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => scrollToSection(item.id, 0.7)}
                  className={`mobile-menu-item flex items-center justify-between text-left py-2 px-1 transition-colors min-h-[52px] cursor-pointer border-b border-[#0B0B0B]/10 ${
                    index === 0 ? "border-t border-[#0B0B0B]/10" : ""
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 transition-colors ${
                        isActive ? "bg-[#1F5A3A]" : "bg-transparent"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="font-sans font-extrabold uppercase text-[clamp(30px,8vw,38px)] leading-[1.08] text-[#0B0B0B] tracking-[-0.02em]">
                      {item.label}
                    </span>
                  </div>
                  <span className="font-mono text-[13px] text-[#6B645A] tracking-[0.14em] font-medium shrink-0">
                    {item.num}
                  </span>
                </button>
              );
            })}
          </nav>

          <div
            className="flex flex-col gap-2 pt-3 border-t border-[#0B0B0B]/15"
            style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
          >
            <div className="grid grid-cols-2 gap-3">
              <a
                href="/cv.pdf"
                download
                className="min-h-[48px] px-4 py-2.5 rounded-full border border-[#0B0B0B]/40 text-[#0B0B0B] bg-transparent hover:bg-[#0B0B0B]/5 active:bg-[#0B0B0B]/10 font-mono text-[12px] uppercase tracking-[0.12em] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{ui.downloadCv}</span>
              </a>
              <button
                type="button"
                onClick={() => scrollToSection("connect", 0.7)}
                className="min-h-[48px] px-4 py-2.5 rounded-full bg-[#0B0B0B] text-[#E8DED0] hover:bg-[#1F5A3A] active:bg-[#17452c] font-mono text-[12px] uppercase tracking-[0.12em] font-bold transition-colors flex items-center justify-center cursor-pointer shadow-sm"
              >
                {ui.sayHello}
              </button>
            </div>
            <p className="font-mono text-[13px] text-[#0B0B0B]/70 tracking-wider text-center py-1 m-0 select-all">
              {site.email}
            </p>
          </div>
        </div>
      )}

      {/* 5. "Read more" / Fact Tile About Bottom Sheet */}
      {aboutSheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="About Biography and Career Details"
          className="fixed inset-0 z-[80] flex flex-col justify-end bg-black/65"
          onClick={() => setAboutSheetOpen(false)}
        >
          <div
            data-pager-scroll="y"
            className="w-full max-h-[85svh] bg-[#E8DED0] text-[#0B0B0B] rounded-t-2xl p-5 overflow-y-auto flex flex-col gap-4 border-t border-[#0B0B0B]/20 shadow-2xl animate-in slide-in-from-bottom duration-300"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#0B0B0B]/15 pb-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-[#1F5A3A] font-bold">
                About Muhammed Mishal
              </span>
              <button
                type="button"
                onClick={() => setAboutSheetOpen(false)}
                className="min-h-[44px] min-w-[44px] px-3 py-1.5 rounded-full border border-[#0B0B0B]/20 font-mono text-[11px] uppercase tracking-[0.12em] font-semibold hover:bg-[#0B0B0B]/5 flex items-center justify-center cursor-pointer"
                aria-label="Close bio sheet"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="font-sans text-[14.5px] leading-relaxed text-[#0B0B0B]/90 m-0">
              {about.bio}
            </p>

            <div className="flex flex-col gap-3 pt-2">
              {about.facts.map((fact, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-lg bg-[#0B0B0B]/[0.03] border border-[#0B0B0B]/10 flex flex-col gap-1"
                >
                  <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#1F5A3A] font-bold">
                    {fact.label}
                  </span>
                  {fact.bold && (
                    <span className="font-sans text-[13px] font-bold text-[#0B0B0B]">
                      {fact.bold}
                    </span>
                  )}
                  {fact.text && (
                    <span className="font-sans text-[12px] text-[#0B0B0B]/80 leading-relaxed">
                      {fact.text.replace(/^ · /, "")}
                    </span>
                  )}
                  {fact.secondary && (
                    <span className="font-sans text-[12px] text-[#0B0B0B]/70">
                      {fact.secondary}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MAIN DOCUMENT: ONE SCREEN PER SECTION (GSAP Controlled Pager)     */}
      {/* ================================================================= */}
      <main aria-hidden={!booted} className="w-full">
        {/* ================================================================= */}
        {/* SECTION 1: HERO (#overview)                                       */}
        {/* ================================================================= */}
        <section
          id="overview"
          aria-label="Overview"
          className="mobile-snap-section relative w-full bg-[#0B0B0B] text-[#E8DED0] overflow-hidden select-none"
        >
          <div data-section-content className="w-full h-full flex flex-col justify-between">
            {/* Top Portrait Container */}
            <div className="relative w-full flex-1 min-h-0 overflow-hidden bg-[#0B0B0B]">
              {/* Pill: Open to work, 2026 (top-left under header, pulsing green dot) */}
              <div
                ref={heroPillRef}
                className="hero-pill-initial absolute top-[62px] left-4 z-[25] flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#12261B]/95 border border-[#1F5A3A]/70"
              >
                <span className="w-2 h-2 rounded-full bg-[#2E8555] green-dot-pulse" aria-hidden="true" />
                <span className="font-mono text-[10px] sm:text-[11px] uppercase tracking-[0.14em] text-[#C9A24A] font-semibold">
                  Open to work, 2026
                </span>
              </div>

              {/* Ambient 6 tiny gold embers drifting upward over portrait */}
              <div
                ref={embersContainerRef}
                className="pointer-events-none absolute inset-0 z-[12] overflow-hidden"
                aria-hidden="true"
              >
                {Array.from({ length: 6 }).map((_, i) => (
                  <span
                    key={i}
                    className="hero-ember absolute rounded-full bg-[#C9A24A]"
                    style={{
                      width: `${2 + (i % 2)}px`,
                      height: `${2 + (i % 2)}px`,
                      left: `${12 + i * 14}%`,
                      bottom: "10%",
                      opacity: 0,
                      willChange: "transform, opacity",
                    }}
                  />
                ))}
              </div>

              {/* Outlined MISHAL: fully visible, ~90% width, behind torso above fade */}
              <div
                className="absolute inset-x-0 bottom-[16px] z-[10] flex justify-center pl-4 pr-[32px] pointer-events-none select-none"
                aria-hidden="true"
              >
                <span className="font-sans font-extrabold uppercase tracking-[0.02em] text-[clamp(58px,19.5vw,82px)] leading-[0.88] text-center m-0 select-none whitespace-nowrap">
                  {"MISHAL".split("").map((letter, idx) => (
                    <span
                      key={idx}
                      ref={(el) => {
                        if (el) heroLettersRef.current[idx] = el;
                      }}
                      className="hero-letter hero-letter-initial inline-block"
                      style={{
                        WebkitTextStroke: "1.5px rgba(232, 222, 208, 0.55)",
                        color: "rgba(232, 222, 208, 0.05)",
                      }}
                    >
                      {letter}
                    </span>
                  ))}
                </span>
              </div>

              {/* Looking-up portrait: 24px clear space below 50px header; static fade mask on wrapper */}
              <div
                className="relative z-[15] w-full h-full pt-[74px]"
                style={{
                  WebkitMaskImage:
                    "linear-gradient(to bottom, black 0%, black 85%, transparent 100%)",
                  maskImage:
                    "linear-gradient(to bottom, black 0%, black 85%, transparent 100%)",
                }}
              >
                <img
                  ref={heroImgRef}
                  src={sideImg}
                  alt="Muhammed Mishal"
                  fetchPriority="high"
                  decoding="sync"
                  className="hero-portrait-initial w-full h-full object-cover select-none pointer-events-none"
                  style={{
                    objectPosition: "50% 15%",
                    willChange: "transform, opacity",
                  }}
                />
              </div>
            </div>

            {/* Bottom Content Block */}
            <div
              ref={heroBottomBlockRef}
              className="relative z-20 w-full shrink-0 flex flex-col justify-end pl-4 pr-[32px] pt-1"
              style={{ paddingBottom: "max(18px, calc(env(safe-area-inset-bottom) + 14px))" }}
            >
              {/* Gold mono role line: 12px, letter-spacing 0.14em, 14px above headline */}
              <p
                ref={heroRoleRef}
                className="hero-role-initial font-mono text-[12px] font-semibold text-[#C9A24A] uppercase text-left tracking-[0.14em] m-0 mb-[14px]"
              >
                AI / ML Engineer · Kollam, Kerala
              </p>

              {/* Headline: Manrope 800, sentence case, 2 lines, "ships." in gold + detached 6px underline */}
              <h1
                data-reveal-title
                aria-label="I build AI that ships."
                className="font-sans font-extrabold tracking-[-0.02em] text-[clamp(38px,11.5vw,50px)] leading-[1.08] text-[#E8DED0] text-left m-0 select-none pb-2"
              >
                <span className="sr-only">MISHAL - </span>
                <div className="overflow-hidden">
                  <span className="hero-headline-line hero-headline-initial inline-block">
                    I build AI
                  </span>
                </div>
                <div className="overflow-visible">
                  <span className="hero-headline-line hero-headline-initial inline-block">
                    that{" "}
                    <span className="relative inline-block text-[#C9A24A]">
                      ships.
                      <span
                        ref={heroUnderlineRef}
                        className="absolute left-0 right-0 h-[3px] bg-[#C9A24A] origin-left scale-x-0 pointer-events-none"
                        style={{ bottom: "-6px" }}
                        aria-hidden="true"
                      />
                    </span>
                  </span>
                </div>
              </h1>

              {/* Two 52px buttons side-by-side (22px below headline, >=62px free on right for Sprout) */}
              <div className="w-[calc(100%-34px)] mr-[34px] flex flex-row gap-2.5 mt-[22px]">
                <button
                  type="button"
                  onClick={() => scrollToSection("works", 0.95)}
                  className="hero-btn-reveal hero-btn-initial flex-1 min-h-[52px] h-[52px] px-2.5 py-2 rounded-full bg-[#E8DED0] text-[#0B0B0B] btn-sheen btn-pulse-ring active:scale-[0.98] transition-transform font-mono text-[11px] sm:text-[12px] uppercase tracking-[0.12em] font-bold flex items-center justify-center gap-1 shadow-sm cursor-pointer whitespace-nowrap"
                >
                  <span>View projects</span>
                  <span aria-hidden="true">↓</span>
                </button>

                <a
                  href="/cv.pdf"
                  download
                  className="hero-btn-reveal hero-btn-initial flex-1 min-h-[52px] h-[52px] px-2.5 py-2 rounded-full bg-transparent text-[#E8DED0] border-2 border-[#E8DED0] hover:bg-[#E8DED0]/10 active:scale-[0.98] transition-all font-mono text-[11px] sm:text-[12px] uppercase tracking-[0.12em] font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Download CV</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* SECTION 2: ABOUT (#about)                                         */}
        {/* ================================================================= */}
        <section
          id="about"
          aria-label="About"
          className="mobile-snap-section relative w-full bg-[#E8DED0] text-[#0B0B0B] pl-4 pr-[32px] pt-[58px] pb-3.5 overflow-hidden select-none"
        >
          <div data-section-content className="w-full h-full flex flex-col justify-start gap-3">
            {/* Header: 01 About / About me. */}
            <div
              data-reveal
              data-reveal-header
              className="flex flex-col gap-0.5 border-t border-[#C9A24A]/40 pt-1.5 shrink-0"
            >
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#1F5A3A] font-bold">
                01 About
              </span>
              <h2
                data-reveal-title
                className="font-display uppercase tracking-[-0.01em] text-[clamp(30px,8vw,38px)] leading-[1.08] text-[#0B0B0B] m-0"
              >
                About me.
              </h2>
            </div>

            {/* Photo card: radius 16px, flex 1, flat name label (radius 6px) */}
            <div
              data-reveal
              data-reveal-card
              data-about-photo="true"
              className="flex-1 min-h-[140px] rounded-[16px] overflow-hidden bg-[#171615] border border-[#0B0B0B]/15 relative shrink-0"
            >
              <img
                src={frontImg}
                alt={about.portraitAlt}
                decoding="sync"
                className="w-full h-full object-cover select-none pointer-events-none"
                style={{ objectPosition: "50% 20%" }}
              />
              <div className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-[6px] bg-[#0B0B0B]/88 text-[#E8DED0] font-mono text-[11px] font-semibold tracking-[0.06em]">
                <span>Muhammed Mishal · AI/ML</span>
              </div>
            </div>

            {/* Complete first two sentences bio + Read more */}
            <div data-reveal data-reveal-card className="flex flex-col gap-0.5 shrink-0">
              <p className="font-sans text-[14px] leading-[1.42] text-[#0B0B0B] m-0">
                {twoSentencesBio}
              </p>
              <button
                type="button"
                data-read-more-trigger="true"
                onClick={() => setAboutSheetOpen(true)}
                className="font-mono text-[12px] tracking-[0.08em] text-[#1F5A3A] font-bold hover:underline self-start flex items-center gap-1 min-h-[36px] cursor-pointer"
              >
                <span>Read more</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>

            {/* 2x2 Flat Stat Rectangles (#DDD2C1, radius 10px, 1px border, Manrope 800 ~28px) */}
            <div data-reveal data-reveal-card className="grid grid-cols-2 gap-2 shrink-0 pr-[28px]">
              {FACT_TILES.map((tile, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setAboutSheetOpen(true)}
                  className="px-2.5 py-2.5 rounded-[10px] bg-[#DDD2C1] border border-[#0B0B0B]/18 flex flex-col justify-center text-left cursor-pointer hover:bg-[#D5C8B5] active:scale-[0.98] transition-colors min-h-[64px]"
                >
                  <span className="font-sans font-extrabold text-[clamp(22px,6vw,28px)] leading-none text-[#0B0B0B] tracking-[-0.02em]">
                    {tile.num}
                    {tile.unit && (
                      <span className="text-[14px] font-bold text-[#0B0B0B]/70">{tile.unit}</span>
                    )}
                  </span>
                  <span className="font-mono text-[11px] tracking-[-0.02em] text-[#0B0B0B]/80 font-medium leading-tight mt-1 whitespace-nowrap">
                    {tile.caption}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* SECTION 3: EXPERTISE (#expertise) - Wrapped Chips + Used In       */}
        {/* ================================================================= */}
        <section
          id="expertise"
          aria-label="Expertise"
          className="mobile-snap-section relative w-full bg-[#E8DED0] text-[#0B0B0B] pl-3.5 pr-[28px] pt-[54px] pb-2.5 overflow-hidden select-none"
        >
          <div data-section-content className="w-full h-full flex flex-col justify-start gap-2">
            <div
              data-reveal
              data-reveal-header
              className="flex flex-col gap-0 border-t border-[#C9A24A]/40 pt-1 shrink-0"
            >
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#1F5A3A] font-bold">
                02 EXPERTISE
              </span>
              <h2
                data-reveal-title
                className="font-display uppercase tracking-[-0.01em] text-[clamp(26px,7vw,34px)] leading-[1.08] text-[#0B0B0B] m-0"
              >
                {expertise.heading}
              </h2>
              <p className="font-sans text-[12px] leading-tight text-[#0B0B0B]/80 m-0 pt-0.5">
                Tap any skill to inspect where I used it in production.
              </p>
            </div>

            {/* 4 Group Cards: fixed 14px gap, wrapped rows, grow evenly to fill height */}
            <div
              data-reveal
              data-reveal-card
              className="flex-1 min-h-0 flex flex-col justify-start gap-[14px]"
            >
              {expertise.clusters.map((clusterName, clusterIdx) => {
                const clusterSkills = expertise.skills.filter((s) => s.cluster === clusterIdx);
                const usedProjects = clusterUsedProjects[clusterIdx] || [];

                return (
                  <div
                    key={clusterName}
                    data-expertise-group={clusterName}
                    className="flex-1 min-h-0 px-2 py-1.5 rounded-xl bg-[#0B0B0B]/[0.03] border border-[#0B0B0B]/15 flex flex-col justify-between gap-1"
                  >
                    <div className="flex items-center justify-between shrink-0">
                      <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#1F5A3A] font-bold">
                        {clusterName}
                      </span>
                      <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#0B0B0B]/65">
                        {clusterSkills.length} SKILLS
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1 items-center">
                      {clusterSkills.map((sk) => (
                        <button
                          key={sk.id}
                          type="button"
                          onClick={() => setSkillSheet({ open: true, skill: sk.name })}
                          className="min-h-[46px] h-[46px] px-[7px] sm:px-2.5 rounded-[8px] font-sans font-semibold text-[15px] tracking-[-0.015em] bg-[#E8DED0] text-[#0B0B0B] border border-[#0B0B0B]/20 hover:border-[#1F5A3A] hover:bg-[#1F5A3A]/5 active:scale-[0.98] transition-colors flex items-center justify-center cursor-pointer"
                        >
                          {sk.name}
                        </button>
                      ))}
                    </div>

                    <div
                      className={`font-mono text-[10.5px] text-[#0B0B0B]/75 truncate shrink-0 ${
                        clusterIdx === expertise.clusters.length - 1 ? "pr-[34px]" : ""
                      }`}
                    >
                      Used in: {usedProjects.join(", ")}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Inline Skill Panel (with role="region" for accessibility & smoke assertion) */}
          {skillSheet.open && (
            <div
              role="region"
              aria-label={`WHERE I USED ${skillSheet.skill}`}
              data-drawer-content="true"
              className="fixed inset-0 z-[80] flex flex-col justify-end bg-black/65"
              onClick={() => setSkillSheet({ open: false })}
            >
              <div
                data-pager-scroll="y"
                className="w-full max-h-[70svh] bg-[#E8DED0] text-[#0B0B0B] rounded-t-2xl p-5 overflow-y-auto flex flex-col gap-3.5 border-t border-[#0B0B0B]/20 shadow-2xl animate-in slide-in-from-bottom duration-300"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between border-b border-[#0B0B0B]/15 pb-2">
                  <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-[#1F5A3A] font-bold">
                    WHERE I USED {skillSheet.skill}:
                  </span>
                  <button
                    type="button"
                    onClick={() => setSkillSheet({ open: false })}
                    className="min-h-[44px] min-w-[44px] px-3 py-1.5 rounded-full border border-[#0B0B0B]/20 font-mono text-[11px] uppercase tracking-[0.12em] font-semibold hover:bg-[#0B0B0B]/5 flex items-center justify-center cursor-pointer"
                    aria-label="Close skill drawer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {(() => {
                  const matchedProjects = Object.entries(PROJECTS).filter(([, p]) =>
                    p.skills.includes(skillSheet.skill || ""),
                  );

                  if (matchedProjects.length > 0) {
                    return (
                      <div className="flex flex-col gap-2.5">
                        {matchedProjects.map(([projTitle, projData]) => (
                          <div
                            key={projTitle}
                            className="p-3 rounded-lg bg-[#0B0B0B]/[0.03] border border-[#0B0B0B]/10 flex flex-col gap-1"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-sans text-[13px] font-bold text-[#0B0B0B]">
                                {projTitle}
                              </span>
                              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#1F5A3A] font-semibold">
                                {projData.status}
                              </span>
                            </div>
                            <p className="font-sans text-[12px] text-[#0B0B0B]/80 leading-snug m-0">
                              {works.projects.find((p) =>
                                p.title.toLowerCase().includes(projTitle.slice(0, 10).toLowerCase())
                              )?.sentence || projData.status}
                            </p>
                          </div>
                        ))}
                      </div>
                    );
                  }

                  return (
                    <p className="font-sans text-[13px] leading-relaxed text-[#0B0B0B]/85 m-0">
                      {skillSheet.skill === "Docker" ? expertise.dockerCore : expertise.core}
                    </p>
                  );
                })()}
              </div>
            </div>
          )}
        </section>

        {/* ================================================================= */}
        {/* SECTION 4: WORKS (#works) - Split 52% Clean Shot / 48% Ink Panel  */}
        {/* ================================================================= */}
        <section
          id="works"
          aria-label="Works"
          className="mobile-snap-section relative w-full bg-[#E8DED0] text-[#0B0B0B] pl-4 pr-[32px] pt-[56px] pb-3 overflow-hidden select-none"
        >
          <div data-section-content className="w-full h-full flex flex-col justify-start gap-2.5">
            <div
              data-reveal
              data-reveal-header
              className="flex flex-col gap-0.5 border-t border-[#C9A24A]/40 pt-1.5 shrink-0"
            >
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#1F5A3A] font-bold">
                03 WORKS
              </span>
              <h2
                data-reveal-title
                className="font-display uppercase tracking-[-0.01em] text-[clamp(28px,7.5vw,36px)] leading-[1.08] text-[#0B0B0B] m-0"
              >
                {works.heading}
              </h2>
            </div>

            {/* 3 Split Cards filling height evenly with 16px gap */}
            <div
              data-reveal
              data-reveal-card
              className="flex-1 min-h-0 flex flex-col justify-between gap-[16px]"
            >
              {[
                { idx: 0, img: ddssScreenImg, pos: "50% 25%" },
                { idx: 1, img: ddss3ScreenImg, pos: "50% 30%" },
                { idx: 2, img: ddss2ScreenImg, pos: "50% 25%" },
              ].map(({ idx, img, pos }) => {
                const proj = works.projects[idx];
                return (
                  <article
                    key={proj.id}
                    onClick={() => setWorkSheet({ open: true, projectIndex: idx })}
                    className="flex-1 min-h-[156px] rounded-2xl overflow-hidden border border-[#0B0B0B]/15 bg-[#0B0B0B] flex flex-col cursor-pointer select-none"
                  >
                    {/* Top 52%: clean screenshot, no text or overlay */}
                    <div className="h-[52%] w-full overflow-hidden bg-[#171615] shrink-0">
                      <img
                        src={img}
                        alt={proj.title}
                        className="w-full h-full object-cover"
                        decoding="async"
                        style={{ objectPosition: pos }}
                      />
                    </div>

                    {/* Bottom 48%: ink panel with title, outcome line, and 44px arrow button */}
                    <div
                      className={`h-[48%] w-full bg-[#0B0B0B] text-[#E8DED0] p-[16px] flex items-center justify-between gap-3 ${
                        idx === 2 ? "pr-[42px]" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5">
                        <h3 className="font-sans font-extrabold text-[19px] leading-[1.15] text-[#E8DED0] line-clamp-2 m-0">
                          {proj.title}
                        </h3>
                        <p className="font-sans text-[13px] leading-tight text-[#C9A24A] truncate m-0">
                          {WORKS_OUTCOMES[idx]}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setWorkSheet({ open: true, projectIndex: idx });
                        }}
                        aria-label={`Open ${proj.title} case study`}
                        className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-[#E8DED0]/12 border border-[#E8DED0]/35 text-[#E8DED0] flex items-center justify-center shrink-0 transition-colors cursor-pointer hover:bg-[#E8DED0]/20 focus:outline-none"
                      >
                        <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>

          {/* Works Project Detail Bottom Sheet (tech tags moved inside sheet) */}
          {workSheet.open && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Project details for ${works.projects[workSheet.projectIndex]?.title}`}
              data-drawer-content="true"
              className="fixed inset-0 z-[80] flex flex-col justify-end bg-black/65"
              onClick={() => setWorkSheet({ open: false, projectIndex: 0 })}
            >
              <div
                data-pager-scroll="y"
                className="w-full max-h-[85svh] bg-[#E8DED0] text-[#0B0B0B] rounded-t-2xl p-5 overflow-y-auto flex flex-col gap-4 border-t border-[#0B0B0B]/20 shadow-2xl animate-in slide-in-from-bottom duration-300"
                onClick={(e) => e.stopPropagation()}
              >
                {(() => {
                  const proj = works.projects[workSheet.projectIndex] || works.projects[0];
                  const category =
                    workSheet.projectIndex === 0
                      ? "Clinical Case Retrieval"
                      : workSheet.projectIndex === 1
                        ? "Behavioral Modeling"
                        : "Career Intelligence";
                  const caseStudyData =
                    workSheet.projectIndex === 0
                      ? works.caseStudy
                      : workSheet.projectIndex === 1
                        ? roleCaseStudy
                        : careerlensCaseStudy;

                  return (
                    <>
                      <div className="flex items-center justify-between border-b border-[#0B0B0B]/15 pb-2">
                        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#1F5A3A] font-bold">
                          {category}
                        </span>
                        <button
                          type="button"
                          onClick={() => setWorkSheet({ open: false, projectIndex: 0 })}
                          className="min-h-[44px] min-w-[44px] px-3 py-1.5 rounded-full border border-[#0B0B0B]/20 font-mono text-[11px] uppercase tracking-[0.12em] font-semibold hover:bg-[#0B0B0B]/5 flex items-center justify-center cursor-pointer"
                          aria-label="Close project preview"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <h2 className="display font-display uppercase text-[clamp(22px,6vw,26px)] leading-[1.15] text-[#0B0B0B] m-0">
                          {proj.title}
                        </h2>
                        <h3 className="display font-display uppercase text-[15px] leading-[1.15] text-[#1F5A3A] m-0">
                          Project Overview
                        </h3>
                        <p className="font-sans text-[13.5px] leading-relaxed text-[#0B0B0B]/85 mt-0.5 m-0">
                          {proj.sentence}
                        </p>
                      </div>

                      {proj.stack && proj.stack.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {proj.stack.map((tech) => (
                            <span
                              key={tech}
                              className="px-2.5 py-1 rounded-[6px] bg-[#DDD2C1] border border-[#0B0B0B]/15 font-mono text-[11px] uppercase tracking-[0.12em] text-[#0B0B0B] font-semibold"
                            >
                              {tech}
                            </span>
                          ))}
                        </div>
                      )}

                      {workSheet.projectIndex === 0 && (
                        <div className="flex flex-col gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveVideoDemo((v) => !v)}
                            className="min-h-[44px] px-4 py-2 rounded-full border border-[#0B0B0B]/30 text-[#0B0B0B] font-mono text-[12px] uppercase tracking-[0.12em] font-semibold hover:bg-[#0B0B0B]/10 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                            <span>{activeVideoDemo ? "Close video demo" : "Play demo"}</span>
                          </button>
                          {activeVideoDemo && (
                            <div className="rounded-xl overflow-hidden border border-[#0B0B0B]/20 bg-black">
                              <video
                                src="/media/ddss-demo.mp4"
                                poster="/media/ddss-demo-poster.webp"
                                controls
                                playsInline
                                className="w-full h-auto max-h-[240px] object-contain"
                              />
                            </div>
                          )}
                        </div>
                      )}

                      <div className="pt-2 border-t border-[#0B0B0B]/15">
                        <button
                          type="button"
                          onClick={(e) => {
                            setWorkSheet({ open: false, projectIndex: 0 });
                            openDrawer(caseStudyData, e.currentTarget);
                          }}
                          className="w-full min-h-[48px] px-4 py-2.5 rounded-full bg-[#0B0B0B] text-[#E8DED0] font-mono text-[12px] uppercase tracking-[0.12em] font-bold hover:bg-[#1F5A3A] transition-colors flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                        >
                          <span>Deep Dive</span>
                          <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          )}
        </section>

        {/* ================================================================= */}
        {/* SECTION 5: JOURNEY (#journey) - Sourced from content.ts           */}
        {/* ================================================================= */}
        <section
          id="journey"
          aria-label="Journey"
          className="mobile-snap-section relative w-full bg-[#E8DED0] text-[#0B0B0B] pl-4 pr-[32px] pt-[56px] pb-3 overflow-hidden select-none"
        >
          <div data-section-content className="w-full h-full flex flex-col justify-start gap-2">
            <div
              data-reveal
              data-reveal-header
              className="flex flex-col gap-0.5 border-t border-[#C9A24A]/40 pt-1.5 shrink-0"
            >
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#1F5A3A] font-bold">
                04 JOURNEY
              </span>
              <h2
                data-reveal-title
                className="font-display uppercase tracking-[-0.01em] text-[clamp(28px,7.5vw,36px)] leading-[1.08] text-[#0B0B0B] m-0"
              >
                {journey.heading}
              </h2>
            </div>

            {/* Continuous gold line with 4 stops sourced from content.ts */}
            <div className="relative pl-6 flex-1 min-h-0 flex flex-col justify-between py-1.5 before:content-[''] before:absolute before:left-2 before:top-3 before:bottom-3 before:w-[2px] before:bg-[#C9A24A]/50">
              {journey.stops.map((stop, idx) => {
                const isAvailable = stop.tag === "Available";
                return (
                  <div
                    key={idx}
                    data-reveal
                    data-reveal-journey
                    className={`relative flex flex-col gap-0.5 w-full ${isAvailable ? "pr-[34px]" : ""}`}
                  >
                    {isAvailable ? (
                      <div
                        className="absolute -left-[21px] top-1.5 w-3.5 h-3.5 rounded-full bg-[#1F5A3A] ring-4 ring-[#1F5A3A]/25"
                        aria-hidden="true"
                      />
                    ) : (
                      <div
                        className="absolute -left-[19px] top-2 w-2.5 h-2.5 rounded-full bg-[#1F5A3A] border-2 border-[#E8DED0]"
                        aria-hidden="true"
                      />
                    )}

                    <div className="flex items-center gap-2">
                      <span className="font-sans font-extrabold text-[clamp(26px,7vw,34px)] leading-none text-[#1F5A3A] tracking-[-0.02em]">
                        {stop.year}
                      </span>
                      {isAvailable && (
                        <span className="px-2 py-0.5 rounded-full font-mono text-[10px] uppercase tracking-[0.12em] font-bold text-[#1F5A3A] bg-[#1F5A3A]/10 border border-[#1F5A3A]/30">
                          Available
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col gap-0.5">
                      <span className="font-sans font-bold text-[15.5px] sm:text-[16.5px] leading-tight text-[#0B0B0B]">
                        {stop.role}
                      </span>
                      <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#1F5A3A] font-semibold">
                        {stop.place}
                      </span>
                      <p className="font-sans text-[13px] leading-snug text-[#0B0B0B]/80 m-0 line-clamp-2">
                        {stop.line}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ================================================================= */}
        {/* SECTION 6: CONNECT (#connect) - Centered Block on Ink             */}
        {/* ================================================================= */}
        <section
          id="connect"
          aria-label="Connect"
          className="mobile-snap-section relative w-full bg-[#0B0B0B] text-[#E8DED0] pl-4 pr-[32px] pt-[58px] pb-3 overflow-hidden select-none"
        >
          <div data-section-content className="w-full h-full flex flex-col justify-between">
            {/* Header: 2-line heading, line-height 1.08 */}
            <div
              data-reveal
              data-reveal-header
              className="flex flex-col gap-0.5 border-t border-[#C9A24A]/40 pt-1.5 shrink-0"
            >
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#C9A24A] font-bold">
                05 CONNECT
              </span>
              <h2
                data-reveal-title
                className="font-display uppercase tracking-[-0.01em] text-[clamp(36px,10.5vw,52px)] leading-[1.08] text-[#E8DED0] m-0"
              >
                {connect.heading[0]}
                <br />
                {connect.heading[1]}
              </h2>
              <p className="font-sans text-[13px] leading-snug text-[#E8DED0]/90 m-0 pt-1">
                {connect.sub}
              </p>
            </div>

            {/* Middle: Centered Email Card & Social Links */}
            <div
              data-reveal
              data-reveal-card
              className="flex-1 flex flex-col justify-center gap-3 py-1"
            >
              <div className="p-4 rounded-2xl bg-[#161616] border border-[#E8DED0]/15 flex flex-col gap-2.5 text-center">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C9A24A] font-semibold">
                  Direct Email:
                </span>
                <span className="font-mono text-[clamp(13.5px,3.6vw,16px)] text-[#E8DED0] font-bold whitespace-nowrap overflow-hidden text-ellipsis select-all">
                  {site.email}
                </span>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={handleCopyEmail}
                    className="min-h-[48px] px-3 py-2 rounded-full bg-[#E8DED0] text-[#0B0B0B] font-mono text-[11px] sm:text-[12px] uppercase tracking-[0.12em] font-bold hover:bg-[#C9A24A] transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {copiedEmail ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#1F5A3A]" aria-hidden="true" />
                        <span>{ui.copied}!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{ui.copyEmail}</span>
                      </>
                    )}
                  </button>
                  <a
                    href="/cv.pdf"
                    download
                    className="min-h-[48px] px-3 py-2 rounded-full border border-[#E8DED0]/40 text-[#E8DED0] font-mono text-[11px] sm:text-[12px] uppercase tracking-[0.12em] font-semibold hover:bg-[#E8DED0]/10 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{ui.downloadCv}</span>
                  </a>
                </div>
              </div>

              <div className="flex gap-2.5">
                <a
                  href={site.github}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] flex-1 px-3 py-2 rounded-full border border-[#E8DED0]/20 text-[#E8DED0] font-mono text-[11px] sm:text-[12px] uppercase tracking-[0.12em] hover:border-[#E8DED0]/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>{ui.github}</span>
                  <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
                </a>
                <a
                  href={site.linkedin}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] flex-1 px-3 py-2 rounded-full border border-[#E8DED0]/20 text-[#E8DED0] font-mono text-[11px] sm:text-[12px] uppercase tracking-[0.12em] hover:border-[#E8DED0]/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>{ui.linkedin}</span>
                  <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
                </a>
              </div>
            </div>

            {/* Pinned Footer with >= 62px right clearance for Sprout */}
            <div className="shrink-0 flex flex-col gap-1.5 border-t border-[#E8DED0]/10 pt-2 pr-[34px]">
              <div className="flex items-center justify-between text-[#E8DED0]/65 text-[11px]">
                {connect.greetings.slice(0, 4).map((g) => (
                  <span key={g.lang} dir={g.dir} className="font-medium">
                    {g.text}
                  </span>
                ))}
              </div>

              <div className="flex items-center justify-between text-[10px] text-[#E8DED0]/55 font-mono uppercase tracking-[0.12em]">
                <span>{ui.copyright}</span>
                <span>{site.roleYear}</span>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Full-Screen Case Study Modal Drawer */}
      <CaseStudy
        open={selectedCaseStudy.open}
        data={selectedCaseStudy.data || undefined}
        onClose={closeDrawer}
      />
    </div>
  );
}
