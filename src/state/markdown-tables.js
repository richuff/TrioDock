function inlineCodeRanges(node) {
  if (node.type === 'inlineCode' && node.position) return [node.position];
  return node.children?.flatMap(inlineCodeRanges) || [];
}

export function repairMarkdownTables() {
  const parser = this;
  return (tree, file) => {
    const text = String(file.value);
    tree.children = tree.children.map(node => {
      if (node.type !== 'paragraph' || !node.position) return node;
      const start = node.position.start.offset;
      const source = text.slice(start, node.position.end.offset);
      if (!/^ {0,3}\\?\|/.test(source) || !/\|[ \t]*:?-{3,}:?[ \t]*\|/.test(source)) return node;

      const code = inlineCodeRanges(node);
      const splitRows = source.replace(/(?<!\\)\|[ \t]+(?=\\?\|)/g, (boundary, offset) =>
        code.some(range => range.start.offset <= start + offset && start + offset < range.end.offset) ? boundary : '|\n');
      for (const candidate of new Set([source, splitRows])) {
        const normalized = candidate.replace(/^( {0,3})\\\|/gm, '$1|');
        if (normalized === source) continue;
        const [table, extra] = parser.parse(normalized).children;
        // Only recover an unambiguous table. A paragraph with pipes may be intentional.
        if (!extra && table?.type === 'table' && table.align.length >= 2 &&
            table.children.every(row => row.children.length === table.align.length)) return table;
      }
      return node;
    });
  };
}
