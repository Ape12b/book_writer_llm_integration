import { ROOMS, type RoomId } from '@nocturne/domain';

export const SCENE_WIDTH = 1672;
export const SCENE_HEIGHT = 941;

/**
 * Normalized art-relative hit polygons. These mirror design/asset-manifest.json (a test enforces
 * equality) and are initial approximations that still need visual QA at several window sizes.
 */
export const ROOM_POLYGONS: Record<RoomId, readonly (readonly [number, number])[]> = {
  library: [[0.008, 0.68], [0.008, 0.49], [0.028, 0.4], [0.061, 0.37], [0.061, 0.23], [0.112, 0.23], [0.112, 0.35], [0.149, 0.22], [0.193, 0.37], [0.291, 0.48], [0.28, 0.68]],
  writing: [[0.3, 0.67], [0.3, 0.53], [0.35, 0.47], [0.39, 0.4], [0.39, 0.36], [0.42, 0.36], [0.445, 0.345], [0.52, 0.29], [0.55, 0.43], [0.625, 0.415], [0.685, 0.53], [0.67, 0.67]],
  tower: [[0.724, 0.45], [0.736, 0.34], [0.772, 0.34], [0.78, 0.245], [0.795, 0.225], [0.795, 0.19], [0.81, 0.14], [0.815, 0.066], [0.829, 0.14], [0.846, 0.153], [0.879, 0.157], [0.895, 0.19], [0.888, 0.27], [0.872, 0.28], [0.877, 0.34], [0.897, 0.307], [0.906, 0.36], [0.915, 0.43]],
  grove: [[0.756, 0.87], [0.766, 0.75], [0.789, 0.71], [0.801, 0.642], [0.822, 0.61], [0.85, 0.626], [0.875, 0.69], [0.879, 0.774], [0.907, 0.78], [0.915, 0.863]]
};

/** Where each role card sits, as fractions of the scene. Cards are noninteractive overlays. */
export const CARD_ANCHORS: Record<RoomId, { x: number; y: number }> = {
  // Top-centre of each card. Chosen beside each building (sky, lake or path) so it never hides its destination.
  library: { x: 0.16, y: 0.71 },
  writing: { x: 0.49, y: 0.71 },
  tower: { x: 0.6, y: 0.16 },
  grove: { x: 0.6, y: 0.7 }
};

export function polygonPoints(room: RoomId, scaleX = SCENE_WIDTH, scaleY = SCENE_HEIGHT): string {
  return ROOM_POLYGONS[room].map(([x, y]) => `${x * scaleX},${y * scaleY}`).join(' ');
}
export function clipPath(room: RoomId): string {
  return `polygon(${ROOM_POLYGONS[room].map(([x, y]) => `${x * 100}% ${y * 100}%`).join(',')})`;
}

export function pointInPolygon(x: number, y: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export const ROOM_ORDER = ROOMS.map((r) => r.id);