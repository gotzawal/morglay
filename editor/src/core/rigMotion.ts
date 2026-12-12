// The math of a model's motion on top of its clip (core/model.ts Motion):
// bones that swing as springs, twist bones, bones that rise with a limb, and the timing of a blink. Plain numbers, so
// it runs and is tested without the engine; engine/characterMotion.ts binds
// it to a skeleton.

import type { SpringGroupDoc } from './model';

export type V3 = [number, number, number];
/** A rotation as a quaternion [x, y, z, w]. */
export type Quat = [number, number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export function normalize(a: V3, fallback: V3 = [0, -1, 0]): V3 {
    const l = length(a);
    return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [...fallback];
}

export function qmul(a: Quat, b: Quat): Quat {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}
export const qinv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export function qnormalize(q: Quat): Quat {
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
/** A vector turned by a rotation. */
export function rotate(q: Quat, v: V3): V3 {
    const u: V3 = [q[0], q[1], q[2]];
    const t = scale(cross(u, v), 2);
    return add(add(v, scale(t, q[3])), cross(u, t));
}
/** The shortest rotation that turns one unit vector onto another. */
export function rotationBetween(from: V3, to: V3): Quat {
    const d = dot(from, to);
    if (d > 1 - 1e-9) return [0, 0, 0, 1];
    if (d < -1 + 1e-9) {
        // Opposite: half a turn about any axis square to it.
        const axis = normalize(cross(Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], from));
        return [axis[0], axis[1], axis[2], 0];
    }
    const c = cross(from, to);
    return qnormalize([c[0], c[1], c[2], 1 + d]);
}
/** The rotation of a matrix (column-major 4x4 without shear; scale is divided out). */
export function rotationOf(m: ArrayLike<number>): Quat {
    const sx = Math.hypot(m[0], m[1], m[2]) || 1;
    const sy = Math.hypot(m[4], m[5], m[6]) || 1;
    const sz = Math.hypot(m[8], m[9], m[10]) || 1;
    const r00 = m[0] / sx, r10 = m[1] / sx, r20 = m[2] / sx;
    const r01 = m[4] / sy, r11 = m[5] / sy, r21 = m[6] / sy;
    const r02 = m[8] / sz, r12 = m[9] / sz, r22 = m[10] / sz;
    const trace = r00 + r11 + r22;
    let q: Quat;
    if (trace > 0) {
        const s = 0.5 / Math.sqrt(trace + 1);
        q = [(r21 - r12) * s, (r02 - r20) * s, (r10 - r01) * s, 0.25 / s];
    } else if (r00 > r11 && r00 > r22) {
        const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
        q = [0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s];
    } else if (r11 > r22) {
        const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
        q = [(r01 + r10) / s, 0.25 * s, (r12 + r21) / s, (r02 - r20) / s];
    } else {
        const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
        q = [(r02 + r20) / s, (r12 + r21) / s, 0.25 * s, (r10 - r01) / s];
    }
    return qnormalize(q);
}

/** The angle a rotation turns about a unit axis (its twist; the rest of it swings the axis), radians in (-π, π]. */
export function twistAngle(q: Quat, axis: V3): number {
    let a = 2 * Math.atan2(q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2], q[3]);
    if (a > Math.PI) a -= 2 * Math.PI;
    if (a <= -Math.PI) a += 2 * Math.PI;
    return a;
}

/** A turn of `angle` radians about a unit axis. */
export function axisAngle(axis: V3, angle: number): Quat {
    const s = Math.sin(angle / 2);
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/**
 * Which way a bone runs along itself at rest, in its own frame: toward the
 * bones under it (those that start away from its head), else along its
 * parent (a twist bone sitting at its parent's head), else on the way it
 * came. `children`: the children's rest translations; `q`, `t`: its own rest
 * rotation and translation in its parent; `parentAxis`: its parent's, in the
 * parent's frame.
 */
export function restAxis(children: readonly V3[], q: Quat, t: V3, parentAxis: V3 | null): V3 {
    let sum: V3 = [0, 0, 0];
    for (const c of children) if (length(c) > 1e-5) sum = add(sum, normalize(c));
    if (length(sum) > 1e-6) return normalize(sum);
    if (parentAxis) return normalize(rotate(qinv(q), parentAxis), [0, 1, 0]);
    return normalize(rotate(qinv(q), t), [0, 1, 0]);
}

/**
 * A twist bone's rotation in its parent (core/model.ts Motion.twist): its
 * rest rotation turned about its own length (`axis`) by `weight` times the
 * twist its source has turned through from its rest, about the source's own
 * length (`sourceAxis`); each axis in its bone's own frame.
 */
export function twistShare(rest: Quat, axis: V3, sourceRest: Quat, sourcePose: Quat, sourceAxis: V3, weight: number): Quat {
    const turned = qmul(qinv(sourceRest), sourcePose);
    return qmul(rest, axisAngle(axis, weight * twistAngle(turned, sourceAxis)));
}

/**
 * A share bone's rotation in its parent (core/model.ts Motion.twist, `whole`):
 * its rest rotation turned by `weight` of the whole turn its source has made
 * from its rest, as their parent sees it (the source under the same parent: a
 * helper under a shoulder, as the upper arm is, taking half of the arm's
 * turn). The turn is taken the short way round.
 */
export function turnShare(rest: Quat, sourceRest: Quat, sourcePose: Quat, weight: number): Quat {
    return qnormalize(qmul(turnPart(qmul(sourcePose, qinv(sourceRest)), weight), rest));
}

/** `share` of a rotation, taken the short way round (about the same axis, that share of the angle). */
export function turnPart(q: Quat, share: number): Quat {
    const d: Quat = q[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
    const s = Math.hypot(d[0], d[1], d[2]);
    if (s < 1e-12) return [0, 0, 0, 1];
    return axisAngle([d[0] / s, d[1] / s, d[2] / s], share * 2 * Math.atan2(s, d[3]));
}

/**
 * A share bone that stands for one side of a joint (core/model.ts Motion.twist,
 * `whole` with `toward`): as its source swings away from that side it takes
 * more of the turn. On top of `weight` of the whole turn (turnShare), it turns
 * by `gain` of the source's swing from the way it ran at the pose the share was
 * set for (`along`, as their parent sees it), times how straight away from the
 * side `toward` (across `along`, as their parent sees it) that swing goes: all
 * of it straight away, none across or toward it. `sourceAxis` is the way the
 * source runs along itself, in its own frame.
 */
export function turnShareToward(rest: Quat, sourceRest: Quat, sourcePose: Quat, sourceAxis: V3, weight: number, along: V3, toward: V3, gain: number): Quat {
    const base = turnShare(rest, sourceRest, sourcePose, weight), r = normalize(along), a = normalize(rotate(sourcePose, sourceAxis));
    const across = sub(a, scale(r, dot(a, r))), l = length(across);
    if (!gain || l < 1e-9) return base;
    return qnormalize(qmul(turnPart(rotationBetween(r, a), (gain * Math.max(0, -dot(normalize(toward), across))) / l), base));
}

/**
 * A turn less its part about a bone's own length (core/model.ts Motion.twist, `swing`). `turn` has taken a bone that
 * ran along `axis` (unit) to where it runs now; of it, only the swing is given: the turn that takes `axis` there the
 * short way round, by way of `along` if there is one (the short way from `axis` to `along`, then the short way on: a
 * bone brought to its pose the short way round from `along` has no turn about its length then, and its swing is its
 * whole turn). All in one frame.
 */
export function swingOf(turn: Quat, axis: V3, along?: V3 | null): Quat {
    const from = normalize(axis), to = normalize(rotate(turn, from));
    if (!along || length(along) < 1e-9) return rotationBetween(from, to);
    const by = normalize(along);
    return qnormalize(qmul(rotationBetween(by, to), rotationBetween(from, by)));
}

/**
 * A share bone's rotation in its parent from its source's turn as that parent sees it (core/model.ts Motion.twist,
 * `whole`): `turn` is what the source has turned from its rest in its own parent, and `axis` the way it ran there at
 * rest, both as the share bone's parent sees them (under the same parent, as they are; under another bone, as that
 * bone sees the source's parent now: the joint's own turn, whatever the bones between the two have turned). It takes
 * `weight` of the turn (turnShare), or
 * of its swing only (`swing`: swingOf, by way of `along`); and, standing for a side of the joint (`along`, `toward`
 * and `gain`: turnShareToward), `gain` more of the swing away from that side.
 */
export function shareTurn(rest: Quat, turn: Quat, axis: V3, weight: number, how: { swing?: boolean; along?: V3 | null; toward?: V3 | null; gain?: number } = {}): Quat {
    const base = qnormalize(qmul(turnPart(how.swing ? swingOf(turn, axis, how.along) : turn, weight), rest));
    if (!how.gain || !how.along || !how.toward) return base;
    const r = normalize(how.along), a = normalize(rotate(turn, normalize(axis)));
    const across = sub(a, scale(r, dot(a, r))), l = length(across);
    if (l < 1e-9) return base;
    return qnormalize(qmul(turnPart(rotationBetween(r, a), (how.gain * Math.max(0, -dot(normalize(how.toward), across))) / l), base));
}

/**
 * How far a bone rises with a limb that points `elevation` degrees above level (core/model.ts Motion.lift), in
 * degrees: nothing while the limb points `from` degrees above level or lower (under 0: below level, so the rise
 * starts before the limb is level); above, `share` of how far above that it points, coming in over the first `ease`
 * degrees (half as much there, then at the full rate: no sudden start).
 */
export function liftAngle(elevation: number, share: number, ease: number, from = 0): number {
    const x = elevation - from;
    if (!(x > 0) || !(share > 0)) return 0;
    const e = Math.max(0, ease);
    return x < e ? (share * x * x) / (2 * e) : share * (x - e / 2);
}

/** How far above level a way points (degrees, below level under 0), level being square to `up` (unit). */
export function elevationOf(way: V3, up: V3): number {
    return (Math.asin(Math.max(-1, Math.min(1, dot(normalize(way), up)))) * 180) / Math.PI;
}

/**
 * A rising bone and its limb's bone as they turn in their parents (core/model.ts Motion.lift): the bone (a shoulder)
 * turned up by liftAngle of how far above level its limb's bone (`of`, right under it: the upper arm) points, and the
 * limb's bone turned back by as much, so that it points as it was posed (its joint goes up with the shoulder; the
 * hand reaches a little higher). `rest`, `pose`: the bone's rotation in its parent at rest and as posed; `ofRest`,
 * `ofPose`: the limb's bone's, in the bone; `axis`, `ofAxis`: the ways the two run along themselves, each in its own
 * frame; `up`: the model's up as the bone's parent has it at rest (unit), so level leans as the trunk leans. The rise
 * is counted from `from` whatever the rest pose: where the limb rests above `from`, the bone is risen at rest too. As
 * far as the bone was posed risen already (a clip that raises its shoulders with its arms) it is left alone. Null:
 * nothing to turn.
 */
export function liftTurns(rest: Quat, pose: Quat, axis: V3, ofRest: Quat, ofPose: Quat, ofAxis: V3, up: V3, share: number, ease: number, from = 0): { bone: Quat; of: Quat } | null {
    const whole = qmul(pose, ofPose);
    const want = liftAngle(elevationOf(rotate(whole, ofAxis), up), share, ease, from);
    const own = rotate(pose, axis);
    const more = want - Math.max(0, elevationOf(own, up) - elevationOf(rotate(rest, axis), up));
    const about = cross(own, up);
    if (!(more > 1e-4) || length(about) < 1e-6) return null;
    const bone = qnormalize(qmul(axisAngle(normalize(about), (more * Math.PI) / 180), pose));
    return { bone, of: qnormalize(qmul(qinv(bone), whole)) };
}

/**
 * Whether a bone's name is one of a group's: the group names its bones as
 * patterns separated by commas or spaces, where * stands for any run of
 * characters ("hair_* ribbon_L_*_jnt").
 */
export function boneMatcher(patterns: string): (name: string) => boolean {
    const list = patterns
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((p) => new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'));
    return (name) => list.some((re) => re.test(name));
}

/** One swinging bone between frames: where its tail is, where it was, and how its head moved. */
export interface SpringState {
    cur: V3;
    prev: V3;
    headPrev: V3;
    headVelocity: V3;
}

export const springRest = (head: V3, restDir: V3, len: number): SpringState => {
    const tail = add(head, scale(restDir, len));
    return { cur: tail, prev: [...tail], headPrev: [...head], headVelocity: [0, 0, 0] };
};

/** Seconds a step may take: frames outside it are stepped as its nearest end (a hitch must not fling the bones). */
export const SPRING_STEP = { min: 1 / 240, max: 1 / 30 };

/**
 * One step of a swinging bone. `head` is where the bone starts this frame
 * and `restDir` where its pose points from there (both in the world);
 * the tail keeps `len` from the head. Returns the direction the bone points
 * now and moves the state on.
 *
 * The pull back to the pose is set by the swing's period, so it scales with
 * the bone's length and long and short bones of a group swing alike; the
 * speed the tail has of its own (against the head's) dies by the damping,
 * and what it has from being carried along dies by the drag. `air`: the
 * wind on the tail this step (an acceleration, m/s², see windAt), if any:
 * against the same pull, a group that swings slower and a shorter bone lean
 * further in it.
 */
export function springStep(
    s: SpringState,
    head: V3,
    restDir: V3,
    len: number,
    g: Pick<SpringGroupDoc, 'period' | 'damping' | 'gravity' | 'drag' | 'limit'>,
    dt: number,
    stepRatio: number,
    push?: (tail: V3) => V3,
    air?: V3,
): V3 {
    const h = Math.min(SPRING_STEP.max, Math.max(SPRING_STEP.min, dt));
    const w = (2 * Math.PI * h) / Math.max(g.period, 0.05);
    const pull = w * w * len;
    const keep = Math.exp(-2 * g.damping * w);
    const carry = Math.exp(-g.drag * h);

    const headVelocity = sub(head, s.headPrev);
    const own = scale(sub(sub(s.cur, s.prev), s.headVelocity), stepRatio);
    let next = add(s.cur, scale(headVelocity, carry));
    next = add(next, scale(own, keep));
    next = add(next, scale(restDir, pull));
    next[1] -= g.gravity * pull;
    if (air) next = add(next, scale(air, h * h));
    // The bone keeps its length.
    next = add(head, scale(normalize(sub(next, head), restDir), len));
    if (push) next = add(head, scale(normalize(sub(push(next), head), restDir), len));

    // No further from its pose than the limit.
    let dir = normalize(sub(next, head), restDir);
    const max = (g.limit * Math.PI) / 180;
    const angle = Math.acos(Math.min(1, Math.max(-1, dot(restDir, dir))));
    if (angle > max) {
        const axis = cross(restDir, dir);
        if (length(axis) > 1e-9) {
            const a = normalize(axis);
            const half = max / 2;
            dir = normalize(rotate([a[0] * Math.sin(half), a[1] * Math.sin(half), a[2] * Math.sin(half), Math.cos(half)], restDir), restDir);
        } else dir = [...restDir];
    }
    next = add(head, scale(dir, len));

    s.prev = s.cur;
    s.cur = next;
    s.headVelocity = headVelocity;
    s.headPrev = [...head];
    return dir;
}

/** A model's wind (MotionDoc.wind): how hard (m/s), where it blows toward (degrees around +Y from +X, the world's), how gusty (0 to 1). */
export interface Wind {
    speed: number;
    direction: number;
    gust: number;
}

/**
 * How hard the wind pushes a swinging bone's end: an acceleration of this times the wind's speed squared (m/s² for
 * m/s), as air drags on hair - at 8 m/s, a strong wind, about as hard as gravity pulls. A hair group swinging in
 * 0.7 s, its bones 7 cm long, leans some 13 degrees a bone at 3 m/s, a breeze, and its strands' ends move a few
 * centimeters; at 8 m/s each bone leans as far as its group lets it, and the strands stream. A group that swings
 * faster, or longer bones, lean less (see springStep); each group as much as its own `wind`.
 */
export const WIND_PUSH = 0.15;

/**
 * The wind on a swinging bone's end at `at` (the world, meters, +y up), `time` seconds on: an acceleration (m/s²)
 * growing as the square of the wind's speed. It rises and falls in gusts over seconds (by `gust`: 0 steady, 1 from
 * still to twice as hard), and eddies an arm to a hand wide, drifting with the wind, push each end a little its own
 * way, more as it gusts: ends side by side go much alike, ends apart each their own way, so hair flutters, not
 * swings as one. None without a speed.
 */
export function windAt(wind: Wind, time: number, at: V3): V3 {
    if (!(wind.speed > 0)) return [0, 0, 0];
    const a = (wind.direction * Math.PI) / 180;
    const way: V3 = [Math.cos(a), 0, Math.sin(a)];
    const gust = Math.min(1, Math.max(0, wind.gust));
    const T = 2 * Math.PI * time;
    // (the gusts: slow waves of no common period, together within -1 and 1)
    const gusts = (Math.sin(0.11 * T + 1.3) + 0.6 * Math.sin(0.27 * T + 4.1) + 0.35 * Math.sin(0.63 * T + 2.2)) / 1.95;
    const speed = wind.speed * Math.max(0, 1 + gust * gusts);
    // (the eddies: waves through the air's own place, which drifts on with the wind at a third of its speed)
    const drift = 0.3 * wind.speed * time;
    const q: V3 = [at[0] - way[0] * drift, at[1], at[2] - way[2] * drift];
    const eddy = (k: number, f: number, p: number) =>
        (Math.sin(k * (0.8 * q[0] + 0.3 * q[1] + 0.5 * q[2]) + f * T + p) + 0.5 * Math.sin(2.3 * k * (0.2 * q[0] - 0.7 * q[1] + 0.9 * q[2]) + 2.1 * f * T + 1.7 * p)) / 1.5;
    const swirl = 0.25 + 0.5 * gust;
    const push = WIND_PUSH * speed * speed;
    return [push * (way[0] + swirl * eddy(9, 1.3, 0.4)), push * swirl * 0.5 * eddy(11, 1.7, 2.1), push * (way[2] + swirl * eddy(10, 1.1, 4.4))];
}

/** The point of a ball's center `a`, or of a capsule's line from `a` to `b` when `b` is given, nearest to `p`. */
function nearestOn(p: V3, a: V3, b: V3 | null): V3 {
    if (!b) return a;
    const seg = sub(b, a);
    const l2 = dot(seg, seg);
    const t = l2 > 1e-12 ? Math.min(1, Math.max(0, dot(sub(p, a), seg) / l2)) : 0;
    return add(a, scale(seg, t));
}

/**
 * How far out a collider keeps a swinging bone's end: `radius` (the collider's and the bone's own). For a bone of a
 * group that rests on what it hits (SpringGroup.rests) `posed` is where its end stands in its pose this frame: no
 * farther than that stands from the collider (a ball's center `a`, or a capsule's line to `b`), so the bone is left
 * where its pose has it and only kept from swinging in nearer.
 */
export function colliderReach(radius: number, posed: V3 | null, a: V3, b: V3 | null): number {
    return posed ? Math.min(radius, length(sub(posed, nearestOn(posed, a, b)))) : radius;
}

/** A point kept out of a ball, or of a capsule when `b` is given: the point, or where it is pushed out to. */
export function pushOut(p: V3, a: V3, b: V3 | null, radius: number): V3 {
    const center = nearestOn(p, a, b);
    const d = sub(p, center);
    const dist = length(d);
    return dist < radius && dist > 1e-6 ? add(center, scale(d, radius / dist)) : p;
}

/** How far a bone that rests on a capsule may go sideways round it for each length it has swung out from it (see restOn). */
export const REST_SIDE = 0.5;

/**
 * A resting bone's end kept from going sideways round a capsule (SpringGroup.rests; the capsule from `a` to `b`).
 * From where its pose has it this frame (`posed`) the end `p` may go out from the capsule's line and along it, but
 * sideways round it only as far as it stands clear of the capsule: as far as its pose stands outside `radius` (the
 * collider's and the bone's own), and REST_SIDE of how far it has swung out from its pose. A ball has no way round
 * it: its bones are left as they are.
 */
export function restOn(p: V3, posed: V3, a: V3, b: V3 | null, radius: number): V3 {
    if (!b) return p;
    const line = sub(b, a);
    if (length(line) < 1e-9) return p;
    const out = sub(posed, nearestOn(posed, a, b));
    const far = length(out);
    if (far < 1e-6) return p;
    const n = scale(out, 1 / far);
    const across = cross(normalize(line), n);
    const l = length(across);
    // (straight past the capsule's end: no way round it)
    if (l < 1e-6) return p;
    const side = scale(across, 1 / l);
    const d = sub(p, posed);
    const s = dot(d, side);
    const free = Math.max(0, far - radius) + REST_SIDE * Math.max(0, dot(d, n));
    const held = Math.max(-free, Math.min(free, s));
    return held === s ? p : sub(p, scale(side, s - held));
}

/**
 * A solid object of the scene, in the world's axes (what a spring group with `solids` keeps out of): a box (its middle,
 * its three axes as unit vectors and how far it reaches along each), a ball, a capsule (round the line from `a` to `b`)
 * or a cylinder (its middle, the unit axis it stands along, half its length and its radius).
 */
export type Solid =
    | { kind: 'box'; center: V3; axes: [V3, V3, V3]; half: V3 }
    | { kind: 'ball'; center: V3; radius: number }
    | { kind: 'capsule'; a: V3; b: V3; radius: number }
    | { kind: 'cylinder'; center: V3; axis: V3; half: number; radius: number };

/** A ball round a solid: its middle and how far it reaches from it (to leave out the solids far from a model). */
export function solidBounds(s: Solid): { center: V3; radius: number } {
    switch (s.kind) {
        case 'box':
            return { center: s.center, radius: length(s.half) };
        case 'ball':
            return { center: s.center, radius: s.radius };
        case 'capsule':
            return { center: scale(add(s.a, s.b), 0.5), radius: length(sub(s.b, s.a)) / 2 + s.radius };
        case 'cylinder':
            return { center: s.center, radius: Math.hypot(s.half, s.radius) };
    }
}

/** Any unit vector square to `n`. */
function across(n: V3): V3 {
    return normalize(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
}

/** A point kept out of a cylinder grown by `radius` (through its side or an end, whichever is nearer): the point, or where it is pushed to. */
function outOfCylinder(p: V3, s: Extract<Solid, { kind: 'cylinder' }>, radius: number): V3 {
    const d = sub(p, s.center), y = dot(d, s.axis), side = sub(d, scale(s.axis, y)), r = length(side);
    const R = s.radius + radius, H = s.half + radius;
    if (r >= R || Math.abs(y) >= H) return p;
    if (R - r < H - Math.abs(y)) return add(s.center, add(scale(s.axis, y), scale(r > 1e-9 ? scale(side, 1 / r) : across(s.axis), R)));
    return add(s.center, add(scale(s.axis, y < 0 ? -H : H), side));
}

/**
 * A swinging bone's end kept out of a solid of the scene, `radius` (the bone's thickness) clear of it: the bone turned
 * about its head, its length `len` kept, as little as takes its end out. Out of a box it goes through the face it goes
 * in by (seen from its head), so a thin box (a seat) is not gone through: a bone that comes down onto a seat lies along
 * its top. Out of a ball, a capsule or a cylinder it is pushed to the nearest place of the surface, a few times over
 * (its length kept each time). A head inside the solid itself (in a box, on every one of its axes) is left as it is.
 * Returns the end, or where it is taken to.
 */
export function outOfSolid(head: V3, tail: V3, len: number, s: Solid, radius: number): V3 {
    if (s.kind !== 'box') {
        let p = tail;
        for (let i = 0; i < 12; i++) {
            const out = s.kind === 'ball' ? pushOut(p, s.center, null, s.radius + radius) : s.kind === 'capsule' ? pushOut(p, s.a, s.b, s.radius + radius) : outOfCylinder(p, s, radius);
            if (out === p) break;
            p = add(head, scale(normalize(sub(out, head)), len));
        }
        return p;
    }
    const at = (v: V3): V3 => {
        const d = sub(v, s.center);
        return [dot(d, s.axes[0]), dot(d, s.axes[1]), dot(d, s.axes[2])];
    };
    const q = at(tail), e: V3 = [s.half[0] + radius, s.half[1] + radius, s.half[2] + radius];
    if (Math.abs(q[0]) >= e[0] || Math.abs(q[1]) >= e[1] || Math.abs(q[2]) >= e[2]) return tail;
    // (the face it goes in by: of the faces whose planes the head stands outside, the one the line from it crosses last)
    const h = at(head);
    let face = -1, sign = 1, last = -Infinity;
    for (let i = 0; i < 3; i++) {
        if (Math.abs(h[i]) < e[i]) continue;
        const sg = h[i] > 0 ? 1 : -1, t = (sg * e[i] - h[i]) / (q[i] - h[i]);
        if (t > last) {
            last = t;
            face = i;
            sign = sg;
        }
    }
    if (face < 0) return tail;
    // (turned until its end lies on that face's plane: out along the face's normal by at least `need` of its length)
    const n = scale(s.axes[face], sign), dir = normalize(sub(tail, head)), out = dot(dir, n), need = (e[face] - sign * h[face]) / len;
    if (out >= need) return tail;
    let flat = sub(dir, scale(n, out));
    if (length(flat) < 1e-6) {
        // (straight in: toward the nearer edge, from the box's middle as the head stands off it)
        const off = sub(head, s.center);
        flat = sub(off, scale(n, dot(off, n)));
        if (length(flat) < 1e-6) flat = across(n);
    }
    const way = add(scale(normalize(flat), Math.sqrt(Math.max(0, 1 - need * need))), scale(n, need));
    return add(head, scale(way, len));
}

/** How closed the eyes are, seconds into a blink: they shut fast, hold, and open slower. */
export function blinkCurve(t: number): number {
    if (t < 0) return 0;
    if (t < 0.07) return t / 0.07;
    if (t < 0.11) return 1;
    if (t < 0.23) return 1 - (t - 0.11) / 0.12;
    return 0;
}
/** The length of a blink, seconds. */
export const BLINK_SECONDS = 0.23;

/** A limb's shapes as the weighing needs them (core/model.ts Motion.poseShapes): its keys, ways or angles. */
export interface PoseKeys {
    kind: 'swing' | 'bend';
    axis: readonly number[];
    ways: readonly (readonly number[])[];
    faces: readonly (readonly number[])[];
    angles: readonly number[];
}

/**
 * Where a limb's bone points as another further up (`from`) sees it, in the model's axes at rest: its way at rest
 * (`axis`) turned by the turn from `from` down to it (`chainPose`, the chain's rotations as posed, each in its parent,
 * multiplied from the top down) less that turn at rest (`chainRest`), as `from` stood at rest (`fromRest`, its rotation
 * in the model's axes).
 */
export function poseWay(axis: V3, fromRest: Quat, chainRest: Quat, chainPose: Quat): V3 {
    const turn = qmul(qmul(fromRest, qmul(chainPose, qinv(chainRest))), qinv(fromRest));
    return normalize(rotate(qnormalize(turn), axis), axis);
}

/**
 * Each key's weight for the way a limb's bone points (see poseWay). 'swing': the corners of the triangle (of `faces`,
 * round `ways`) the way points through, each as much as the way points nearer it (where the way meets the triangle's
 * plane, by its corners); 'bend': the two of `angles` (degrees, rising) the angle the way makes with `axis` falls
 * between, each as near as the angle is to it; at an end below or past them, that end's key alone.
 */
export function poseKeyWeights(p: PoseKeys, way: V3): number[] {
    const v = normalize(way);
    if (p.kind === 'bend') {
        const a = p.angles, w = new Array<number>(a.length).fill(0);
        if (!a.length) return w;
        const angle = (Math.acos(Math.min(1, Math.max(-1, dot(v, normalize(p.axis as V3))))) * 180) / Math.PI;
        if (angle <= a[0]) {
            w[0] = 1;
            return w;
        }
        for (let i = 0; i + 1 < a.length; i++) {
            if (angle > a[i + 1]) continue;
            const t = (angle - a[i]) / (a[i + 1] - a[i] || 1);
            w[i] = 1 - t;
            w[i + 1] = t;
            return w;
        }
        w[a.length - 1] = 1;
        return w;
    }
    const w = new Array<number>(p.ways.length).fill(0);
    let best = -1;
    let most = -Infinity;
    let at: V3 = [0, 0, 0];
    for (let f = 0; f < p.faces.length; f++) {
        const [i, j, k] = p.faces[f];
        const A = p.ways[i] as V3 | undefined, B = p.ways[j] as V3 | undefined, C = p.ways[k] as V3 | undefined;
        if (!A || !B || !C) continue;
        const n = cross(sub(B, A), sub(C, A)), nv = dot(n, v), nn = dot(n, n);
        if (nv <= 1e-12 || nn < 1e-18) continue;
        const q = scale(v, dot(n, A) / nv);
        const a = dot(cross(sub(B, q), sub(C, q)), n) / nn, b = dot(cross(sub(C, q), sub(A, q)), n) / nn, c = 1 - a - b;
        const least = Math.min(a, b, c);
        if (least > most) {
            most = least;
            best = f;
            at = [a, b, c];
        }
        if (least >= 0) break;
    }
    if (best < 0) return w;
    const s = at.map((x) => Math.max(0, x)), total = s[0] + s[1] + s[2] || 1;
    p.faces[best].forEach((k, m) => (w[k] += s[m] / total));
    return w;
}
