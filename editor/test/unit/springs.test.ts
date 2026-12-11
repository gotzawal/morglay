import { describe, expect, it } from 'vitest';
import { colliderReach, pushOut, REST_SIDE, restOn, springRest, springStep, type V3 } from '../../src/core/rigMotion';

describe('a spring group that rests on what it hits', () => {
    const a: V3 = [0, 0, 0], b: V3 = [0, 1, 0], radius = 0.05;

    it('is left where its pose has it and kept from going in nearer', () => {
        // A bone's end posed inside the capsule: the collider reaches only as far as the pose stands from it.
        const posed: V3 = [0.03, 0.5, 0];
        const reach = colliderReach(radius, posed, a, b);
        expect(reach).toBeCloseTo(0.03, 12);
        expect(pushOut(posed, a, b, reach)).toBe(posed);
        // Swung in nearer, it is put back as near as its pose; swung away, it is left.
        expect(pushOut([0.01, 0.5, 0], a, b, reach)[0]).toBeCloseTo(0.03, 12);
        expect(pushOut([0.04, 0.5, 0.01], a, b, reach)).toEqual([0.04, 0.5, 0.01]);
    });

    it('keeps its own reach where the pose stands clear of it, or the group does not rest', () => {
        expect(colliderReach(radius, [0.2, 0.5, 0], a, b)).toBe(radius);
        expect(colliderReach(radius, null, a, b)).toBe(radius);
        // (past a capsule's end, from the end)
        expect(colliderReach(radius, [0, 1.02, 0], a, b)).toBeCloseTo(0.02, 12);
    });

    it('swings away from what it lies on, not into it', () => {
        // A bone lying along a capsule's side, its end 0.03 from the capsule's line, carried sideways with it through
        // air that holds it back: it lags behind the way it is carried.
        const group = { period: 0.6, damping: 0.3, gravity: 0, drag: 8, limit: 30 };
        const run = (way: 1 | -1, rests: boolean) => {
            const restDir: V3 = [0, -1, 0], len = 0.1;
            let head: V3 = [0.03, 0.6, 0];
            const state = springRest(head, restDir, len);
            let least = Infinity;
            for (let i = 0; i < 40; i++) {
                // (the capsule goes along: the limb carries the bone)
                head = [head[0] + way * 0.004, head[1], head[2]];
                const ca: V3 = [head[0] - 0.03, 0, 0], cb: V3 = [head[0] - 0.03, 1, 0];
                const posed: V3 = [head[0], head[1] - len, head[2]];
                const reach = colliderReach(radius, rests ? posed : null, ca, cb);
                const dir = springStep(state, head, restDir, len, group, 1 / 60, 1, rests ? (p) => pushOut(p, ca, cb, reach) : undefined);
                least = Math.min(least, head[0] + dir[0] * len - ca[0]);
            }
            return least;
        };
        // Carried toward +x (the capsule on its -x side comes after it), it would lag into the capsule: resting on it,
        // it stays as near as its pose has it.
        expect(run(1, false)).toBeLessThan(0.029);
        expect(run(1, true)).toBeGreaterThan(0.03 - 1e-9);
        // Carried toward -x it lags away from the capsule, resting on it or not.
        expect(run(-1, true)).toBeGreaterThan(0.03 - 1e-9);
    });

    it('does not slide round what it lies on; clear of it, it swings round it as far as it stands clear', () => {
        const close = (p: V3, q: V3) => p.forEach((v, i) => expect(v).toBeCloseTo(q[i], 12));
        // (the capsule up y; a bone's end posed 0.03 from its line toward +x, inside the capsule's 0.05: lying on the limb)
        const posed: V3 = [0.03, 0.5, 0];
        // Sideways round it (z) and no farther out: put back. Along it (y) and out from it (x): left.
        close(restOn([0.03, 0.5, 0.02], posed, a, b, radius), posed);
        close(restOn([0.03, 0.44, 0], posed, a, b, radius), [0.03, 0.44, 0]);
        close(restOn([0.06, 0.5, 0], posed, a, b, radius), [0.06, 0.5, 0]);
        // Swung out 0.02, it may be that share of it to the side, either way.
        close(restOn([0.05, 0.5, 0.03], posed, a, b, radius), [0.05, 0.5, 0.02 * REST_SIDE]);
        close(restOn([0.05, 0.47, -0.03], posed, a, b, radius), [0.05, 0.47, -0.02 * REST_SIDE]);
        close(restOn([0.05, 0.5, 0.004], posed, a, b, radius), [0.05, 0.5, 0.004]);
        // Posed 0.03 clear of the capsule: that far round it freely, and no farther.
        const clear: V3 = [0.08, 0.5, 0];
        close(restOn([0.08, 0.5, 0.02], clear, a, b, radius), [0.08, 0.5, 0.02]);
        close(restOn([0.08, 0.5, -0.07], clear, a, b, radius), [0.08, 0.5, -0.03]);
        // A ball has no way round it, nor has a capsule straight past its end.
        expect(restOn([0.03, 0.5, 0.02], posed, a, null, radius)).toEqual([0.03, 0.5, 0.02]);
        expect(restOn([0.01, 1.04, 0], [0, 1.04, 0], a, b, radius)).toEqual([0.01, 1.04, 0]);
    });

    it('is held from going sideways round a capsule it is posed inside, as the capsule is carried up', () => {
        // A capsule along x, a bone posed along its side (toward +z, 0.03 from its line, inside the capsule), carried
        // up with it through air that holds it back: left to itself it lags down, round the capsule.
        const group = { period: 0.6, damping: 0.3, gravity: 0, drag: 8, limit: 30 };
        const run = (held: boolean) => {
            const restDir: V3 = [1, 0, 0], len = 0.1;
            let head: V3 = [0.5, 0, 0.03];
            const state = springRest(head, restDir, len);
            let most = 0;
            for (let i = 0; i < 40; i++) {
                head = [head[0], head[1] + 0.004, head[2]];
                const ca: V3 = [0, head[1], 0], cb: V3 = [1, head[1], 0];
                const posed: V3 = [head[0] + len, head[1], head[2]];
                const reach = colliderReach(radius, posed, ca, cb);
                const dir = springStep(state, head, restDir, len, group, 1 / 60, 1, (p) => pushOut(held ? restOn(p, posed, ca, cb, radius) : p, ca, cb, reach));
                // (how far under its pose its end hangs)
                most = Math.max(most, -dir[1] * len);
            }
            return most;
        };
        expect(run(false)).toBeGreaterThan(0.01);
        expect(run(true)).toBeLessThan(1e-6);
    });
});
