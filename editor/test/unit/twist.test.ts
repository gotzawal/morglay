import { describe, expect, it } from 'vitest';
import { readMgl, type MglHumanoid } from '../../src/core/mgl';
import { mglExportInput, mglImportPlan } from '../../src/core/mglEditor';
import { motionFromMgl, twistToFile } from '../../src/core/mglMotion';
import { joinGlb, writeMgl } from '../../src/core/mglWrite';
import { Motion } from '../../src/core/model';
import { axisAngle, qinv, qmul, restAxis, rotate, shareTurn, swingOf, turnShare, turnShareToward, twistAngle, twistShare, type Quat, type V3 } from '../../src/core/rigMotion';
import { META, model } from './fixtures/mglModel';

const X: V3 = [1, 0, 0];
const Y: V3 = [0, 1, 0];
const Z: V3 = [0, 0, 1];
const close = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));
/** The same rotation whichever sign the quaternion has. */
const sameTurn = (a: Quat, b: Quat) => close(a[3] * b[3] + a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0 ? a.map((v) => -v) : a, b);

describe('twist bones: the math', () => {
    it("reads a rotation's twist about an axis, whatever it swings", () => {
        expect(twistAngle(axisAngle(Y, 0.7), Y)).toBeCloseTo(0.7, 9);
        expect(twistAngle(axisAngle(Y, -2.5), Y)).toBeCloseTo(-2.5, 9);
        // A swing square to the axis after the twist does not change it.
        expect(twistAngle(qmul(axisAngle(X, 0.9), axisAngle(Y, 0.4)), Y)).toBeCloseTo(0.4, 9);
        expect(twistAngle(axisAngle(X, 0.9), Y)).toBeCloseTo(0, 9);
        // -q is the same turn.
        const q = axisAngle(Z, 1.2);
        expect(twistAngle([-q[0], -q[1], -q[2], -q[3]], Z)).toBeCloseTo(1.2, 9);
    });

    it("turns a twist bone by its share of its source's twist from rest", () => {
        // The source rests turned (90° about Z); the clip twists it 0.8 about its own length (X) on top.
        const sourceRest = axisAngle(Z, Math.PI / 2);
        const pose = qmul(sourceRest, axisAngle(X, 0.8));
        // The twist bone rests turned too, its length along its own Y.
        const rest = axisAngle(X, 0.3);
        sameTurn(twistShare(rest, Y, sourceRest, pose, X, 0.5), qmul(rest, axisAngle(Y, 0.4)));
        // Bending the source (a swing square to its length) leaves the twist bone at rest.
        sameTurn(twistShare(rest, Y, sourceRest, qmul(sourceRest, axisAngle(Z, 0.6)), X, 0.5), rest);
        // At its rest pose the source gives nothing.
        sameTurn(twistShare(rest, Y, sourceRest, sourceRest, X, 0.7), rest);
    });

    it('finds which way a bone runs: to its children, else along its parent', () => {
        // A hand: toward its fingers, those at its head left out.
        close(restAxis([[0.05, 0.01, 0], [0.05, -0.01, 0], [0, 0, 0]], [0, 0, 0, 1], [0.2, 0, 0], null), [1, 0, 0]);
        // A twist bone at its parent's head, turned 90° about Z from it: the parent's X is its -Y.
        close(restAxis([], axisAngle(Z, Math.PI / 2), [0, 0, 0], X), [0, -1, 0]);
        // A last bone with no parent's axis: on the way it came.
        close(restAxis([], [0, 0, 0, 1], [0, 0.1, 0], null), [0, 1, 0]);
        close(rotate(axisAngle(Z, Math.PI / 2), restAxis([], axisAngle(Z, Math.PI / 2), [0, 0, 0], X)), X);
    });

    it("turns a share bone by its share of its source's whole turn, as their parent sees it", () => {
        // The source rests turned 90° about Z; the clip turns it 0.8 about the parent's X on top (a raise, not a twist).
        const sourceRest = axisAngle(Z, Math.PI / 2);
        const pose = qmul(axisAngle(X, 0.8), sourceRest);
        // The helper rests turned otherwise; it takes half the turn, about the same axis of the parent's.
        const rest = axisAngle(Y, 0.3);
        sameTurn(turnShare(rest, sourceRest, pose, 0.5), qmul(axisAngle(X, 0.4), rest));
        // At rest nothing, all of it at 1, and past half a turn the short way round.
        sameTurn(turnShare(rest, sourceRest, sourceRest, 0.5), rest);
        sameTurn(turnShare(rest, sourceRest, pose, 1), qmul(axisAngle(X, 0.8), rest));
        sameTurn(turnShare(rest, sourceRest, qmul(axisAngle(X, 3.5), sourceRest), 0.5), qmul(axisAngle(X, (3.5 - 2 * Math.PI) / 2), rest));
    });

    it('turns a share bone that stands for one side more as its source swings away from that side', () => {
        // The source runs along X, and the swing is counted from there; the helper stands for one side of it (-Y) and takes a quarter more.
        const rest = axisAngle(Y, 0.3), sourceRest: Quat = [0, 0, 0, 1], under: V3 = [0, -1, 0];
        sameTurn(turnShareToward(rest, sourceRest, axisAngle(Z, 0.6), X, 0.5, X, under, 0.25), qmul(axisAngle(Z, 0.6 * 0.75), rest));
        // (swinging toward its side or across it, as a plain share bone)
        sameTurn(turnShareToward(rest, sourceRest, axisAngle(Z, -0.6), X, 0.5, X, under, 0.25), turnShare(rest, sourceRest, axisAngle(Z, -0.6), 0.5));
        sameTurn(turnShareToward(rest, sourceRest, axisAngle(Y, -0.6), X, 0.5, X, under, 0.25), turnShare(rest, sourceRest, axisAngle(Y, -0.6), 0.5));
        // (as much away from it as across it: that share of the more)
        const slant: V3 = [0, -Math.SQRT1_2, Math.SQRT1_2];
        sameTurn(turnShareToward(rest, sourceRest, axisAngle(slant, 0.6), X, 0.5, X, under, 0.25), qmul(axisAngle(slant, 0.6 * (0.5 + 0.25 * Math.SQRT1_2)), rest));
        // Counted from where the source stands turned: there it turns as a plain share bone; swinging back, away from its side, a quarter more of that swing.
        const set = axisAngle(Z, -1.2), along = rotate(set, X), side = rotate(set, under);
        sameTurn(turnShareToward(rest, sourceRest, set, X, 0.5, along, side, 0.25), turnShare(rest, sourceRest, set, 0.5));
        sameTurn(turnShareToward(rest, sourceRest, qmul(axisAngle(Z, 0.6), set), X, 0.5, along, side, 0.25), qmul(axisAngle(Z, -0.6 * 0.5 + 0.6 * 0.25), rest));
    });
});

/** The test model with a twist bone under the left forearm, at its head, as a character file whose humanoid data names it. */
function twistModel(): { glb: Uint8Array; twistNode: number; plain: Uint8Array } {
    const { json, bin } = readMgl(model());
    const twistNode = json.nodes.length;
    json.nodes.push({ name: 'LeftForeArmTwist', translation: [0, 0, 0] });
    json.nodes[5].children.push(twistNode);
    const plain = joinGlb(json, bin);
    const written = readMgl(writeMgl({ glb: plain, character: { meta: META } }).glb);
    const humanoid: MglHumanoid = written.character!.humanoid;
    humanoid.twist = [{ of: 'leftHand', node: twistNode, weight: 0.5 }];
    return { glb: joinGlb(written.json, written.bin), twistNode, plain };
}

describe('twist bones between the editor and the file', () => {
    it("come in by name from the file's humanoid data", () => {
        const { glb } = twistModel();
        const file = readMgl(glb);
        expect(file.character!.humanoid.bones.leftHand.node).toBe(6);
        const motion = motionFromMgl(file.json, file.character, file.springs);
        expect(motion.twist).toEqual([{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.5 }]);
        expect(motion.notes).toEqual([]);
        // An import brings them as the model's motion.
        expect(mglImportPlan(glb)!.motion!.twist).toEqual(motion.twist);
        // One whose source is no humanoid bone is left out, with a note.
        const bad = motionFromMgl(file.json, { ...file.character!, humanoid: { ...file.character!.humanoid, twist: [{ of: 'leftEye', node: 16, weight: 0.5 }] } }, null);
        expect(bad.twist).toEqual([]);
        expect(bad.notes.join('\n')).toMatch(/twist bone Jaw: no humanoid bone leftEye/);
    });

    it("go out with the editor's weights, and the file's stay when the editor has none", () => {
        const { glb, twistNode } = twistModel();
        const doc = { asset: 'a_model', materials: {} } as any;
        const edited = mglExportInput({ glb, name: 'Test', model: doc, motion: Motion.parse({ twist: [{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.25 }] }), images: new Map() });
        expect(edited.input.character.humanoid!.twist).toEqual([{ of: 'leftHand', node: twistNode, weight: 0.25 }]);
        const out = writeMgl(edited.input);
        expect(out.report.errors).toEqual([]);
        expect(readMgl(out.glb).character!.humanoid.twist).toEqual([{ of: 'leftHand', node: twistNode, weight: 0.25 }]);
        // No twist bones in the editor's motion: the file's go through as they were.
        const kept = mglExportInput({ glb, name: 'Test', model: doc, motion: Motion.parse({}), images: new Map() });
        expect(kept.input.character.humanoid!.twist).toEqual([{ of: 'leftHand', node: twistNode, weight: 0.5 }]);
    });

    it('find the humanoid bones of a plain model by their names', () => {
        const { plain, twistNode } = twistModel();
        const doc = { asset: 'a_model', materials: {} } as any;
        const motion = Motion.parse({ twist: [{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.5 }, { bone: 'LeftForeArmTwist', of: 'hair1', weight: 0.5 }, { bone: 'Nowhere', of: 'LeftHand', weight: 0.5 }] });
        const { input, notes } = mglExportInput({ glb: plain, name: 'Test', model: doc, motion, images: new Map() });
        expect(input.character.humanoid!.bones.leftHand.node).toBe(6);
        expect(input.character.humanoid!.twist).toEqual([{ of: 'leftHand', node: twistNode, weight: 0.5 }]);
        expect(notes.join('\n')).toMatch(/humanoid bones found by their names/);
        expect(notes.join('\n')).toMatch(/hair1 is not a humanoid bone/);
        expect(notes.join('\n')).toMatch(/Nowhere: no such bone/);
        expect(twistToFile(readMgl(plain).json, [], input.character.humanoid!.bones)).toEqual({ twist: [], notes: [] });
    });
});

describe('share bones (twist bones that take the whole turn) between the editor and the file', () => {
    it('keep that they take the whole turn, in and out', () => {
        const { glb, twistNode } = twistModel();
        const file = readMgl(glb);
        const whole = { ...file.character!, humanoid: { ...file.character!.humanoid, twist: [{ of: 'leftHand', node: twistNode, weight: 0.5, whole: true }] } };
        expect(motionFromMgl(file.json, whole, null).twist).toEqual([{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.5, whole: true }]);
        const doc = { asset: 'a_model', materials: {} } as any;
        const motion = Motion.parse({ twist: [{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.5, whole: true }] });
        const edited = mglExportInput({ glb, name: 'Test', model: doc, motion, images: new Map() });
        expect(edited.input.character.humanoid!.twist).toEqual([{ of: 'leftHand', node: twistNode, weight: 0.5, whole: true }]);
        const out = writeMgl(edited.input);
        expect(out.report.errors).toEqual([]);
        expect(readMgl(out.glb).character!.humanoid.twist).toEqual([{ of: 'leftHand', node: twistNode, weight: 0.5, whole: true }]);
    });

    it('keep the side one stands for, in and out (all of it, or none when a part is missing)', () => {
        const { glb, twistNode } = twistModel();
        const file = readMgl(glb), side = { along: [0.6, -0.8, 0] as V3, toward: [-0.8, -0.6, 0] as V3, gain: 0.25 };
        const withSide = (t: object[]) => ({ ...file.character!, humanoid: { ...file.character!.humanoid, twist: t as any } });
        expect(motionFromMgl(file.json, withSide([{ of: 'leftHand', node: twistNode, weight: 0.5, whole: true, ...side }]), null).twist).toEqual([{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.5, whole: true, ...side }]);
        expect(motionFromMgl(file.json, withSide([{ of: 'leftHand', node: twistNode, weight: 0.5, whole: true, along: side.along, gain: 0.25 }]), null).twist).toEqual([{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.5, whole: true }]);
        const doc = { asset: 'a_model', materials: {} } as any;
        const motion = Motion.parse({ twist: [{ bone: 'LeftForeArmTwist', of: 'LeftHand', weight: 0.5, whole: true, ...side }] });
        const out = writeMgl(mglExportInput({ glb, name: 'Test', model: doc, motion, images: new Map() }).input);
        expect(out.report.errors).toEqual([]);
        expect(readMgl(out.glb).character!.humanoid.twist).toEqual([{ of: 'leftHand', node: twistNode, weight: 0.5, whole: true, ...side }]);
    });

    it("leaves a bone's turn about its own length out of its swing", () => {
        // A bone along X, swung 0.7 about Z and then turned 1.1 about its own length: its swing is the 0.7 about Z.
        const swung = axisAngle(Z, 0.7), way = rotate(swung, X);
        sameTurn(swingOf(qmul(axisAngle(way, 1.1), swung), X), swung);
        sameTurn(swingOf(qmul(swung, axisAngle(X, -0.9)), X), swung);
        // (turned about its length only: no swing at all)
        sameTurn(swingOf(axisAngle(X, 2), X), [0, 0, 0, 1]);
        // By way of where it hung: let down a quarter turn, then brought forward the short way round from there, it has
        // no turn about its length, and its swing is its whole turn (the short way straight from rest is another turn).
        const down = axisAngle(Z, -Math.PI / 2), hung = rotate(down, X), forward = qmul(axisAngle(X, -Math.PI / 2), down);
        close(rotate(forward, X), Z);
        sameTurn(swingOf(forward, X, hung), forward);
        expect(Math.abs(twistAngle(qmul(qinv(swingOf(forward, X)), forward), X))).toBeGreaterThan(1);
        // (and turned about its length on top of it: the same swing)
        sameTurn(swingOf(qmul(axisAngle(Z, 0.8), forward), X, hung), forward);
    });

    it("turns a share bone by its source's swing only, when told to, however its source turns about its length", () => {
        const rest = axisAngle(Y, 0.3), swung = axisAngle(Z, 0.6), way = rotate(swung, X), turned = qmul(axisAngle(way, 1.2), swung);
        // (as a plain share bone it goes with the turn about the length too)
        sameTurn(shareTurn(rest, turned, X, 1), qmul(turned, rest));
        // (taking the swing only: all of it, half of it, the same whatever the turn about the length)
        sameTurn(shareTurn(rest, turned, X, 1, { swing: true }), qmul(swung, rest));
        sameTurn(shareTurn(rest, turned, X, 0.5, { swing: true }), qmul(axisAngle(Z, 0.3), rest));
        sameTurn(shareTurn(rest, swung, X, 0.5, { swing: true }), shareTurn(rest, turned, X, 0.5, { swing: true }));
        // (no turn about the length: as a plain share bone, a side's more with it)
        sameTurn(shareTurn(rest, swung, X, 0.5, { swing: true }), turnShare(rest, [0, 0, 0, 1], swung, 0.5));
        const under: V3 = [0, -1, 0];
        sameTurn(shareTurn(rest, swung, X, 0.5, { along: X, toward: under, gain: 0.25 }), turnShareToward(rest, [0, 0, 0, 1], swung, X, 0.5, X, under, 0.25));
        sameTurn(shareTurn(rest, turned, X, 0.5, { swing: true, along: X, toward: under, gain: 0.25 }), turnShareToward(rest, [0, 0, 0, 1], swung, X, 0.5, X, under, 0.25));
    });

    it("sees a source that hangs from another bone as the share bone's own parent sees it", () => {
        // The source's parent has turned 0.5 about X while the share bone's has not; the source has turned 0.4 about Z
        // in its parent. As the share bone's parent sees it, that is 0.4 about where the parent's Z stands now, and the
        // source ran along where the parent's Y stands now: the joint's own turn, not its parent's with it.
        const parentTurn = axisAngle(X, 0.5), own = axisAngle(Z, 0.4), seen = qmul(parentTurn, qmul(own, qinv(parentTurn))), ran = rotate(parentTurn, Y);
        sameTurn(shareTurn([0, 0, 0, 1], seen, ran, 1), axisAngle(rotate(parentTurn, Z), 0.4));
        sameTurn(shareTurn([0, 0, 0, 1], seen, ran, 0.5, { swing: true }), axisAngle(rotate(parentTurn, Z), 0.2));
        // (the source still in its parent: nothing, however its parent has turned)
        sameTurn(shareTurn([0, 0, 0, 1], qmul(parentTurn, qmul([0, 0, 0, 1], qinv(parentTurn))), ran, 1, { swing: true }), [0, 0, 0, 1]);
    });
});
