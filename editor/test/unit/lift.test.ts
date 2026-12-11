import { describe, expect, it } from 'vitest';
import { checkMgl, readMgl, type MglHumanoid } from '../../src/core/mgl';
import { mglExportInput, mglImportPlan } from '../../src/core/mglEditor';
import { liftToFile, motionFromMgl } from '../../src/core/mglMotion';
import { joinGlb, writeMgl } from '../../src/core/mglWrite';
import { Motion } from '../../src/core/model';
import { axisAngle, elevationOf, liftAngle, liftTurns, qmul, rotate, type Quat, type V3 } from '../../src/core/rigMotion';
import { META, model } from './fixtures/mglModel';

const X: V3 = [1, 0, 0];
const Y: V3 = [0, 1, 0];
const Z: V3 = [0, 0, 1];
const STILL: Quat = [0, 0, 0, 1];
const rad = (deg: number) => (deg * Math.PI) / 180;
const close = (a: readonly number[], b: readonly number[], digits = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
// (a share and an ease to try the math with)
const SHARE = 0.4, EASE = 20;

describe('a bone that rises with a limb: the math', () => {
    it('rises by nothing level or lower, then by its share, coming in over the ease', () => {
        expect(liftAngle(-40, SHARE, EASE)).toBe(0);
        expect(liftAngle(0, SHARE, EASE)).toBe(0);
        // (half the rate over the ease, the full rate past it; no step where they meet)
        expect(liftAngle(EASE, SHARE, EASE)).toBeCloseTo((SHARE * EASE) / 2, 9);
        expect(liftAngle(EASE / 2, SHARE, EASE)).toBeCloseTo((SHARE * EASE) / 8, 9);
        expect(liftAngle(90, SHARE, EASE)).toBeCloseTo(SHARE * (90 - EASE / 2), 9);
        expect(liftAngle(EASE + 0.001, SHARE, EASE) - liftAngle(EASE - 0.001, SHARE, EASE)).toBeCloseTo(SHARE * 0.002, 6);
        // (no ease: its share of all of it)
        expect(liftAngle(40, 0.5, 0)).toBeCloseTo(20, 9);
        expect(liftAngle(40, 0, EASE)).toBe(0);
        // (the rise starting below level: nothing there or lower, and level is that far into it)
        expect(liftAngle(-40, 0.5, 20, -40)).toBe(0);
        expect(liftAngle(-55, 0.5, 20, -40)).toBe(0);
        expect(liftAngle(-30, 0.5, 20, -40)).toBeCloseTo((0.5 * 10 * 10) / 40, 9);
        expect(liftAngle(0, 0.5, 20, -40)).toBeCloseTo(0.5 * 30, 9);
        expect(liftAngle(90, 0.5, 20, -40)).toBeCloseTo(0.5 * 120, 9);
    });

    it('tells how far above level a way points', () => {
        expect(elevationOf(X, Y)).toBeCloseTo(0, 9);
        expect(elevationOf([1, 1, 0], Y)).toBeCloseTo(45, 9);
        expect(elevationOf([0, -2, 0], Y)).toBeCloseTo(-90, 9);
    });

    // A shoulder out along X from the trunk, its arm on along X: both rest unturned, their lengths along their own X.
    const turns = (shoulder: Quat, arm: Quat, share = SHARE, ease = EASE) => liftTurns(STILL, shoulder, X, STILL, arm, X, Y, share, ease);

    it('leaves a level or lowered arm alone', () => {
        expect(turns(STILL, STILL)).toBeNull();
        expect(turns(STILL, axisAngle(Z, rad(-70)))).toBeNull();
        // (forward and level)
        expect(turns(STILL, axisAngle(Y, rad(-90)))).toBeNull();
    });

    it('turns the shoulder up under a raised arm, and the arm still points as it was posed', () => {
        for (const up of [20, 45, 80]) {
            const arm = axisAngle(Z, rad(up));
            const t = turns(STILL, arm)!;
            const lift = liftAngle(up, SHARE, EASE);
            // (the shoulder's own way: up by the lift, in the plane of its length and up)
            close(rotate(t.bone, X), [Math.cos(rad(lift)), Math.sin(rad(lift)), 0]);
            // (the arm as the trunk sees it: as posed, turn and all)
            close(qmul(t.bone, t.of), arm);
            expect(elevationOf(rotate(qmul(t.bone, t.of), X), Y)).toBeCloseTo(up, 6);
        }
    });

    it('rises as much for an arm raised forward as for one raised to the side', () => {
        // (forward 90° about the upright, then up 60°: the same elevation, another way round)
        const side = turns(STILL, axisAngle(Z, rad(60)))!, front = turns(STILL, qmul(axisAngle(Y, rad(-90)), axisAngle(Z, rad(60))))!;
        close(rotate(front.bone, X), rotate(side.bone, X));
    });

    it('counts the rise from `from`, not from the rest pose: resting higher, the bone is risen at rest too', () => {
        // (a limb resting 10° above level: its bone is risen by that much's share as it rests; raised, by all of how
        // far it points above level)
        const rest = axisAngle(Z, rad(10));
        const still = liftTurns(STILL, STILL, X, rest, rest, X, Y, SHARE, EASE)!;
        expect(elevationOf(rotate(still.bone, X), Y)).toBeCloseTo(liftAngle(10, SHARE, EASE), 6);
        close(qmul(still.bone, still.of), rest);
        const t = liftTurns(STILL, STILL, X, rest, axisAngle(Z, rad(70)), X, Y, SHARE, EASE)!;
        expect(elevationOf(rotate(t.bone, X), Y)).toBeCloseTo(liftAngle(70, SHARE, EASE), 6);
        // (the rise starting below level: a level limb's bone is risen, one let down that far or farther is not)
        const level = liftTurns(STILL, STILL, X, STILL, STILL, X, Y, 0.5, 20, -40)!;
        expect(elevationOf(rotate(level.bone, X), Y)).toBeCloseTo(liftAngle(0, 0.5, 20, -40), 6);
        close(qmul(level.bone, level.of), STILL);
        expect(liftTurns(STILL, STILL, X, STILL, axisAngle(Z, rad(-40)), X, Y, 0.5, 20, -40)).toBeNull();
        expect(liftTurns(STILL, STILL, X, STILL, axisAngle(Z, rad(-55)), X, Y, 0.5, 20, -40)).toBeNull();
        const half = liftTurns(STILL, STILL, X, STILL, axisAngle(Z, rad(-20)), X, Y, 0.5, 20, -40)!;
        expect(elevationOf(rotate(half.bone, X), Y)).toBeCloseTo(liftAngle(-20, 0.5, 20, -40), 6);
    });

    it('leaves alone a shoulder its clip has raised that far, and tops up one raised less', () => {
        // (the clip: the shoulder up 30°, the arm on up to 80° in all)
        const whole = axisAngle(Z, rad(80));
        expect(turns(axisAngle(Z, rad(30)), axisAngle(Z, rad(50)))).toBeNull();
        const t = turns(axisAngle(Z, rad(10)), axisAngle(Z, rad(70)))!;
        expect(elevationOf(rotate(t.bone, X), Y)).toBeCloseTo(liftAngle(80, SHARE, EASE), 6);
        close(qmul(t.bone, t.of), whole);
        // (a shoulder its clip let down keeps that, and rises from there)
        const low = turns(axisAngle(Z, rad(-8)), axisAngle(Z, rad(88)))!;
        expect(elevationOf(rotate(low.bone, X), Y)).toBeCloseTo(liftAngle(80, SHARE, EASE) - 8, 6);
    });

    it('tells level by the trunk: `up` as the bone the shoulder hangs from has it', () => {
        // (a trunk leaning: its up tilted 30° away from X; an arm level in the world then points 30° below the trunk's level)
        const up: V3 = [-Math.sin(rad(30)), Math.cos(rad(30)), 0];
        expect(liftTurns(STILL, STILL, X, STILL, axisAngle(Z, rad(20)), X, up, SHARE, EASE)).toBeNull();
        const t = liftTurns(STILL, STILL, X, STILL, axisAngle(Z, rad(70)), X, up, SHARE, EASE)!;
        expect(elevationOf(rotate(t.bone, X), up) - elevationOf(X, up)).toBeCloseTo(liftAngle(40, SHARE, EASE), 6);
    });
});

/** The test model as a character file whose humanoid data lets the left upper arm rise with the forearm under it (the bones the fixture has). */
function liftModel(): { glb: Uint8Array; plain: Uint8Array } {
    const plain = model();
    const written = readMgl(writeMgl({ glb: plain, character: { meta: META } }).glb);
    const humanoid: MglHumanoid = written.character!.humanoid;
    humanoid.lift = [{ bone: 'leftUpperArm', of: 'leftLowerArm', share: 0.4 }];
    return { glb: joinGlb(written.json, written.bin), plain };
}

describe('lifts between the editor and the file', () => {
    it("come in by name from the file's humanoid data, with no ease when it does not say", () => {
        const { glb } = liftModel();
        const file = readMgl(glb);
        const motion = motionFromMgl(file.json, file.character, file.springs);
        expect(motion.lift).toEqual([{ bone: 'LeftArm', of: 'LeftForeArm', share: 0.4, ease: 0, up: [0, 1, 0] }]);
        expect(motion.notes).toEqual([]);
        expect(mglImportPlan(glb)!.motion!.lift).toEqual(motion.lift);
        // One that names no humanoid bone is left out, with a note.
        const bad = motionFromMgl(file.json, { ...file.character!, humanoid: { ...file.character!.humanoid, lift: [{ bone: 'leftShoulder', of: 'leftUpperArm', share: 0.4 }] } }, null);
        expect(bad.lift).toEqual([]);
        expect(bad.notes.join('\n')).toMatch(/lift of leftUpperArm: no humanoid bone leftShoulder/);
    });

    it("go out with the editor's numbers, and the file's stay when the editor has none", () => {
        const { glb } = liftModel();
        const doc = { asset: 'a_model', materials: {} } as any;
        const edited = mglExportInput({ glb, name: 'Test', model: doc, motion: Motion.parse({ lift: [{ bone: 'LeftArm', of: 'LeftForeArm', share: 0.25, ease: 20 }] }), images: new Map() });
        expect(edited.input.character.humanoid!.lift).toEqual([{ bone: 'leftUpperArm', of: 'leftLowerArm', share: 0.25, ease: 20 }]);
        const out = writeMgl(edited.input);
        expect(out.report.errors).toEqual([]);
        expect(readMgl(out.glb).character!.humanoid.lift).toEqual([{ bone: 'leftUpperArm', of: 'leftLowerArm', share: 0.25, ease: 20 }]);
        const kept = mglExportInput({ glb, name: 'Test', model: doc, motion: Motion.parse({}), images: new Map() });
        expect(kept.input.character.humanoid!.lift).toEqual([{ bone: 'leftUpperArm', of: 'leftLowerArm', share: 0.4 }]);
        // (a bone that is no humanoid bone is left out, with a note)
        const file = readMgl(glb);
        const none = liftToFile(file.json, [{ bone: 'hair1', of: 'hair2', share: 0.3, ease: 10, up: [0, 1, 0] }], file.character!.humanoid.bones);
        expect(none.lift).toEqual([]);
        expect(none.notes.join('\n')).toMatch(/hair1 is not a humanoid bone/);
    });

    it('are checked: the bone it rises with must hang right under it', () => {
        const { glb } = liftModel();
        const file = readMgl(glb);
        const withLift = (lift: MglHumanoid['lift']) => checkMgl({ ...file.json, extensions: { ...file.json.extensions, MGL_character: { ...file.character!, humanoid: { ...file.character!.humanoid, lift } } } }).errors.join('\n');
        expect(withLift([{ bone: 'leftUpperArm', of: 'leftLowerArm', share: 0.4 }])).toBe('');
        expect(withLift([{ bone: 'leftUpperArm', of: 'leftHand', share: 0.4 }])).toMatch(/lift of leftHand: it is not right under leftUpperArm/);
        expect(withLift([{ bone: 'leftShoulder', of: 'leftUpperArm', share: 0.4 }])).toMatch(/lift of leftUpperArm: no humanoid bone leftShoulder/);
        expect(withLift([{ bone: 'leftUpperArm', of: 'leftLowerArm', share: 1.4 }])).toMatch(/its share must be from 0 to 1/);
    });
});

describe('a pose given by hand', () => {
    it('is kept as bones with their turns; left out, there is none', () => {
        const turn: Quat = [0, 0, Math.sin(rad(20)), Math.cos(rad(20))];
        expect(Motion.parse({ pose: { LeftArm: turn } }).pose).toEqual({ LeftArm: turn });
        expect(Motion.parse({}).pose).toEqual({});
        // (a turn that is not four numbers: the pose is left out, the rest of the motion kept)
        const bad = Motion.parse({ expression: 'happy', pose: { LeftArm: [0, 0, 1] } });
        expect(bad.pose).toEqual({});
        expect(bad.expression).toBe('happy');
    });
});
