// A character's motion data between the editor and the character format v1
// (editor/CHARACTERS.md section 4):
// - springs: the editor's groups name bones (patterns, and bones that start
//   chains); the file's chains start at a node and take all under it,
// - colliders: the editor puts a ball's center (or a capsule's ends) in the
//   model's axes at rest; the file in the node's own frame at rest,
// - expressions: the editor moves face bones by offsets in the model's axes
//   at rest; the file's bone binds move a node in its parent's frame at rest
//   (and may turn it, change morphs, colors and layers, which the editor's
//   face does not do yet: they stay in the file as they were),
// - twist bones: the editor names a twist bone and the bone it takes a share
//   of; the file's humanoid data names the twist bone's node and its source's
//   humanoid bone,
// - lift: the editor names the bone that rises and the one it rises with;
//   the file names their humanoid bones,
// - pose shapes: the editor names the bones and the meshes (their nodes),
//   its ways in the model's axes; the file names humanoid bones and mesh
//   nodes by number, its ways in the scene's axes.

import { BLINK_SECONDS, boneMatcher, qinv, qmul, rotate, sub, type Quat, type V3 } from './rigMotion';
import { EXPRESSION_PRESETS, matrixRotation, parentsOf, restMatrices, type MglCharacter, type MglExpression, type MglHumanoid, type MglSprings } from './mgl';
import type { LiftBoneDoc, MotionDoc, PoseShapeDoc, SpringColliderDoc, SpringGroupDoc, TwistBoneDoc } from './model';

/** The nodes of a file at rest, in the model's axes (the frame its skeleton hangs in). */
export interface RestSkeleton {
    names: string[];
    parent: number[];
    rot: Quat[];
    pos: V3[];
    byName: Map<string, number>;
    /** The turn from the scene's axes into the model's. */
    toModel: Quat;
}

/**
 * The file's nodes at rest. The model's axes are those of the node the
 * skeleton (the first skin's top joint) hangs under, as the editor's motion
 * reads them; a file without a skin uses the scene's.
 */
export function restSkeleton(json: any): RestSkeleton {
    const nodes: any[] = json.nodes ?? [];
    const parent = parentsOf(json);
    const world = restMatrices(json, parent);
    const joints = new Set<number>(json.skins?.[0]?.joints ?? []);
    const top = [...joints].find((j) => !joints.has(parent[j]));
    const frame = top !== undefined && parent[top] >= 0 ? world[parent[top]] : null;
    const toModel: Quat = frame ? qinv(matrixRotation(frame)) : [0, 0, 0, 1];
    const origin: V3 = frame ? [frame[12], frame[13], frame[14]] : [0, 0, 0];
    const names = nodes.map((n, i) => (typeof n?.name === 'string' && n.name ? n.name : `node_${i}`));
    const byName = new Map<string, number>();
    names.forEach((n, i) => byName.has(n) || byName.set(n, i));
    return {
        names,
        parent,
        rot: world.map((m) => qmul(toModel, matrixRotation(m))),
        pos: world.map((m) => rotate(toModel, sub([m[12], m[13], m[14]], origin))),
        byName,
        toModel,
    };
}

const IDENTITY: Quat = [0, 0, 0, 1];
const parentRot = (s: RestSkeleton, i: number): Quat => (s.parent[i] >= 0 ? s.rot[s.parent[i]] : IDENTITY);
/** A name as a bone pattern (core/rigMotion.ts boneMatcher): spaces and commas become *. */
const asPattern = (name: string) => name.replace(/[\s,]+/g, '*');
const round = (v: V3, digits = 6): V3 => v.map((x) => Math.round(x * 10 ** digits) / 10 ** digits) as V3;
const isIdentity = (q: readonly number[] | undefined) => !q || (Math.abs(q[0]) < 1e-6 && Math.abs(q[1]) < 1e-6 && Math.abs(q[2]) < 1e-6);

// ---------------------------------------------------------------- file to editor

export interface MotionFromFile {
    springs: SpringGroupDoc[];
    colliders: SpringColliderDoc[];
    expressions: Record<string, Record<string, V3>>;
    blink: boolean;
    twist: TwistBoneDoc[];
    lift: LiftBoneDoc[];
    poseShapes: PoseShapeDoc[];
    notes: string[];
}

/** Over how many degrees a lift comes in, when the file does not say: none, it rises at the full rate from its start. */
export const LIFT_EASE = 0;

/**
 * How a share bone takes its turn (Motion.twist `swing`, and its side: `along`, `toward`, `gain`), as the file and the
 * editor both carry it: a side is all three or none; one taking the swing only may have `along` without a side.
 */
function sideOf(t: { swing?: unknown; along?: unknown; toward?: unknown; gain?: unknown }): { swing?: true; along?: V3; toward?: V3; gain?: number } {
    const v3 = (v: unknown): V3 | null => (Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x)) ? [v[0], v[1], v[2]] : null);
    const along = v3(t.along), toward = v3(t.toward), gain = typeof t.gain === 'number' && Number.isFinite(t.gain) ? t.gain : 0;
    const there = along && Math.hypot(along[0], along[1], along[2]) > 1e-9 ? along : null, side = there && toward && gain ? { along: there, toward, gain } : {};
    return t.swing === true ? { swing: true, ...(there ? { along: there } : {}), ...side } : side;
}

export function motionFromMgl(json: any, character: MglCharacter | null, springs: MglSprings | null): MotionFromFile {
    const s = restSkeleton(json);
    const notes: string[] = [];
    // ---- colliders: one set each, named as in the file
    const colliders: SpringColliderDoc[] = [];
    for (const c of springs?.colliders ?? []) {
        const name = s.names[c.node];
        if (name === undefined) continue;
        const r = s.rot[c.node];
        colliders.push({
            set: c.name,
            bone: name,
            to: '',
            radius: c.radius,
            offset: round(rotate(r, (c.offset ?? [0, 0, 0]) as V3)),
            tail: c.shape === 'capsule' ? round(rotate(r, (c.tail ?? [0, 0, 0]) as V3)) : [0, 0, 0],
        });
    }
    // ---- chains: those that swing alike and hit the same colliders make one group
    const groups = new Map<string, { g: SpringGroupDoc; roots: string[] }>();
    for (const c of springs?.chains ?? []) {
        const root = s.names[c.root];
        if (root === undefined) continue;
        const hit = (c.colliders ?? []).join(' ');
        const wind = typeof c.wind === 'number' && Number.isFinite(c.wind) ? Math.min(4, Math.max(0, c.wind)) : 1;
        const key = JSON.stringify([c.period, c.damping, c.gravity, c.drag, c.maxAngle, c.radius, hit, !!c.rests, !!c.solids, wind]);
        let entry = groups.get(key);
        if (!entry) {
            entry = { g: { bones: '', chains: '', period: c.period, damping: c.damping, gravity: c.gravity, drag: c.drag, limit: c.maxAngle, radius: c.radius, hit, rests: !!c.rests, solids: !!c.solids, wind }, roots: [] };
            groups.set(key, entry);
        }
        entry.roots.push(asPattern(root));
    }
    const list = [...groups.values()].map(({ g, roots }) => ({ ...g, chains: roots.join(' ') }));
    if (list.length > 32) notes.push(`${list.length} kinds of spring chains: the editor keeps 32`);
    if (colliders.length > 64) notes.push(`${colliders.length} colliders: the editor keeps 64`);

    // ---- expressions: the bone binds, as offsets in the model's axes
    const expressions: Record<string, Record<string, V3>> = {};
    const ex = character?.expressions;
    const all: [string, MglExpression][] = [...Object.entries(ex?.preset ?? {}), ...Object.entries(ex?.custom ?? {})] as [string, MglExpression][];
    const blinkName = ex?.blink?.expression;
    let turned = 0;
    let others = 0;
    for (const [fileName, e] of all) {
        // The editor blinks with the expression named "blink".
        const name = blinkName && fileName === blinkName ? 'blink' : fileName;
        const offsets: Record<string, V3> = {};
        for (const b of e.boneBinds ?? []) {
            const bone = s.names[b.node];
            if (bone === undefined) continue;
            offsets[bone] = round(rotate(parentRot(s, b.node), (b.translation ?? [0, 0, 0]) as V3));
            if (!isIdentity(b.rotation)) turned++;
        }
        if (Object.keys(offsets).length) expressions[name] = offsets;
        others += (e.morphTargetBinds?.length ?? 0) + (e.materialColorBinds?.length ?? 0) + (e.textureTransformBinds?.length ?? 0) + (e.layerBinds?.length ?? 0);
    }
    if (turned) notes.push(`${turned} bone turns of expressions are not shown by the editor's face (it moves bones only)`);
    if (others) notes.push(`${others} morph, color and layer binds of expressions are kept in the file but not shown yet`);

    // ---- twist bones: by name, each with its source's name
    const twist: TwistBoneDoc[] = [];
    const roles = character?.humanoid?.bones ?? {};
    for (const t of character?.humanoid?.twist ?? []) {
        const bone = s.names[t.node];
        const of = s.names[roles[t.of]?.node ?? -1];
        if (bone === undefined || of === undefined || !Number.isFinite(t.weight)) notes.push(`twist bone ${bone ?? `node ${t.node}`}: no ${bone === undefined ? 'such node' : `humanoid bone ${t.of}`}, left out`);
        else twist.push({ bone, of, weight: t.weight, ...(t.whole ? { whole: true, ...sideOf(t) } : {}) });
    }
    if (twist.length > 64) notes.push(`${twist.length} twist bones: the editor keeps 64`);

    // ---- bones that rise with a limb: both by name, the scene's up in the model's axes
    const lift: LiftBoneDoc[] = [];
    for (const l of character?.humanoid?.lift ?? []) {
        const bone = s.names[roles[l.bone]?.node ?? -1];
        const of = s.names[roles[l.of]?.node ?? -1];
        if (bone === undefined || of === undefined || !Number.isFinite(l.share)) notes.push(`lift of ${l.of}: no humanoid bone ${bone === undefined ? l.bone : l.of}, left out`);
        else lift.push({ bone, of, share: Math.min(1, Math.max(0, l.share)), ease: Number.isFinite(l.ease) ? Math.min(90, Math.max(0, l.ease!)) : LIFT_EASE, ...(Number.isFinite(l.from) && l.from ? { from: Math.min(90, Math.max(-90, l.from!)) } : {}), up: round(rotate(s.toModel, [0, 1, 0])) });
    }

    // ---- pose shapes: the bones by name, the ways in the model's axes, each key's targets by its mesh's node name
    const poseShapes: PoseShapeDoc[] = [];
    const inModel = (v: readonly number[]): V3 => round(rotate(s.toModel, [v[0], v[1], v[2]]));
    for (const [i, p] of (character?.poseShapes ?? []).entries()) {
        const bone = s.names[roles[p.bone]?.node ?? -1];
        const from = s.names[roles[p.from]?.node ?? -1];
        if (bone === undefined || from === undefined) {
            notes.push(`pose shapes ${i}: no humanoid bone ${bone === undefined ? p.bone : p.from}, left out`);
            continue;
        }
        const binds = (p.binds ?? []).map((key) => key.flatMap((b) => (s.names[b.node] !== undefined ? [{ mesh: s.names[b.node], index: b.index }] : [])));
        // (a move is in its bone's parent's axes: the same in the file and the editor)
        const moves = (p.moves ?? []).map((key) => key.flatMap((m) => (s.names[m.node] !== undefined ? [{ bone: s.names[m.node], shift: [m.shift[0], m.shift[1], m.shift[2]] as V3 }] : [])));
        poseShapes.push({
            bone,
            from,
            kind: p.kind,
            axis: inModel(p.axis),
            ways: (p.ways ?? []).map(inModel),
            faces: (p.faces ?? []).map((f) => [f[0], f[1], f[2]]),
            angles: [...(p.angles ?? [])],
            binds,
            moves,
        });
    }
    if (poseShapes.length > 32) notes.push(`${poseShapes.length} limbs' pose shapes: the editor keeps 32`);
    return { springs: list.slice(0, 32), colliders: colliders.slice(0, 64), expressions, blink: !!ex?.blink, twist: twist.slice(0, 64), lift: lift.slice(0, 8), poseShapes: poseShapes.slice(0, 32), notes };
}

// ---------------------------------------------------------------- editor to file

export interface MotionToFile {
    springs: MglSprings | null;
    expressions: MglCharacter['expressions'] | undefined;
    notes: string[];
}

/**
 * The file's springs and expressions from the editor's motion. `base`: the
 * expressions the file had, whose binds the editor does not show (morphs,
 * colors, layers, bone turns) are kept; its bone moves are the editor's.
 */
export function mglFromMotion(json: any, motion: Pick<MotionDoc, 'springs' | 'colliders' | 'expressions' | 'blink'> | undefined, base?: MglCharacter['expressions']): MotionToFile {
    const s = restSkeleton(json);
    const notes: string[] = [];
    const children = new Map<number, number[]>();
    s.parent.forEach((p, i) => p >= 0 && (children.get(p) ?? children.set(p, []).get(p)!).push(i));

    // ---- colliders: each its own name (its set's, numbered when the set has more)
    const colliders: NonNullable<MglSprings['colliders']> = [];
    const bySet = new Map<string, string[]>();
    for (const c of motion?.colliders ?? []) {
        const node = s.byName.get(c.bone);
        if (node === undefined) {
            notes.push(`collider on ${c.bone}: no such bone`);
            continue;
        }
        const names = bySet.get(c.set) ?? bySet.set(c.set, []).get(c.set)!;
        const name = names.length ? `${c.set}_${names.length + 1}` : c.set;
        names.push(name);
        const toLocal = qinv(s.rot[node]);
        const to = c.to ? s.byName.get(c.to) : undefined;
        const tail = to !== undefined ? rotate(toLocal, sub(s.pos[to], s.pos[node])) : rotate(toLocal, c.tail as V3);
        const capsule = to !== undefined || Math.hypot(...(c.tail as V3)) > 1e-6;
        colliders.push({ name, node, shape: capsule ? 'capsule' : 'sphere', offset: round(rotate(toLocal, c.offset as V3)), ...(capsule ? { tail: round(tail) } : {}), radius: c.radius });
    }

    // ---- chains: every bone a group swings, from the tops of its runs (a bone in two groups is the first's)
    const chains: MglSprings['chains'] = [];
    const taken = new Set<number>();
    for (const g of motion?.springs ?? []) {
        const named = boneMatcher(g.bones);
        const starts = boneMatcher(g.chains ?? '');
        const members = new Set<number>();
        const add = (i: number) => {
            if (members.has(i)) return;
            members.add(i);
            for (const c of children.get(i) ?? []) add(c);
        };
        s.names.forEach((n, i) => {
            if (g.chains && starts(n)) add(i);
            else if (g.bones && named(n)) members.add(i);
        });
        for (const i of taken) members.delete(i);
        const hit = g.hit.split(/[\s,]+/).filter(Boolean).flatMap((set) => bySet.get(set) ?? []);
        for (const i of members) {
            taken.add(i);
            if (members.has(s.parent[i])) continue;
            chains.push({ name: s.names[i], root: i, period: g.period, damping: g.damping, gravity: g.gravity, drag: g.drag, maxAngle: g.limit, radius: g.radius, ...(hit.length ? { colliders: hit } : {}), ...(g.rests ? { rests: true } : {}), ...(g.solids ? { solids: true } : {}), ...((g.wind ?? 1) !== 1 ? { wind: g.wind } : {}) });
        }
    }
    const springs: MglSprings | null = chains.length || colliders.length ? { chains, ...(colliders.length ? { colliders } : {}) } : null;

    // ---- expressions: the editor's bone moves over what else the file's expressions did
    const preset: Record<string, MglExpression> = {};
    const custom: Record<string, MglExpression> = {};
    const isPreset = (n: string) => (EXPRESSION_PRESETS as readonly string[]).includes(n);
    const fileBlink = base?.blink?.expression;
    // The file's own: kept without their bone moves (the editor's replace them).
    for (const [list, out] of [[base?.preset, preset], [base?.custom, custom]] as const) {
        for (const [name, e] of Object.entries(list ?? {})) {
            if (!e) continue;
            const { boneBinds, ...rest } = e as MglExpression;
            const turns = (boneBinds ?? []).filter((b) => !isIdentity(b.rotation)).map((b) => ({ node: b.node, rotation: b.rotation }));
            out[name] = { ...rest, ...(turns.length ? { boneBinds: turns } : {}) };
        }
    }
    for (const [editorName, offsets] of Object.entries(motion?.expressions ?? {})) {
        // The editor's blink is the file's blink expression.
        const name = editorName === 'blink' && fileBlink ? fileBlink : editorName;
        const out = isPreset(name) ? preset : custom;
        const binds: NonNullable<MglExpression['boneBinds']> = [];
        for (const [bone, offset] of Object.entries(offsets)) {
            const node = s.byName.get(bone);
            if (node === undefined) {
                notes.push(`expression ${editorName}: no bone ${bone}`);
                continue;
            }
            const turn = out[name]?.boneBinds?.find((b) => b.node === node);
            const translation = round(rotate(qinv(parentRot(s, node)), offset as V3));
            if (turn) turn.translation = translation;
            else binds.push({ node, translation });
        }
        out[name] = { ...(out[name] ?? {}), boneBinds: [...(out[name]?.boneBinds ?? []), ...binds] };
    }
    // What is left with nothing to do is dropped.
    for (const out of [preset, custom]) {
        for (const [name, e] of Object.entries(out)) {
            const n = (e.morphTargetBinds?.length ?? 0) + (e.boneBinds?.length ?? 0) + (e.materialColorBinds?.length ?? 0) + (e.textureTransformBinds?.length ?? 0) + (e.layerBinds?.length ?? 0);
            if (!n) delete out[name];
        }
    }
    const names = new Set([...Object.keys(preset), ...Object.keys(custom)]);
    const blinkName = fileBlink ?? 'blink';
    const expressions: MglCharacter['expressions'] | undefined = names.size
        ? {
              ...(Object.keys(preset).length ? { preset } : {}),
              ...(Object.keys(custom).length ? { custom } : {}),
              ...(base?.default && names.has(base.default) ? { default: base.default } : {}),
              ...((motion?.blink ?? !!base?.blink) && names.has(blinkName) ? { blink: { interval: [2.2, 5.2] as [number, number], duration: BLINK_SECONDS, ...(base?.blink ?? {}), expression: blinkName } } : {}),
          }
        : undefined;
    return { springs, expressions, notes };
}

/**
 * The file's twist bones from the editor's (core/model.ts Motion.twist): each
 * twist bone by its node, its source by the humanoid bone `bones` give it.
 */
export function twistToFile(json: any, twist: readonly TwistBoneDoc[], bones: MglHumanoid['bones']): { twist: NonNullable<MglHumanoid['twist']>; notes: string[] } {
    const s = restSkeleton(json);
    const roleOf = new Map<number, string>(Object.entries(bones).map(([role, b]) => [b.node, role]));
    const out: NonNullable<MglHumanoid['twist']> = [];
    const notes: string[] = [];
    for (const t of twist) {
        const node = s.byName.get(t.bone);
        const source = s.byName.get(t.of);
        const of = source === undefined ? undefined : roleOf.get(source);
        if (node === undefined) notes.push(`twist bone ${t.bone}: no such bone`);
        else if (of === undefined) notes.push(`twist bone ${t.bone}: ${t.of} is not a humanoid bone, left out`);
        else out.push({ of, node, weight: t.weight, ...(t.whole ? { whole: true, ...sideOf(t) } : {}) });
    }
    return { twist: out, notes };
}

/**
 * The file's lifts from the editor's (core/model.ts Motion.lift): each bone
 * by the humanoid bone `bones` give it.
 */
export function liftToFile(json: any, lift: readonly LiftBoneDoc[], bones: MglHumanoid['bones']): { lift: NonNullable<MglHumanoid['lift']>; notes: string[] } {
    const s = restSkeleton(json);
    const roleOf = new Map<number, string>(Object.entries(bones).map(([role, b]) => [b.node, role]));
    const role = (name: string) => { const n = s.byName.get(name); return n === undefined ? undefined : roleOf.get(n); };
    const out: NonNullable<MglHumanoid['lift']> = [];
    const notes: string[] = [];
    for (const l of lift) {
        const bone = role(l.bone), of = role(l.of);
        if (bone === undefined || of === undefined) notes.push(`lift of ${l.of}: ${bone === undefined ? l.bone : l.of} is not a humanoid bone, left out`);
        else out.push({ bone, of, share: l.share, ...(l.ease !== LIFT_EASE ? { ease: l.ease } : {}), ...(l.from ? { from: l.from } : {}) });
    }
    return { lift: out, notes };
}
