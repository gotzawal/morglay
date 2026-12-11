import { MeshRenderer, Quaternion, Time, Vector3, type AnimatorComponent, type Object3D } from '@orillusion/core';
import type { MotionDoc, SpringGroupDoc } from '../core/model';
import {
    add, BLINK_SECONDS, blinkCurve, boneMatcher, colliderReach, length, liftTurns, normalize, outOfSolid, poseKeyWeights, poseWay, pushOut, qinv, qmul, qnormalize, restAxis, restOn, rotate, rotationBetween,
    rotationOf, scale, shareTurn, solidBounds, springRest, springStep, sub, twistShare, windAt, type PoseKeys, type Quat, type Solid, type SpringState, type V3,
} from '../core/rigMotion';

// A model's motion on top of its clip (NodeDoc.motion): bones held in a pose
// given by hand, bones that rise with
// a limb (a shoulder with its arm), twist bones that
// take a share of a joint's twist, bones that swing as springs, a face
// moved by its bones, and meshes' shapes set by how the limbs stand. It runs inside the animator's update, after the clip
// has posed the skeleton (the animator's solvers), so it works the same in
// the editor's preview and in Play.
//
// The animator writes every bone its clip moves each frame, so what is read
// here at the start of a frame is the pose to swing around and to offset
// from; nothing has to be undone. A bone nothing writes (a model with no
// clip, or a clip that leaves it alone) keeps what was set last: the springs
// know their own last turn and swing round the rest pose then.

interface Bone {
    name: string;
    obj: Object3D;
    parent: Bone | null;
    /** Rest translation and rotation in the parent, and the rest rotation in the model's own axes. */
    t: V3;
    q: Quat;
    restWorld: Quat;
}

interface Swinging {
    bone: Bone;
    group: SpringGroupDoc;
    /** Where the bone points along itself, in its own space, and how long it is. */
    dir: V3;
    len: number;
    state: SpringState | null;
    /** Colliders it stays out of (the ones it does not already touch at rest; all of its group's, if the group rests on them). */
    hits: Collider[];
    /** The turn written here last frame: still there, nothing posed the bone since (no clip, or one without it). */
    written: Quat | null;
}

interface Collider {
    set: string;
    bone: Bone;
    to: Bone | null;
    /** The ball's center (a capsule's first end) in the bone's own space. */
    local: V3;
    /** A capsule's other end in the bone's own space, when it has no second bone. */
    tail: V3 | null;
    radius: number;
    a: V3;
    b: V3 | null;
}

interface FaceBone {
    bone: Bone;
    /** By expression: how far it moves, in its parent's space. */
    offsets: Map<string, V3>;
}

interface Twisting {
    bone: Bone;
    source: Bone;
    weight: number;
    /** Which way each runs along itself at rest, in its own frame. */
    axis: V3;
    sourceAxis: V3;
    /** It takes its share of its source's whole turn, not only of its twist. */
    whole: boolean;
    /** Taking the whole turn, the side of the joint it stands for (more of the turn as its source swings away from it). */
    side: { along: V3; toward: V3; gain: number } | null;
    /** Taking the whole turn: of its source's swing only (none of its turn about its own length), by way of `along` if it has one. */
    swing: boolean;
    along: V3 | null;
    /**
     * Taking the whole turn from a source that hangs from another bone than it does: the bones from the two's nearest
     * common one down to its own parent (`up`) and down to its source's parent (`down`), by which its parent sees its
     * source's parent; and how that stood to its parent at rest (`rest`). Null under the same parent.
     */
    via: { up: Bone[]; down: Bone[]; rest: Quat } | null;
}

interface Lifting {
    /** The bone that rises (a shoulder) and the one right under it it rises with (its upper arm). */
    bone: Bone;
    of: Bone;
    share: number;
    ease: number;
    from: number;
    /** Which way each runs along itself at rest, in its own frame; the model's up as the bone's parent has it at rest. */
    axis: V3;
    ofAxis: V3;
    up: V3;
    /** Each one's turn as it was posed last (by its clip, or its rest), and the turn written here last frame (see Swinging.written). */
    posed: Quat;
    ofPosed: Quat;
    written: Quat | null;
    ofWritten: Quat | null;
}

interface Posing {
    keys: PoseKeys;
    axis: V3;
    /** The bones from the one under `from` down to the limb's bone, parents first; their turn from `from` at rest. */
    chain: Bone[];
    chainRest: Quat;
    /** The bone it is told against. */
    from: Bone;
    /** Each key's moves of bones (their shifts in their parents' axes, at the key's weight). */
    moves: { bone: Bone; shift: V3 }[][];
    /** Each key's morph targets. */
    binds: { renderer: MeshRenderer; index: number }[][];
}

/** A bone's head must not jump further than this in a frame (a clip that loops back to its start): the springs start over. */
const TELEPORT = 0.5;
/** How fast an expression blends in, per second. */
const BLEND = 10;

/**
 * Every mesh renderer under an object, skinned ones too. (The engine keeps a component under its own class: asked for
 * MeshRenderer, getComponentsInChild finds none of the skinned ones, which are a kind of it.)
 */
function renderersUnder(root: Object3D | null): MeshRenderer[] {
    const out: MeshRenderer[] = [];
    const visit = (o: Object3D) => {
        for (const c of o.components.values()) if (c instanceof MeshRenderer) out.push(c);
        for (const child of o.entityChildren as Object3D[]) if (child?.components) visit(child);
    };
    if (root) visit(root);
    return out;
}

const position = (o: Object3D): V3 => {
    const m = o.transform.worldMatrix.rawData;
    return [m[12], m[13], m[14]];
};
const worldRotation = (o: Object3D | null): Quat => (o ? rotationOf(o.transform.worldMatrix.rawData) : [0, 0, 0, 1]);

/** How far from the model's place (past a solid's own reach) the scene's solids are minded, meters: farther, its springs cannot reach them. */
const NEAR_SOLID = 4;

/** The collider sets a group stays out of (its `hit`: names separated by commas or spaces). */
const hitSetCache = new Map<string, Set<string>>();
function hitSets(g: SpringGroupDoc): Set<string> {
    let s = hitSetCache.get(g.hit);
    if (!s) hitSetCache.set(g.hit, (s = new Set(g.hit.split(/[\s,]+/).filter(Boolean))));
    return s;
}

export class CharacterMotion {
    private bones = new Map<string, Bone>();
    private swinging: Swinging[] = [];
    private colliders: Collider[] = [];
    private face: FaceBone[] = [];
    private twisting: Twisting[] = [];
    private lifting: Lifting[] = [];
    /** The bones the pose given by hand holds (by name), each with the turn written here last frame (see Swinging.written). */
    private held = new Map<string, Quat>();
    private posing: Posing[] = [];
    /** The bones the pose shapes move (each set where it stands at rest and their keys move it, every frame). */
    private shifted: Bone[] = [];
    /** Each renderer's morph targets as the pose shapes set them last (set again only when they change). */
    private morphs = new Map<MeshRenderer, Float32Array>();
    /** The pose shapes' weights as they were set last: each renderer's morph targets', by their numbers (for a tool that poses the mesh as it is shown). */
    get shapeWeights(): ReadonlyMap<MeshRenderer, Float32Array> { return this.morphs; }
    private weights = new Map<string, number>();
    private structure = '';
    private doc: MotionDoc;
    private lastStep = 0;
    /** Seconds the model's wind has blown (its gusts and eddies go on from where they were). */
    private windTime = 0;
    private blinkAt = 1.5;
    private blinkTime = Infinity;
    private readonly tmpQ = new Quaternion();
    private readonly tmpV = new Vector3();

    /**
     * `root`: the model, under which the meshes its pose shapes set are. `solids`: the scene's solid objects as they stand
     * this frame, which the spring groups with `solids` stay out of.
     */
    constructor(private animator: AnimatorComponent, doc: MotionDoc, private root: Object3D | null = null, private solids: (() => readonly Solid[]) | null = null) {
        this.doc = doc;
        this.readSkeleton();
        this.build();
        animator.addIK(this);
    }

    /** New settings: what changed only in what is shown (the expression, blinking, swaying) keeps the springs where they are. */
    update(doc: MotionDoc) {
        this.doc = doc;
        this.build();
    }

    dispose() {
        this.animator.removeIK(this);
        this.swinging = [];
        this.face = [];
        this.twisting = [];
        this.liftsBack();
        this.poseBack(new Map());
        this.posing = [];
        this.clearMorphs();
        this.bonesBack();
    }

    /** How many bones swing, how many a face moves, how many twist: for the inspector. */
    get counts(): { springs: number; face: number; colliders: number; twist: number; lift: number; poseShapes: number } {
        return { springs: this.swinging.length, face: this.face.length, colliders: this.colliders.length, twist: this.twisting.length, lift: this.lifting.length, poseShapes: this.posing.length };
    }

    private readSkeleton() {
        const avatar = this.animator.getAvatar();
        if (!avatar) return;
        const byId = new Map<number, Bone>();
        // The avatar lists parents before their children.
        for (const b of avatar.boneData) {
            const obj = this.animator.getJointObject(b.boneName);
            if (!obj) continue;
            const parent = byId.get(b.parentBoneID) ?? null;
            const q: Quat = [b.q.x, b.q.y, b.q.z, b.q.w];
            const bone: Bone = { name: b.boneName, obj, parent, t: [b.t.x, b.t.y, b.t.z], q, restWorld: parent ? qmul(parent.restWorld, q) : q };
            byId.set(b.boneID, bone);
            this.bones.set(bone.name, bone);
        }
    }

    private build() {
        const d = this.doc;
        const structure = JSON.stringify([d.springs, d.colliders, d.expressions, d.twist, d.lift, d.poseShapes]);
        if (structure === this.structure) return;
        this.structure = structure;

        // ---- colliders
        this.colliders = [];
        for (const c of d.colliders) {
            const bone = this.bones.get(c.bone);
            if (!bone) continue;
            const to = c.to ? (this.bones.get(c.to) ?? null) : null;
            // The offset is given in the model's axes at rest: into the bone's own.
            const local = rotate(qinv(bone.restWorld), c.offset as V3);
            const tail = !to && c.tail && length(c.tail as V3) > 1e-6 ? rotate(qinv(bone.restWorld), c.tail as V3) : null;
            this.colliders.push({ set: c.set, bone, to, local, tail, radius: c.radius, a: [0, 0, 0], b: null });
        }

        // ---- swinging bones: each bone to the first group that names it, parents before children
        const taken = new Set<Bone>();
        const children = new Map<Bone, Bone[]>();
        for (const b of this.bones.values()) if (b.parent) (children.get(b.parent) ?? children.set(b.parent, []).get(b.parent)!).push(b);
        const chainKey = (name: string) => name.replace(/\d+/g, '#');
        this.swinging = [];
        // A group's bones: those its patterns name, and every bone under the chains it starts.
        const groups = d.springs.map((g) => {
            const named = boneMatcher(g.bones);
            const starts = boneMatcher(g.chains ?? '');
            const under = new Set<Bone>();
            const add = (b: Bone) => {
                if (under.has(b)) return;
                under.add(b);
                for (const c of children.get(b) ?? []) add(c);
            };
            if (g.chains) for (const b of this.bones.values()) if (starts(b.name)) add(b);
            return { g, match: (b: Bone) => under.has(b) || named(b.name) };
        });
        for (const bone of this.bones.values()) {
            const found = groups.find((x) => x.match(bone));
            if (!found || taken.has(bone)) continue;
            taken.add(bone);
            // It points at the next bone of its chain; the last one goes on the way it came.
            const kids = (children.get(bone) ?? []).filter((c) => found.match(c));
            const next = kids.find((c) => chainKey(c.name) === chainKey(bone.name)) ?? kids[0];
            let dir: V3;
            let len: number;
            if (next) {
                dir = normalize(next.t);
                len = length(next.t);
            } else {
                const along = rotate(qinv(bone.q), bone.t);
                dir = normalize(along);
                len = Math.min(0.05, length(along) * 0.6);
            }
            if (len < 1e-5) continue;
            this.swinging.push({ bone, group: found.g, dir, len, state: null, hits: this.colliders.filter((c) => hitSets(found.g).has(c.set)), written: null });
        }

        // ---- twist bones: each turns about its length by its share of its source's twist (or by its share of its
        // source's whole turn). A bone's length runs toward the bones under it that carry the skeleton on, not
        // toward chains hanging from it to swing (they may hang off to its side), nor toward the twist and share
        // bones that only turn with it (one may stand well off its line).
        const axes = new Map<Bone, V3>(), swung = new Set(this.swinging.map((s) => s.bone));
        const helping = new Set((d.twist ?? []).map((t) => this.bones.get(t.bone)).filter((b): b is Bone => !!b));
        const axisOf = (b: Bone): V3 => {
            let a = axes.get(b);
            if (!a) axes.set(b, (a = restAxis((children.get(b) ?? []).filter((c) => !swung.has(c) && !helping.has(c)).map((c) => c.t), b.q, b.t, b.parent ? axisOf(b.parent) : null)));
            return a;
        };
        this.twisting = [];
        const upTo = (b: Bone | null): Bone[] => { const out: Bone[] = []; for (let x = b; x; x = x.parent) out.unshift(x); return out; };
        const viaOf = (bone: Bone, source: Bone): Twisting['via'] => {
            if (bone.parent === source.parent) return null;
            const a = upTo(bone.parent), c = upTo(source.parent);
            let k = 0;
            while (k < a.length && k < c.length && a[k] === c[k]) k++;
            return { up: a.slice(k), down: c.slice(k), rest: qmul(qinv(bone.parent?.restWorld ?? [0, 0, 0, 1]), source.parent?.restWorld ?? [0, 0, 0, 1]) };
        };
        for (const t of d.twist ?? []) {
            const bone = this.bones.get(t.bone);
            const source = this.bones.get(t.of);
            if (!bone || !source || bone === source || !t.weight) continue;
            const side = t.whole && t.along && t.toward && t.gain ? { along: t.along as V3, toward: t.toward as V3, gain: t.gain } : null;
            const along = t.whole && t.swing && t.along && length(t.along as V3) > 1e-9 ? (t.along as V3) : null;
            this.twisting.push({ bone, source, weight: t.weight, axis: axisOf(bone), sourceAxis: axisOf(source), whole: !!t.whole, side, swing: !!(t.whole && t.swing), along, via: t.whole ? viaOf(bone, source) : null });
        }
        // (one that hangs from another of them takes its turn from where that one stands this frame: after it)
        const depth = (b: Bone) => { let n = 0; for (let x = b.parent; x; x = x.parent) n++; return n; };
        this.twisting = this.twisting.map((w, i) => ({ w, i, d: depth(w.bone) })).sort((a, b) => a.d - b.d || a.i - b.i).map((x) => x.w);

        // ---- bones that rise with a limb: each with the bone right under it that it rises with
        this.liftsBack();
        for (const l of d.lift ?? []) {
            const bone = this.bones.get(l.bone), of = this.bones.get(l.of);
            if (!bone || !of || of.parent !== bone || !l.share) continue;
            const up = normalize(rotate(qinv(bone.parent?.restWorld ?? [0, 0, 0, 1]), normalize((l.up ?? [0, 1, 0]) as V3, [0, 1, 0])), [0, 1, 0]);
            this.lifting.push({ bone, of, share: l.share, ease: l.ease, from: l.from ?? 0, axis: axisOf(bone), ofAxis: axisOf(of), up, posed: [...bone.q], ofPosed: [...of.q], written: null, ofWritten: null });
        }

        // ---- the face: every bone an expression moves, with its offsets in its parent's space
        const face = new Map<Bone, FaceBone>();
        for (const [name, offsets] of Object.entries(d.expressions)) {
            for (const [boneName, offset] of Object.entries(offsets)) {
                const bone = this.bones.get(boneName);
                if (!bone) continue;
                const entry = face.get(bone) ?? face.set(bone, { bone, offsets: new Map() }).get(bone)!;
                const toParent = bone.parent ? qinv(bone.parent.restWorld) : ([0, 0, 0, 1] as Quat);
                entry.offsets.set(name, rotate(toParent, offset as V3));
            }
        }
        this.face = [...face.values()];
        for (const name of this.weights.keys()) if (!(name in d.expressions)) this.weights.delete(name);

        // ---- pose shapes: each limb's chain from the bone it is told against, its keys' targets by their meshes' names,
        // the bones its keys move by name
        this.clearMorphs();
        this.bonesBack();
        this.posing = [];
        // (a mesh's node holds one object a primitive, each named after the mesh with its number: told by the node's
        // name, they are found under it; a renderer on an object of that very name is found too)
        const renderers = new Map<string, MeshRenderer[]>();
        for (const r of renderersUnder(this.root)) {
            const own = r.object3D?.name ?? '', node = (r.object3D?.parent?.object3D as Object3D | undefined)?.name ?? '';
            for (const name of new Set([node, own])) if (name) (renderers.get(name) ?? renderers.set(name, []).get(name)!).push(r);
        }
        for (const p of d.poseShapes ?? []) {
            const bone = this.bones.get(p.bone), from = this.bones.get(p.from);
            if (!bone || !from || bone === from) continue;
            const chain: Bone[] = [];
            for (let b: Bone | null = bone; b && b !== from; b = b.parent) chain.unshift(b);
            if (chain[0]?.parent !== from) continue;
            const keys: PoseKeys = { kind: p.kind, axis: p.axis, ways: p.ways, faces: p.faces, angles: p.angles };
            const count = p.kind === 'swing' ? p.ways.length : p.angles.length;
            const binds = Array.from({ length: count }, (_, k) => (p.binds[k] ?? []).flatMap((b) => (renderers.get(b.mesh) ?? []).map((renderer) => ({ renderer, index: b.index }))));
            const moves = Array.from({ length: count }, (_, k) => (p.moves?.[k] ?? []).flatMap((m) => { const b = this.bones.get(m.bone); return b ? [{ bone: b, shift: m.shift as V3 }] : []; }));
            this.posing.push({ keys, axis: normalize(p.axis as V3), chain, chainRest: chain.reduce<Quat>((q, b) => qmul(q, b.q), [0, 0, 0, 1]), from, binds, moves });
        }
        this.shifted = [...new Set(this.posing.flatMap((p) => p.moves.flat().map((m) => m.bone)))];
    }

    /** The bones that rose with their limbs, and those, back as they were posed last. */
    private liftsBack() {
        for (const l of this.lifting) {
            if (l.written && this.holds(l.bone, l.written)) this.turn(l.bone, l.posed);
            if (l.ofWritten && this.holds(l.of, l.ofWritten)) this.turn(l.of, l.ofPosed);
        }
        this.lifting = [];
    }

    private turn(bone: Bone, q: Quat): Quat {
        const t = bone.obj.transform;
        this.tmpQ.set(q[0], q[1], q[2], q[3]);
        t.localRotQuat = this.tmpQ;
        return [t.localRotQuat.x, t.localRotQuat.y, t.localRotQuat.z, t.localRotQuat.w];
    }

    /** The bones the pose shapes moved, back where they stand at rest. */
    private bonesBack() {
        for (const b of this.shifted) {
            this.tmpV.set(b.t[0], b.t[1], b.t[2]);
            b.obj.transform.localPosition = this.tmpV;
        }
        this.shifted = [];
    }

    /** Every morph target the pose shapes set back to nothing. */
    private clearMorphs() {
        for (const [r, values] of this.morphs) values.forEach((v, i) => v && r.setMorphInfluenceIndex(i, 0));
        this.morphs.clear();
    }

    /** Called by the animator once the clip has posed the bones. */
    solve() {
        const dt = Math.max(0, Time.delta * 0.001);
        this.solvePose();
        this.solveLift();
        this.solveTwist();
        this.solvePoseShapes();
        this.solveFace(dt);
        if (this.doc.sway && this.swinging.length) this.solveSprings(dt);
        else {
            for (const s of this.swinging) {
                // Swung by the springs and left so while nothing poses it: back to its rest.
                if (s.written && this.holds(s.bone, s.written)) {
                    this.tmpQ.set(s.bone.q[0], s.bone.q[1], s.bone.q[2], s.bone.q[3]);
                    s.bone.obj.transform.localRotQuat = this.tmpQ;
                }
                s.state = null;
                s.written = null;
            }
        }
    }

    /** Whether a bone's turn is still the one given (the engine keeps a turn exactly as it is set). */
    private holds(bone: Bone, q: Quat): boolean {
        const r = bone.obj.transform.localRotQuat;
        return r.x === q[0] && r.y === q[1] && r.z === q[2] && r.w === q[3];
    }

    /** The bones the pose given by hand names, held in its turns over the clip's: before everything that follows a pose. */
    private solvePose() {
        const pose = this.doc.pose, now = new Map<string, Quat>();
        for (const name in pose) {
            const bone = this.bones.get(name);
            if (bone) now.set(name, this.turn(bone, qnormalize(pose[name] as Quat)));
        }
        this.poseBack(now);
    }

    /**
     * The bones the pose held last frame and holds no more (not in `now`), back at rest where nothing has posed them
     * since (no clip, or one without them: they would stay as they were left). One a lift has turned since (a shoulder
     * raised, its arm turned back) holds the lift's turn: the lift is told it stands at rest, and puts it there.
     */
    private poseBack(now: Map<string, Quat>) {
        for (const [name, q] of this.held) {
            const bone = this.bones.get(name);
            if (!bone || now.has(name)) continue;
            const risen = this.lifting.find((l) => l.bone === bone && l.written && this.holds(bone, l.written));
            const limb = this.lifting.find((l) => l.of === bone && l.ofWritten && this.holds(bone, l.ofWritten));
            if (risen) risen.posed = [...bone.q];
            else if (limb) limb.ofPosed = [...bone.q];
            else if (this.holds(bone, q)) this.turn(bone, bone.q);
        }
        this.held = now;
    }

    /**
     * The bones that rise with a limb (a shoulder with its arm), from how the clip has them this frame: before the
     * twist and share bones, which take their turns from the limb's bone as it then stands in the risen one. A bone
     * still holding what was written here last frame was posed by nothing since (no clip, or one without it): it is
     * taken as it was posed last, not as it was left, or it would never come down again.
     */
    private solveLift() {
        for (const l of this.lifting) {
            const now = (b: Bone): Quat => { const r = b.obj.transform.localRotQuat; return [r.x, r.y, r.z, r.w]; };
            const held = !!l.written && this.holds(l.bone, l.written), ofHeld = !!l.ofWritten && this.holds(l.of, l.ofWritten);
            const pose = held ? l.posed : now(l.bone), ofPose = ofHeld ? l.ofPosed : now(l.of);
            l.posed = pose;
            l.ofPosed = ofPose;
            const t = liftTurns(l.bone.q, pose, l.axis, l.of.q, ofPose, l.ofAxis, l.up, l.share, l.ease, l.from);
            l.written = t ? this.turn(l.bone, t.bone) : held ? (this.turn(l.bone, pose), null) : null;
            l.ofWritten = t ? this.turn(l.of, t.of) : ofHeld ? (this.turn(l.of, ofPose), null) : null;
        }
    }

    /** The twist bones from their sources' turns as the clip has them this frame (whatever the clip gave the twist bones goes). */
    private solveTwist() {
        for (const w of this.twisting) {
            const s = w.source.obj.transform.localRotQuat;
            const pose: Quat = [s.x, s.y, s.z, s.w];
            let q: Quat;
            if (!w.whole) q = twistShare(w.bone.q, w.axis, w.source.q, pose, w.sourceAxis, w.weight);
            else {
                // (what its source has turned in its own parent, and the way it ran there at rest; under another bone
                // than its source's parent, both as its own parent sees that one now, by the bones between the two:
                // the joint's own turn, not what those bones have turned)
                const now = (b: Bone): Quat => { const r = b.obj.transform.localRotQuat; return [r.x, r.y, r.z, r.w]; };
                const down = (bones: Bone[]) => bones.reduce<Quat>((a, b) => qmul(a, now(b)), [0, 0, 0, 1]);
                const own = qmul(pose, qinv(w.source.q)), ran = rotate(w.source.q, w.sourceAxis), how = { swing: w.swing, along: w.swing ? w.along : w.side?.along, toward: w.side?.toward, gain: w.side?.gain };
                if (!w.via) q = shareTurn(w.bone.q, own, ran, w.weight, how);
                else {
                    const seen = qmul(qinv(down(w.via.up)), down(w.via.down)), carried = qmul(seen, qinv(w.via.rest));
                    q = shareTurn(w.bone.q, qmul(seen, qmul(own, qinv(seen))), rotate(seen, ran), w.weight, { ...how, along: how.along ? rotate(carried, how.along) : how.along, toward: how.toward ? rotate(carried, how.toward) : how.toward });
                }
            }
            this.tmpQ.set(q[0], q[1], q[2], q[3]);
            w.bone.obj.transform.localRotQuat = this.tmpQ;
        }
    }

    /**
     * The meshes' pose shapes from how the limbs stand this frame: each key's targets at its weight, added up; and the
     * bones they move, each by its keys' shifts at their weights (before the springs, which swing them from there).
     */
    private solvePoseShapes() {
        if (!this.posing.length) return;
        const now = new Map<MeshRenderer, Float32Array>(), moved = new Map<Bone, V3>();
        for (const p of this.posing) {
            const pose = p.chain.reduce<Quat>((q, b) => {
                const r = b.obj.transform.localRotQuat;
                return qmul(q, [r.x, r.y, r.z, r.w]);
            }, [0, 0, 0, 1]);
            const weights = poseKeyWeights(p.keys, poseWay(p.axis, p.from.restWorld, p.chainRest, pose));
            weights.forEach((w, k) => {
                if (w < 1e-4) return;
                for (const { renderer, index } of p.binds[k]) {
                    let values = now.get(renderer);
                    if (!values) now.set(renderer, (values = new Float32Array(Math.max(64, index + 1))));
                    if (index < values.length) values[index] += w;
                }
                for (const { bone, shift } of p.moves[k] ?? []) {
                    const a = moved.get(bone) ?? moved.set(bone, [0, 0, 0]).get(bone)!;
                    a[0] += w * shift[0];
                    a[1] += w * shift[1];
                    a[2] += w * shift[2];
                }
            });
        }
        for (const b of this.shifted) {
            const a = moved.get(b);
            this.tmpV.set(b.t[0] + (a?.[0] ?? 0), b.t[1] + (a?.[1] ?? 0), b.t[2] + (a?.[2] ?? 0));
            b.obj.transform.localPosition = this.tmpV;
        }
        for (const [r, values] of now) {
            const was = this.morphs.get(r);
            values.forEach((v, i) => {
                if ((was?.[i] ?? 0) !== v) r.setMorphInfluenceIndex(i, v);
            });
        }
        // (a renderer no key weighs now: back to nothing)
        for (const [r, was] of this.morphs) if (!now.has(r)) was.forEach((v, i) => v && r.setMorphInfluenceIndex(i, 0));
        this.morphs = now;
    }

    private solveFace(dt: number) {
        if (!this.face.length) return;
        const d = this.doc;
        const k = Math.min(1, dt * BLEND);
        for (const name of Object.keys(d.expressions)) {
            if (name === 'blink') continue;
            const now = this.weights.get(name) ?? 0;
            this.weights.set(name, now + ((name === d.expression ? 1 : 0) - now) * k);
        }
        // The blink comes on its own, at uneven intervals.
        let blink = 0;
        if (d.blink && 'blink' in d.expressions) {
            this.blinkAt -= dt;
            if (this.blinkAt <= 0) {
                this.blinkTime = 0;
                this.blinkAt = 2.2 + Math.random() * 3;
            }
            if (this.blinkTime <= BLINK_SECONDS) {
                blink = blinkCurve(this.blinkTime);
                this.blinkTime += dt;
            }
        }
        this.weights.set('blink', d.expression === 'blink' ? 1 : blink);

        for (const f of this.face) {
            let x = f.bone.t[0], y = f.bone.t[1], z = f.bone.t[2];
            for (const [name, o] of f.offsets) {
                const w = this.weights.get(name) ?? 0;
                if (w < 1e-4) continue;
                x += o[0] * w;
                y += o[1] * w;
                z += o[2] * w;
            }
            this.tmpV.set(x, y, z);
            f.bone.obj.transform.localPosition = this.tmpV;
        }
    }

    private solveSprings(dt: number) {
        for (const c of this.colliders) {
            const m = c.bone.obj.transform.worldMatrix.rawData;
            const at = (l: V3): V3 => [m[0] * l[0] + m[4] * l[1] + m[8] * l[2] + m[12], m[1] * l[0] + m[5] * l[1] + m[9] * l[2] + m[13], m[2] * l[0] + m[6] * l[1] + m[10] * l[2] + m[14]];
            c.a = at(c.local);
            c.b = c.to ? position(c.to.obj) : c.tail ? at(c.tail) : null;
        }
        const ratio = this.lastStep > 0 && dt > 0 ? Math.min(2, Math.max(0.5, dt / this.lastStep)) : 1;
        this.lastStep = dt;
        // (the model's wind, if it blows: on each bone's end as much as its group takes it, see windAt)
        const wind = this.doc.wind, windy = !!wind && wind.speed > 0;
        if (windy && dt > 0) this.windTime += dt;
        // (the scene's solids near the model, asked for once a frame and only by a group that stays out of them)
        let near: readonly Solid[] | null = null;
        const nearSolids = (): readonly Solid[] => {
            if (near) return near;
            const all = this.solids?.() ?? [];
            const at = this.root ? position(this.root) : null;
            near = at ? all.filter((so) => { const b = solidBounds(so); return length(sub(b.center, at)) < b.radius + NEAR_SOLID; }) : all;
            return near;
        };
        for (const s of this.swinging) {
            const t = s.bone.obj.transform;
            // The pose the clip gave it this frame: what it swings around. A bone still holding what was
            // written here last frame was posed by nothing since (a model with no clip, or a clip without
            // it): it swings round its rest, not round where it was left, which would sag further each frame.
            const pose: Quat = s.written && this.holds(s.bone, s.written) ? [...s.bone.q] : [t.localRotQuat.x, t.localRotQuat.y, t.localRotQuat.z, t.localRotQuat.w];
            const parent = worldRotation((s.bone.parent?.obj ?? (s.bone.obj.parent?.object3D as Object3D)) || null);
            const head = position(s.bone.obj);
            const restDir = normalize(rotate(qmul(parent, pose), s.dir));
            if (!s.state || length(sub(head, s.state.headPrev)) > TELEPORT) {
                s.state = springRest(head, restDir, s.len);
                // What it already touches at rest it is not pushed out of (it would pop). A group that rests
                // on what it hits keeps them all: each is held to where the bone's pose has it (below).
                const tail = s.state.cur;
                const sets = hitSets(s.group);
                s.hits = this.colliders.filter((c) => sets.has(c.set) && (s.group.rests || pushOut(tail, c.a, c.b, c.radius + s.group.radius) === tail));
                continue;
            }
            if (dt <= 0) continue;
            const radius = s.group.radius;
            const hits = s.hits;
            // A group that rests on what it hits (its bones lie on a limb): a collider reaches only as far as
            // the bone's pose stands from it this frame, where that is nearer than it keeps bones; so the
            // bone stays where its pose has it and swings away from the collider or along it, not into it;
            // nor sideways round a capsule farther than restOn lets it.
            const posed: V3 | null = s.group.rests && hits.length ? [head[0] + restDir[0] * s.len, head[1] + restDir[1] * s.len, head[2] + restDir[2] * s.len] : null;
            const reach = hits.map((c) => colliderReach(c.radius + radius, posed, c.a, c.b));
            const takes = s.group.wind ?? 1;
            const air = windy && takes > 0 ? scale(windAt(wind, this.windTime, s.state.cur), takes) : undefined;
            let dir = springStep(s.state, head, restDir, s.len, s.group, dt, ratio, hits.length ? (p) => {
                let out = p;
                hits.forEach((c, i) => {
                    if (posed) out = restOn(out, posed, c.a, c.b, c.radius + radius);
                    out = pushOut(out, c.a, c.b, reach[i]);
                });
                return out;
            } : undefined, air);
            // Out of the scene's solid objects, past the limit if need be: a chair is not gone through.
            if (s.group.solids && this.solids) {
                const end = add(head, scale(dir, s.len));
                let out = end;
                for (const so of nearSolids()) out = outOfSolid(head, out, s.len, so, radius);
                if (out !== end) {
                    dir = normalize(sub(out, head), dir);
                    s.state.cur = add(head, scale(dir, s.len));
                }
            }
            // Turn the bone from where its pose points to where it points now, in the parent's space.
            const turn = rotationBetween(restDir, dir);
            const local = qmul(qmul(qmul(qinv(parent), turn), parent), pose);
            this.tmpQ.set(local[0], local[1], local[2], local[3]);
            t.localRotQuat = this.tmpQ;
            s.written = [t.localRotQuat.x, t.localRotQuat.y, t.localRotQuat.z, t.localRotQuat.w];
        }
    }
}
