/** Mounted only on the batch screen; other FarmPro print layouts remain landscape. */
export const QR_BATCH_PRINT_STYLE = `
@page { size: A4 portrait; margin: 10mm; }
@media print {
  html, body, #root, #root > div { min-height: 0 !important; margin: 0 !important; }
  .qr-batch-print { max-width: none !important; width: 100% !important; margin: 0 !important; padding: 0 !important; }
  .qr-batch-sheet { display: grid !important; grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 3mm !important; width: 190mm !important; max-width: 100% !important; margin: 0 auto !important;
    padding: 0 !important; break-after: page; page-break-after: always; }
  .qr-batch-sheet:last-child { break-after: auto; page-break-after: auto; }
  .qr-batch-label { box-sizing: border-box; height: 86mm !important; min-height: 0 !important;
    padding: 2.5mm !important; margin: 0 !important; border: 0.3mm solid #333 !important; box-shadow: none !important;
    background: #fff !important; color: #000 !important; break-inside: avoid; page-break-inside: avoid;
    display: flex !important; flex-direction: column !important; align-items: center !important; justify-content: center !important; gap: 1mm !important; }
  .qr-batch-brand { font-size: 11pt !important; line-height: 1.15 !important; }
  .qr-batch-name { font-size: 13pt !important; line-height: 1.16 !important; overflow-wrap: anywhere; }
  .qr-batch-name-long { font-size: 9pt !important; }
  .qr-batch-svg { width: 54mm !important; height: 54mm !important; flex-shrink: 0 !important; max-width: 100% !important; }
  .qr-batch-caption { font-size: 8pt !important; line-height: 1.1 !important; }
}
`;
