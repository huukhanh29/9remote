"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Globe, Loader2 } from "@/shared/components/ui/Icon";
import { useI18n } from "@/shared/i18n";
import { ImageLightbox, SWIPE_MIN_PX, SWIPE_RATIO } from "@/features/ai/components/ImageLightbox";
import { XEM_COLUMN_KIND, XEM_GRID_COLS } from "../constants/fileExplorer.js";
import { openHtmlPreviewInBrowser } from "../lib/previewInBrowser.js";
import { parseXemManifest, resolveBundleFile } from "../lib/xemBundle.js";

function ImageCell({ path, fileBus, onOpen, t }) {
  const [src, setSrc] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    fileBus.readMedia(path).then((r) => {
      if (!live) return;
      if (r?.success && r.dataUrl) setSrc(r.dataUrl);
      else setError(true);
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [path, fileBus]);

  if (error) return <div className="text-xs text-text-muted text-center px-4 py-6">{t("editor.xemImageFailed")}</div>;
  if (!src) return <Loader2 size={16} className="animate-spin text-text-muted" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" onClick={onOpen} className="max-w-full object-contain rounded cursor-zoom-in select-none" />
  );
}

function HtmlCell({ path, fileBus, t }) {
  const [error, setError] = useState("");
  const open = () => openHtmlPreviewInBrowser(fileBus, path).then((r) => {
    setError(r.ok ? "" : r.error || t("editor.previewFailed"));
  });
  return (
    <div className="flex flex-col items-center gap-2 py-6">
      <button onClick={open} className="px-3 py-1.5 flex items-center gap-1.5 text-xs font-medium text-white bg-brand-500 hover:bg-brand-600 rounded-brand transition-colors">
        <Globe size={13} /> {t("editor.xemOpenPage")}
      </button>
      {error && <div className="text-xs text-red-400 break-words">{error}</div>}
    </div>
  );
}

function Column({ col, absPath, fileBus, onOpenImage, t }) {
  let body;
  if (!absPath) body = <div className="text-xs text-text-muted text-center px-4 py-6">{t("editor.xemImageFailed")}</div>;
  else if (col.loai === XEM_COLUMN_KIND.IMAGE) body = <ImageCell path={absPath} fileBus={fileBus} onOpen={onOpenImage} t={t} />;
  else if (col.loai === XEM_COLUMN_KIND.HTML) body = <HtmlCell path={absPath} fileBus={fileBus} t={t} />;
  else body = <div className="text-xs text-text-muted text-center px-4 py-6">{t("editor.xemImageFailed")}</div>;

  return (
    <div className="flex flex-col rounded-brand border border-border-subtle bg-surface overflow-hidden min-w-0">
      <div className="px-3 py-2 border-b border-border-subtle bg-surface-2/60">
        <span className="text-xs font-medium text-text">{col.nhan}</span>
        {col.ghiChu && <div className="text-[11px] text-text-muted">{col.ghiChu}</div>}
      </div>
      <div className="p-3 flex items-center justify-center bg-surface-2/20 min-h-[160px]">{body}</div>
    </div>
  );
}

// Columns side by side from md up; below that one column at a time, switched by tab or swipe.
function Screen({ screen, manifestPath, fileBus, t }) {
  const [active, setActive] = useState(0);
  const [lightbox, setLightbox] = useState(null);
  const touchRef = useRef(null);

  const paths = screen.cot.map((c) => resolveBundleFile(manifestPath, c.tep));
  const imagePaths = screen.cot
    .map((c, i) => (c.loai === XEM_COLUMN_KIND.IMAGE ? paths[i] : null))
    .filter(Boolean);
  const step = (delta) => setActive((i) => Math.max(0, Math.min(screen.cot.length - 1, i + delta)));

  const onTouchStart = (e) => { touchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; };
  const onTouchEnd = (e) => {
    const start = touchRef.current;
    touchRef.current = null;
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    const width = e.currentTarget.clientWidth || window.innerWidth;
    if (Math.abs(dx) <= SWIPE_MIN_PX || Math.abs(dx) <= width * SWIPE_RATIO || Math.abs(dx) <= Math.abs(dy)) return;
    step(dx < 0 ? 1 : -1);
  };

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-text">{screen.ten}</h3>
      {screen.ghiChu && <p className="text-xs text-text-muted">{screen.ghiChu}</p>}

      {screen.cot.length > 1 && (
        <div className="flex gap-1 md:hidden">
          {screen.cot.map((c, i) => (
            <button
              key={i}
              onClick={() => setActive(i)}
              className={`px-3 py-1 text-xs rounded-brand ${i === active ? "bg-brand-500 text-white" : "bg-surface-2 text-text-muted"}`}
            >
              {c.nhan}
            </button>
          ))}
        </div>
      )}

      <div
        className={`grid grid-cols-1 gap-3 ${XEM_GRID_COLS[screen.cot.length] || ""}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {screen.cot.map((c, i) => (
          <div key={i} className={`${i === active ? "block" : "hidden"} md:block min-w-0`}>
            <Column
              col={c}
              absPath={paths[i]}
              fileBus={fileBus}
              onOpenImage={() => setLightbox(imagePaths.indexOf(paths[i]))}
              t={t}
            />
          </div>
        ))}
      </div>

      {screen.thayDoi.length > 0 && (
        <div className="mt-1">
          <div className="text-xs font-medium text-text mb-1">{t("editor.xemChanges")}</div>
          <ol className="flex flex-col gap-1">
            {screen.thayDoi.map((c) => (
              <li key={c.so} className="flex gap-2 text-xs text-text">
                <span className="shrink-0 w-5 h-5 flex items-center justify-center rounded-full bg-brand-500/15 text-brand-500 font-semibold">{c.so}</span>
                <span className="min-w-0 break-words">
                  {c.moTa}
                  {c.nguon && <span className="ml-1.5 text-[11px] text-text-muted font-mono">{c.nguon}</span>}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {lightbox !== null && lightbox >= 0 && (
        <ImageLightbox
          images={imagePaths.map((path) => ({ path }))}
          index={lightbox}
          fileBus={fileBus}
          onClose={() => setLightbox(null)}
        />
      )}
    </section>
  );
}

// Native viewer for *.xem.json: one block per screen, columns compared side by side.
export default function XemBundleViewer({ content, filePath, fileBus }) {
  const { t } = useI18n();
  const parsed = useMemo(() => parseXemManifest(content || ""), [content]);

  if (!parsed.ok) {
    return (
      <div className="m-3 px-3 py-2 text-sm text-red-400 bg-red-500/15 border border-red-500/40 rounded-brand break-words">
        {t("editor.xemInvalid", { error: parsed.error })}
      </div>
    );
  }
  const { manifest } = parsed;
  return (
    <div className="h-full overflow-y-auto p-3 flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-text">{manifest.tieuDe}</h2>
          {manifest.cheDo && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-[3px] bg-brand-500/15 text-brand-500">{manifest.cheDo}</span>}
        </div>
        {manifest.ghiChu && <p className="text-xs text-text-muted">{manifest.ghiChu}</p>}
      </header>
      {manifest.man.length === 0 && <div className="text-sm text-text-muted">{t("editor.xemNoScreens")}</div>}
      {manifest.man.map((s) => (
        <Screen key={s.id} screen={s} manifestPath={filePath} fileBus={fileBus} t={t} />
      ))}
    </div>
  );
}
