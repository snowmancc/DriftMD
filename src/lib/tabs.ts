/** `list` with the item at `from` moved so that it ends up at index `to`. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return list;
  const target = Math.max(0, Math.min(to, list.length - 1));
  if (target === from) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}

/**
 * Where a dragged tab should go, given the pointer's x and the tabs' current
 * boxes (in order). The tab only trades places once the pointer is past the
 * middle of a neighbour, so tabs of different widths do not flip back and forth.
 */
export function dropIndex(x: number, boxes: { left: number; right: number }[], from: number): number {
  let index = from;
  while (index + 1 < boxes.length && x > (boxes[index + 1].left + boxes[index + 1].right) / 2) index += 1;
  while (index === from && index > 0 && x < (boxes[index - 1].left + boxes[index - 1].right) / 2) index -= 1;
  if (index < from) {
    while (index > 0 && x < (boxes[index - 1].left + boxes[index - 1].right) / 2) index -= 1;
  }
  return index;
}
