/**
 * Line-by-line comparison of two documents, for showing them side by side.
 */

type Op = { kind: "same" | "del" | "ins"; a: number; b: number };

/** Beyond this many differences the middle is simply shown as replaced. */
const MAX_DISTANCE = 4000;

/** Shortest edit script turning `a` into `b` (Myers). */
function script<T>(a: readonly T[], b: readonly T[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const ops: Op[] = [];
  for (let i = 0; i < start; i++) ops.push({ kind: "same", a: i, b: i });
  ops.push(...middle(a, b, start, endA, start, endB));
  for (let i = 0; endA + i < a.length; i++) ops.push({ kind: "same", a: endA + i, b: endB + i });
  return ops;
}

function middle<T>(a: readonly T[], b: readonly T[], a0: number, a1: number, b0: number, b1: number): Op[] {
  const n = a1 - a0;
  const m = b1 - b0;
  const replaced = (): Op[] => {
    const ops: Op[] = [];
    for (let i = 0; i < n; i++) ops.push({ kind: "del", a: a0 + i, b: b0 });
    for (let j = 0; j < m; j++) ops.push({ kind: "ins", a: a1, b: b0 + j });
    return ops;
  };
  if (n === 0 || m === 0) return replaced();

  const max = Math.min(n + m, MAX_DISTANCE);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  // trace[d] holds diagonals -d-1..d+1 as they were before step d.
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return replaced();

  const back: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d];
    const at = (k: number) => prev[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      back.push({ kind: "same", a: a0 + x, b: b0 + y });
    }
    if (x === prevX) {
      y--;
      back.push({ kind: "ins", a: a0 + x, b: b0 + y });
    } else {
      x--;
      back.push({ kind: "del", a: a0 + x, b: b0 + y });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    back.push({ kind: "same", a: a0 + x, b: b0 + y });
  }
  return back.reverse();
}

export interface Segment {
  text: string;
  /** Whether this part differs from the line on the other side. */
  changed: boolean;
}

export interface DiffLine {
  /** Line number in its document, from 1. */
  no: number;
  segments: Segment[];
}

export interface DiffRow {
  kind: "same" | "changed" | "removed" | "added";
  left: DiffLine | null;
  right: DiffLine | null;
}

/** A document's lines; a final line break does not make an extra, empty line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function segmentsOf(chars: string[], changedAt: boolean[]): Segment[] {
  const segments: Segment[] = [];
  chars.forEach((char, i) => {
    const last = segments[segments.length - 1];
    if (last && last.changed === changedAt[i]) last.text += char;
    else segments.push({ text: char, changed: changedAt[i] });
  });
  return segments;
}

/** Mark what differs between two lines shown opposite each other. */
export function diffWithinLine(left: string, right: string): [Segment[], Segment[]] {
  const a = Array.from(left);
  const b = Array.from(right);
  const ops = script(a, b);
  const common = ops.filter((op) => op.kind === "same").length;
  // Lines with little in common read better marked as a whole.
  if (common * 3 < Math.max(a.length, b.length)) {
    return [
      left === "" ? [] : [{ text: left, changed: true }],
      right === "" ? [] : [{ text: right, changed: true }],
    ];
  }
  const changedA = a.map(() => true);
  const changedB = b.map(() => true);
  for (const op of ops) {
    if (op.kind === "same") {
      changedA[op.a] = false;
      changedB[op.b] = false;
    }
  }
  return [segmentsOf(a, changedA), segmentsOf(b, changedB)];
}

const plain = (text: string): Segment[] => (text === "" ? [] : [{ text, changed: false }]);
const whole = (text: string): Segment[] => (text === "" ? [] : [{ text, changed: true }]);

/** The rows of a side-by-side comparison of two documents. */
export function diffLines(leftText: string, rightText: string): DiffRow[] {
  const a = splitLines(leftText);
  const b = splitLines(rightText);
  const ops = script(a, b);
  const rows: DiffRow[] = [];
  let i = 0;
  while (i < ops.length) {
    const op = ops[i];
    if (op.kind === "same") {
      rows.push({
        kind: "same",
        left: { no: op.a + 1, segments: plain(a[op.a]) },
        right: { no: op.b + 1, segments: plain(b[op.b]) },
      });
      i++;
      continue;
    }
    // A run of lines taken out and put in: pair them up as changed lines.
    const removed: number[] = [];
    const added: number[] = [];
    while (i < ops.length && ops[i].kind !== "same") {
      if (ops[i].kind === "del") removed.push(ops[i].a);
      else added.push(ops[i].b);
      i++;
    }
    const paired = Math.min(removed.length, added.length);
    for (let p = 0; p < paired; p++) {
      const [l, r] = diffWithinLine(a[removed[p]], b[added[p]]);
      rows.push({
        kind: "changed",
        left: { no: removed[p] + 1, segments: l },
        right: { no: added[p] + 1, segments: r },
      });
    }
    for (const at of removed.slice(paired)) {
      rows.push({ kind: "removed", left: { no: at + 1, segments: whole(a[at]) }, right: null });
    }
    for (const at of added.slice(paired)) {
      rows.push({ kind: "added", left: null, right: { no: at + 1, segments: whole(b[at]) } });
    }
  }
  return rows;
}

/** Index of the first row of each run of differing rows. */
export function changeStarts(rows: readonly DiffRow[]): number[] {
  const starts: number[] = [];
  rows.forEach((row, i) => {
    if (row.kind !== "same" && (i === 0 || rows[i - 1].kind === "same")) starts.push(i);
  });
  return starts;
}

export interface DiffSummary {
  /** Places where the documents differ. */
  places: number;
  changed: number;
  /** Lines only the left document has. */
  removed: number;
  /** Lines only the right document has. */
  added: number;
}

export function summarize(rows: readonly DiffRow[]): DiffSummary {
  const count = (kind: DiffRow["kind"]) => rows.filter((row) => row.kind === kind).length;
  return {
    places: changeStarts(rows).length,
    changed: count("changed"),
    removed: count("removed"),
    added: count("added"),
  };
}
