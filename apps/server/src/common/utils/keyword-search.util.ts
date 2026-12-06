export function splitSearchKeywords(keyword?: string) {
  return [...new Set(keyword?.split(/[\s,，、;；|｜]+/).filter(Boolean))];
}

/** 对绑定参数做大小写不敏感的字面包含匹配。列和占位符均由查询代码提供。 */
export function keywordContainsSql(column: string, parameter = '?') {
  return `LOCATE(LOWER(${parameter}), LOWER(${column})) > 0`;
}
