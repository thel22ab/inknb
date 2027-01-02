import type { MapBounds, MapPoint } from "./map-layout";

const bendCost = 60;
const cornerRadius = 10;
const searchMargin = 260;
const largestGrid = 40000;
export const sharedTrack = 24;

export function blocked(points: readonly MapPoint[], box: MapBounds): boolean {
  return points.slice(1).some((end, index) => {
    const start = points[index];
    return (
      Math.max(start.x, end.x) > box.left + 1 &&
      Math.min(start.x, end.x) < box.right - 1 &&
      Math.max(start.y, end.y) > box.top + 1 &&
      Math.min(start.y, end.y) < box.bottom - 1
    );
  });
}

export function encounter(
  first: readonly MapPoint[],
  second: readonly MapPoint[],
): { crosses: boolean; shared: number } {
  let crosses = false;
  let shared = 0;
  for (let index = 1; index < first.length; index += 1)
    for (let other = 1; other < second.length; other += 1) {
      const [a, b, c, d] = [first[index - 1], first[index], second[other - 1], second[other]];
      const flat = Math.abs(a.y - b.y) < 0.5;
      const otherFlat = Math.abs(c.y - d.y) < 0.5;
      if (flat !== otherFlat) {
        const [across, down] = flat ? [[a, b], [c, d]] : [[c, d], [a, b]];
        const x = down[0].x;
        const y = across[0].y;
        crosses ||=
          x > Math.min(across[0].x, across[1].x) &&
          x < Math.max(across[0].x, across[1].x) &&
          y > Math.min(down[0].y, down[1].y) &&
          y < Math.max(down[0].y, down[1].y);
        continue;
      }
      const axis = flat ? "x" : "y";
      const distance = flat ? Math.abs(a.y - c.y) : Math.abs(a.x - c.x);
      if (distance > 2) continue;
      shared += Math.max(
        0,
        Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis])) -
          Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis])),
      );
    }
  return { crosses, shared };
}

interface Visit {
  state: number;
  estimate: number;
}

function push(queue: Visit[], visit: Visit): void {
  let index = queue.push(visit) - 1;
  while (index) {
    const parent = (index - 1) >> 1;
    if (queue[parent].estimate <= visit.estimate) break;
    queue[index] = queue[parent];
    index = parent;
  }
  queue[index] = visit;
}

function pop(queue: Visit[]): Visit {
  const top = queue[0];
  const last = queue.pop()!;
  if (!queue.length) return top;
  let index = 0;
  for (;;) {
    let child = index * 2 + 1;
    if (child >= queue.length) break;
    if (child + 1 < queue.length && queue[child + 1].estimate < queue[child].estimate) child += 1;
    if (queue[child].estimate >= last.estimate) break;
    queue[index] = queue[child];
    index = child;
  }
  queue[index] = last;
  return top;
}

function lines(values: number[]): number[] {
  return [...new Set(values)].sort((first, second) => first - second);
}

function search(
  from: MapPoint,
  to: MapPoint,
  obstacles: readonly MapBounds[],
  margin: number,
): MapPoint[] | null {
  const area = {
    left: Math.min(from.x, to.x) - margin,
    right: Math.max(from.x, to.x) + margin,
    top: Math.min(from.y, to.y) - margin,
    bottom: Math.max(from.y, to.y) + margin,
  };
  const near = obstacles.filter(
    (box) =>
      box.left < area.right &&
      box.right > area.left &&
      box.top < area.bottom &&
      box.bottom > area.top,
  );
  const columns = lines([from.x, to.x, area.left, area.right, ...near.flatMap((box) => [box.left, box.right])]);
  const rows = lines([from.y, to.y, area.top, area.bottom, ...near.flatMap((box) => [box.top, box.bottom])]);
  const width = columns.length;
  if (width * rows.length > largestGrid) return null;
  const closedAcross = new Uint8Array(width * rows.length);
  const closedDown = new Uint8Array(width * rows.length);
  const column = new Map(columns.map((value, index) => [value, index]));
  const row = new Map(rows.map((value, index) => [value, index]));
  for (const box of near) {
    const left = column.get(box.left)!;
    const right = column.get(box.right)!;
    const top = row.get(box.top)!;
    const bottom = row.get(box.bottom)!;
    for (let y = top + 1; y < bottom; y += 1)
      for (let x = left; x < right; x += 1) closedAcross[y * width + x] = 1;
    for (let x = left + 1; x < right; x += 1)
      for (let y = top; y < bottom; y += 1) closedDown[y * width + x] = 1;
  }
  const start = row.get(from.y)! * width + column.get(from.x)!;
  const goal = row.get(to.y)! * width + column.get(to.x)!;
  const cost = new Float64Array(width * rows.length * 2).fill(Infinity);
  const previous = new Int32Array(width * rows.length * 2).fill(-1);
  const queue: Visit[] = [];
  for (const axis of [0, 1]) {
    cost[start * 2 + axis] = 0;
    push(queue, { state: start * 2 + axis, estimate: 0 });
  }
  while (queue.length) {
    const { state } = pop(queue);
    const cell = state >> 1;
    if (cell === goal) {
      const route: MapPoint[] = [];
      for (let current = state; current >= 0; current = previous[current]) {
        const index = current >> 1;
        route.unshift({ x: columns[index % width], y: rows[Math.floor(index / width)] });
      }
      return route;
    }
    const x = cell % width;
    const y = Math.floor(cell / width);
    const steps = [
      x + 1 < width && !closedAcross[cell] ? [cell + 1, 0] : null,
      x > 0 && !closedAcross[cell - 1] ? [cell - 1, 0] : null,
      y + 1 < rows.length && !closedDown[cell] ? [cell + width, 1] : null,
      y > 0 && !closedDown[cell - width] ? [cell - width, 1] : null,
    ];
    for (const step of steps) {
      if (!step) continue;
      const [next, axis] = step;
      const nextX = columns[next % width];
      const nextY = rows[Math.floor(next / width)];
      const total =
        cost[state] +
        Math.abs(nextX - columns[x]) +
        Math.abs(nextY - rows[y]) +
        (axis === state % 2 ? 0 : bendCost);
      const nextState = next * 2 + axis;
      if (total >= cost[nextState]) continue;
      cost[nextState] = total;
      previous[nextState] = state;
      push(queue, {
        state: nextState,
        estimate: total + Math.abs(to.x - nextX) + Math.abs(to.y - nextY),
      });
    }
  }
  return null;
}

export function corners(route: readonly MapPoint[]): MapPoint[] {
  const points = route.filter((point, index) => {
    const before = route[index - 1];
    return !before || Math.hypot(before.x - point.x, before.y - point.y) >= 0.5;
  });
  if (points.length < 2) return [route[0], route.at(-1)!];
  return points.filter((point, index) => {
    const before = points[index - 1];
    const after = points[index + 1];
    if (!before || !after) return true;
    return !(
      (before.x === point.x && point.x === after.x) ||
      (before.y === point.y && point.y === after.y)
    );
  });
}

export function routeAround(
  start: MapPoint,
  leaving: MapPoint,
  end: MapPoint,
  arriving: MapPoint,
  cards: readonly MapBounds[],
  clearance: number,
): MapPoint[] | null {
  const obstacles = cards.map((card) => ({
    left: card.left - clearance,
    right: card.right + clearance,
    top: card.top - clearance,
    bottom: card.bottom + clearance,
  }));
  const route =
    search(leaving, arriving, obstacles, searchMargin) ??
    search(leaving, arriving, obstacles, searchMargin * 4);
  return route && corners([start, ...route, end]);
}

export function roundedPath(points: readonly MapPoint[]): string {
  let path = `M${points[0].x},${points[0].y}`;
  for (let index = 1; index < points.length - 1; index += 1) {
    const corner = points[index];
    const toward = (other: MapPoint) => {
      const length = Math.hypot(other.x - corner.x, other.y - corner.y);
      const distance = Math.min(cornerRadius, length / 2);
      return length
        ? {
            x: corner.x + ((other.x - corner.x) / length) * distance,
            y: corner.y + ((other.y - corner.y) / length) * distance,
          }
        : corner;
    };
    const enter = toward(points[index - 1]);
    const leave = toward(points[index + 1]);
    path += `L${enter.x},${enter.y}Q${corner.x},${corner.y} ${leave.x},${leave.y}`;
  }
  const last = points.at(-1)!;
  return `${path}L${last.x},${last.y}`;
}
