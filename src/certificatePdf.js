// Certificate PDF (pdfkit, pure JS — no browser, no Puppeteer).
// Arabic is drawn WORD BY WORD: each token is shaped with arabicPdf and
// placed at an explicit x position, in visual order (see arabicPdf.js —
// pdfkit reverses word order and eats spaces if a whole line goes through
// doc.text()). Latin runs (the verification code, numbers) are drawn with
// the built-in Helvetica font, which handles Latin correctly.
// compress: false so the verification code is searchable in the raw PDF.
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const { shapeWord, visualTokens, logicalWords } = require('./arabicPdf');

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const REGULAR = path.join(FONT_DIR, 'NotoNaskhArabic-Regular.ttf');
const BOLD = path.join(FONT_DIR, 'NotoNaskhArabic-Bold.ttf');

// The repo is pushed through GitHub's API, which accepts text files only,
// so the fonts ship as base64 text (.ttf.b64) and are decoded to .ttf on
// first use when the binary is missing (e.g. after a fresh clone).
function ensureFont(ttfPath) {
  if (fs.existsSync(ttfPath)) return;
  const b64Path = ttfPath + '.b64';
  if (!fs.existsSync(b64Path)) throw new Error('Missing font file: ' + ttfPath);
  fs.writeFileSync(ttfPath, Buffer.from(fs.readFileSync(b64Path, 'utf8'), 'base64'));
}
ensureFont(REGULAR);
ensureFont(BOLD);

const MONTHS_AR = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];
function formatDateAr(dateStr) {
  const [y, m, d] = (dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return dateStr || '';
  return `${d} ${MONTHS_AR[m - 1]} ${y}`;
}

function tokenWidth(doc, token) {
  return doc.widthOfString(token);
}

// Draw one line of logical text, right-aligned inside x..x+width.
function drawLine(doc, text, x, y, width, fontSize) {
  const tokens = visualTokens(text);
  if (!tokens.length) return y + fontSize * 1.5;
  const spaceW = doc.widthOfString(' ');
  const widths = tokens.map((t) => tokenWidth(doc, t));
  const total = widths.reduce((a, b) => a + b, 0) + spaceW * (tokens.length - 1);
  let curX = x + width - total;
  for (let i = 0; i < tokens.length; i++) {
    doc.text(tokens[i], curX, y, { lineBreak: false });
    curX += widths[i] + spaceW;
  }
  return y + fontSize * 1.5;
}

// Draw (possibly multi-line) logical text right-aligned in x..x+width.
function drawAr(doc, text, x, y, width, fontSize, bold = false) {
  doc.font(bold ? 'Arabic-Bold' : 'Arabic').fontSize(fontSize);
  const spaceW = doc.widthOfString(' ');
  const words = logicalWords(text);
  if (!words.length) return y + fontSize * 1.5;
  const lines = [];
  let line = [];
  let lineW = 0;
  for (const w of words) {
    const shaped = shapeWord(w);
    const wW = tokenWidth(doc, shaped);
    const add = line.length ? spaceW + wW : wW;
    if (line.length && lineW + add > width) {
      lines.push(line);
      line = [w];
      lineW = wW;
    } else {
      line.push(w);
      lineW += add;
    }
  }
  if (line.length) lines.push(line);
  for (const ln of lines) {
    y = drawLine(doc, ln.join(' '), x, y, width, fontSize);
  }
  return y;
}

// data: { studentName, courseTitle, code, issuedAt } — returns a Buffer.
function buildCertificatePdf(data) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', layout: 'landscape', margin: 50, compress: false,
      // The code in the info dict keeps it searchable as plain text in
      // the raw PDF (the drawn glyphs are hex-encoded by pdfkit).
      info: { Title: `Certificate ${data.code}`, Author: 'E-learning platform' },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.registerFont('Arabic', REGULAR);
    doc.registerFont('Arabic-Bold', BOLD);

    const W = doc.page.width - 100;
    const X = 50;
    let y = 60;

    // Double border: indigo outer, amber inner.
    doc.rect(30, 30, doc.page.width - 60, doc.page.height - 60).lineWidth(3).stroke('#4338CA');
    doc.rect(40, 40, doc.page.width - 80, doc.page.height - 80).lineWidth(1).stroke('#F59E0B');

    // Header.
    doc.fillColor('#4338CA');
    y = drawAr(doc, 'منصة تعليم إلكتروني', X, y, W, 14);
    doc.fillColor('#000000');
    y = drawAr(doc, 'شهادة إتمام دورة تدريبية', X, y + 10, W, 28, true);
    y += 10;
    doc.moveTo(X + 120, y).lineTo(X + W - 120, y).lineWidth(1).stroke('#0F766E');
    y += 24;

    // Body.
    doc.fillColor('#000000');
    y = drawAr(doc, 'تشهد المنصة بأن المتدرب', X, y, W, 14);
    y = drawAr(doc, data.studentName, X, y + 6, W, 24, true);
    y = drawAr(doc, 'قد أتم بنجاح الدورة التدريبية', X, y + 8, W, 14);
    y = drawAr(doc, data.courseTitle, X, y + 6, W, 20, true);
    y += 8;
    y = drawAr(doc, `بتاريخ ${formatDateAr((data.issuedAt || '').slice(0, 10))}`, X, y, W, 13);
    y += 20;

    // Verification code (Latin — Helvetica, centred).
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#4338CA');
    const codeW = doc.widthOfString(data.code);
    doc.text(data.code, X + (W - codeW) / 2, y, { lineBreak: false });
    y += 20;
    doc.fillColor('#000000');
    y = drawAr(doc, 'كود التحقق من الشهادة', X, y, W, 11);
    y += 10;
    y = drawAr(doc, 'يمكن التحقق من صحة هذه الشهادة من خلال كود التحقق أعلاه', X, y, W, 10);

    doc.end();
  });
}

module.exports = { buildCertificatePdf };
