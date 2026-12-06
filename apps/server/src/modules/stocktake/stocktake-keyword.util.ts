export function splitStocktakeKeywords(keyword?: string) {
  return [...new Set(keyword?.split(/[\s,，、;；|｜]+/).filter(Boolean))];
}

export function stocktakeTextMatch(column: string) {
  return `LOCATE(LOWER(?), LOWER(${column})) > 0`;
}
