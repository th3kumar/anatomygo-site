/** Where people find Ask (design: "AnatomyGo · Ask (AI tutor) - Entry points v2", 12 Dec 2026).
 *
 * - Desktop: an Ask button at the end of the bottom toolbar, with the New dot until Ask is first opened on this device.
 * - Once per device: the "Now you can ask" card, with its own question box and two example questions. On desktop a dashed
 *   line runs from it to the toolbar button, so Later still shows where Ask lives.
 * - Phone: after the card (answered or Later), an "Ask about any part" pill waits above the bottom row.
 *
 * Like the scalpel's New card (app/peel.ts), the card is the user's exception to the open-canvas rule (app/coach.ts): one
 * launch card per visit, Ask's first, and never again on a device once shown. Storage that can't be written never shows
 * it. This module holds only the per-device memory; app/ask/entry-ui.tsx draws the pieces. */

interface Memory{intro?:'shown'|'asked'|'later';opened?:1}
const KEY='anatomygo.ask.entry';

function read():Memory{try{const v=JSON.parse(localStorage.getItem(KEY)??'null');return v&&typeof v==='object'?v:{};}catch{return {};}}
function write(m:Memory):boolean{try{localStorage.setItem(KEY,JSON.stringify(m));return localStorage.getItem(KEY)!==null;}catch{return false;}}

export function askEntryMemory():Memory{return read();}
/** The card is due on a device that has neither seen it nor opened Ask some other way. */
export function askIntroDue(m:Memory){return !m.intro&&!m.opened;}
/** Has this device met Ask (seen the card or opened the panel)? The phone pill waits for that. */
export function askMet(m:Memory){return !!m.intro||!!m.opened;}
export function markAskIntro(state:'shown'|'asked'|'later'):boolean{return write({...read(),intro:state});}
export function markAskOpened(){const m=read();if(!m.opened)write({...m,opened:1});}

/** The card's two examples: one that answers with pins, one that names a landmark. From the design. */
export const INTRO_EXAMPLES=['What attaches to the scapula?','Where is the acromion?'] as const;
