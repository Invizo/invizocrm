/** One CSV line. A cell a spreadsheet would run as a formula gets a quote in front; phone numbers stay as they are. */
export function csvLine(cells: readonly unknown[]): string {
  return cells
    .map((cell) => {
      let text = Array.isArray(cell) ? cell.join("; ") : String(cell ?? "");
      if (/^[=@\t\r]/.test(text) || (/^[+-]/.test(text) && !/^[+-]?[\d\s().]+$/.test(text))) text = `'${text}`;
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(",");
}
