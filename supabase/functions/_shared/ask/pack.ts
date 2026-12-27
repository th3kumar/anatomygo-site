// The knowledge pack: everything the tutor may talk about, in one JSON file built at deploy time.
//
// It holds the site's search index (every structure the search box can find, with the meshes behind it) and every
// published pin with its description. The edge function loads it once per warm worker and answers retrieval from
// memory (~2 ms, no network). The same file is public on anatomygo.in, like llms-full.txt: it contains nothing that
// isn't already published.
//
// buildPack() runs in Node at deploy (scripts/build-ask-pack.mjs); loadPack() runs in the function and in the tests.
import {fixAtlas, type Atlas} from '../../../../app/anatomy.ts';
import {searchIndex, type Entry, type SearchIndex} from '../../../../app/search/atlas-index.ts';
import {nameWords, words} from '../../../../app/search/text.ts';
import type {SystemId} from './contract.ts';

export type PinKind3 = 'origin' | 'insertion' | 'landmark';
const KIND_CODE = {origin: 'o', insertion: 'i', landmark: 'l'} as const;
const KIND_OF = {o: 'origin', i: 'insertion', l: 'landmark'} as const;

/** On disk. Mesh ids are stored once in `ids` and referred to by position, which halves the file. */
export interface PackFile {
  schema: 1;
  /** When the pack was built, and when its pins were read. */
  built: string;
  read: string;
  ids: string[];
  /** [key, system, region, parent entry index or -1, sides: {r|l|b: [concept id, mesh indexes]}] */
  entries: [string, SystemId, string | null, number, Partial<Record<'r' | 'l' | 'b', [string, number[]]>>][];
  /** For each mesh in `ids`, the entry a feature on it belongs to (the search index's byPart), or -1. */
  owner: number[];
  /** [landmark id, mesh index, label, Latin name, kind o|i|l, description] */
  pins: [string, number, string, string, 'o' | 'i' | 'l', string][];
}

/** The rows build-seo.mjs reads too: published pins (pg_proposals, status community) and their features. */
export interface PinRows {
  read: string;
  pins: {landmark_id: string; mesh_id: string; shape: unknown}[];
  features: {id: string; mesh_id: string; label: string; latin_name: string | null; description: string | null}[];
}

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
/** Longest description kept per pin: enough for the model to quote, short enough to keep the prompt small. */
export const PIN_TEXT_MAX = 320;
const shorten = (s: string) => (s.length <= PIN_TEXT_MAX ? s : s.slice(0, s.lastIndexOf(' ', PIN_TEXT_MAX - 1)) + '…');

export function buildPack(raw: Atlas, rows: PinRows, built = new Date().toISOString()): PackFile {
  const atlas = fixAtlas(raw);
  const index = searchIndex(atlas);
  const ids: string[] = [];
  const at = new Map<string, number>();
  const idx = (id: string) => {
    let i = at.get(id);
    if (i === undefined) at.set(id, (i = ids.push(id) - 1));
    return i;
  };
  for (const p of atlas.parts) idx(p.id);
  const entryAt = new Map(index.entries.map((e, i) => [e, i]));
  const entries: PackFile['entries'] = index.entries.map((e) => {
    const sides: PackFile['entries'][number][4] = {};
    for (const [side, code] of [['right', 'r'], ['left', 'l'], ['both', 'b']] as const) {
      const c = e.sides[side];
      if (c) sides[code] = [c.id, c.elements.map(idx)];
    }
    return [e.key, e.system, e.region, e.parent ? entryAt.get(index.byKey.get(e.parent)!) ?? -1 : -1, sides];
  });
  const owner = ids.map((id) => {
    const e = index.byPart.get(id);
    return e ? entryAt.get(e) ?? -1 : -1;
  });
  // A feature's kind: its pin's shape role (origin red, insertion blue), else its label's "Origin:" or "Insertion:".
  const role = new Map<string, PinKind3>();
  for (const p of rows.pins) {
    const s = JSON.stringify(p.shape ?? '');
    const r: PinKind3 = s.includes('"origin"') ? 'origin' : s.includes('"insertion"') ? 'insertion' : 'landmark';
    if (role.get(p.landmark_id) === undefined || r !== 'landmark') role.set(p.landmark_id, r);
  }
  const pins: PackFile['pins'] = [];
  for (const f of rows.features) {
    const r = role.get(f.id);
    if (r === undefined || !at.has(f.mesh_id)) continue; // no published pin, or not on this model
    const label = clean(f.label);
    if (!label) continue;
    const kind: PinKind3 = r !== 'landmark' ? r : /^origins?\b/i.test(label) ? 'origin' : /^insertions?\b/i.test(label) ? 'insertion' : 'landmark';
    pins.push([f.id, at.get(f.mesh_id)!, label, clean(f.latin_name), KIND_CODE[kind], shorten(clean(f.description))]);
  }
  pins.sort((a, b) => a[1] - b[1] || a[2].localeCompare(b[2]));
  return {schema: 1, built, read: rows.read, ids, entries, owner, pins};
}

// ---------------------------------------------------------------- in memory

export interface PackPin {
  id: string;
  mesh: string;
  label: string;
  latin: string;
  kind: PinKind3;
  text: string;
  /** Folded words of the label and Latin name, then of the description, for ranking. */
  labelWords: Set<string>;
  textWords: Set<string>;
}

export interface Pack {
  built: string;
  read: string;
  /** The search box's index, rebuilt from the file; `match()` runs on it unchanged. */
  index: SearchIndex;
  pins: PackPin[];
  pinsByMesh: Map<string, PackPin[]>;
  pinById: Map<string, PackPin>;
  /** A structure name's folded words → the entries with exactly that name. */
  names: Map<string, Entry[]>;
  /** A pin label's folded words (without "Origin:"/"Insertion:" and brackets) → those pins. */
  labels: Map<string, PackPin[]>;
}

/** Label words that name a part of nearly every bone; a bare "head" or "base" says nothing about where. */
export const GENERIC = new Set(
  'head neck body shaft base apex border surface angle process spine crest line margin end tip part belly tendon origin insertion attachment medial lateral anterior posterior superior inferior upper lower'.split(
    ' ',
  ),
);

/** The words a pin label is found by: "Insertion: greater tubercle of humerus (superior facet)" → "greater tubercle humerus". */
export function labelKey(label: string) {
  return nameWords(label.replace(/^(origins?|insertions?)\s*:\s*/i, '').replace(/\([^)]*\)/g, ' ')).join(' ');
}

const fold = (text: string) => new Set(nameWords(text));

export function loadPack(file: PackFile): Pack {
  if (file?.schema !== 1 || !Array.isArray(file.entries) || !Array.isArray(file.pins)) throw Error('Unknown knowledge pack format');
  const {ids} = file;
  const entries: Entry[] = file.entries.map(([key, system, region, , sides]) => {
    const s: Entry['sides'] = {};
    for (const [code, side] of [['r', 'right'], ['l', 'left'], ['b', 'both']] as const) {
      const c = sides[code];
      if (c) s[side] = {id: c[0], name: key, elements: c[1].map((i) => ids[i])};
    }
    const elements = [...new Set(Object.values(s).flatMap((c) => c!.elements))];
    return {key, name: key, words: nameWords(key), raw: words(key), phrase: nameWords(key).join(' '), system, region, parent: null, sides: s, elements};
  });
  file.entries.forEach(([, , , parent], i) => {
    if (parent >= 0) entries[i].parent = entries[parent].key;
  });
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const byPart = new Map<string, Entry>();
  file.owner.forEach((e, i) => {
    if (e >= 0) byPart.set(ids[i], entries[e]);
  });
  const all = new Set(entries.flatMap((e) => e.words));
  const index: SearchIndex = {entries, byKey, byPart, vocabulary: [...all].filter((w) => w.length > 2), words: all, parts: new Map()};

  const names = new Map<string, Entry[]>();
  for (const e of entries) {
    if (!e.phrase) continue;
    const list = names.get(e.phrase) ?? [];
    list.push(e);
    names.set(e.phrase, list);
  }
  // Best first when two rows share a name: a left/right pair, then a whole rather than a part, then the smaller.
  const rank = (e: Entry) => [e.sides.left && e.sides.right ? 0 : 1, e.parent ? 1 : 0, e.elements.length];
  for (const list of names.values())
    list.sort((a, b) => {
      const x = rank(a),
        y = rank(b);
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    });
  const pins: PackPin[] = file.pins.map(([id, mesh, label, latin, kind, text]) => ({
    id,
    mesh: ids[mesh],
    label,
    latin,
    kind: KIND_OF[kind],
    text,
    labelWords: fold(`${label} ${latin}`),
    textWords: fold(text),
  }));
  const pinsByMesh = new Map<string, PackPin[]>();
  const labels = new Map<string, PackPin[]>();
  const addLabel = (k: string, p: PackPin) => {
    if (!k || (!k.includes(' ') && GENERIC.has(k))) return;
    const list = labels.get(k) ?? [];
    if (!list.includes(p)) list.push(p);
    labels.set(k, list);
  };
  for (const p of pins) {
    const list = pinsByMesh.get(p.mesh) ?? [];
    list.push(p);
    pinsByMesh.set(p.mesh, list);
    const k = labelKey(p.label);
    addLabel(k, p);
    // "Greater tubercle of humerus" is also found as "greater tubercle".
    const of = p.label.replace(/^(origins?|insertions?)\s*:\s*/i, '').split(/\s+of\s+/i)[0];
    if (of.trim().includes(' ')) addLabel(labelKey(of), p);
    if (p.latin) addLabel(nameWords(p.latin).join(' '), p);
  }
  return {built: file.built, read: file.read, index, pins, pinsByMesh, pinById: new Map(pins.map((p) => [p.id, p])), names, labels};
}
