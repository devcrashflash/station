export const FILE_SEARCH_ROW_HEIGHT = 64;
export const FILE_SEARCH_HEADER_HEIGHT = 44;
export const FILE_SEARCH_OVERSCAN = 10;

export function fileSearchVirtualLayout(groups, collapsed, sizes = new Map()) {
  const items = [];
  const offsets = [0];
  const byKey = new Map();
  const sections = groups.map((group, groupIndex) => {
    const headerKey = `header:${groupIndex}:${group.directory}`;
    const append = (item, estimate) => {
      byKey.set(item.key, items.length);
      items.push(item);
      offsets.push(offsets.at(-1) + (sizes.get(item.key) || estimate));
    };
    append({ key: headerKey, groupIndex }, FILE_SEARCH_HEADER_HEIGHT);
    const start = offsets.at(-1);
    if (!collapsed.has(group.directory)) group.entries.forEach((entry, rowIndex) => {
      append({ key: `row:${entry.path}`, entry, rowIndex, groupIndex }, FILE_SEARCH_ROW_HEIGHT);
    });
    return { headerKey, start, end: offsets.at(-1) };
  });
  return { items, offsets, byKey, sections, height: offsets.at(-1) };
}

// First item whose bottom is below the requested coordinate.
export function fileSearchVirtualIndex(offsets, position) {
  let low = 0, high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1] <= position) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function fileSearchVirtualSegments(layout, top, bottom, pinned = [], overscan = FILE_SEARCH_OVERSCAN) {
  const indices = new Set();
  if (bottom > 0 && top < layout.height) {
    const first = Math.max(0, fileSearchVirtualIndex(layout.offsets, top) - overscan);
    const end = Math.min(layout.items.length, fileSearchVirtualIndex(layout.offsets, bottom) + overscan + 1);
    for (let index = first; index < end; index++) indices.add(index);
  }
  for (const path of pinned) {
    const index = layout.byKey.get(`row:${path}`);
    if (index != null) indices.add(index);
  }
  const rows = layout.sections.map(() => []);
  for (const index of [...indices].sort((a, b) => a - b)) {
    const item = layout.items[index];
    if (item.entry) rows[item.groupIndex].push({ ...item, index });
  }
  return layout.sections.map((section, groupIndex) => {
    const segments = [];
    let cursor = section.start;
    for (const row of rows[groupIndex]) {
      const top = layout.offsets[row.index];
      if (top > cursor) segments.push({ key: `space:${row.key}`, height: top - cursor });
      segments.push(row);
      cursor = layout.offsets[row.index + 1];
    }
    if (section.end > cursor) segments.push({ key: "space:end", height: section.end - cursor });
    return segments;
  });
}
