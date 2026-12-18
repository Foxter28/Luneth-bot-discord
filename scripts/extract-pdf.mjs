import { readFileSync, writeFileSync } from 'fs';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const files = [
  {
    path: 'C:/Users/Lucy Foxter/Downloads/ai modul karakter/Principles-of-Social-Psychology-1614011861.pdf',
    out: 'scripts/out-social-psych.txt',
  },
  {
    path: 'C:/Users/Lucy Foxter/Downloads/ai modul karakter/Interpersonal Communication.pdf',
    out: 'scripts/out-interpersonal.txt',
  },
  {
    path: 'C:/Users/Lucy Foxter/Downloads/ai modul karakter/Psychology2e_WEB.pdf',
    out: 'scripts/out-psychology2e.txt',
  },
];

async function extractText(filePath, maxPages = 60) {
  const data = new Uint8Array(readFileSync(filePath));
  const loadingTask = pdfjsLib.getDocument({ data, useWorkerFetch: false, isEvalSupported: false, useSystemFonts: true });
  const pdf = await loadingTask.promise;
  const total = Math.min(pdf.numPages, maxPages);
  let fullText = '';
  for (let i = 1; i <= total; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items.map((item) => item.str).join(' ');
    fullText += `\n--- Page ${i} ---\n${pageText}`;
  }
  return { text: fullText, totalPages: pdf.numPages };
}

for (const f of files) {
  try {
    console.log(`\nParsing: ${f.path}`);
    const { text, totalPages } = await extractText(f.path);
    writeFileSync(f.out, text, 'utf8');
    console.log(`OK - ${totalPages} total pages, saved ${text.length} chars to ${f.out}`);
  } catch (e) {
    console.error(`ERR ${f.path}: ${e.message}`);
  }
}
