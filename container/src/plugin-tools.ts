/**
 * The gateway supplies these definitions for the current turn. Sender metadata
 * is available to approval and dispatch but stays out of the model's tool schema.
 */
import type { PluginRuntimeToolDefinition, ToolDefinition } from './types.js';

let pluginTools: PluginRuntimeToolDefinition[] = [];

export function setPluginTools(tools?: PluginRuntimeToolDefinition[]): void {
  pluginTools = Array.isArray(tools)
    ? tools.map((tool) => ({
        ...tool,
        parameters: {
          type: 'object',
          properties: { ...(tool.parameters?.properties || {}) },
          required: Array.isArray(tool.parameters?.required)
            ? [...tool.parameters.required]
            : [],
        },
      }))
    : [];
}

export function getPluginToolDefinitions(): ToolDefinition[] {
  return pluginTools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties: { ...(tool.parameters.properties || {}) },
        required: [...tool.parameters.required],
      },
    },
  }));
}

export function getPluginToolDefinition(
  name: string,
): PluginRuntimeToolDefinition | undefined {
  return pluginTools.find((tool) => tool.name === name);
}
