/** The four academy destinations. Order is the required keyboard order. */
export declare const ROOM_IDS: readonly ['library', 'writing', 'tower', 'grove'];
export type RoomId = (typeof ROOM_IDS)[number];
export interface RoomInfo {
    id: RoomId;
    name: string;
    purpose: string;
}
export declare const ROOMS: readonly RoomInfo[];
