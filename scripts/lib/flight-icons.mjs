// The moving line icons of flight scenes. An icon is a function of the seconds since it appeared and returns its lines,
// each { points, light, width }, in a box from -1 to 1 with y upwards. A line can be drawn in part, so every icon draws
// itself first and moves afterwards. Without imports, so that the browser can load it.

const TURN = 2 * Math.PI;
const wave = (seconds, period, shift = 0) => 0.5 + 0.5 * Math.sin((seconds / period + shift) * TURN);
const loop = (seconds, period) => (((seconds / period) % 1) + 1) % 1;
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

const arc = (x, y, radius, from = 0, to = 1, tall = radius) => {
  const count = Math.max(6, Math.round(36 * Math.abs(to - from)));
  return Array.from({ length: count + 1 }, (_, index) => {
    const angle = (from + ((to - from) * index) / count) * TURN;
    return [x + radius * Math.cos(angle), y + tall * Math.sin(angle)];
  });
};
const box = (x, y, width, height, radius) => {
  const [right, top] = [x + width, y + height];
  return [...arc(right - radius, top - radius, radius, 0.25, 0), ...arc(right - radius, y + radius, radius, 0, -0.25),
    ...arc(x + radius, y + radius, radius, -0.25, -0.5), ...arc(x + radius, top - radius, radius, -0.5, -0.75), [right - radius, top]];
};
const star = (x, y, radius, turn = 0) => Array.from({ length: 11 }, (_, index) => {
  const angle = (0.25 + index / 10 + turn) * TURN;
  const reach = index % 2 ? radius * 0.45 : radius;
  return [x + reach * Math.cos(angle), y + reach * Math.sin(angle)];
});
const dot = (x, y, light = 1.3, width = 2.6) => ({ points: [[x, y], [x + 0.001, y]], light, width });
const draw = (points, light = 1, width = 1) => ({ points, light, width });
const moved = (lines, dx, dy, scale = 1, turn = 0) => {
  const [c, s] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
  return lines.map((line) => ({ ...line, points: line.points.map(([x, y]) => [dx + x * c - y * s, dy + x * s + y * c]) }));
};
const person = (x, y, size, light = 1) => [draw(arc(x, y + size * 0.42, size * 0.3), light), draw(arc(x, y - size * 0.62, size * 0.56, 0.5, 0, size * 0.52), light)];
const envelope = (x, y, width, height, light = 1) => [draw(box(x - width / 2, y - height / 2, width, height, 0.07), light),
  draw([[x - width / 2 + 0.05, y + height / 2 - 0.05], [x, y - height * 0.06], [x + width / 2 - 0.05, y + height / 2 - 0.05]], light)];
const plane = () => [draw([[-0.82, 0.12], [0.86, 0.72], [0.3, -0.76], [-0.08, -0.18], [-0.82, 0.12]]), draw([[0.86, 0.72], [-0.08, -0.18], [-0.16, -0.68], [0.1, -0.36]], 0.85)];
const beat = (x, height = 0.55) => [[x - 0.12, 0], [x - 0.05, height], [x + 0.05, -height * 0.55], [x + 0.12, 0]];

export const ICONS = {
  lens(s) {
    const spin = loop(s, 5);
    return [draw(arc(-0.14, 0.16, 0.62)), draw([[0.31, -0.29], [0.82, -0.8]], 1.1, 2.4), draw(arc(-0.14, 0.16, 0.46, spin, spin + 0.2), 1.5, 1.2),
      ...moved([draw(star(0, 0, 0.2, 0))], -0.14, 0.16, 1 + 0.18 * wave(s, 1.8), s * 0.35), dot(0.31 - 0.45, 0.62, 0.6 + 0.6 * wave(s, 1.3), 1.6)];
  },
  plane(s) {
    const lift = 0.07 * Math.sin((s * TURN) / 2.6);
    const trail = [0, 1, 2].map((row) => {
      const at = loop(s + row * 0.37, 1.1);
      const [x, y] = [-0.55 - row * 0.1 - at * 0.35, -0.42 - row * 0.2 - at * 0.13];
      return draw([[x, y], [x - 0.24, y - 0.09]], 0.9 * (1 - at) * smooth(at * 5));
    });
    return [...moved(plane(), 0.08, 0.06 + lift, 0.86, 0.05 * Math.sin((s * TURN) / 3.4)), ...trail];
  },
  guard(s) {
    const turn = loop(s, 6);
    return [...envelope(0, 0, 0.84, 0.58), draw(arc(0, 0, 0.72, turn, turn + 0.34), 1.1), draw(arc(0, 0, 0.72, turn + 0.5, turn + 0.84), 1.1),
      draw(arc(0, 0, 0.9, -turn * 1.5, -turn * 1.5 + 0.22), 0.7), draw(arc(0, 0, 0.9, -turn * 1.5 + 0.5, -turn * 1.5 + 0.72), 0.7),
      dot(0.72 * Math.cos((turn + 0.34) * TURN), 0.72 * Math.sin((turn + 0.34) * TURN)), dot(0.72 * Math.cos((turn + 0.84) * TURN), 0.72 * Math.sin((turn + 0.84) * TURN))];
  },
  seats(s) {
    const heads = [-0.52, 0, 0.52].map((x, index) => person(x, 0.36 + (index === 1 ? 0.14 : 0) + 0.03 * Math.sin((s / 2.4 + index / 3) * TURN), 0.52, 0.8 + 0.4 * wave(s, 2.4, index / 3))).flat();
    return [...heads, draw([[0, -0.28], [0, -0.82]]), draw([[0, -0.28], [-0.36, -0.16], [-0.86, -0.24], [-0.86, -0.76], [-0.36, -0.7], [0, -0.82]]),
      draw([[0, -0.28], [0.36, -0.16], [0.86, -0.24], [0.86, -0.76], [0.36, -0.7], [0, -0.82]]), draw([[-0.66, -0.4], [-0.2, -0.38]], 0.6), draw([[0.2, -0.38], [0.66, -0.4]], 0.6)];
  },
  pulse(s) {
    const at = loop(s, 2.6) * 2 - 1;
    const line = [[-0.74, 0], [-0.4, 0], ...beat(-0.22, 0.42), [0.05, 0], ...beat(0.26, 0.42), [0.74, 0]];
    const near = line.reduce((best, point, index) => (Math.abs(point[0] - at * 0.74) < Math.abs(line[best][0] - at * 0.74) ? index : best), 0);
    return [draw(arc(0, 0, 0.86, 0.25, 1.25)), draw(line, 1.1, 1.3), dot(line[near][0], line[near][1], 1.8, 3), draw(arc(0, 0, 0.86, loop(s, 4), loop(s, 4) + 0.12), 1.8, 1.4)];
  },
  customer(s) {
    return [...person(-0.16, 0.02, 1.02), ...moved([draw(star(0, 0, 0.3), 1.2)], 0.6, 0.55, 0.9 + 0.2 * wave(s, 1.5), 0.25 * Math.sin((s * TURN) / 3))];
  },
  list(s) {
    const rows = Array.from({ length: 6 }, (_, index) => {
      const y = ((((index / 6 + s / 5) % 1) + 1) % 1) * 1.5 - 0.75;
      const light = smooth((0.62 - Math.abs(y)) / 0.18);
      return light > 0.02 ? [dot(-0.36, y, light, 1.8), draw([[-0.18, y], [index % 2 ? 0.38 : 0.24, y]], light)] : [];
    });
    return [draw(box(-0.62, -0.82, 1.24, 1.64, 0.14)), ...rows.flat()];
  },
  check(s) {
    const turn = loop(s, 3.4);
    const again = Math.min(1, loop(Math.max(0, s - 0.6), 3.4) * 5);
    const line = [[-0.34, 0.02], [-0.08, -0.26], [0.4, 0.3]];
    const part = again < 0.35 ? [line[0], [line[0][0] + (line[1][0] - line[0][0]) * (again / 0.35), line[0][1] + (line[1][1] - line[0][1]) * (again / 0.35)]]
      : [line[0], line[1], [line[1][0] + (line[2][0] - line[1][0]) * ((again - 0.35) / 0.65), line[1][1] + (line[2][1] - line[1][1]) * ((again - 0.35) / 0.65)]];
    return [draw(arc(0, 0, 0.8, 0.25, 1.25)), draw(part, 1.3, 1.7), draw(arc(0, 0, 0.62, -turn, -turn - 0.18), 0.8)];
  },
  people(s) {
    const rise = (index) => 0.04 * Math.sin((s / 2.2 + index / 3) * TURN);
    return [...person(-0.56, -0.12 + rise(0), 0.72, 0.75), ...person(0.56, -0.12 + rise(1), 0.72, 0.75), ...person(0, 0.12 + rise(2), 0.98, 1.2)];
  },
  draft(s) {
    const at = loop(s, 3) * 3;
    const rows = [0.34, 0.04, -0.26].map((y, index) => ({ y, share: smooth(at * 1.15 - index) }));
    const now = rows.findLast((row) => row.share > 0) ?? rows[0];
    const [px, py] = [-0.42 + 0.72 * now.share, now.y];
    return [draw([[0.3, 0.82], [-0.64, 0.82], [-0.64, -0.82], [0.6, -0.82], [0.6, 0.5], [0.3, 0.82]]), ...rows.filter((row) => row.share > 0.02).map(({ y, share }) => draw([[-0.42, y], [-0.42 + 0.72 * share, y]], 0.9)),
      draw([[px, py], [px + 0.1, py + 0.24], [px + 0.46, py + 0.62], [px + 0.6, py + 0.48], [px + 0.23, py + 0.1], [px, py]], 1.3)];
  },
  approve(s) {
    const press = Math.exp(-6 * loop(s, 2.8));
    const ring = loop(s, 2.8);
    return [...moved([draw(box(-0.56, -0.56, 1.12, 1.12, 0.26)), draw([[-0.28, 0.02], [-0.06, -0.22], [0.32, 0.24]], 1.3, 1.8)], 0, 0, 1 - 0.1 * press),
      draw(box(-0.6 - ring * 0.32, -0.6 - ring * 0.32, 1.2 + ring * 0.64, 1.2 + ring * 0.64, 0.3 + ring * 0.2), 0.9 * (1 - ring) ** 2)];
  },
  send(s) {
    const at = loop(s, 3.2);
    const turn = arc(0, -0.02, 0.78, 0.62 + at, 0.62 + at + 0.55);
    return [...moved(plane(), 0, 0.03 * Math.sin(s * 2.4), 0.56), draw(turn, 0.9), dot(turn.at(-1)[0], turn.at(-1)[1], 1.5, 2.6), dot(turn[0][0], turn[0][1], 0.8, 1.6)];
  },
  reply(s) {
    return [draw([[-0.2, -0.42], [-0.46, -0.82], [-0.5, -0.42], ...arc(-0.56, -0.18, 0.24, -0.25, -0.5), ...arc(-0.56, 0.48, 0.24, 0.5, 0.25), ...arc(0.56, 0.48, 0.24, 0.25, 0), ...arc(0.56, -0.18, 0.24, 0, -0.25), [-0.2, -0.42]]),
      ...moved([draw(star(0, 0, 0.34), 1.3, 1.2)], 0, 0.15, 0.85 + 0.25 * wave(s, 1.4), 0.2 * Math.sin((s * TURN) / 2.8))];
  },
  watch(s) {
    const look = 0.2 * Math.sin((s * TURN) / 3.2);
    const lid = Array.from({ length: 25 }, (_, index) => [-0.9 + (1.8 * index) / 24, 0.56 * Math.sin((Math.PI * index) / 24)]);
    return [draw(lid), draw(lid.map(([x, y]) => [x, -y])), draw(arc(look, 0, 0.34), 1.1), dot(look, 0, 1.6, 3.6), draw(arc(look, 0, 0.2, loop(s, 2), loop(s, 2) + 0.3), 0.8)];
  },
  slower(s) {
    const down = smooth(Math.min(1, s / 1.8)) * 0.24 + 0.02 * Math.sin((s * TURN) / 1.7);
    const angle = (0.12 + down) * TURN;
    const ticks = Array.from({ length: 7 }, (_, index) => { const a = (index / 12) * TURN; return draw([[0.62 * Math.cos(a), -0.3 + 0.62 * Math.sin(a)], [0.74 * Math.cos(a), -0.3 + 0.74 * Math.sin(a)]], 0.7); });
    return [draw(arc(0, -0.3, 0.9, 0.5, 0)), ...ticks, draw([[0, -0.3], [0.6 * Math.cos(angle), -0.3 + 0.6 * Math.sin(angle)]], 1.3, 1.8), draw(arc(0, -0.3, 0.1), 1.2), draw([[-0.9, -0.3], [-0.9, -0.42]], 0.8), draw([[0.9, -0.3], [0.9, -0.42]], 0.8)];
  },
  reserve(s) {
    const ready = wave(s, 2);
    return [...envelope(0.2, 0.3, 1.16, 0.78, 0.45 + 0.9 * ready), draw(box(-0.82, -0.72, 1.16, 0.78, 0.07), 1.1), draw([[-0.77, 0.01], [-0.24, -0.36], [0.29, 0.01]], 1.1), draw(arc(0.7, -0.5, 0.18), 0.8), dot(0.7, -0.5, 0.5 + 1.2 * ready, 2.6)];
  },
  stop(s) {
    const eight = (radius) => Array.from({ length: 9 }, (_, index) => { const a = (index / 8 + 1 / 16) * TURN; return [radius * Math.cos(a), radius * Math.sin(a)]; });
    const ring = loop(s, 2.4);
    return [draw(eight(0.74)), draw([[-0.34, 0], [0.34, 0]], 1.4, 3.2), draw(eight(0.76 + 0.24 * ring), 0.9 * (1 - ring) ** 2)];
  },
  seat(s) {
    const light = 0.7 + 0.6 * wave(s, 2.2);
    return [draw(box(-0.42, 0.02, 0.84, 0.82, 0.2)), draw(box(-0.6, -0.3, 1.2, 0.26, 0.11), 1.1), draw([[-0.46, -0.3], [-0.54, -0.84]]), draw([[0.46, -0.3], [0.54, -0.84]]), draw([[-0.2, 0.24], [-0.2, 0.62]], light * 0.7), draw([[0, 0.24], [0, 0.62]], light), draw([[0.2, 0.24], [0.2, 0.62]], light * 0.7)];
  },
  book(s) {
    const turn = loop(s, 2.8);
    const angle = Math.PI * smooth(turn * 1.5);
    const [x, lift] = [0.84 * Math.cos(angle), 0.34 * Math.sin(angle)];
    const page = [[0, 0.44], [x * 0.5, 0.56 + lift * 0.9], [x, 0.46 + lift], [x, -0.52 + lift], [x * 0.5, -0.44 + lift * 0.9], [0, -0.58]];
    const half = (side) => [[0, 0.44], [side * 0.4, 0.58], [side * 0.88, 0.5], [side * 0.88, -0.52], [side * 0.4, -0.44], [0, -0.58]];
    return [draw([[0, 0.44], [0, -0.58]]), draw(half(-1)), draw(half(1)), draw(page, 0.9 * Math.sin(Math.PI * Math.min(1, turn * 1.5)))];
  },
  team(s) {
    const low = [-0.62, 0, 0.62];
    const flow = loop(s, 1.7);
    return [draw(arc(0, 0.5, 0.27, 0.25, 1.25), 1.2), ...low.map((x) => draw([[0, 0.23], [x, -0.34]], 0.7)), ...low.map((x) => draw(arc(x, -0.52, 0.18, 0.25, 1.25))),
      ...low.map((x, index) => { const t = (flow + index / 3) % 1; return dot(x * (1 - t), -0.34 + 0.57 * t, 1.4 * Math.sin(Math.PI * t), 2.2); }), dot(0, 0.5, 0.8 + 0.6 * wave(s, 1.7), 2.6)];
  },
  rhythm(s) {
    const shift = loop(s, 1.5) * 0.6;
    const line = [];
    for (let index = -3; index < 4; index += 1) line.push(...beat(index * 0.6 - shift));
    const inside = [[-0.92, 0], ...line.filter(([x]) => Math.abs(x) < 0.9), [0.92, 0]];
    return [draw(inside, 1.1, 1.3), draw([[-0.8, -0.62], [0.8, -0.62]], 0.4), ...[-0.6, 0, 0.6].map((x) => dot(x, -0.62, 0.5 + wave(s, 1.5, x), 2))];
  },
  silence(s) {
    const at = loop(s, 3) * 0.9;
    return [draw([[-0.92, 0], ...beat(-0.66), ...beat(-0.3), [-0.05, 0]], 1.1, 1.3), ...Array.from({ length: 5 }, (_, index) => draw([[0.06 + index * 0.19, 0], [0.15 + index * 0.19, 0]], 0.55)),
      draw(arc(0.42, 0, 0.16 + 0.14 * wave(s, 2.2)), 0.8 * (1 - wave(s, 2.2))), dot(0.02 + at, 0, 1.2 * (1 - at), 2.2)];
  },
  tell(s) {
    const swing = 0.26 * Math.sin((s * TURN) / 0.9) * (0.35 + 0.65 * smooth(1 - loop(s, 2.6) * 1.4));
    const bell = [draw([[-0.62, -0.42], [-0.46, -0.24], ...arc(0, 0.2, 0.44, 0.5, 0), [0.46, -0.24], [0.62, -0.42], [-0.62, -0.42]]), draw([[0, 0.64], [0, 0.8]]), draw(arc(0, -0.5, 0.15, 0.5, 1), 1.1)];
    const ring = loop(s, 1.3);
    return [...moved(bell, 0, 0, 0.9, swing), draw(arc(0, 0.1, 0.72 + 0.2 * ring, -0.06, 0.08), 1 - ring), draw(arc(0, 0.1, 0.72 + 0.2 * ring, 0.42, 0.56), 1 - ring)];
  },
  call(s) {
    const shake = 0.07 * Math.sin((s * TURN) / 0.16) * smooth(1 - loop(s, 2) * 2.2);
    const phone = [draw([[-0.72, 0.5], [-0.44, 0.76], [-0.18, 0.42], [-0.34, 0.2], [-0.02, -0.26], [0.26, -0.34], [0.54, -0.12], [0.72, -0.44], [0.42, -0.72], [-0.02, -0.62], [-0.5, -0.12], [-0.76, 0.26], [-0.72, 0.5]], 1.1)];
    const rings = [0.28, 0.5, 0.72].map((radius, index) => draw(arc(0.06, 0.08, radius, 0.02, 0.23), 1.2 * wave(s, 1.1, -index * 0.2)));
    return [...moved(phone, -0.06, -0.06, 0.95, shake), ...rings];
  },
};
