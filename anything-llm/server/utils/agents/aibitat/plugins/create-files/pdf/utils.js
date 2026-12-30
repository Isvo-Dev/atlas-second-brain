/**
 * Adds "Created with Atlas" to the bottom-right of each page of a PDF document.
 * @param {PDFDocument} pdfDoc - The pdf-lib PDFDocument instance
 * @param {Object} pdfLib - The pdf-lib module exports (rgb, StandardFonts)
 * @returns {Promise<void>}
 */
async function applyBranding(pdfDoc, { rgb, StandardFonts }) {
  const font = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  const text = "Created with Atlas";
  const fontSize = 9;
  const textWidth = font.widthOfTextAtSize(text, fontSize);
  const marginRight = 20;
  const marginBottom = 20;

  for (const page of pdfDoc.getPages()) {
    page.drawText(text, {
      x: page.getSize().width - marginRight - textWidth,
      y: marginBottom,
      size: fontSize,
      font,
      color: rgb(0.6, 0.6, 0.6),
    });
  }
}

module.exports = {
  applyBranding,
};
