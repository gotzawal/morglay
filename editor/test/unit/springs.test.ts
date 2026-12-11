import { describe, expect, it } from 'vitest';
import { colliderReach, pushOut, REST_SIDE, restOn, springRest, springStep, WIND_PUSH, windAt, type V3 } from '../../src/core/rigMotion';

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

describe('the wind on swinging bones', () => {
    it('is none without a speed, and grows as the speed squared, toward where it blows', () => {
        expect(windAt({ speed: 0, direction: 30, gust: 0.5 }, 3, [0.1, 1.5, 0])).toEqual([0, 0, 0]);
        const w = { speed: 4, direction: 90, gust: 0 };
        const a = windAt(w, 0, [0.02, 1.5, 0.01]), b = windAt({ ...w, speed: 8 }, 0, [0.02, 1.5, 0.01]);
        b.forEach((v, i) => expect(v).toBeCloseTo(4 * a[i], 9));
        // (90 degrees around +Y from +X: toward +z, as the clouds and the grass have it; the eddies come and go about it)
        const n = 4000, mean: V3 = [0, 0, 0];
        for (let i = 0; i < n; i++) windAt(w, i * 0.037, [0.03 * (i % 7), 1.5, 0]).forEach((v, k) => (mean[k] += v / n));
        const push = WIND_PUSH * 16;
        expect(Math.abs(mean[2] / push - 1)).toBeLessThan(0.05);
        expect(Math.abs(mean[0]) / push).toBeLessThan(0.05);
        expect(Math.abs(mean[1]) / push).toBeLessThan(0.05);
    });

    it('rises and falls in gusts, and pushes ends near each other alike, ends apart each their own way', () => {
        const spread = (gust: number) => {
            const xs = Array.from({ length: 600 }, (_, i) => windAt({ speed: 5, direction: 0, gust }, i * 0.1, [0, 1.5, 0])[0]);
            return Math.max(...xs) - Math.min(...xs);
        };
        expect(spread(1)).toBeGreaterThan(2 * spread(0));
        const w = { speed: 5, direction: 0, gust: 0.5 };
        const apart = (d: number) => {
            let sum = 0;
            for (let i = 0; i < 200; i++) {
                const p: V3 = [0.01 * i, 1.4, 0.2], q: V3 = [p[0], p[1] - d * 0.6, p[2] + d * 0.8];
                const a = windAt(w, i * 0.13, p), b = windAt(w, i * 0.13, q);
                sum += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
            }
            return sum / 200 / (WIND_PUSH * 25);
        };
        expect(apart(0.01)).toBeLessThan(0.1);
        expect(apart(0.4)).toBeGreaterThan(3 * apart(0.01));
    });

    it('leans a hanging bone downwind, a group that swings slower further, as far as the push against the pull', () => {
        const run = (period: number, air?: V3) => {
            const head: V3 = [0, 1, 0], restDir: V3 = [0, -1, 0], len = 0.05;
            const state = springRest(head, restDir, len);
            let dir: V3 = restDir;
            for (let i = 0; i < 900; i++) dir = springStep(state, head, restDir, len, { period, damping: 0.5, gravity: 0, drag: 0.3, limit: 80 }, 1 / 60, 1, undefined, air);
            return dir;
        };
        expect(run(0.7)).toEqual([0, -1, 0]);
        const air: V3 = [0.5, 0, 0];
        const soft = run(0.7, air), stiff = run(0.35, air);
        expect(stiff[0]).toBeGreaterThan(0);
        expect(soft[0]).toBeGreaterThan(stiff[0]);
        // (it stays where the push and the pull back to its pose point it together: tan(lean) = push * period^2 / (4 pi^2 length))
        const lean = Math.atan((0.5 * 0.7 * 0.7) / (4 * Math.PI * Math.PI * 0.05));
        expect(soft[0]).toBeCloseTo(Math.sin(lean), 3);
    });
});
