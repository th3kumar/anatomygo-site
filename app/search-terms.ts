import type {Atlas} from './anatomy';

/** What people search for, without sending what they type. A query is split into words; words from a fixed anatomy
 * vocabulary are kept and any other word becomes "?" ("left biceps johnny" → "left biceps ?"). The vocabulary is every
 * word in the atlas's names plus the everyday words below, which the atlas doesn't use. Searches that find nothing also
 * send their cleaned text (searchText), so missing names can be added; the About sheet says so. */
const EVERYDAY=`abs abdominals acl achilles adams apple ankle anus appendix arch arm armpit arse artery arteries back backbone belly
bicep biceps blood bladder bone bones bottom bowel bowels brain breast breastbone breasts bum butt buttock buttocks calf calves
cheek cheekbone chest chin clit clitoris coccyx collarbone collar colon core cranium delt delts disc discs ear eardrum ears elbow
eye eyeball eyes face fallopian femur finger fingers foot feet forearm forehead funny gallbladder gland glands glute glutes groin
gullet gum gums gut guts hamstring hamstrings hand hands head heart heel hip hips intestine intestines jaw jawbone joint joints
kidney kidneys knee kneecap knees lat lats leg legs ligament ligaments lip lips liver lung lungs lymph meniscus mouth muscle
muscles nail nails navel neck nerve nerves nipple nipples nose oesophagus esophagus ovaries ovary palm pancreas pec pecs pelvis
penis pinky prostate pubic pupil quad quads rib ribs rotator cuff sacrum scalp scrotum shin shinbone shoulder shoulders sinus
sinuses six pack skeleton skin skull sole spine spinal spleen sternum stomach tailbone teeth tendon tendons testes testicle
testicles thigh thighs throat thumb thyroid toe toes tongue tonsil tonsils tooth trap traps tricep triceps tummy uterus vagina
vein veins vertebra vertebrae voice box waist windpipe womb wrist`.split(/\s+/);

/** Everyday names → the atlas names they mean, so "kneecap" finds the patella. Only names the atlas has are listed
 * (BodyParts3D has no latissimus dorsi, rectus abdominis or uterus, for example). */
const ALIASES:Record<string,string[]>={kneecap:['patella'],collarbone:['clavicle'],'collar bone':['clavicle'],shinbone:['tibia'],'shin bone':['tibia'],shin:['tibia'],
 thighbone:['femur'],'thigh bone':['femur'],breastbone:['sternum'],'breast bone':['sternum'],tailbone:['coccyx','coccygeus'],jawbone:['mandible'],jaw:['mandible'],
 cheekbone:['zygomatic'],windpipe:['trachea'],gullet:['esophagus'],oesophagus:['esophagus'],'voice box':['larynx'],'shoulder blade':['scapula'],
 'heel bone':['calcaneus'],heel:['calcaneus'],pec:['pectoralis major'],pecs:['pectoralis major'],delt:['deltoid'],delts:['deltoid'],trap:['trapezius'],
 traps:['trapezius'],glute:['gluteus'],glutes:['gluteus'],bicep:['biceps'],tricep:['triceps'],calf:['gastrocnemius','soleus'],calves:['gastrocnemius','soleus'],
 quad:['rectus femoris','vastus'],quads:['rectus femoris','vastus'],hamstring:['biceps femoris','semitendinosus','semimembranosus'],
 hamstrings:['biceps femoris','semitendinosus','semimembranosus'],'adams apple':['thyroid cartilage'],'adam s apple':['thyroid cartilage'],achilles:['calcaneal tendon'],
 backbone:['vertebral column'],spine:['vertebral column'],skull:['cranium'],armpit:['axilla'],voicebox:['larynx'],
 // Latin and textbook names searched in Nov 2026 that found nothing (search_no_result), for parts the atlas has.
 // Keys are the words after "muscle"/"bone"/"musculus"/"m." are dropped (search/text.ts FILLER).
 'os coxae':['hip bone'],'os coxa':['hip bone'],coxae:['hip bone'],coxa:['hip bone'],coxal:['hip bone'],innominate:['hip bone'],
 ilium:['hip bone'],illium:['hip bone'],ischium:['hip bone'],pubis:['hip bone'],'os palatinum':['palatine bone'],
 iliopsoas:['iliacus','psoas major'],'ilio psoas':['iliacus','psoas major'],ilioposas:['iliacus','psoas major'],illopsoas:['iliacus','psoas major'],
 deltoideus:['deltoid'],rhomboideus:['rhomboid major','rhomboid minor'],rhomboidei:['rhomboid major','rhomboid minor'],rhomboids:['rhomboid major','rhomboid minor'],
 'rhomboideus major':['rhomboid major'],'rhomboidei major':['rhomboid major'],'rhomboideus minor':['rhomboid minor'],'rhomboidei minor':['rhomboid minor'],
 'erector spinae':['iliocostalis','longissimus','spinalis'],erector:['iliocostalis','longissimus','spinalis'],erectors:['iliocostalis','longissimus','spinalis'],
 'spinal erectors':['iliocostalis','longissimus','spinalis'],'rotator cuff':['supraspinatus','infraspinatus','teres minor','subscapularis'],
 'rotator cuffs':['supraspinatus','infraspinatus','teres minor','subscapularis'],cuff:['supraspinatus','infraspinatus','teres minor','subscapularis'],
 peroneus:['fibularis longus','fibularis brevis','fibularis tertius'],peroneals:['fibularis longus','fibularis brevis','fibularis tertius'],
 'peroneus longus':['fibularis longus'],'peroneus brevis':['fibularis brevis'],'peroneus tertius':['fibularis tertius'],
 'peroneous longus':['fibularis longus'],'peroneous brevis':['fibularis brevis'],
 'obliquus externus':['external oblique'],'obliquus externus abdominis':['external oblique'],'external abdominal oblique':['external oblique'],
 'spinal column':['vertebral column'],'thoracic cage':['rib cage'],ribcage:['rib cage'],
 'lower trap':['ascending part of trapezius'],'lower traps':['ascending part of trapezius'],'lower trapezius':['ascending part of trapezius'],
 'upper trap':['descending part of trapezius'],'upper traps':['descending part of trapezius'],'upper trapezius':['descending part of trapezius'],
 'middle trap':['transverse part of trapezius'],'middle traps':['transverse part of trapezius'],'middle trapezius':['transverse part of trapezius'],
 'triceps surae':['gastrocnemius','soleus'],quadriceps:['rectus femoris','vastus'],quadricep:['rectus femoris','vastus'],
 'quadriceps femoris':['rectus femoris','vastus'],vasti:['vastus'],scm:['sternocleidomastoid'],'sternocleidomastoid scm':['sternocleidomastoid'],
 // Asked of the tutor in Dec 2026, which said the atlas lacks them; it has them under another name.
 'profunda femoris':['deep femoral artery'],'profunda femoris artery':['deep femoral artery'],'deep artery of thigh':['deep femoral artery'],
 'profunda femoris vein':['deep femoral vein'],'profunda brachii':['deep brachial artery'],'profunda brachii artery':['deep brachial artery'],
 cerebrum:['cerebral hemisphere'],psoas:['psoas major'],'psoas muscle':['psoas major'],'brachiocephalic trunk':['brachiocephalic artery'],'truncus brachiocephalicus':['brachiocephalic artery'],
 'innominate artery':['brachiocephalic artery'],'gran dentato':['serratus anterior'],'serrato anterior':['serratus anterior'],
 'bicep femoral':['biceps femoris'],'biceps femoral':['biceps femoris'],
 isquiotibiales:['biceps femoris','semitendinosus','semimembranosus']};
/** What an everyday query means in atlas names, or nothing. "Adam's apple" and "Shin-bone" match too. */
export function aliasesFor(query:string){return ALIASES[words(query).join(' ')]??[];}

const words=(text:string)=>text.toLowerCase().normalize('NFKC').split(/[^\p{L}]+/u).filter(Boolean);
let vocabulary:{atlas:Atlas;words:Set<string>}|null=null;
function known(atlas:Atlas){
 if(vocabulary?.atlas!==atlas){const set=new Set(EVERYDAY);for(const c of atlas.concepts)for(const w of words(c.name))set.add(w);for(const p of atlas.parts)for(const w of words(p.name))set.add(w);vocabulary={atlas,words:set};}
 return vocabulary.words;
}

/** The query's words that are anatomy vocabulary, in order, with "?" for every other word. At most 100 characters. */
export function searchTerms(query:string,atlas:Atlas){const set=known(atlas);return words(query).map(w=>set.has(w)?w:'?').join(' ').slice(0,100);}

/** A search that found nothing, cleaned: lowercase letters only (no digits or symbols, so no numbers, addresses or
 * handles), words under 25 letters, at most 40 characters. */
export function searchText(query:string){return words(query).filter(w=>w.length<25).join(' ').slice(0,40).trim();}
