/* ── Cross-Platform Text File Export Helper (Native Android MediaStore / Web Blob Download) ── */

import { AceDeckPlayer, isNativeAndroid } from './platform';

export interface SaveTextExportResult {
  ok: boolean;
  filename?: string;
  location?: string;
  error?: string;
}

export async function saveTextExport(
  filename: string,
  content: string,
  mimeType: string
): Promise<SaveTextExportResult> {
  if (isNativeAndroid()) {
    try {
      return await AceDeckPlayer.saveTextFile({ filename, content, mimeType });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'ไม่สามารถบันทึกไฟล์บน Android ได้',
      };
    }
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { ok: true, filename };
}
