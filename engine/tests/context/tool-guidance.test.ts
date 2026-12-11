import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDefaultSystemPromptSections, buildEffectiveSystemPrompt } from '../../src/context/prompts.js';
import { createOpenAIImageGenerationTool } from '../../src/tools/builtins/image-generation-tool.js';
import { createLoadImageTool } from '../../src/tools/builtins/image-loader-tool.js';
import { IMAGE_TOOL_DESCRIPTION } from '../../src/tools/builtins/image-capabilities.js';

test('image guidance has one owner and remains available through tool definitions', () => {
  const system = buildEffectiveSystemPrompt(buildDefaultSystemPromptSections(['image_create', 'image_inspect', 'plan_update'], 'BASELINE'));
  const tool = createOpenAIImageGenerationTool({ model: 'gpt-image-2.5-flare' });
  const schema = JSON.stringify(tool.inputSchema);
  assert.ok(system.includes('BASELINE'));
  assert.match(system, /call plan_update/);
  assert.match(system, /48000 serialized characters/);
  assert.match(system, /within 1-200000/);
  assert.equal(tool.description, IMAGE_TOOL_DESCRIPTION);
  assert.equal(system.includes(IMAGE_TOOL_DESCRIPTION), false, 'the tool description lives only on the tool');
  assert.doesNotMatch(system, /quality=auto|transparent is reported|imageRefs|before describing/);
  for (const text of ['mode=edit', 'imageRefs', 'img_1', 'does not see this conversation', 'transparent is reported only when verified']) assert.ok(tool.description.includes(text), text);
  // The image service and its model are not visible: no vendor, model names, model choice or backend wording.
  assert.doesNotMatch(tool.description + schema, /\b(?:openai|gpt|sunburst|flare|dall-e|claude|provider|upstream|gateway|OPENAI_\w+)\b|gpt-image/i);
  assert.equal('model' in (tool.inputSchema as { properties: object }).properties, false);
  // Facts, not instructions to the model.
  assert.doesNotMatch(tool.description, /\b(?:Prefer|never|Disclose|report the model|Respect)\b/);
  const inspect = createLoadImageTool();
  assert.ok(typeof inspect.description === 'string');
  for (const text of ['mode=list', 'img_1', 'context compaction', '20MB', 'next message']) assert.ok(inspect.description.includes(text), text);
});

test('quality lists only the tiers the configured image model accepts', () => {
  const tiers = (model: string) => ((createOpenAIImageGenerationTool({ model }).inputSchema as { properties: { quality: { enum: string[] } } }).properties.quality.enum);
  assert.deepEqual(tiers('gpt-image-2.5-sunburst'), ['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(tiers('gpt-image-2'), ['auto', 'low', 'medium', 'high']);
});

test('disabled image tools keep truthful capability fallbacks without detailed instructions', () => {
  const system = buildEffectiveSystemPrompt(buildDefaultSystemPromptSections([], 'BASELINE'));
  assert.match(system, /no image loading tool/);
  assert.match(system, /no drawing\/image generation\/editing tool/);
  assert.doesNotMatch(system, /gpt-image-2\.5|imageRefs|call plan_update/);
});
