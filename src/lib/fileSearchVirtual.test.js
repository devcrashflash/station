import test from "node:test";
import assert from "node:assert/strict";
import { fileSearchVirtualLayout, fileSearchVirtualIndex, fileSearchVirtualSegments } from "./fileSearchVirtual.js";

const group = (directory, count) => ({ directory, entries: Array.from({ length: count }, (_, index) => ({ path: `${directory}/${index}`, name: `${index}` })) });
const rows = segments => segments.flat().filter(segment => segment.entry);

test("large result lists mount only the visible range and buffer while reserving every row's height", () => {
  const layout = fileSearchVirtualLayout([group("/files", 10000)], new Set());
  const segments = fileSearchVirtualSegments(layout, 64000, 64640);
  assert.ok(rows(segments).length <= 32);
  assert.ok(rows(segments)[0].rowIndex > 980);
  const total = segments[0].reduce((height, segment) => height + (segment.entry ? 64 : segment.height), 0);
  assert.equal(total, 640000);
  assert.equal(layout.height, 640044);
});

test("binary search handles row boundaries, empty lists, and coordinates outside the list", () => {
  const offsets = [0, 10, 30, 60];
  assert.equal(fileSearchVirtualIndex(offsets, -5), 0);
  assert.equal(fileSearchVirtualIndex(offsets, 0), 0);
  assert.equal(fileSearchVirtualIndex(offsets, 10), 1);
  assert.equal(fileSearchVirtualIndex(offsets, 59), 2);
  assert.equal(fileSearchVirtualIndex(offsets, 60), 3);
  assert.equal(fileSearchVirtualIndex(offsets, 100), 3);
  assert.equal(fileSearchVirtualIndex([0], 10), 0);
  assert.deepEqual(fileSearchVirtualSegments(fileSearchVirtualLayout([], new Set()), 0, 500), []);
});

test("measured headers and wrapped rows replace estimates without losing reserved space", () => {
  const layout = fileSearchVirtualLayout([group("/files", 3)], new Set(), new Map([
    ["header:0:/files", 50], ["row:/files/0", 80], ["row:/files/1", 120],
  ]));
  assert.deepEqual(layout.offsets, [0, 50, 130, 250, 314]);
  const segments = fileSearchVirtualSegments(layout, 150, 200, [], 0);
  assert.deepEqual(segments[0].map(segment => segment.entry ? segment.entry.path : segment.height), [80, "/files/1", 64]);
});

test("collapsed groups retain their header but no row space or pinned rows", () => {
  const layout = fileSearchVirtualLayout([group("/first", 100), group("/second", 10)], new Set(["/first"]));
  assert.equal(layout.height, 44 + 44 + 640);
  const segments = fileSearchVirtualSegments(layout, 0, 300, ["/first/90"]);
  assert.deepEqual(segments[0], []);
  assert.ok(rows(segments).every(row => row.groupIndex === 1));
});

test("interaction-pinned rows create separate spacer ranges and retain original indices", () => {
  const layout = fileSearchVirtualLayout([group("/files", 10000)], new Set());
  const segments = fileSearchVirtualSegments(layout, 0, 300, ["/files/9000", "/files/9000", "/missing"]);
  const mounted = rows(segments);
  assert.equal(mounted.filter(row => row.rowIndex === 9000).length, 1);
  assert.ok(mounted.length < 30);
  assert.ok(segments[0].filter(segment => !segment.entry).length >= 2);
});

test("offscreen groups contain only spacers, including when filters precede the list", () => {
  const layout = fileSearchVirtualLayout([group("/first", 100), group("/second", 100)], new Set());
  assert.equal(rows(fileSearchVirtualSegments(layout, -1000, -100)).length, 0);
  const segments = fileSearchVirtualSegments(layout, 0, 300);
  assert.deepEqual(segments[1], [{ key: "space:end", height: 6400 }]);
  assert.equal(rows(fileSearchVirtualSegments(layout, 20000, 21000)).length, 0);
});
