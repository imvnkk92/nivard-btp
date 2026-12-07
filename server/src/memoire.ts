/**
 * Mémoire technique : assemblé UNIQUEMENT à partir des données validées de l'entreprise
 * (profil, références validées, paramètres) et des pièces du dossier (avec citations).
 * Rien n'est inventé : une rubrique vide est rendue « [À COMPLÉTER : …] ».
 * Sorties : Word (.docx, modifiable) et PDF.
 */
import { Document, Packer, Paragraph, HeadingLevel, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType } from 'docx';
import { createDoc, heading, paragraph, drawTable, finalize, CONTENT_W, PAGE, COLORS, dateFr, eur, type Company } from './pdf/base.js';

type R = Record<string, any>;
export interface MemoireInput { company: Company; profile: R; references: R[]; tender: R; analysis: R | null; constraints: { text: string; source: string }[]; checklist: { label: string; source: string | null }[]; specific: string }
interface Section { title: string; body: string | null; placeholder: string }

export function buildSections(m: MemoireInput): { sections: Section[]; missing: string[] } {
  const c = m.company, p = m.profile;
  const identity = [c.legal_name, c.legal_form ? `Forme : ${c.legal_form}${c.share_capital ? ` au capital de ${c.share_capital}` : ''}` : '', c.siret ? `SIRET : ${c.siret}` : '',
    [c.address_line1, c.postal_code, c.city].filter(Boolean).join(' '), c.insurer_name ? `Assurance décennale : ${c.insurer_name}${c.insurance_policy ? `, contrat n° ${c.insurance_policy}` : ''}` : ''].filter(Boolean).join('\n');
  const understanding = [
    m.tender.title ? `Objet : ${m.tender.title}` : '',
    m.analysis?.execution_delay?.value ? `Délai d'exécution indiqué : ${m.analysis.execution_delay.value} (RC p.${m.analysis.execution_delay.page})` : '',
    ...m.constraints.map((x) => `• ${x.text} (${x.source})`),
    m.specific,
  ].filter(Boolean).join('\n');
  const S = (title: string, body: string | null | undefined, placeholder: string): Section => ({ title, body: body && body.trim() ? body.trim() : null, placeholder });
  const sections = [
    S('1. Présentation de l\'entreprise', [p.presentation, identity].filter((x) => x && String(x).trim()).join('\n\n'), 'présentation de l\'entreprise (Profil > Présentation)'),
    S('2. Moyens humains', [p.workforce ? `Effectifs : ${p.workforce}` : '', p.human_means].filter(Boolean).join('\n'), 'effectifs et moyens humains réels (Profil)'),
    S('3. Moyens matériels', p.equipment, 'matériel détenu ou loué (Profil)'),
    S('4. Qualifications et certifications', [p.qualifications, p.certifications].filter((x) => x && String(x).trim()).join('\n'), 'qualifications détenues — n\'indiquer que celles dont l\'entreprise dispose'),
    S('5. Références de travaux', m.references.length ? m.references.map((r) => `• ${r.title}${r.client ? ` – ${r.client}` : ''}${r.location ? ` (${r.location})` : ''}${r.year ? `, ${r.year}` : ''}${r.amount_ht ? `, ${eur(r.amount_ht)} HT` : ''}${r.description ? `\n  ${r.description}` : ''}`).join('\n') : null, 'références validées (Profil > Références)'),
    S('6. Compréhension du projet et contraintes', understanding, 'analyse du site et des contraintes (pièces du dossier)'),
    S('7. Méthodologie d\'exécution', p.methodology, 'méthodologie adaptée à ce chantier'),
    S('8. Organisation du chantier', p.site_organisation, 'organisation, encadrement, horaires, approvisionnements'),
    S('9. Planning prévisionnel', null, 'planning détaillé par phase (à joindre ou détailler)'),
    S('10. Sécurité', p.safety, 'mesures de sécurité (PPSPS, EPI, balisage…)'),
    S('11. Propreté du chantier et gestion des déchets', p.cleanliness_waste, 'tri, évacuation, bordereaux de suivi des déchets'),
    S('12. Autocontrôles et traçabilité', p.self_checks, 'points d\'autocontrôle et fiches de contrôle'),
    S('13. Interfaces avec le maître d\'ouvrage et le maître d\'œuvre', p.interfaces, 'réunions, comptes rendus, interlocuteur unique'),
    S('14. DOE et réception', p.doe_reception, 'contenu du DOE et déroulement de la réception'),
  ];
  return { sections, missing: sections.filter((s) => !s.body).map((s) => s.title) };
}

export async function memoireDocx(m: MemoireInput): Promise<Buffer> {
  const { sections } = buildSections(m);
  const para = (text: string, opts: { bold?: boolean; color?: string; size?: number } = {}) => text.split('\n').map((line) => new Paragraph({ children: [new TextRun({ text: line, bold: opts.bold, color: opts.color, size: opts.size ?? 21 })], spacing: { after: 80 } }));
  const children: (Paragraph | Table)[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: 'MÉMOIRE TECHNIQUE', bold: true })], alignment: AlignmentType.CENTER }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: m.tender.title ?? '', size: 26 })], spacing: { after: 120 } }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: [m.tender.buyer, m.tender.reference ? `Réf. ${m.tender.reference}` : ''].filter(Boolean).join(' – '), size: 22 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${m.company.legal_name ?? ''} – ${dateFr(new Date())}`, size: 22 })], spacing: { after: 400 } }),
  ];
  for (const s of sections) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: s.title })], spacing: { before: 240, after: 120 } }));
    children.push(...(s.body ? para(s.body) : para(`[À COMPLÉTER : ${s.placeholder}]`, { bold: true, color: 'C0392B' })));
  }
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: '15. Tableau de conformité aux pièces du dossier' })], spacing: { before: 240, after: 120 } }));
  children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
    new TableRow({ children: ['Exigence', 'Source', 'Réponse NIVARD'].map((h) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: h, bold: true })] })] })) }),
    ...m.checklist.map((x) => new TableRow({ children: [x.label, x.source ?? '—', ''].map((t) => new TableCell({ children: [new Paragraph(t)] })) })),
  ] }));
  return Buffer.from(await Packer.toBuffer(new Document({ creator: 'NIVARD BTP Gestion', title: `Mémoire technique – ${m.tender.title}`, sections: [{ children }] })));
}

export async function memoirePdf(m: MemoireInput): Promise<Buffer> {
  const { sections } = buildSections(m);
  const doc = createDoc({ title: `Mémoire technique – ${m.tender.title}` });
  doc.font('B').fontSize(22).fillColor(COLORS.brand).text('MÉMOIRE TECHNIQUE', PAGE.left, 220, { width: CONTENT_W, align: 'center' });
  doc.moveDown(1).font('R').fontSize(13).fillColor(COLORS.ink).text(m.tender.title ?? '', { width: CONTENT_W, align: 'center' });
  doc.moveDown(0.5).fontSize(11).text([m.tender.buyer, m.tender.reference ? `Réf. ${m.tender.reference}` : ''].filter(Boolean).join(' – '), { width: CONTENT_W, align: 'center' });
  doc.moveDown(2).fontSize(11).text(`${m.company.legal_name ?? ''} – ${dateFr(new Date())}`, { width: CONTENT_W, align: 'center' });
  doc.addPage();
  for (const s of sections) {
    heading(doc, s.title);
    if (s.body) paragraph(doc, s.body, { size: 9.5 });
    else paragraph(doc, `[À COMPLÉTER : ${s.placeholder}]`, { size: 9.5, color: '#c0392b' });
  }
  heading(doc, '15. Tableau de conformité aux pièces du dossier');
  drawTable(doc, [{ key: 'l', label: 'Exigence', width: CONTENT_W - 200 }, { key: 's', label: 'Source', width: 80 }, { key: 'r', label: 'Réponse NIVARD', width: 120 }],
    m.checklist.map((x) => ({ cells: { l: x.label, s: x.source ?? '—', r: '' } })));
  return finalize(doc, m.company);
}
