import { describe, expect, it } from 'vitest';
import { checkMgl, readMgl, type MglPoseShape } from '../../src/core/mgl';
import { mglExportInput } from '../../src/core/mglEditor';
import { motionFromMgl } from '../../src/core/mglMotion';
import { joinGlb, writeMgl } from '../../src/core/mglWrite';
import { Motion } from '../../src/core/model';
import { axisAngle, normalize, poseKeyWeights, poseWay, qinv, qmul, rotate, type PoseKeys, type Quat, type V3 } from '../../src/core/rigMotion';
import { META, model } from './fixtures/mglModel';

const close = (a: readonly number[], b: readonly number[], digits = 6) => {
    expect(a.length).toBe(b.length);
    a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
};

// Ways all round a joint: the six of the axes, in the eight triangles they make (corners round outward).
const X: V3 = [1, 0, 0], Y: V3 = [0, 1, 0], Z: V3 = [0, 0, 1];
const AROUND: PoseKeys = {
    kind: 'swing',
    axis: X,
    ways: [X, Y, Z, [-1, 0, 0], [0, -1, 0], [0, 0, -1]],
    faces: [[0, 1, 2], [1, 3, 2], [3, 4, 2], [4, 0, 2], [1, 0, 5], [3, 1, 5], [4, 3, 5], [0, 4, 5]],
    angles: [],
};

describe('pose shapes: the weighing', () => {
    it('gives a way its own key all, and splits a way between keys by how near it points', () => {
        close(poseKeyWeights(AROUND, Y), [0, 1, 0, 0, 0, 0]);
        close(poseKeyWeights(AROUND, [0, 0, -2]), [0, 0, 0, 0, 0, 1]);
        // Half way round from one to the next: half each.
        close(poseKeyWeights(AROUND, normalize([1, 1, 0])), [0.5, 0.5, 0, 0, 0, 0]);
        // Inside a triangle: its three corners, adding up to all of it.
        const w = poseKeyWeights(AROUND, normalize([1, 2, 3]));
        expect(w[3] + w[4] + w[5]).toBe(0);
        expect(w[0] + w[1] + w[2]).toBeCloseTo(1, 9);
        expect(w[2]).toBeGreaterThan(w[1]);
        expect(w[1]).toBeGreaterThan(w[0]);
    });

    it('changes the weights little for a little turn (nowhere a jump)', () => {
        const at = (deg: number) => poseKeyWeights(AROUND, rotate(axisAngle(normalize([0.3, 0.2, 1]), (deg * Math.PI) / 180), normalize([1, 0.4, 0.1])));
        let last = at(0);
        for (let k = 1; k <= 360; k++) {
            const now = at(k);
            expect(Math.max(...now.map((v, i) => Math.abs(v - last[i])))).toBeLessThan(0.05);
            last = now;
        }
    });

    it('weighs a bend between the two angles it falls between, an end alone past it', () => {
        const bend: PoseKeys = { kind: 'bend', axis: X, ways: [], faces: [], angles: [0, 60, 120] };
        close(poseKeyWeights(bend, X), [1, 0, 0]);
        close(poseKeyWeights(bend, rotate(axisAngle(Z, (30 * Math.PI) / 180), X)), [0.5, 0.5, 0]);
        close(poseKeyWeights(bend, rotate(axisAngle(Y, (90 * Math.PI) / 180), X)), [0, 0.5, 0.5]);
        close(poseKeyWeights(bend, [-1, 0, 0]), [0, 0, 1]);
    });

    it("reads a bone's way as the bone it is told against sees it, whatever that one does", () => {
        // `from` rests turned; the chain under it rests turned too; then both turn.
        const fromRest = qmul(axisAngle(Y, 0.9), axisAngle(Z, -0.4)), chainRest = axisAngle(normalize([1, 2, 0]), 0.7);
        const axis = normalize([0.2, -1, 0.1]);
        const fromNow = qmul(axisAngle(normalize([1, 1, 1]), 1.3), fromRest), chainPose = qmul(chainRest, axisAngle(X, 0.8));
        // The bone's turn from rest less the turn `from` made, both in the model's axes.
        const turned = (now: Quat, rest: Quat) => qmul(now, qinv(rest));
        const boneRest = qmul(fromRest, chainRest), boneNow = qmul(fromNow, chainPose);
        const want = rotate(qmul(qinv(turned(fromNow, fromRest)), turned(boneNow, boneRest)), axis);
        close(poseWay(axis, fromRest, chainRest, chainPose), want, 9);
        // At rest it points its way at rest.
        close(poseWay(axis, fromRest, chainRest, chainRest), axis, 9);
    });
});

describe('pose shapes from the file', () => {
    it("come in with the bones and meshes by name, the ways in the model's axes", () => {
        const { json, bin } = readMgl(model());
        // The skeleton hangs under a node turned 90° about Y: the file's ways are the scene's.
        json.nodes.push({ name: 'Armature', rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], children: [0] });
        json.scenes[0].nodes = [json.nodes.length - 1, json.nodes.length - 2];
        const written = readMgl(writeMgl({ glb: joinGlb(json, bin), character: { meta: META } }).glb);
        const body = written.json.nodes.findIndex((n: any) => n.name === 'Body'), hand = written.json.nodes.findIndex((n: any) => n.name === 'LeftHand');
        const shape: MglPoseShape = {
            bone: 'leftUpperArm', from: 'spine', kind: 'swing', axis: [1, 0, 0],
            ways: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], faces: [[0, 1, 2]],
            binds: [[], [{ node: body, index: 0 }], [{ node: body, index: 1 }]],
            moves: [[], [{ node: hand, shift: [0.01, 0.02, 0.03] }], []],
        };
        const motion = motionFromMgl(written.json, { ...written.character!, poseShapes: [shape] }, null);
        expect(motion.notes).toEqual([]);
        expect(motion.poseShapes).toHaveLength(1);
        const p = motion.poseShapes[0];
        expect([p.bone, p.from, p.kind]).toEqual(['LeftArm', 'Spine', 'swing']);
        // 90° about Y taken back: the scene's x is the model's z.
        close(p.axis, [0, 0, 1]);
        close(p.ways[2], [-1, 0, 0]);
        expect(p.binds).toEqual([[], [{ mesh: 'Body', index: 0 }], [{ mesh: 'Body', index: 1 }]]);
        // A key's moves name their bones; a shift is in the bone's parent's axes, the same in the file and the editor.
        expect(p.moves).toEqual([[], [{ bone: 'LeftHand', shift: [0.01, 0.02, 0.03] }], []]);
        // The editor's motion keeps them.
        expect(Motion.parse({ poseShapes: motion.poseShapes }).poseShapes).toEqual(motion.poseShapes);
        // One whose bone is no humanoid bone is left out, with a note.
        const bad = motionFromMgl(written.json, { ...written.character!, poseShapes: [{ ...shape, bone: 'leftThumbProximal' }] }, null);
        expect(bad.poseShapes).toEqual([]);
        expect(bad.notes.join('\n')).toMatch(/pose shapes 0: no humanoid bone leftThumbProximal/);
    });

    it("are checked: a key's moves one list a key, each of a node that is there by three numbers", () => {
        const { json } = readMgl(writeMgl({ glb: model(), character: { meta: META } }).glb);
        const body = json.nodes.findIndex((n: any) => n.name === 'Body'), hand = json.nodes.findIndex((n: any) => n.name === 'LeftHand');
        const shape = (moves: unknown): MglPoseShape => ({ bone: 'leftUpperArm', from: 'spine', kind: 'bend', axis: [1, 0, 0], angles: [0, 90], binds: [[], [{ node: body, index: 0 }]], moves } as MglPoseShape);
        const errors = (moves: unknown) => {
            json.extensions.MGL_character.poseShapes = [shape(moves)];
            return checkMgl(json).errors.filter((e) => e.startsWith('poseShapes') && /move/.test(e));
        };
        expect(errors([[], [{ node: hand, shift: [0, 0.01, 0] }]])).toEqual([]);
        expect(errors([[{ node: hand, shift: [0, 0.01, 0] }]])).toEqual(['poseShapes[0]: moves must be one list a key']);
        expect(errors([[], [{ node: 999, shift: [0, 0, 0] }]])).toEqual(['poseShapes[0]: a move of node 999, which does not exist']);
        expect(errors([[], [{ node: hand, shift: [0, Number.NaN, 0] }]])).toEqual(["poseShapes[0]: a move's shift must be three numbers"]);
    });

    it('go out as the file had them, less those on parts left out of it', () => {
        const body = readMgl(model()).json.nodes.findIndex((n: any) => n.name === 'Body');
        const shape: MglPoseShape = { bone: 'leftUpperArm', from: 'spine', kind: 'bend', axis: [1, 0, 0], angles: [0, 90], binds: [[], [{ node: body, index: 0 }]] };
        const glb = writeMgl({ glb: model(), character: { meta: META, poseShapes: [shape] } }).glb;
        expect(readMgl(glb).character!.poseShapes).toEqual([shape]);
        const out = (parts: Record<string, { visible: boolean }>) =>
            mglExportInput({ glb, name: 'Test', model: { asset: 'a_model', materials: {}, parts } as any, motion: Motion.parse({}), images: new Map() });
        expect(out({}).input.character.poseShapes).toEqual([shape]);
        // The mesh hidden: its shapes go with it.
        const hidden = out({ 'Body/Body0': { visible: false } });
        expect(hidden.input.character.poseShapes).toBeUndefined();
        expect(hidden.notes.join('\n')).toMatch(/1 pose shape target\(s\) on parts left out/);
    });
});
