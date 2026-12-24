import 'server-only';
import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';
import { TEMPLATE_FIELDS, type TemplateData } from '@/lib/template-fields';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const templatePath = (orgId: string) => `${orgId}/uchwala.docx`;

const isField = (tag: string) => Object.hasOwn(TEMPLATE_FIELDS, tag);

/** Fills the template. A missing value leaves an empty place, never the word "undefined". */
export function fillTemplate(template: Buffer, data: Partial<TemplateData>): Buffer {
  const doc = new Docxtemplater(new PizZip(template), { linebreaks: true, paragraphLoop: true, nullGetter: () => '' });
  doc.render(data);
  return doc.toBuffer();
}

/** Why the file can't be a template, in words for the admin; null when it works. */
export function templateProblem(file: Buffer): string | null {
  const unknown = new Set<string>();
  try {
    const zip = new PizZip(file);
    if (!zip.file('word/document.xml')) return 'To nie jest dokument Worda (.docx).';
    const doc = new Docxtemplater(zip, {
      linebreaks: true, paragraphLoop: true,
      parser: (tag) => ({ get: () => { if (!isField(tag)) unknown.add(tag); return 'x'; } }),
    });
    doc.render({});
  } catch (e) {
    const errors = (e as { properties?: { errors?: { properties?: { xtag?: string; context?: string } }[] } }).properties?.errors;
    if (!errors?.length) return 'To nie jest dokument Worda (.docx) albo plik jest uszkodzony.';
    const near = errors.map((x) => x.properties?.xtag ?? x.properties?.context).filter(Boolean).slice(0, 3).map((t) => `„${t}”`);
    return `Sprawdź nawiasy { } w szablonie${near.length ? `, przy: ${near.join(', ')}` : ''}.`;
  }
  if (unknown.size) return `Nieznane pola: ${[...unknown].slice(0, 5).map((t) => `{${t}}`).join(', ')}.`;
  return null;
}

/** Used until the organisation uploads its own; also the example to start from. */
export function defaultTemplate(): Buffer {
  const p = (text: string, { align = 'left', bold = false, after = 240 } = {}) =>
    `<w:p><w:pPr><w:spacing w:after="${after}" w:line="300" w:lineRule="auto"/><w:jc w:val="${align}"/></w:pPr>` +
    `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${bold ? '<w:b/>' : ''}<w:sz w:val="24"/><w:lang w:val="pl-PL"/></w:rPr>` +
    `<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    p('{sygnatura}', { align: 'center', bold: true, after: 0 }) +
    p('{organ}', { align: 'center', bold: true, after: 0 }) +
    p('z dnia {data} r.', { align: 'center' }) +
    p('w sprawie {tytul}', { align: 'center', bold: true }) +
    p('{podstawa_prawna}') +
    p('{tresc}', { after: 720 }) +
    p('{podpis}', { align: 'right' }) +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>');
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function docxResponse(body: Buffer, name: string) {
  const safe = `${name.replace(/[\\/:*?"<>|\r\n]+/g, '-')}.docx`;
  return new Response(new Uint8Array(body), {
    headers: {
      'Content-Type': DOCX_MIME,
      'Content-Disposition': `attachment; filename="uchwala.docx"; filename*=UTF-8''${encodeURIComponent(safe)}`,
      'Cache-Control': 'private, no-store',
    },
  });
}
