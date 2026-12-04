/**
 * 格式化 DICOM PN（Person Name）字符串。
 * 依次检查 Alphabetic / Ideographic / Phonetic 三组（以 `=` 分隔），
 * 返回第一个非空分量，兼容 `=孙业德=` 这类英文段为空、中文在第二段的 DICOM 姓名。
 */
export function formatPersonName(value: string | null | undefined): string {
  if (!value) return '';
  for (const group of value.split('=')) {
    const formatted = group
      .split('^')
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ');
    if (formatted) return formatted;
  }
  return '';
}
