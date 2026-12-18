import type { ReportSnapshot } from './report-export.ts';
import { posterSections } from './report-composition.ts';
import type { ReportComposition } from './report-composition.ts';

export type ReportFormat = 'png' | 'pdf';
export type PreparedReport = { files: File[]; previews: string[] };

export async function loadReportFonts() {
  async function font(weight: string) {
    const response = await fetch(new URL(`fonts/manrope-pdf-${weight}.ttf`, document.baseURI));
    if (!response.ok) throw new Error('Не удалось загрузить шрифт PDF.');
    return new Uint8Array(await response.arrayBuffer());
  }
  const [regular, bold] = await Promise.all([font('regular'), font('bold')]);
  return { regular, bold };
}

async function additionalImages(snapshot: ReportSnapshot, composition: ReportComposition): Promise<Uint8Array[]> {
  const { createReportPdf } = await import('./report-pdf.ts');
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const bytes = await createReportPdf(snapshot, await loadReportFonts(), composition);
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 100) throw new Error('Слишком много страниц. Выбери PDF.');
    const pages: Uint8Array[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 1080 / page.getViewport({ scale: 1 }).width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Не удалось создать страницу PNG.');
        pages.push(new Uint8Array(await blob.arrayBuffer()));
      } finally { page.cleanup(); canvas.width = canvas.height = 0; }
    }
    return pages;
  } finally { await task.destroy(); }
}

/** Owned by one statistics screen. Closing its sheet keeps the immutable files. */
export function createReportShareSession(snapshot: ReportSnapshot, compositions?: Record<ReportFormat, ReportComposition>) {
  const name = `FableShot-${/^\d{4}-\d{2}-\d{2}/.exec(snapshot.startedAt)?.[0] ?? 'training'}`;
  let posters: Promise<Uint8Array[]> | undefined;
  let disposed = false;
  const pending = new Map<ReportFormat, Promise<PreparedReport>>();
  const urls: string[] = [];
  async function images() {
    if (!posters) posters = (async () => {
      const { createReportPosters } = await import('./report-poster.ts');
      const choice = compositions?.png;
      if (!choice) return createReportPosters(snapshot);
      const basic = choice.sections.filter(id => posterSections.has(id) && (id !== 'general_score' || snapshot.composite !== null));
      const extra = choice.sections.filter(id => !basic.includes(id));
      const pages = basic.length || !extra.length ? await createReportPosters(snapshot, { ...choice, sections: basic }) : [];
      if (extra.length) pages.push(...await additionalImages(snapshot, { ...choice, sections: extra }));
      if (pages.length > 100) throw new Error('Слишком много страниц. Выбери PDF.');
      return pages;
    })().catch(error => {
      posters = undefined; throw error;
    });
    return posters;
  }
  async function prepare(format: ReportFormat): Promise<PreparedReport> {
    let files: File[];
    if (format === 'png') {
      const pages = await images();
      files = pages.map((bytes, index) => new File([new Uint8Array(bytes)], `${name}-${index + 1}.png`, { type: 'image/png' }));
    } else {
      const { createReportPdf } = await import('./report-pdf.ts');
      const bytes = await createReportPdf(snapshot, await loadReportFonts(), compositions?.pdf);
      files = [new File([new Uint8Array(bytes)], `${name}.pdf`, { type: 'application/pdf' })];
    }
    if (disposed) throw new DOMException('Экран статистики закрыт.', 'AbortError');
    const previews = format === 'png' ? files.map(file => URL.createObjectURL(file)) : [];
    urls.push(...previews);
    return { files, previews };
  }
  return {
    name,
    get(format: ReportFormat) {
      let value = pending.get(format);
      if (!value) {
        value = prepare(format).catch(error => { pending.delete(format); throw error; });
        pending.set(format, value);
      }
      return value;
    },
    dispose() { disposed = true; urls.forEach(url => URL.revokeObjectURL(url)); pending.clear(); posters = undefined; },
  };
}
