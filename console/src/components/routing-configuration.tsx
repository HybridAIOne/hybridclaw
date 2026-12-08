/**
 * One editor owns tiers, classifier, policy mode, visibility.
 * Dependent controls require routing to be enabled; saved preferences are retained.
 * Saves preserve untouched settings from the latest config; models belong only to tiers.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  CLEF_MODELS,
  FLAVOURS,
  type Flavour,
  type FlavourConfig,
  type FlavourModels,
  isClefModel,
  isFlavourExecutionModel,
  normalizeFlavourConfig,
} from '../../../src/routing/flavour-config';
import type { LocalClassifierInfo } from '../../../src/routing/local-classifiers';
import { fetchConfig, requestJson, saveConfig } from '../api/client';
import type { AdminConfig, AdminModelsResponse, ChatModel } from '../api/types';
import { useAuth } from '../auth';
import {
  isRoutingLanguageModel,
  privacyModelPreview,
} from '../lib/privacy-model-preview';
import { settingValue, withSettingValue } from '../lib/settings-registry';
import { Button } from './button';
import { Card, CardContent, CardHeader, CardTitle } from './card';
import { PrivacyLevelIcon } from './icons/PrivacyLevel';
import { Input } from './input';
import { NativeSelect } from './native-select';
import styles from './routing-configuration.module.css';
import { Switch } from './switch';
import { useToast } from './toast';

interface Tier {
  id: string;
  modelIds: string[];
  name: string;
  models: string[];
  modelsByMode?: Partial<Record<Ladder['mode'], string[]>>;
}
interface Ladder {
  flavours: FlavourConfig;
  maximumZone: NonNullable<ChatModel['zone']>;
  mode: 'privacy' | 'speed' | 'cost' | 'auto';
  concierge: { model: string; comparisonModel: string };
  showRoutingInfo: boolean;
  evaluator: { mode: 'off' | 'shadow' | 'active'; [key: string]: unknown };
  enabled: boolean;
  tiers: Tier[];
  defaultStart: string;
}
const privacyLevels = [
  ['local', 'Local'],
  ['hai', 'HybridAI'],
  ['eu-provider', 'EU provider'],
  ['region', 'EU hosting'],
  ['cloud', 'World'],
] as const;
const modes = ['auto', 'privacy', 'speed', 'cost'] as const;
function readLadder(config: AdminConfig, catalog: ChatModel[]): Ladder {
  const mode =
    (settingValue(config, 'routing.mode') as Ladder['mode']) ?? 'auto';
  const tiers =
    (settingValue(config, 'routing.tiers') as Tier[] | undefined) ?? [];
  const price = (id: string) => {
    const entry = catalog.find((m) => m.id === id) as
      | (ChatModel & {
          pricingUsdPerToken?: { input: number | null; output: number | null };
        })
      | undefined;
    const p = entry?.pricingUsdPerToken;
    return p?.input != null && p.output != null ? p.input + p.output : Infinity;
  };
  const zone = (id: string) =>
    ['local', 'hai', 'eu-provider', 'region', 'cloud'].indexOf(
      catalog.find((m) => m.id === id)?.zone ?? 'cloud',
    );
  return {
    flavours: normalizeFlavourConfig(settingValue(config, 'routing.flavours')),
    maximumZone:
      (settingValue(config, 'routing.maximumZone') as Ladder['maximumZone']) ??
      'cloud',
    enabled: Boolean(settingValue(config, 'routing.enabled')),
    mode: (settingValue(config, 'routing.mode') as Ladder['mode']) ?? 'auto',
    concierge: {
      model: (settingValue(config, 'routing.concierge.model') as string) ?? '',
      comparisonModel:
        (settingValue(config, 'routing.concierge.comparisonModel') as string) ??
        '',
    },
    showRoutingInfo: Boolean(settingValue(config, 'routing.showRoutingInfo')),
    evaluator: (settingValue(
      config,
      'routing.evaluator',
    ) as Ladder['evaluator']) ?? { mode: 'off' },
    tiers: tiers.map((tier) => {
      const eligible = [...tier.models];
      const modelsByMode = {
        auto: [...tier.models],
        privacy: [...eligible].sort((a, b) => zone(a) - zone(b)),
        cost: [...eligible].sort((a, b) => price(a) - price(b)),
        speed: [...eligible].sort(
          (a, b) =>
            (catalog.find((m) => m.id === a)?.latencyMs ?? Infinity) -
            (catalog.find((m) => m.id === b)?.latencyMs ?? Infinity),
        ),
        ...tier.modelsByMode,
      };
      const models = modelsByMode[mode];
      return {
        ...tier,
        modelsByMode,
        models,
        id: crypto.randomUUID(),
        modelIds: models.map(() => crypto.randomUUID()),
      };
    }),
    defaultStart:
      (settingValue(config, 'routing.defaultStart') as string | undefined) ??
      '',
  };
}

export function RoutingConfiguration({
  models,
  providerStatus,
}: {
  models: ChatModel[];
  providerStatus?: AdminModelsResponse['providerStatus'];
}) {
  const { token } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const query = useQuery({
    queryKey: ['config', token],
    queryFn: () => fetchConfig(token),
  });
  const localClassifiers = useQuery({
    queryKey: ['local-classifiers', token],
    queryFn: () =>
      requestJson<{ classifiers: LocalClassifierInfo[] }>(
        '/api/admin/local-classifiers',
        { token },
      ),
  });
  const availability = useQuery({
    queryKey: ['routing-status', token],
    queryFn: () =>
      requestJson<{ jevAvailable: boolean }>('/api/admin/routing/status', {
        token,
      }),
  });
  const [flavour, setFlavour] = useState<Flavour>('openai');
  const [draft, setDraft] = useState<Ladder | null>(null);
  const saved = useMemo(
    () => (query.data ? readLadder(query.data.config, models) : null),
    [query.data, models],
  );
  const value = draft ?? saved;
  const mutation = useMutation({
    mutationFn: async (ladder: Ladder) => {
      const latest = await fetchConfig(token);
      let config = latest.config;
      for (const name of FLAVOURS) {
        for (const field of ['small', 'large', 'classifier'] as const) {
          if (ladder.flavours[name][field] !== saved?.flavours[name][field])
            config = withSettingValue(
              config,
              `routing.flavours.${name}.${field}`,
              ladder.flavours[name][field],
            );
        }
      }
      for (const key of [
        'enabled',
        'maximumZone',
        'tiers',
        'defaultStart',
        'mode',
        'concierge',
        'showRoutingInfo',
        'evaluator',
      ] as const) {
        if (saved && JSON.stringify(ladder[key]) === JSON.stringify(saved[key]))
          continue;
        config = withSettingValue(
          config,
          `routing.${key}`,
          key === 'tiers'
            ? ladder.tiers.map((tier) => ({
                name: tier.name,
                models: tier.modelsByMode?.auto ?? tier.models,
                modelsByMode: {
                  ...tier.modelsByMode,
                  [ladder.mode]: tier.models,
                },
              }))
            : ladder[key],
        );
      }
      for (const modelId of new Set([
        ...ladder.tiers.flatMap((tier) => [
          ...tier.models,
          ...Object.values(tier.modelsByMode ?? {}).flat(),
        ]),
        ladder.concierge.model,
        ladder.concierge.comparisonModel,
      ])) {
        const model = models.find((entry) => entry.id === modelId);
        if (!model || model.backend) continue;
        const section =
          model.provider === 'openai-codex' ? 'codex' : model.provider;
        const path = `${section}.models`;
        const configured = settingValue(config, path);
        if (Array.isArray(configured) && !configured.includes(modelId)) {
          config = withSettingValue(config, path, [...configured, modelId]);
        }
      }
      return saveConfig(token, config);
    },
    onSuccess: (payload) => {
      client.setQueryData(['config', token], payload);
      setDraft(null);
      toast.success('Model routing saved.');
    },
  });
  function edit(next: Ladder) {
    mutation.reset();
    setDraft(next);
  }
  function changeFlavour(fields: Partial<FlavourModels>) {
    if (value)
      edit({
        ...value,
        flavours: {
          ...value.flavours,
          [flavour]: { ...value.flavours[flavour], ...fields },
        },
      });
  }
  function changeTier(index: number, tier: Tier) {
    if (!value) return;
    edit({
      ...value,
      defaultStart:
        value.defaultStart === value.tiers[index].name
          ? tier.name
          : value.defaultStart,
      tiers: value.tiers.map((item, i) =>
        i === index
          ? {
              ...tier,
              modelsByMode: Object.fromEntries(
                modes.map((mode) => [
                  mode,
                  mode === value.mode ||
                  !tier.modelsByMode?.[mode]?.some(Boolean)
                    ? [...tier.models]
                    : tier.modelsByMode[mode],
                ]),
              ),
            }
          : item,
      ),
    });
  }
  function move(index: number, offset: number) {
    if (!value) return;
    const tiers = [...value.tiers];
    [tiers[index], tiers[index + offset]] = [
      tiers[index + offset],
      tiers[index],
    ];
    edit({ ...value, tiers });
  }
  const isAllowed = (
    id: string,
    maximumZone = value?.maximumZone ?? 'cloud',
  ) => {
    const zone = localClassifiers.data?.classifiers?.some(
      (model) => model.model === id,
    )
      ? 'local'
      : isClefModel(id)
        ? 'eu-provider'
        : (models.find((model) => model.id === id)?.zone ?? 'cloud');
    return (
      privacyLevels.findIndex(([key]) => key === zone) <=
      privacyLevels.findIndex(([key]) => key === maximumZone)
    );
  };
  function selectPrivacy(maximumZone: Ladder['maximumZone']) {
    if (!value || privacyAvailability(maximumZone) === 'Inactive') return;
    edit({
      ...value,
      maximumZone,
      concierge: {
        model: isAllowed(value.concierge.model, maximumZone)
          ? value.concierge.model
          : '',
        comparisonModel: isAllowed(value.concierge.comparisonModel, maximumZone)
          ? value.concierge.comparisonModel
          : '',
      },
    });
  }
  const selectableModels = models.filter(
    (model) => isRoutingLanguageModel(model) && isAllowed(model.id),
  );
  const topPrivacyModels = (zone: Ladder['maximumZone']) =>
    privacyModelPreview(
      models,
      zone,
      [...(value?.tiers ?? [])].reverse().flatMap((tier) => tier.models),
    );

  function privacyAvailability(zone: Ladder['maximumZone']) {
    if (!providerStatus) return 'Checking…';
    if (
      zone === 'hai' &&
      (!providerStatus.hybridai?.reachable ||
        providerStatus.hybridai.loginRequired)
    )
      return 'Inactive';
    const active = models.some((model) => {
      if (
        (model.zone ?? 'cloud') !== zone ||
        !isRoutingLanguageModel(model) ||
        (model.backend && model.discovered === false)
      )
        return false;
      const prefix = model.id.split('/')[0];
      const health =
        providerStatus?.[prefix] ??
        providerStatus?.[model.provider] ??
        (prefix === 'openai-codex' ? providerStatus?.codex : undefined) ??
        (model.backend ? providerStatus?.[model.backend] : undefined);
      return health?.reachable === true && !health.loginRequired;
    });
    return active ? null : 'Inactive';
  }
  function movePrivacy(index: number) {
    if (!value) return;
    const current = privacyLevels.findIndex(
      ([zone]) => zone === value.maximumZone,
    );
    const direction = index >= current ? 1 : -1;
    for (
      let next = index;
      next >= 0 && next < privacyLevels.length;
      next += direction
    ) {
      const zone = privacyLevels[next][0];
      if (privacyAvailability(zone) !== 'Inactive') {
        selectPrivacy(zone);
        return;
      }
    }
  }

  const configuredModels = query.data?.config.hybridai?.models;
  const flavourModels = [
    ...new Set(
      [
        ...Object.values(value?.flavours ?? {}).flatMap(({ small, large }) => [
          small,
          large,
        ]),
        ...(Array.isArray(configuredModels)
          ? configuredModels.filter(
              (id): id is string => typeof id === 'string',
            )
          : []),
        ...models
          .filter(
            (m) =>
              isRoutingLanguageModel(m) &&
              (m.provider === 'hybridai' || m.id.startsWith('hybridai/')),
          )
          .map((m) => m.id),
      ].map((id) => (id.startsWith('hybridai/') ? id : `hybridai/${id}`)),
    ),
  ]
    .filter((id) => isFlavourExecutionModel(flavour, id))
    .sort();
  const names =
    value?.tiers.map((tier) => tier.name.trim().toLowerCase()) ?? [];
  const error =
    value &&
    (value.maximumZone !== 'cloud' &&
    (!value.tiers.length ||
      value.tiers.some((tier) => tier.models.some((id) => !isAllowed(id))))
      ? value.maximumZone === 'local'
        ? 'Configure a local model first.'
        : 'Configure models within the selected privacy limit first.'
      : value.maximumZone !== 'cloud' &&
          (!isAllowed(value.concierge.model) ||
            Boolean(
              value.concierge.comparisonModel &&
                !isAllowed(value.concierge.comparisonModel),
            ))
        ? 'Choose routers within the selected privacy limit.'
        : value.enabled && !value.tiers.length
          ? 'Add a tier before enabling automatic routing.'
          : names.some((name) => !name)
            ? 'Give every tier a name.'
            : new Set(names).size !== names.length
              ? 'Use a different name for each tier.'
              : value.tiers.some(
                    (tier) =>
                      tier.models.some((model) => !model) ||
                      !tier.models.length,
                  )
                ? 'Choose a model for every slot.'
                : value.tiers.some(
                      (tier) =>
                        new Set(tier.models).size !== tier.models.length,
                    )
                  ? 'Choose different models within each tier.'
                  : value.tiers.length &&
                      !value.tiers.some(
                        (tier) => tier.name === value.defaultStart,
                      )
                    ? 'Choose a starting tier.'
                    : null);
  return (
    <Card id="routing-concierge">
      <CardHeader>
        <CardTitle>Routing</CardTitle>
      </CardHeader>
      <CardContent>
        {!value ? (
          <p role={query.isError ? 'alert' : 'status'}>
            {query.isError
              ? 'Unable to load routing settings.'
              : 'Loading routing settings…'}
          </p>
        ) : (
          <fieldset className={styles.editor} disabled={mutation.isPending}>
            <section aria-label="Hy flavours" className={styles.flavours}>
              <h3>Hy flavours</h3>
              <p className={styles.help}>
                Hy uses the difficult model when a decision is uncertain. A
                custom tier ladder takes precedence.
              </p>
              <div className="two-column-grid">
                <label className={styles.field}>
                  Flavour
                  <NativeSelect
                    value={flavour}
                    onChange={(event) =>
                      setFlavour(event.target.value as Flavour)
                    }
                  >
                    {FLAVOURS.map((name) => (
                      <option key={name} value={name}>
                        {
                          {
                            openai: 'OpenAI',
                            anthropic: 'Anthropic',
                            mistral: 'Mistral',
                            eu: 'EU',
                          }[name]
                        }
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className={styles.field}>
                  Decision model
                  <NativeSelect
                    value={value.flavours[flavour].classifier}
                    onChange={(event) =>
                      changeFlavour({
                        classifier: event.target
                          .value as FlavourModels['classifier'],
                      })
                    }
                  >
                    <option value="small">Use routine model</option>
                    {CLEF_MODELS.map((id) => (
                      <option key={id} value={id}>
                        {id.endsWith('flash')
                          ? 'Melious Clef Flash'
                          : 'Melious Clef'}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                {(['small', 'large'] as const).map((field) => (
                  <label key={field} className={styles.field}>
                    {field === 'small' ? 'Routine model' : 'Difficult model'}
                    <NativeSelect
                      value={value.flavours[flavour][field]}
                      onChange={(event) =>
                        changeFlavour({ [field]: event.target.value })
                      }
                    >
                      {flavourModels.map((id) => (
                        <option key={id} value={id}>
                          {id.slice(9)}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                ))}
              </div>
            </section>
            <label className={styles.toggle}>
              <Switch
                checked={value.enabled}
                onCheckedChange={(enabled) => edit({ ...value, enabled })}
              />
              Automatic model routing
            </label>
            {!value.enabled ? (
              <p className={styles.help}>
                Enable automatic model routing to configure a custom tier
                ladder.
              </p>
            ) : null}
            <fieldset className={styles.editor} disabled={!value.enabled}>
              <div className="two-column-grid">
                <label className={`${styles.field} ${styles.policyField}`}>
                  <span className={styles.privacyHeading}>Mode</span>
                  <NativeSelect
                    value={value.mode}
                    onChange={(event) =>
                      edit({
                        ...value,
                        mode: event.target.value as Ladder['mode'],
                        tiers: value.tiers.map((tier) => {
                          const modelsByMode = {
                            ...tier.modelsByMode,
                            [value.mode]: [...tier.models],
                          };
                          const models =
                            modelsByMode[
                              event.target.value as Ladder['mode']
                            ] ?? tier.models;
                          return {
                            ...tier,
                            modelsByMode,
                            models,
                            modelIds: models.map(() => crypto.randomUUID()),
                          };
                        }),
                      })
                    }
                  >
                    <option value="auto">Auto</option>
                    <option value="privacy">Privacy</option>
                    <option value="speed">Speed</option>
                    <option value="cost">Cost</option>
                  </NativeSelect>
                </label>
                <div className={`${styles.field} ${styles.policyField}`}>
                  <span className={styles.privacyHeading}>
                    Privacy boundary{' '}
                    <strong>
                      <PrivacyLevelIcon zone={value.maximumZone} />
                      {
                        privacyLevels.find(
                          ([zone]) => zone === value.maximumZone,
                        )?.[1]
                      }
                    </strong>
                  </span>
                  <input
                    type="range"
                    aria-label="Privacy boundary"
                    aria-valuetext={
                      privacyLevels.find(
                        ([zone]) => zone === value.maximumZone,
                      )?.[1]
                    }
                    className={styles.privacySlider}
                    min={0}
                    max={4}
                    step={1}
                    value={privacyLevels.findIndex(
                      ([zone]) => zone === value.maximumZone,
                    )}
                    onChange={(event) =>
                      movePrivacy(Number(event.target.value))
                    }
                  />
                  <span className={styles.privacyStops}>
                    {privacyLevels.map(([zone, label]) => (
                      <span
                        key={zone}
                        data-selected={zone === value.maximumZone}
                        data-inactive={privacyAvailability(zone) === 'Inactive'}
                      >
                        <button
                          type="button"
                          className={styles.privacyStopButton}
                          disabled={privacyAvailability(zone) === 'Inactive'}
                          aria-label={label}
                          aria-pressed={zone === value.maximumZone}
                          aria-describedby={`privacy-models-${zone}`}
                          onClick={() => selectPrivacy(zone)}
                        >
                          <PrivacyLevelIcon zone={zone} />
                          <span>{label}</span>
                          {privacyAvailability(zone) && (
                            <small
                              className={styles.privacyAvailability}
                              aria-hidden="true"
                            >
                              {privacyAvailability(zone)}
                            </small>
                          )}
                        </button>
                        <span
                          className={styles.privacyTooltip}
                          role="tooltip"
                          id={`privacy-models-${zone}`}
                        >
                          <strong>
                            {label} ·{' '}
                            {privacyAvailability(zone) ?? 'Available models'}
                          </strong>
                          {privacyAvailability(zone) === 'Inactive' && (
                            <span>
                              {zone === 'hai'
                                ? 'Activate your HybridAI API key and configure a hosted language model.'
                                : zone === 'local'
                                  ? 'Configure and start a local language model.'
                                  : 'Configure an active provider with a language model at this privacy level.'}
                            </span>
                          )}
                          {privacyAvailability(zone) ===
                          'Inactive' ? null : topPrivacyModels(zone).length ? (
                            topPrivacyModels(zone).map((model) => (
                              <span key={model.id}>{model.id}</span>
                            ))
                          ) : (
                            <span>No models available</span>
                          )}
                        </span>
                      </span>
                    ))}
                  </span>
                </div>
                {(['model', 'comparisonModel'] as const).map((field) => (
                  <label key={field} className={styles.field}>
                    {field === 'model'
                      ? '1st router · Live'
                      : '2nd router · Compare (receives prompts)'}
                    <NativeSelect
                      value={
                        value.maximumZone !== 'cloud' &&
                        value.concierge[field] &&
                        !isAllowed(value.concierge[field])
                          ? '__blocked__'
                          : field === 'comparisonModel' &&
                              value.concierge[field].startsWith('jev/') &&
                              availability.data?.jevAvailable === false
                            ? ''
                            : value.concierge[field]
                      }
                      onChange={(event) =>
                        edit({
                          ...value,
                          concierge: {
                            ...value.concierge,
                            [field]: event.target.value,
                          },
                        })
                      }
                    >
                      {value.maximumZone !== 'cloud' &&
                        value.concierge[field] &&
                        !isAllowed(value.concierge[field]) && (
                          <option value="__blocked__" disabled>
                            Choose an eligible router…
                          </option>
                        )}
                      <option value="">
                        {field === 'model'
                          ? 'Configured tier · no classifier'
                          : 'Unset'}
                      </option>
                      {CLEF_MODELS.filter((id) => isAllowed(id)).map((id) => (
                        <option key={id} value={id}>
                          {id === 'melious/clef'
                            ? 'Melious Clef'
                            : 'Melious Clef Flash'}
                        </option>
                      ))}
                      {localClassifiers.data?.classifiers?.map((model) => (
                        <option
                          key={model.model}
                          value={model.model}
                          disabled={model.status !== 'running'}
                        >
                          {model.label}
                          {model.status === 'running' ? '' : ' · start in Labs'}
                        </option>
                      ))}
                      {!(value.maximumZone !== 'cloud') && (
                        <option
                          value="jev/jev-latest"
                          disabled={!availability.data?.jevAvailable}
                        >
                          JEV
                          {availability.data?.jevAvailable
                            ? ''
                            : ' · API key required'}
                        </option>
                      )}
                      {!(value.maximumZone !== 'cloud') &&
                      value.concierge[field] &&
                      !isClefModel(value.concierge[field]) &&
                      !value.concierge[field].startsWith('jev/') &&
                      !localClassifiers.data?.classifiers?.some(
                        (model) => model.model === value.concierge[field],
                      ) &&
                      !models.some(
                        (model) => model.id === value.concierge[field],
                      ) ? (
                        <option value={value.concierge[field]}>
                          {value.concierge[field]}
                        </option>
                      ) : null}
                      {selectableModels
                        .filter((model) => !model.id.startsWith('jev/'))
                        .map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.id}
                          </option>
                        ))}
                    </NativeSelect>
                  </label>
                ))}
                <label className={styles.toggle}>
                  <Switch
                    checked={value.enabled && value.showRoutingInfo}
                    disabled={!value.enabled}
                    onCheckedChange={(showRoutingInfo) =>
                      edit({ ...value, showRoutingInfo })
                    }
                  />
                  Show routing in chat
                </label>
              </div>
              <p className={styles.help}>
                {
                  {
                    auto: 'Balance cost and measured speed.',
                    privacy:
                      'Prefer local, then private endpoints, then cloud.',
                    speed: 'Prefer the fastest measured model.',
                    cost: 'Prefer the cheapest capable model.',
                  }[value.mode]
                }{' '}
                Models below are saved for this mode.
              </p>
              {value.mode === 'privacy' &&
                !value.tiers.some((tier) =>
                  tier.models.some((id) =>
                    models.some(
                      (model) =>
                        model.id === id && model.zone && model.zone !== 'cloud',
                    ),
                  ),
                ) && (
                  <p className={styles.help}>
                    Only cloud models are assigned. Add a local or private
                    endpoint model to these tiers.
                  </p>
                )}
              {(value.mode === 'speed' || value.mode === 'auto') &&
                !value.tiers.some((tier) =>
                  tier.models.some((id) =>
                    models.some(
                      (model) => model.id === id && model.latencyMs != null,
                    ),
                  ),
                ) && (
                  <p className={styles.help}>
                    No timings yet · using configured order.
                  </p>
                )}
              <ol className={styles.tiers}>
                {value.tiers.map((tier, index) => (
                  <li key={tier.id} className={styles.tier}>
                    <div className={styles.heading}>
                      <div className={styles.actions}>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Move tier ${index + 1} earlier`}
                          disabled={index === 0}
                          onClick={() => move(index, -1)}
                        >
                          ↑
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Move tier ${index + 1} later`}
                          disabled={index === value.tiers.length - 1}
                          onClick={() => move(index, 1)}
                        >
                          ↓
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove tier ${index + 1}`}
                          onClick={() => {
                            const tiers = value.tiers.filter(
                              (_, i) => i !== index,
                            );
                            edit({
                              ...value,
                              tiers,
                              defaultStart:
                                value.defaultStart === tier.name
                                  ? (tiers[0]?.name ?? '')
                                  : value.defaultStart,
                            });
                          }}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                    <label className={`${styles.field} ${styles.name}`}>
                      Tier {index + 1}
                      <Input
                        size="sm"
                        aria-label={`Tier ${index + 1} name`}
                        value={tier.name}
                        placeholder="e.g. Local, Balanced, Powerful"
                        onChange={(event) =>
                          changeTier(index, {
                            ...tier,
                            name: event.target.value,
                          })
                        }
                      />
                    </label>
                    {tier.models.map((model, modelIndex) => (
                      <div
                        key={tier.modelIds[modelIndex]}
                        className={
                          modelIndex === 0 ? styles.model : styles.backup
                        }
                      >
                        <label className={styles.field}>
                          {modelIndex === 0
                            ? 'Try first'
                            : `Backup ${modelIndex}`}
                          <NativeSelect
                            size="sm"
                            aria-label={`Tier ${index + 1} model ${modelIndex + 1}`}
                            value={
                              value.maximumZone !== 'cloud' && !isAllowed(model)
                                ? ''
                                : model
                            }
                            onChange={(event) =>
                              changeTier(index, {
                                ...tier,
                                models: tier.models.map((item, i) =>
                                  i === modelIndex ? event.target.value : item,
                                ),
                              })
                            }
                          >
                            <option value="">
                              {value.maximumZone !== 'cloud'
                                ? 'Choose an eligible model…'
                                : 'Choose a model…'}
                            </option>
                            {model &&
                            !(value.maximumZone !== 'cloud') &&
                            !models.some((item) => item.id === model) ? (
                              <option value={model}>
                                {model} · not in current catalog
                              </option>
                            ) : null}
                            {selectableModels.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.id} ·{' '}
                                {privacyLevels.find(
                                  ([zone]) => zone === item.zone,
                                )?.[1] ?? 'World'}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                        {modelIndex > 0 ? (
                          <Button
                            variant="ghost"
                            aria-label={`Remove tier ${index + 1} backup ${modelIndex}`}
                            onClick={() =>
                              changeTier(index, {
                                ...tier,
                                modelIds: tier.modelIds.filter(
                                  (_, i) => i !== modelIndex,
                                ),
                                models: tier.models.filter(
                                  (_, i) => i !== modelIndex,
                                ),
                              })
                            }
                          >
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    ))}
                    <Button
                      className={styles.addBackup}
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        changeTier(index, {
                          ...tier,
                          models: [...tier.models, ''],
                          modelIds: [...tier.modelIds, crypto.randomUUID()],
                        })
                      }
                    >
                      + Add backup model
                    </Button>
                  </li>
                ))}
              </ol>
              {!value.tiers.length ? (
                <p className={styles.help}>Add a tier to get started.</p>
              ) : null}
              <Button
                className={styles.addTier}
                size="sm"
                variant="outline"
                onClick={() => {
                  let number = value.tiers.length + 1;
                  while (names.includes(`tier ${number}`)) number++;
                  const name = `Tier ${number}`;
                  edit({
                    ...value,
                    tiers: [
                      ...value.tiers,
                      {
                        name,
                        models: [''],
                        id: crypto.randomUUID(),
                        modelIds: [crypto.randomUUID()],
                      },
                    ],
                    defaultStart: value.defaultStart || name,
                  });
                }}
              >
                + Add tier
              </Button>
              {value.tiers.length ? (
                <label className={styles.field}>
                  Default tier · classifier unavailable
                  <NativeSelect
                    value={value.defaultStart}
                    onChange={(event) =>
                      edit({ ...value, defaultStart: event.target.value })
                    }
                  >
                    <option value="" disabled>
                      Choose a starting tier…
                    </option>
                    {value.tiers.map((tier, index) => (
                      <option key={tier.id} value={tier.name}>
                        {index + 1}. {tier.name || 'Unnamed tier'}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
              ) : null}
            </fieldset>
            {error ? <p role="alert">{error}</p> : null}
            {mutation.isError ? (
              <p role="alert">
                Could not save routing: {mutation.error.message}
              </p>
            ) : null}
            <div className={styles.actions}>
              <Button
                disabled={
                  !draft ||
                  Boolean(error) ||
                  (value.concierge.model.startsWith('jev/') &&
                    !availability.data?.jevAvailable)
                }
                loading={mutation.isPending}
                onClick={() =>
                  mutation.mutate({
                    ...value,
                    tiers: value.tiers.map((tier) => ({
                      ...tier,
                      name: tier.name.trim(),
                    })),
                    defaultStart: value.defaultStart.trim(),
                  })
                }
              >
                Save routing
              </Button>
              <Button
                variant="ghost"
                disabled={!draft}
                onClick={() => {
                  setDraft(null);
                  mutation.reset();
                }}
              >
                Discard changes
              </Button>
              <a href="/chat">Open chat →</a>
            </div>
          </fieldset>
        )}
      </CardContent>
    </Card>
  );
}
