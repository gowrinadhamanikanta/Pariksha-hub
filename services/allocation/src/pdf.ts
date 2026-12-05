import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';

export async function renderAdmitCard(input: {
  name: string;
  rollNumber: string;
  examId: string;
  centreName: string;
  shiftCode: string;
  seatNo: number;
  photoKey: string;
  verifyUrl: string;
}): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  page.drawRectangle({ x: 0, y: 790, width: 595, height: 52, color: rgb(0.08, 0.27, 0.2) });
  page.drawText('ParikshaHub admit card', { x: 36, y: 810, size: 20, font: bold, color: rgb(1, 1, 1) });
  const rows: Array<[string, string]> = [
    ['Candidate', input.name],
    ['Roll number', input.rollNumber],
    ['Exam', input.examId],
    ['Centre', input.centreName],
    ['Shift', input.shiftCode],
    ['Seat', String(input.seatNo)],
    ['Photo on file', input.photoKey],
  ];
  rows.forEach(([label, value], index) => {
    const y = 740 - index * 42;
    page.drawText(label.toUpperCase(), { x: 36, y, size: 9, font, color: rgb(0.35, 0.32, 0.28) });
    page.drawText(value.slice(0, 64), { x: 36, y: y - 18, size: 14, font: bold, color: rgb(0.12, 0.1, 0.08) });
  });
  const png = await QRCode.toBuffer(input.verifyUrl, { type: 'png', width: 220, margin: 1 });
  const image = await pdf.embedPng(png);
  page.drawImage(image, { x: 380, y: 560, width: 170, height: 170 });
  page.drawText('Anyone can check this QR.', { x: 380, y: 540, size: 9, font, color: rgb(0.25, 0.22, 0.2) });
  page.drawText('A replaced card shows as invalid.', { x: 380, y: 526, size: 9, font, color: rgb(0.25, 0.22, 0.2) });
  return Buffer.from(await pdf.save());
}
