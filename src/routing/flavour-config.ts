export const FLAVOURS = ['openai', 'anthropic', 'mistral', 'eu'] as const;
export type Flavour = (typeof FLAVOURS)[number];
export const CLEF_MODELS = ['melious/clef-flash', 'melious/clef'] as const;
export function isClefModel(
  model: string,
): model is (typeof CLEF_MODELS)[number] {
  return CLEF_MODELS.some((id) => id === model);
}
export interface FlavourModels {
  small: string;
  large: string;
  classifier: 'small' | (typeof CLEF_MODELS)[number];
}
export type FlavourConfig = Record<Flavour, FlavourModels>;

// These IDs were persisted as the flavour preference before tiers were configurable.
export const FLAVOUR_ANCHORS = {
  openai: 'hybridai/gpt-6.1-sol',
  anthropic: 'hybridai/anthropic/claude-opus-5-5',
  mistral: 'hybridai/mistral/mistral-large-latest',
  eu: 'hybridai/melious/glm-5.3-flash',
} as const;
export const FLAVOUR_MODELS: FlavourConfig = {
  openai: {
    small: 'hybridai/gpt-6-luna',
    large: FLAVOUR_ANCHORS.openai,
    classifier: 'small',
  },
  anthropic: {
    small: 'hybridai/anthropic/claude-haiku-5-5',
    large: FLAVOUR_ANCHORS.anthropic,
    classifier: 'small',
  },
  mistral: {
    small: 'hybridai/mistral/mistral-small-latest',
    large: FLAVOUR_ANCHORS.mistral,
    classifier: 'small',
  },
  eu: {
    small: FLAVOUR_ANCHORS.eu,
    large: 'hybridai/melious/qwen3.8-27b',
    classifier: 'small',
  },
};

// Keep each preset's provider promise when an operator changes its models.
export function isFlavourExecutionModel(
  flavour: Flavour,
  model: string,
): boolean {
  if (!/^hybridai\/[a-z\d][a-z\d._:/-]{0,180}$/.test(model)) return false;
  const id = model.slice('hybridai/'.length);
  switch (flavour) {
    case 'openai':
      return /^(openai\/|gpt-|o[1-9](?:-|$))/.test(id);
    case 'anthropic':
      return /^(anthropic\/|claude-)/.test(id);
    case 'mistral':
      return /^(mistral\/|mistral-|ministral-|codestral-|devstral-)/.test(id);
    case 'eu':
      return (
        (id.startsWith('melious/') && !isClefModel(id)) ||
        id === 'mistral/mistral-small-2603' ||
        id === 'mistral-small-2603'
      );
  }
}

export function normalizeFlavourConfig(raw: unknown): FlavourConfig {
  const result = structuredClone(FLAVOUR_MODELS);
  if (raw === undefined) return result;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('routing.flavours must be an object.');
  for (const [name, settings] of Object.entries(raw)) {
    const flavour = FLAVOURS.find((f) => f === name);
    if (
      !flavour ||
      !settings ||
      typeof settings !== 'object' ||
      Array.isArray(settings)
    )
      throw new Error(`Invalid Hy flavour configuration: ${name}`);
    for (const [field, model] of Object.entries(settings)) {
      if (
        (field === 'small' || field === 'large') &&
        typeof model === 'string' &&
        isFlavourExecutionModel(flavour, model)
      )
        result[flavour][field] = model;
      else if (
        field === 'classifier' &&
        typeof model === 'string' &&
        (model === 'small' || isClefModel(model))
      )
        result[flavour].classifier = model;
      else
        throw new Error(
          `Invalid model for routing.flavours.${flavour}.${field}`,
        );
    }
  }
  return result;
}
