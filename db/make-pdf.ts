// Builds small PDFs for the tests and the demo data, so no sample files need to be kept in the project.
type Note = { subtype: string; contents: string; title?: string; replyToFirst?: boolean };
type Page = { lines?: string[]; notes?: Note[] };

const esc = (s: string) => s.replace(/([\\()])/g, '\\$1').replace(/\\\\n/g, '\\n');

export function makePdf(pages: Page[], opts: { encrypted?: boolean } = {}): Buffer {
  const objects: string[] = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']; // 1 catalog, 2 pages, 3 font
  const add = (body: string) => objects.push(body);
  const kids: number[] = [];
  let firstNote = 0;
  for (const p of pages) {
    const text = ['BT /F1 12 Tf 14 TL 50 780 Td', ...(p.lines ?? []).map((l) => (l ? `(${esc(l)}) Tj T*` : 'T*')), 'ET'].join('\n');
    const content = add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    const annots = (p.notes ?? []).map((n) => {
      const ref = add(`<< /Type /Annot /Subtype /${n.subtype} /Rect [50 50 120 70] /QuadPoints [50 70 120 70 50 50 120 50] /Contents (${esc(n.contents)}) ${n.title ? `/T (${esc(n.title)})` : ''} ${n.replyToFirst ? `/IRT ${firstNote} 0 R` : ''} /DA (/F1 10 Tf) >>`);
      firstNote ||= ref;
      return `${ref} 0 R`;
    });
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R /Annots [${annots.join(' ')}] >>`));
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const junk = 'ab'.repeat(32);
  const encrypt = opts.encrypted ? add(`<< /Filter /Standard /V 1 /R 2 /O <${junk}> /U <${junk}> /P -44 >>`) : 0;
  let out = '%PDF-1.4\n';
  const at = objects.map((body, i) => { const pos = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return pos; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${encrypt ? `/Encrypt ${encrypt} 0 R /ID [<00> <00>]` : ''} >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
