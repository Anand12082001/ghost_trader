import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Accessibility,
  Contrast,
  EyeOff,
  Focus,
  ImageOff,
  Link2,
  MonitorSpeaker,
  MoonStar,
  Palette,
  RotateCcw,
  Sparkles,
  Type,
  Volume2,
  X,
  ZapOff,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

const A11Y_STORAGE_KEY = 'gt_a11y_prefs_v1';

const DEFAULT_PREFS = {
  screenReader: false,
  smartContrast: false,
  zoomLevel: 100,
  themeTone: 'default',
  hideImages: false,
  invertColours: false,
  grayscale: false,
  blueLight: false,
  adhdFocus: false,
  dyslexia: false,
  highlightLinks: false,
  focusIndicator: false,
  reduceMotion: false,
};

const THEME_TONES = [
  { id: 'default', label: 'Default' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'warm', label: 'Warm' },
  { id: 'high-contrast', label: 'High Contrast' },
];

function loadSavedPrefs() {
  try {
    const raw = localStorage.getItem(A11Y_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw);
    const toneOk = THEME_TONES.some((t) => t.id === parsed?.themeTone);
    const zoom = Number(parsed?.zoomLevel);
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      themeTone: toneOk ? parsed.themeTone : 'default',
      zoomLevel: Number.isFinite(zoom) ? Math.min(140, Math.max(80, zoom)) : 100,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function countActiveModes(prefs) {
  let count = 0;
  if (prefs.screenReader) count += 1;
  if (prefs.smartContrast) count += 1;
  if (prefs.zoomLevel !== 100) count += 1;
  if (prefs.themeTone !== 'default') count += 1;
  if (prefs.hideImages) count += 1;
  if (prefs.invertColours) count += 1;
  if (prefs.grayscale) count += 1;
  if (prefs.blueLight) count += 1;
  if (prefs.adhdFocus) count += 1;
  if (prefs.dyslexia) count += 1;
  if (prefs.highlightLinks) count += 1;
  if (prefs.focusIndicator) count += 1;
  if (prefs.reduceMotion) count += 1;
  return count;
}

function getReadableText(el) {
  if (!el || typeof el.getAttribute !== 'function') return '';
  const target =
    el.closest('button, a, input, select, textarea, th, td, h1, h2, h3, h4, h5, h6, [role="button"], li, label') ||
    el;
  const aria = target.getAttribute('aria-label') || target.getAttribute('title');
  if (aria) return aria.trim().slice(0, 220);
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
    return (target.placeholder || target.value || target.name || 'Input field').trim().slice(0, 160);
  }
  const text = String(target.innerText || target.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 220);
}

export default function AccessibilityMenu() {
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState(loadSavedPrefs);
  const [liveNotice, setLiveNotice] = useState('');
  const [adhdY, setAdhdY] = useState(260);
  const panelRef = useRef(null);
  const triggerRef = useRef(null);

  const speakText = useCallback((text) => {
    if (!text) return;
    setLiveNotice(text);
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.0;
      utter.pitch = 1.0;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis restrictions
    }
  }, []);

  // Apply root classes, data-a11y-tone, zoom level & persist preferences
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('a11y-smart-contrast', Boolean(prefs.smartContrast));
    root.classList.toggle('a11y-hide-images', Boolean(prefs.hideImages));
    root.classList.toggle('a11y-invert', Boolean(prefs.invertColours));
    root.classList.toggle('a11y-grayscale', Boolean(prefs.grayscale));
    root.classList.toggle('a11y-dyslexia', Boolean(prefs.dyslexia));
    root.classList.toggle('a11y-highlight-links', Boolean(prefs.highlightLinks));
    root.classList.toggle('a11y-focus-indicator', Boolean(prefs.focusIndicator));
    root.classList.toggle('a11y-reduce-motion', Boolean(prefs.reduceMotion));

    if (prefs.themeTone && prefs.themeTone !== 'default') {
      root.setAttribute('data-a11y-tone', prefs.themeTone);
    } else {
      root.removeAttribute('data-a11y-tone');
    }

    root.style.fontSize = prefs.zoomLevel !== 100 ? `${prefs.zoomLevel}%` : '';

    try {
      localStorage.setItem(A11Y_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }

    window.dispatchEvent(new CustomEvent('gt:a11y-change', { detail: prefs }));
  }, [prefs]);

  // Global Screen Reader speaker on focus / click when Screen Reader mode is active
  useEffect(() => {
    if (!prefs.screenReader) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
      return undefined;
    }

    const onInteract = (e) => {
      if (e.type === 'click' && e.target?.closest?.('[data-a11y-widget="true"]')) return;
      const txt = getReadableText(e.target);
      if (txt) speakText(txt);
    };

    document.addEventListener('focusin', onInteract, true);
    document.addEventListener('click', onInteract, true);
    return () => {
      document.removeEventListener('focusin', onInteract, true);
      document.removeEventListener('click', onInteract, true);
    };
  }, [prefs.screenReader, speakText]);

  // ADHD Focus horizontal spotlight tracker
  useEffect(() => {
    if (!prefs.adhdFocus) return undefined;
    const onMove = (e) => {
      setAdhdY(Math.max(56, Math.min(window.innerHeight - 56, e.clientY)));
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [prefs.adhdFocus]);

  // Global Alt+A shortcut & Escape / outside click handlers
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const toggleBool = (key, label) => {
    setPrefs((prev) => {
      const nextVal = !prev[key];
      if (key === 'screenReader') {
        if (nextVal) {
          speakText('Screen reader enabled. Click or focus any element to read aloud.');
        } else {
          setLiveNotice('Screen reader disabled');
        }
      } else if (prev.screenReader) {
        speakText(`${label} ${nextVal ? 'enabled' : 'disabled'}`);
      } else {
        setLiveNotice(`${label} ${nextVal ? 'enabled' : 'disabled'}`);
      }
      return { ...prev, [key]: nextVal };
    });
  };

  const handleZoom = (delta) => {
    setPrefs((prev) => {
      const nextZoom = Math.min(140, Math.max(80, prev.zoomLevel + delta));
      if (prev.screenReader) {
        speakText(`Zoom set to ${nextZoom} percent`);
      } else {
        setLiveNotice(`Zoom set to ${nextZoom}%`);
      }
      return { ...prev, zoomLevel: nextZoom };
    });
  };

  const handleReset = () => {
    setPrefs(DEFAULT_PREFS);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setLiveNotice('All accessibility settings reset to default.');
  };

  const activeCount = countActiveModes(prefs);

  const renderToggleCard = ({ keyName, label, icon: Icon, hint = '' }) => {
    const active = Boolean(prefs[keyName]);
    return (
      <button
        key={keyName}
        type="button"
        aria-pressed={active}
        onClick={() => toggleBool(keyName, label)}
        className={`flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-center transition ${
          active
            ? 'border-blue-600 bg-blue-50 text-blue-900 shadow-[0_0_0_2px_rgba(37,99,235,0.2)]'
            : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-slate-50'
        }`}
      >
        <Icon className={`h-4 w-4 ${active ? 'text-blue-600' : 'text-slate-600'}`} />
        <span className="text-[11px] font-bold leading-tight">{label}</span>
        {hint && <span className="text-[9px] text-slate-500">{hint}</span>}
      </button>
    );
  };

  return (
    <>
      {/* Hidden ARIA live announcer */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveNotice}
      </div>

      {/* Blue Light Filter Overlay */}
      {prefs.blueLight && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[9990] bg-amber-400/20 mix-blend-multiply"
        />
      )}

      {/* ADHD Focus Reading Band Overlay */}
      {prefs.adhdFocus && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[9985]">
          <div
            className="fixed right-0 left-0 top-0 bg-slate-950/65 transition-[height] duration-75"
            style={{ height: `${Math.max(0, adhdY - 56)}px` }}
          />
          <div
            className="fixed right-0 left-0 border-y-2 border-cyan-400/70"
            style={{ top: `${Math.max(0, adhdY - 56)}px`, height: '112px' }}
          />
          <div
            className="fixed right-0 bottom-0 left-0 bg-slate-950/65"
            style={{ top: `${adhdY + 56}px` }}
          />
        </div>
      )}

      {/* Header Top-Right Corner Accessibility Trigger Icon */}
      <div className="relative shrink-0" data-a11y-widget="true">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label="Accessibility Options (Alt+A)"
          aria-expanded={open}
          aria-haspopup="dialog"
          title="Accessibility Options (Alt+A)"
          className={`relative inline-flex h-8 w-8 items-center justify-center rounded-xl border transition sm:h-9 sm:w-9 ${
            open || activeCount > 0
              ? 'border-blue-300 bg-blue-600 text-white shadow-[0_0_16px_rgba(37,99,235,0.55)]'
              : 'border-blue-400/50 bg-blue-600/90 text-white hover:bg-blue-500'
          }`}
        >
          <Accessibility className="h-4.5 w-4.5" />
          {activeCount > 0 && (
            <span className="absolute -top-1 -right-1 inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-amber-400 px-1 text-[9px] font-black leading-none text-slate-950 shadow">
              {activeCount}
            </span>
          )}
        </button>

        {/* Accessibility Panel Popover */}
        {open && (
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Accessibility Options"
            data-a11y-widget="true"
            className="fixed top-16 right-3 left-3 z-[9995] mx-auto max-h-[85vh] w-auto max-w-[660px] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 text-slate-800 shadow-[0_24px_70px_rgba(0,0,0,0.55)] sm:absolute sm:top-full sm:right-0 sm:left-auto sm:mt-2 sm:w-[620px] sm:p-5"
          >
            {/* Top Bar */}
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-white">
                  <Accessibility className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">Accessibility</h2>
                  <p className="text-[10px] text-slate-500">
                    Customize display, contrast, reading &amp; navigation · Shortcut: Alt + A
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {prefs.screenReader && (
                  <button
                    type="button"
                    onClick={() => {
                      const mainEl = document.getElementById('main-content');
                      const summary = String(mainEl?.innerText || document.title)
                        .replace(/\s+/g, ' ')
                        .trim()
                        .slice(0, 220);
                      speakText(summary);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 hover:bg-blue-100"
                  >
                    <Volume2 className="h-3 w-3" />
                    Read Page
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close accessibility menu"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* 4-Column Widget Grid */}
            <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {/* Row 1 */}
              {renderToggleCard({
                keyName: 'screenReader',
                label: 'Screen Reader',
                icon: MonitorSpeaker,
              })}

              {renderToggleCard({
                keyName: 'smartContrast',
                label: 'Smart Contrast',
                icon: Sparkles,
              })}

              <button
                type="button"
                onClick={() => handleZoom(10)}
                disabled={prefs.zoomLevel >= 140}
                className={`flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-center transition disabled:opacity-45 ${
                  prefs.zoomLevel > 100
                    ? 'border-blue-600 bg-blue-50 text-blue-900 shadow-[0_0_0_2px_rgba(37,99,235,0.2)]'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-slate-50'
                }`}
              >
                <ZoomIn className="h-4 w-4 text-slate-600" />
                <span className="text-[11px] font-bold leading-tight">Zoom In</span>
                <span className="text-[9px] font-semibold text-blue-700 tabular-nums">
                  {prefs.zoomLevel}%
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleZoom(-10)}
                disabled={prefs.zoomLevel <= 80}
                className={`flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-center transition disabled:opacity-45 ${
                  prefs.zoomLevel < 100
                    ? 'border-blue-600 bg-blue-50 text-blue-900 shadow-[0_0_0_2px_rgba(37,99,235,0.2)]'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-slate-50'
                }`}
              >
                <ZoomOut className="h-4 w-4 text-slate-600" />
                <span className="text-[11px] font-bold leading-tight">Zoom Out</span>
                <span className="text-[9px] font-semibold text-blue-700 tabular-nums">
                  {prefs.zoomLevel}%
                </span>
              </button>

              {/* Row 2: Theme Tone Selector + 3 toggles */}
              <div
                className={`flex flex-col items-center justify-between gap-1.5 rounded-xl border p-2 text-center ${
                  prefs.themeTone !== 'default'
                    ? 'border-blue-600 bg-blue-50/70'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-center gap-1 text-[11px] font-bold text-slate-800">
                  <Palette className="h-3.5 w-3.5 text-slate-600" />
                  <span>Theme Tone</span>
                </div>
                <div className="flex w-full flex-col gap-0.5">
                  {THEME_TONES.map((tone) => {
                    const selected = prefs.themeTone === tone.id;
                    return (
                      <button
                        key={tone.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setPrefs((prev) => ({ ...prev, themeTone: tone.id }));
                          if (prefs.screenReader) speakText(`Theme tone set to ${tone.label}`);
                        }}
                        className={`w-full rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                          selected
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {tone.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {renderToggleCard({
                keyName: 'hideImages',
                label: 'Hide Images',
                icon: ImageOff,
              })}

              {renderToggleCard({
                keyName: 'invertColours',
                label: 'Invert Colours',
                icon: Contrast,
              })}

              {renderToggleCard({
                keyName: 'grayscale',
                label: 'Grayscale',
                icon: EyeOff,
              })}

              {/* Row 3 */}
              {renderToggleCard({
                keyName: 'blueLight',
                label: 'Blue Light',
                icon: MoonStar,
              })}

              {renderToggleCard({
                keyName: 'adhdFocus',
                label: 'ADHD Focus',
                icon: Focus,
              })}

              {renderToggleCard({
                keyName: 'dyslexia',
                label: 'Dyslexia',
                icon: Type,
              })}

              {renderToggleCard({
                keyName: 'highlightLinks',
                label: 'Highlight Links',
                icon: Link2,
              })}

              {/* Row 4 */}
              {renderToggleCard({
                keyName: 'focusIndicator',
                label: 'Focus Indicator',
                icon: Focus,
              })}

              {renderToggleCard({
                keyName: 'reduceMotion',
                label: 'Reduce Motion',
                icon: ZapOff,
              })}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
