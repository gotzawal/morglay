import { describe, expect, it } from 'vitest';
import { length, outOfSolid, solidBounds, sub, type Solid, type V3 } from '../../src/core/rigMotion';

describe('a spring bone kept out of the scene\'s solids', () => {
    // A seat: a box 0.4 on a side standing on the ground.
    const seat: Solid = { kind: 'box', center: [0, 0.2, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], half: [0.2, 0.2, 0.2] };
    const radius = 0.01, len = 0.1;

    it('comes down onto a seat and lies along its top, its length kept, turned the way it leaned', () => {
        const head: V3 = [0, 0.45, 0];
        const end = outOfSolid(head, [0.03, 0.36, 0], len, seat, radius);
        expect(end[1]).toBeCloseTo(0.41, 9);
        expect(length(sub(end, head))).toBeCloseTo(len, 9);
        expect(end[0]).toBeGreaterThan(0.03);
        expect(end[2]).toBeCloseTo(0, 12);
    });

    it('coming straight down, goes toward the nearer edge', () => {
        const head: V3 = [0.05, 0.45, 0];
        const end = outOfSolid(head, [0.05, 0.35, 0], len, seat, radius);
        expect(end[1]).toBeCloseTo(0.41, 9);
        expect(end[0]).toBeGreaterThan(0.05);
        expect(length(sub(end, head))).toBeCloseTo(len, 9);
    });

    it('goes out by the face it came in by, not the nearest one', () => {
        // In by the side near the top: out by the side, though the top is nearer.
        const head: V3 = [0.3, 0.39, 0];
        const end = outOfSolid(head, [0.19, 0.39, 0], 0.11, seat, radius);
        expect(end[0]).toBeCloseTo(0.21, 9);
        expect(length(sub(end, head))).toBeCloseTo(0.11, 9);
    });

    it('is left as it is clear of the solid, or with its head inside it', () => {
        const tail: V3 = [0.3, 0.3, 0];
        expect(outOfSolid([0.3, 0.45, 0], tail, len, seat, radius)).toBe(tail);
        const inside: V3 = [0.05, 0.2, 0];
        expect(outOfSolid([0, 0.3, 0], inside, len, seat, radius)).toBe(inside);
    });

    it('is taken to the surface of a ball, a capsule and a cylinder, its length kept', () => {
        const head: V3 = [0.5, 0.5, 0], tail: V3 = [0.1, 0.2, 0], l = length(sub(tail, head));
        const ball: Solid = { kind: 'ball', center: [0, 0.2, 0], radius: 0.2 };
        const capsule: Solid = { kind: 'capsule', a: [0, 0, 0], b: [0, 1, 0], radius: 0.2 };
        const cylinder: Solid = { kind: 'cylinder', center: [0, 0, 0], axis: [0, 1, 0], half: 0.5, radius: 0.2 };
        const reach = (p: V3) => [length(sub(p, [0, 0.2, 0])), Math.hypot(p[0], p[2]), Math.hypot(p[0], p[2])];
        [ball, capsule, cylinder].forEach((s, i) => {
            const end = outOfSolid(head, tail, l, s, radius);
            expect(length(sub(end, head))).toBeCloseTo(l, 9);
            expect(reach(end)[i]).toBeGreaterThan(0.21 - 1e-3);
        });
    });

    it('is minded only within reach of its bounds', () => {
        expect(solidBounds({ kind: 'capsule', a: [0, 0, 0], b: [0, 1, 0], radius: 0.1 })).toEqual({ center: [0, 0.5, 0], radius: 0.6 });
        expect(solidBounds(seat).radius).toBeCloseTo(Math.sqrt(3) * 0.2, 12);
    });
});
