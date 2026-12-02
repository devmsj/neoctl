import {ToolInputStream, TOOL_INPUT_PREVIEW_LIMIT} from '../model/tool-input-stream.js';
// Presentation-only projection. Never executes partial arguments or adds them to model history.
export interface ToolActivity {
  phase: 'generating' | 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
  input: Record<string, unknown>;
  truncated?: boolean;
}
export const ACTIVITY_ARGUMENT_LIMIT = 80_000;

/** Bounded projection of already-complete validated input, also used by history restore. */
export function partialToolInput(raw:string):Record<string,unknown> {
  // Complete JSON (history, finished calls) parses natively: the streaming decoder walks it char by char.
  // Only inputs it would project identically take this path; anything else goes through the decoder.
  const complete=raw.length<=TOOL_INPUT_PREVIEW_LIMIT?parseComplete(raw):undefined;
  if(complete)return complete;
  const decoder=new ToolInputStream();decoder.append(raw);return decoder.snapshot();
}

const UNSAFE_KEYS=new Set(['__proto__','constructor','prototype']);
/** The decoder stops at 20 open containers; stay well inside so both always agree. */
const FAST_MAX_DEPTH=16;
function parseComplete(raw:string):Record<string,unknown>|undefined {
  let value:unknown;
  try{value=JSON.parse(raw)}catch{return undefined}
  return value&&typeof value==='object'&&!Array.isArray(value)&&projectable(value,1)?value as Record<string,unknown>:undefined;
}
function projectable(value:object,depth:number):boolean {
  if(depth>FAST_MAX_DEPTH)return false;
  for(const [key,child] of Object.entries(value)){
    if(UNSAFE_KEYS.has(key))return false;
    if(child&&typeof child==='object'&&!projectable(child,depth+1))return false;
  }
  return true;
}

export function toolActivity(input: unknown, phase: ToolActivity['phase']): ToolActivity {
  let raw: string;
  try { raw = JSON.stringify(input ?? {}) ?? '{}'; } catch { raw = '{}'; }
  return { phase, input: partialToolInput(raw.slice(0, ACTIVITY_ARGUMENT_LIMIT)), truncated: raw.length > ACTIVITY_ARGUMENT_LIMIT || undefined };
}
