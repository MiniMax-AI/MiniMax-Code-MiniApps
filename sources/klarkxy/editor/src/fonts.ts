export type FontOption = { id: string; label: string; stack: string };

export const FONTS: FontOption[] = [
  { id: 'georgia', label: 'Georgia', stack: 'Georgia, "Source Han Serif SC", "Songti SC", serif' },
  { id: 'sourcehan', label: '思源宋体', stack: '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", serif' },
  { id: 'songti', label: '宋体', stack: '"Songti SC", "SimSun", serif' },
  { id: 'kaiti', label: '楷体', stack: '"KaiTi", "Kaiti SC", "STKaiti", serif' },
  { id: 'yahei', label: '微软雅黑', stack: '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif' },
  { id: 'segoe', label: 'Segoe UI', stack: '"Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif' },
  { id: 'dengxian', label: '等线', stack: '"DengXian", "Microsoft YaHei", sans-serif' },
  { id: 'inter', label: 'Inter', stack: 'Inter, "Segoe UI", "PingFang SC", sans-serif' },
  { id: 'mono', label: '等宽', stack: '"Cascadia Code", "JetBrains Mono", Consolas, monospace' },
];

export function fontStack(id: string, custom: string) {
  if (id === 'custom') return custom.trim() || 'Georgia, serif';
  return FONTS.find((font) => font.id === id)?.stack ?? FONTS[0].stack;
}
