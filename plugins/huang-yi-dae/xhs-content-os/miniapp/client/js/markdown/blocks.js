export function splitMarkdownBlocks(markdown) {
  const text = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const blocks = [];
  let current = [];
  let fence = null;
  let blankCount = 0;
  let leadingBlankCount = 0;
  let separatorBefore = '';
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      current.push(line);
      continue;
    }
    if (fence) {
      current.push(line);
      continue;
    }
    if (!line.trim()) {
      if (current.length) {
        blocks.push({ raw: current.join('\n'), separatorBefore });
        current = [];
        separatorBefore = '';
        blankCount = 1;
      } else if (blocks.length === 0) {
        leadingBlankCount += 1;
      } else {
        blankCount += 1;
      }
      continue;
    }
    if (!current.length && blocks.length > 0) separatorBefore = '\n'.repeat(blankCount + 1);
    blankCount = 0;
    current.push(line);
  }
  if (current.length) blocks.push({ raw: current.join('\n'), separatorBefore });
  if (!blocks.length) blocks.push({ raw: '', separatorBefore: '' });
  return {
    blocks,
    leadingNewlines: blocks[0].raw ? '\n'.repeat(leadingBlankCount) : '',
    trailingNewlines: current.length ? '' : '\n'.repeat(blankCount),
  };
}

export function joinMarkdownBlocks(blocks, leadingNewlines, trailingNewlines) {
  const body = blocks.map((block, index) => `${index === 0 ? '' : block.separatorBefore}${block.raw}`).join('');
  return `${leadingNewlines || ''}${body}${trailingNewlines || ''}`;
}
