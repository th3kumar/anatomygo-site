export type SystemId = 'skeletal'|'muscular'|'arterial'|'venous'|'nervous'|'digestive'|'respiratory'|'urinary'|'reproductive'|'lymphatic'|'endocrine'|'integumentary'|'connective'|'sensory'|'cardiac';
export const SYSTEMS: {id:SystemId;name:string;color:string;description:string}[] = [
 {id:'skeletal',name:'Skeleton',color:'#e2d9ba',description:'Bones form the supporting framework of the body, protect organs, and provide attachment points for muscles. Their internal tissue also stores minerals and produces blood cells.'},
 {id:'muscular',name:'Muscles',color:'#a85b50',description:'Skeletal muscles generate movement by pulling on their attachments. Together with tendons, they move joints, stabilize posture, and produce heat.'},
 {id:'cardiac',name:'Heart',color:'#b96760',description:'The heart is a muscular pump with four chambers. Its valves direct blood forward through the pulmonary and systemic circuits.'},
 {id:'sensory',name:'Sensory organs',color:'#b0c8ce',description:'These structures contribute to special senses, including sight, hearing, and balance. Their specialized tissues detect stimuli and work with the nervous system to convey information.'},
 {id:'arterial',name:'Arteries',color:'#c05245',description:'The heart drives blood through the circulation. Arteries carry blood away from the heart to supply tissues or, in the pulmonary circuit, to the lungs.'},
 {id:'venous',name:'Veins',color:'#527c9f',description:'Veins return blood toward the heart. Superficial and deep networks collect blood from the tissues; the pulmonary veins bring oxygenated blood back from the lungs.'},
 {id:'nervous',name:'Nervous system',color:'#d8b565',description:'The brain, spinal cord, and peripheral nerves carry and process signals. They support sensation, movement, coordination, and automatic regulation of body functions.'},
 {id:'respiratory',name:'Respiratory',color:'#b98991',description:'The airways conduct air to the lungs, where oxygen and carbon dioxide move between air and blood. Breathing depends on pressure changes produced by respiratory muscles.'},
 {id:'digestive',name:'Digestive',color:'#b8916b',description:'The digestive tract breaks down food, absorbs nutrients and water, and moves waste onward. Accessory organs contribute bile and digestive enzymes.'},
 {id:'urinary',name:'Urinary',color:'#b47961',description:'The kidneys filter blood and regulate fluid, electrolyte, and acid–base balance. Urine travels through the ureters to the bladder and exits through the urethra.'},
 {id:'lymphatic',name:'Lymphatic',color:'#879f7c',description:'Lymphatic vessels return excess tissue fluid to the circulation. Lymph nodes and other lymphoid organs support immune surveillance and responses.'},
 {id:'endocrine',name:'Endocrine',color:'#c5a09a',description:'Endocrine organs release hormones into the blood to coordinate processes such as metabolism, growth, stress responses, and reproduction.'},
 {id:'reproductive',name:'Reproductive',color:'#bda098',description:'The male reproductive structures represented here contribute to sperm production, maturation, transport, and the production of sex hormones.'},
 {id:'integumentary',name:'Body surface',color:'#ba9b7d',description:'The body surface provides an outer anatomical reference. The integumentary system forms a protective barrier and contributes to sensation and temperature regulation.'},
 {id:'connective',name:'Connective tissue',color:'#aec3bb',description:'Cartilage, ligaments, and other connective tissues support, connect, and separate structures. Their roles include stabilizing joints and distributing mechanical loads.'},
];
/** The Systems panel order: the four systems people reach for most come first, then the rest in their usual order.
 * Kept apart from SYSTEMS, whose order also lays out the exploded view. */
const FIRST_IN_PANEL:SystemId[]=['muscular','skeletal','arterial','venous'];
export const PANEL_ORDER:SystemId[]=[...FIRST_IN_PANEL,...SYSTEMS.map(s=>s.id).filter(id=>!FIRST_IN_PANEL.includes(id))];
export interface Part {id:string;name:string;conceptId:string;system:SystemId;chunk:number;positions:number;normals:number;indices:number;vertexCount:number;indexCount:number;bounds:[number[],number[]]}
/** Parts BodyParts3D's system map files under the wrong system: levator scapulae and subscapularis are muscles (they
 * were drawn white and hidden with the skeleton), the wrist's flexor retinaculum is a ligament. Fixed when the atlas
 * loads, not in models/atlas.json: that file's digest keys the model stream and every visitor's download cache. */
export const SYSTEM_FIXES:Record<string,SystemId>={FJ1532:'muscular',FJ1532M:'muscular',FJ1504:'muscular',FJ1504M:'muscular',FJ1471:'connective',FJ1471M:'connective'};
export const fixAtlas=<T extends {parts:{id:string;system:SystemId}[]}>(atlas:T):T=>({...atlas,parts:atlas.parts.map(p=>SYSTEM_FIXES[p.id]&&SYSTEM_FIXES[p.id]!==p.system?{...p,system:SYSTEM_FIXES[p.id]}:p)});
export interface Concept {id:string;name:string;elements:string[]}
export interface Atlas {version:string;sex?:'male';source?:string;scope?:string;parts:Part[];concepts:Concept[];chunks:{url:string;bytes:number;gzip?:string;gzipBytes?:number}[];triangles:number}
export type View = 'three-quarter'|'front'|'back'|'side';
/** What the 3D scene shows. In focus (isolate), `neighbours` keeps nearby parts as grey ghosts, `labels` sets how pin
 * labels show (soft on About, full on Parts), `behind` shows pins on the far side, `hoverPin` lifts one label. */
export interface SceneState {inspectorOpen?:boolean;explode:number;visible:SystemId[];selected:string[];isolate:boolean;view:View;rotate:boolean;reset:number;frame?:string;neighbours?:boolean;labels?:'off'|'soft'|'full';behind?:boolean;hoverPin?:string|null;seeThrough?:boolean;
 /** Outside focus: frame these parts with the body still around them (Ask's "show", so a peel that follows is seen up
  * close). Cleared by any pick; Reset and the view buttons go back to the whole body. */
 look?:string[];
 /** In focus on a structure of several meshes: the one whose pins show (pins live on one mesh). Unset, pins show only
  * when a single mesh is selected. */
 pinMesh?:string}
export const DEFAULT_VISIBLE:SystemId[] = ['cardiac','sensory','skeletal','muscular','arterial','venous','nervous','respiratory','digestive','urinary','lymphatic','endocrine','reproductive','connective'];
export const EXPLANATIONS:Record<string,string> = {
 'heart':'A muscular pump in the chest. Its right side sends blood to the lungs; its left side sends blood through the systemic circulation.',
 'liver':'A large organ beneath the right side of the diaphragm. It processes absorbed nutrients, produces bile, and synthesizes many proteins carried in the blood.',
 'brain':'The central organ of the nervous system. Its interconnected regions support perception, movement, memory, language, and the regulation of bodily functions.',
 'stomach':'A muscular chamber between the esophagus and small intestine. It stores and mixes food with acid and enzymes before releasing it into the duodenum.',
 'spleen':'A lymphoid organ in the upper left abdomen. It filters blood, removes aging blood cells, and participates in immune responses.',
 'pancreas':'An abdominal organ with digestive and endocrine roles. It supplies enzymes to the small intestine and releases hormones including insulin and glucagon.',
 'urinary bladder':'A muscular reservoir in the pelvis that stores urine arriving from the kidneys through the ureters.',
 'trachea':'The main airway connecting the larynx to the bronchi. Its cartilage supports keep the airway open during breathing.',
 'diaphragm':'A broad muscle separating the chest and abdomen. When it contracts, it increases chest volume and helps draw air into the lungs.',
};
/** Parts BodyParts3D files under the skeleton that aren't bone (57 of its 296 skeletal parts, plus 7 muscles): what they
 * are, and a line that fits them instead of the skeleton's "Bones form…". A user reported the IT band shown as "Bone"
 * (Nov 2026). The muscles still draw in bone colour and follow the Skeleton switch until the model's own data is fixed. */
const TISSUES:{test:RegExp,kind:string,description:string}[]=[
 {test:/^(?:(?:left|right) )?(?:fibularis (?:longus|brevis|tertius)|tibialis (?:anterior|posterior)|levator scapulae|subscapularis)$/,kind:'Muscle',
  description:SYSTEMS.find(x=>x.id==='muscular')!.description},
 {test:/iliotibial tract/,kind:'Fascia',description:'A thick band of fascia down the outer thigh, from the hip bone to just below the knee. The gluteus maximus and tensor fasciae latae pull on it, and it steadies the hip and knee.'},
 {test:/cartilage/,kind:'Cartilage',description:'Cartilage is firm, flexible connective tissue. It shapes parts such as the nose, the larynx and the front ends of the ribs, and lets them bend without breaking.'},
 {test:/intervertebral dis[ck]/,kind:'Disc',description:'An intervertebral disc sits between two vertebrae. Its tough outer ring and soft centre absorb shock and let the spine bend and twist.'},
 {test:/\btooth\b/,kind:'Tooth',description:'Teeth cut, tear and grind food. Each has a crown covered in enamel above the gum and roots held in a socket of the jaw bone.'},
 {test:/gingiva/,kind:'Gum',description:'The gums (gingiva) are the soft tissue covering the tooth-bearing edges of the jaws. They seal around the neck of each tooth.'},
];
const tissue=(name:string,system:SystemId)=>system==='skeletal'?TISSUES.find(t=>t.test.test(name.toLowerCase())):undefined;
/** What kind of thing a part is, for the card's and search's grey line: the system's word, or the tissue for the parts above. */
export function kindOf(name:string,system:SystemId,fallback:string){return tissue(name,system)?.kind??fallback;}
export function explanation(name:string,system:SystemId){return EXPLANATIONS[name.toLowerCase()] ?? tissue(name,system)?.description ?? SYSTEMS.find(s=>s.id===system)?.description ?? '';}
