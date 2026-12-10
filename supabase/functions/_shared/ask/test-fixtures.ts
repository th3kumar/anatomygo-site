// Test fixture shared by retrieve.test.ts and handler.test.ts: the real atlas and a few real pins (ids and labels as
// published), so the tests need no network. Never imported by the function itself.
import {readFileSync} from 'node:fs';
import type {Atlas} from '../../../../app/anatomy.ts';
import {buildPack, loadPack, type PinRows} from './pack.ts';

const atlas = JSON.parse(readFileSync(process.env.ATLAS ?? 'models/atlas.json', 'utf8')) as Atlas;
const F = (id: string, mesh_id: string, label: string, description = `${label}: a description long enough to keep.`) => ({id, mesh_id, label, latin_name: null, description});
export const features = [
  F('right-supraspinatus-insertion-greater-tubercle', 'FJ1506', 'Insertion: greater tubercle of humerus'),
  F('right-supraspinatus-origin-supraspinous-fossa', 'FJ1506', 'Origin: supraspinous fossa'),
  F('right-supraspinatus-muscle-belly', 'FJ1506', 'Muscle belly'),
  F('left-supraspinatus-insertion-greater-tubercle', 'FJ1506M', 'Insertion: greater tubercle of humerus'),
  F('right-femur-greater-trochanter', 'FJ3365', 'Greater trochanter', 'The large bony knob at the top of the shaft, '.repeat(12)),
  F('lm-1f7eac07e438af33bf95', 'FJ3365', 'Head of femur'),
  F('right-gluteus-medius-insertion-greater-trochanter', 'FJ1419', 'Insertion: greater trochanter'),
  F('right-humerus-greater-tubercle', 'FJ3368', 'Greater tubercle'),
  F('right-acromial-deltoid-insertion-deltoid-tuberosity', 'FJ1467', 'Insertion: deltoid tuberosity'),
  F('right-clavicular-deltoid-insertion-deltoid-tuberosity', 'FJ1468', 'Insertion: deltoid tuberosity'),
  F('right-spinal-deltoid-insertion-deltoid-tuberosity', 'FJ1513', 'Insertion: deltoid tuberosity'),
  F('right-acromial-deltoid-origin-acromion', 'FJ1467', 'Origin: acromion'),
  F('right-clavicular-deltoid-origin-lateral-third-of-clavicle', 'FJ1468', 'Origin: lateral third of clavicle'),
  F('right-spinal-deltoid-origin-spine-of-scapula', 'FJ1513', 'Origin: spine of scapula'),
  F('unpinned-feature', 'FJ3365', 'Not placed yet'),
  F('not-on-this-model', 'XX0000', 'Elsewhere'),
];
const rows: PinRows = {
  read: '2026-12-10T00:00:00Z',
  // The femur's head pin has an origin-coloured shape in this fixture only to prove the shape role wins over the label.
  pins: features.filter((f) => f.id !== 'unpinned-feature').map((f) => ({landmark_id: f.id, mesh_id: f.mesh_id, shape: f.id === 'lm-1f7eac07e438af33bf95' ? {role: 'origin'} : null})),
  features,
};
export const file = buildPack(atlas, rows, '2026-12-10T00:00:00Z');
export const pack = loadPack(JSON.parse(JSON.stringify(file)));
