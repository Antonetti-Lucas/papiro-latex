import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { api, type PdfRect } from '../api';
import { useStored } from '../useStored';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

interface Loaded {
  pdf: pdfjs.PDFDocumentProxy;
  task: pdfjs.PDFDocumentLoadingTask;
  sizes: { width: number; height: number }[];
}

/** CSS pixels per PDF point at 100%. */
const CSS_UNITS = 96 / 72;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;

const PdfPage = memo(function PdfPage(props: {
  pdf: pdfjs.PDFDocumentProxy;
  number: number;
  width: number;
  height: number;
  scale: number;
  root: HTMLDivElement;
}) {
  const { pdf, number, width, height, scale, root } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const drawn = useRef<{ pdf: pdfjs.PDFDocumentProxy; scale: number } | null>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNear(entry!.isIntersecting), {
      root,
      rootMargin: '100% 0px',
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    if (!near || (drawn.current?.pdf === pdf && drawn.current.scale === scale)) return;
    let cancelled = false;
    let task: pdfjs.RenderTask | undefined;
    (async () => {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      // Capped so a large zoom cannot allocate an enormous canvas.
      const ratio = Math.min(window.devicePixelRatio, Math.sqrt(16e6 / (viewport.width * viewport.height)));
      // Drawn off screen, then swapped in: the old page stays up until then.
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      task = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      await task.promise;
      if (cancelled) return;
      ref.current!.replaceChildren(canvas);
      drawn.current = { pdf, scale };
    })().catch((error) => {
      if (!cancelled) console.error(error);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [near, pdf, number, scale]);

  return <div className="pdf-page" data-page={number} ref={ref} style={{ width: width * scale, height: height * scale }} />;
});

export interface PdfHandle {
  /** Scrolls to boxes on a page (PDF points from the top-left) and flashes them. */
  reveal(page: number, rects: PdfRect[]): void;
}

interface Props {
  projectId: string;
  version: number;
  ref: Ref<PdfHandle>;
  /** A click at a point of a page, in PDF points from the page's top-left corner. */
  onSyncClick(page: number, x: number, y: number): void;
}

/** A moving of the pointer further than this is a drag, not a click. */
const CLICK_SLOP = 5;

export function PdfPane({ projectId, version, ref, onSyncClick }: Props) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [flash, setFlash] = useState<{ id: number; boxes: { left: number; top: number; width: number; height: number }[] } | null>(null);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [paneWidth, setPaneWidth] = useState(0);
  const [zoom, setZoom] = useStored<number | 'fit'>('zoom', 'fit');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!version) return;
    let stale = false;
    const task = pdfjs.getDocument({
      url: api.pdfUrl(projectId, version),
      cMapUrl: '/pdfjs/cmaps/',
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
    });
    (async () => {
      const pdf = await task.promise;
      const sizes = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const { width, height } = (await pdf.getPage(i)).getViewport({ scale: 1 });
        sizes.push({ width, height });
      }
      if (stale) return void task.destroy();
      setError(null);
      setLoaded({ pdf, task, sizes });
    })().catch((failure) => {
      if (!stale) setError((failure as Error).message);
    });
    return () => {
      stale = true;
    };
  }, [projectId, version]);

  // Frees the previous document once its replacement is on screen.
  useEffect(() => () => void loaded?.task.destroy(), [loaded]);

  useEffect(() => {
    if (!scroller) return;
    const observer = new ResizeObserver(() => setPaneWidth(scroller.clientWidth));
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller]);

  const widest = Math.max(1, ...(loaded?.sizes.map((s) => s.width) ?? [612]));
  // 32px of padding, plus slack because clientWidth rounds fractional widths up.
  const fit = Math.max(0.1, (paneWidth - 34) / widest);
  const scale = zoom === 'fit' ? fit : zoom * CSS_UNITS;
  const percent = Math.round((scale / CSS_UNITS) * 100);
  const step = (factor: number) =>
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (scale / CSS_UNITS) * factor)));

  // Zooming keeps the same part of the document in view.
  const previousScale = useRef(scale);
  useLayoutEffect(() => {
    if (scroller && loaded) {
      const ratio = scale / previousScale.current;
      if (ratio !== 1) {
        scroller.scrollTop *= ratio;
        scroller.scrollLeft *= ratio;
      }
    }
    previousScale.current = scale;
  }, [scale]);

  useImperativeHandle(ref, () => ({
    reveal(page, rects) {
      const pageElement = scroller?.querySelector<HTMLElement>(`[data-page="${page}"]`);
      if (!scroller || !pageElement || rects.length === 0) return;
      // Boxes are a little larger than the text so thin lines stay visible.
      const boxes = rects.map((r) => ({
        left: pageElement.offsetLeft + r.x * scale - 2,
        top: pageElement.offsetTop + r.y * scale - 2,
        width: r.width * scale + 4,
        height: Math.max(r.height * scale, 8) + 4,
      }));
      const top = Math.min(...boxes.map((b) => b.top));
      // An instant jump: the flash shows where it landed, and smooth scrolling can stall in embedded views.
      scroller.scrollTo({ top: Math.max(0, top - scroller.clientHeight / 3) });
      setFlash({ id: Date.now(), boxes });
    },
  }));

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(timer);
  }, [flash]);

  const jumpToSource = (event: React.MouseEvent) => {
    const start = pressed.current;
    // Dragging scrolls or selects; only a click jumps.
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP) return;
    const pageElement = (event.target as HTMLElement).closest<HTMLElement>('.pdf-page');
    if (!pageElement) return;
    const box = pageElement.getBoundingClientRect();
    onSyncClick(Number(pageElement.dataset.page), (event.clientX - box.left) / scale, (event.clientY - box.top) / scale);
  };

  return (
    <div className="pdf">
      <div className="pdf-toolbar">
        <button onClick={() => step(1 / 1.2)} title="Zoom out">−</button>
        <span className="zoom-level">{percent}%</span>
        <button onClick={() => step(1.2)} title="Zoom in">+</button>
        <button onClick={() => setZoom('fit')} aria-pressed={zoom === 'fit'}>Fit width</button>
        <span className="spacer" />
        {loaded && <span className="muted">{loaded.sizes.length} page{loaded.sizes.length === 1 ? '' : 's'}</span>}
        {loaded && <a className="button" href={api.downloadUrl(projectId)} download>Download</a>}
      </div>
      {error && <div className="banner">Could not show the PDF: {error}</div>}
      <div
        className="pdf-scroll"
        ref={setScroller}
        title="Click to jump to the source"
        onPointerDown={(event) => (pressed.current = { x: event.clientX, y: event.clientY })}
        onClick={jumpToSource}
      >
        {!loaded && <div className="placeholder">No PDF yet</div>}
        {loaded && scroller &&
          loaded.sizes.map((size, index) => (
            <PdfPage key={index} pdf={loaded.pdf} number={index + 1} scale={scale} root={scroller} {...size} />
          ))}
        {flash?.boxes.map((box, i) => <div key={`${flash.id}-${i}`} className="sync-highlight" style={box} />)}
      </div>
    </div>
  );
}
