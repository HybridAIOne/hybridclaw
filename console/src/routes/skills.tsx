import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useDeferredValue, useState } from 'react';
import {
  applyAdaptiveSkillAmendment,
  createSkill,
  fetchAdaptiveSkillAmendmentHistory,
  fetchAdaptiveSkillAmendments,
  fetchAdaptiveSkillHealth,
  fetchSkills,
  rejectAdaptiveSkillAmendment,
  saveSkillEnabled,
  unblockSkill,
  uploadSkillZip,
} from '../api/client';
import type {
  AdminAdaptiveSkillAmendment,
  AdminAdaptiveSkillHealthMetric,
  AdminSkill,
} from '../api/types';
import { useAuth } from '../auth';
import { Button } from '../components/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/card';
import { Checkbox } from '../components/checkbox';
import { Field, FieldContent, FieldLabel } from '../components/field';
import { Input } from '../components/input';
import {
  type CatalogFilter,
  LocalContextCatalogFilter,
  LocalContextControls,
  LocalContextProvider,
  LocalContextStar,
  useLocalContextSettings,
} from '../components/local-context-settings';
import { NativeSelect, NativeSelectOption } from '../components/native-select';
import { Switch } from '../components/switch';
import { Textarea } from '../components/textarea';
import { useToast } from '../components/toast';
import {
  BooleanPill,
  MetricCard,
  PageHeader,
  SegmentedToggle,
  SortableHeader,
  useSortableRows,
} from '../components/ui';
import { getErrorMessage } from '../lib/error-message';
import {
  formatDateTime,
  formatPercent,
  formatRelativeTime,
} from '../lib/format';
import { compareBoolean, compareNumber, compareText } from '../lib/sort';

const DEFAULT_SKILL_CATEGORIES = [
  'agents',
  'apple',
  'business',
  'communication',
  'development',
  'memory',
  'misc',
  'office',
  'productivity',
  'publishing',
  'security',
  'uncategorized',
];

function skillDetailPath(skillName: string): string {
  return `/admin/skills/${encodeURIComponent(skillName)}`;
}

function formatFeedbackCounts(
  metrics: AdminAdaptiveSkillHealthMetric,
): string | null {
  if (
    metrics.positive_feedback_count === 0 &&
    metrics.negative_feedback_count === 0
  ) {
    return null;
  }
  return `👍 ${metrics.positive_feedback_count} · 👎 ${metrics.negative_feedback_count}`;
}

function abbreviateDescription(value: string, maxChars = 120): string {
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const truncated = normalized.slice(0, maxChars - 1);
  const boundary = truncated.lastIndexOf(' ');
  const head =
    boundary >= Math.floor(maxChars * 0.6)
      ? truncated.slice(0, boundary)
      : truncated;
  return `${head.trimEnd()}…`;
}

function formatAmendmentStatus(amendment: AdminAdaptiveSkillAmendment): string {
  return `${amendment.status} · v${amendment.version}`;
}

function formatAmendmentTiming(amendment: AdminAdaptiveSkillAmendment): string {
  const relevantTimestamp =
    amendment.applied_at ||
    amendment.rejected_at ||
    amendment.rolled_back_at ||
    amendment.updated_at ||
    amendment.created_at;
  return formatRelativeTime(relevantTimestamp);
}

interface InstalledSkillRow {
  skill: AdminSkill;
  metrics: AdminAdaptiveSkillHealthMetric | null;
}

type InstalledSkillSortKey =
  | 'skill'
  | 'category'
  | 'source'
  | 'health'
  | 'tags'
  | 'action';

function getInstalledSkillHealthRank(
  metrics: AdminAdaptiveSkillHealthMetric | null,
): number {
  if (!metrics) return 2;
  return metrics.degraded ? 1 : 0;
}

const INSTALLED_SKILL_SORTERS: Record<
  InstalledSkillSortKey,
  (left: InstalledSkillRow, right: InstalledSkillRow) => number
> = {
  skill: (left, right) => compareText(left.skill.name, right.skill.name),
  category: (left, right) =>
    compareText(left.skill.category, right.skill.category) ||
    compareText(left.skill.name, right.skill.name),
  source: (left, right) =>
    compareText(left.skill.source, right.skill.source) ||
    compareText(left.skill.name, right.skill.name),
  health: (left, right) =>
    compareNumber(
      getInstalledSkillHealthRank(left.metrics),
      getInstalledSkillHealthRank(right.metrics),
    ) ||
    compareNumber(
      left.metrics?.total_executions,
      right.metrics?.total_executions,
    ) ||
    compareText(left.skill.name, right.skill.name),
  tags: (left, right) =>
    compareText(left.skill.tags.join(', '), right.skill.tags.join(', ')) ||
    compareText(left.skill.name, right.skill.name),
  action: (left, right) =>
    compareBoolean(left.skill.enabled, right.skill.enabled) ||
    compareText(left.skill.name, right.skill.name),
};

const INSTALLED_SKILL_DEFAULT_DIRECTIONS = {
  action: 'desc',
} as const;

type ObservedSkillSortKey =
  | 'skill'
  | 'status'
  | 'executions'
  | 'success'
  | 'partial'
  | 'failure'
  | 'toolBreakage'
  | 'feedback'
  | 'reasons';

function getObservedSkillFeedbackCount(
  metrics: AdminAdaptiveSkillHealthMetric,
): number {
  return metrics.positive_feedback_count + metrics.negative_feedback_count;
}

function getObservedOutcomeRate(
  metrics: AdminAdaptiveSkillHealthMetric,
  count: number,
): number {
  return metrics.total_executions > 0 ? count / metrics.total_executions : 0;
}

function formatObservedOutcomeMetric(
  metrics: AdminAdaptiveSkillHealthMetric,
  count: number,
): string {
  return `${formatPercent(getObservedOutcomeRate(metrics, count))} (${count})`;
}

function formatObservedToolBreakageMetric(
  metrics: AdminAdaptiveSkillHealthMetric,
): string {
  return `${formatPercent(metrics.tool_breakage_rate)} (${metrics.tool_calls_failed}/${metrics.tool_calls_attempted})`;
}

const OBSERVED_SKILL_SORTERS: Record<
  ObservedSkillSortKey,
  (
    left: AdminAdaptiveSkillHealthMetric,
    right: AdminAdaptiveSkillHealthMetric,
  ) => number
> = {
  skill: (left, right) => compareText(left.skill_name, right.skill_name),
  status: (left, right) =>
    compareBoolean(!left.degraded, !right.degraded) ||
    compareText(left.skill_name, right.skill_name),
  executions: (left, right) =>
    compareNumber(left.total_executions, right.total_executions) ||
    compareText(left.skill_name, right.skill_name),
  success: (left, right) =>
    compareNumber(left.success_rate, right.success_rate) ||
    compareText(left.skill_name, right.skill_name),
  partial: (left, right) =>
    compareNumber(
      getObservedOutcomeRate(left, left.partial_count),
      getObservedOutcomeRate(right, right.partial_count),
    ) || compareText(left.skill_name, right.skill_name),
  failure: (left, right) =>
    compareNumber(
      getObservedOutcomeRate(left, left.failure_count),
      getObservedOutcomeRate(right, right.failure_count),
    ) || compareText(left.skill_name, right.skill_name),
  toolBreakage: (left, right) =>
    compareNumber(left.tool_breakage_rate, right.tool_breakage_rate) ||
    compareText(left.skill_name, right.skill_name),
  feedback: (left, right) =>
    compareNumber(
      getObservedSkillFeedbackCount(left),
      getObservedSkillFeedbackCount(right),
    ) || compareText(left.skill_name, right.skill_name),
  reasons: (left, right) =>
    compareText(
      left.degradation_reasons.join('; '),
      right.degradation_reasons.join('; '),
    ) || compareText(left.skill_name, right.skill_name),
};

const OBSERVED_SKILL_DEFAULT_DIRECTIONS = {
  status: 'desc',
  executions: 'desc',
  success: 'desc',
  partial: 'desc',
  failure: 'desc',
  toolBreakage: 'desc',
  feedback: 'desc',
} as const;

interface SkillFileDraft {
  id: number;
  path: string;
  content: string;
}

let nextFileId = 1;

interface SkillDraft {
  name: string;
  description: string;
  category: string;
  shortDescription: string;
  userInvocable: boolean;
  disableModelInvocation: boolean;
  tags: string;
  body: string;
  files: SkillFileDraft[];
}

function createEmptyDraft(): SkillDraft {
  return {
    name: '',
    description: '',
    category: '',
    shortDescription: '',
    userInvocable: true,
    disableModelInvocation: false,
    tags: '',
    body: '',
    files: [],
  };
}

export function SkillsPage() {
  return (
    <LocalContextProvider kind="skills">
      <SkillsCatalogPage />
    </LocalContextProvider>
  );
}

function SkillsCatalogPage() {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState('');
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('all');
  const { starred } = useLocalContextSettings();
  const [selectedSkillName, setSelectedSkillName] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createMode, setCreateMode] = useState<'form' | 'zip'>('form');
  const [draft, setDraft] = useState<SkillDraft>(createEmptyDraft());
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipForce, setZipForce] = useState(false);
  const deferredFilter = useDeferredValue(filter);
  const filterNeedle = deferredFilter.trim().toLowerCase();

  const skillsQuery = useQuery({
    queryKey: ['skills', auth.token],
    queryFn: () => fetchSkills(auth.token),
  });

  const healthQuery = useQuery({
    queryKey: ['adaptive-skills-health', auth.token],
    queryFn: () => fetchAdaptiveSkillHealth(auth.token),
  });

  const stagedAmendmentsQuery = useQuery({
    queryKey: ['adaptive-skills-amendments', auth.token],
    queryFn: () => fetchAdaptiveSkillAmendments(auth.token),
  });

  const toggleMutation = useMutation({
    mutationFn: (payload: { name: string; enabled: boolean }) =>
      saveSkillEnabled(auth.token, payload),
    onSuccess: (payload) => {
      queryClient.setQueryData(['skills', auth.token], payload);
    },
    onError: (error) => {
      toast.error('Toggle failed', getErrorMessage(error));
    },
  });

  const unblockMutation = useMutation({
    mutationFn: (skillName: string) => unblockSkill(auth.token, skillName),
    onSuccess: (payload) => {
      queryClient.setQueryData(['skills', auth.token], payload);
      toast.success(
        'Skill unblocked',
        'Scanner bypass marker was recorded for this skill.',
      );
    },
    onError: (error) => {
      toast.error('Unblock failed', getErrorMessage(error));
    },
  });

  const reviewMutation = useMutation({
    mutationFn: async (payload: {
      action: 'apply' | 'reject';
      skillName: string;
    }) =>
      payload.action === 'apply'
        ? applyAdaptiveSkillAmendment(auth.token, payload.skillName)
        : rejectAdaptiveSkillAmendment(auth.token, payload.skillName),
    onSuccess: async (_payload, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ['adaptive-skills-health', auth.token],
        }),
        queryClient.invalidateQueries({
          queryKey: ['adaptive-skills-amendments', auth.token],
        }),
        queryClient.invalidateQueries({
          queryKey: [
            'adaptive-skills-history',
            auth.token,
            variables.skillName,
          ],
        }),
      ]);
    },
    onError: (error) => {
      toast.error('Review failed', getErrorMessage(error));
    },
  });

  const createMutation = useMutation({
    mutationFn: () => {
      const tags = draft.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const files = draft.files
        .filter((f) => f.path.trim())
        .map((f) => ({ path: f.path.trim(), content: f.content }));
      return createSkill(auth.token, {
        name: draft.name.trim(),
        description: draft.description.trim(),
        category: draft.category.trim(),
        shortDescription: draft.shortDescription.trim() || undefined,
        userInvocable: draft.userInvocable,
        disableModelInvocation: draft.disableModelInvocation,
        tags: tags.length > 0 ? tags : undefined,
        body: draft.body.trim(),
        files: files.length > 0 ? files : undefined,
      });
    },
    onSuccess: (payload) => {
      queryClient.setQueryData(['skills', auth.token], payload);
      setShowCreate(false);
      setDraft(createEmptyDraft());
    },
    onError: (error) => {
      toast.error('Create failed', getErrorMessage(error));
    },
  });

  const uploadMutation = useMutation({
    mutationFn: () => {
      if (!zipFile) throw new Error('No file selected.');
      return uploadSkillZip(auth.token, zipFile, { force: zipForce });
    },
    onSuccess: (payload) => {
      queryClient.setQueryData(['skills', auth.token], payload);
      setShowCreate(false);
      setZipFile(null);
      setZipForce(false);
    },
    onError: (error) => {
      toast.error('Upload failed', getErrorMessage(error));
    },
  });

  const healthMetrics = healthQuery.data?.metrics || [];
  const stagedAmendments = stagedAmendmentsQuery.data?.amendments || [];
  const categoryOptions = Array.from(
    new Set([
      ...DEFAULT_SKILL_CATEGORIES,
      ...(skillsQuery.data?.skills || []).map((skill) => skill.category),
    ]),
  ).sort((left, right) => left.localeCompare(right));
  const knownSkillNames = new Set([
    ...(skillsQuery.data?.skills || []).map((skill) => skill.name),
    ...healthMetrics.map((metrics) => metrics.skill_name),
    ...stagedAmendments.map((amendment) => amendment.skill_name),
  ]);
  const effectiveSelectedSkillName =
    selectedSkillName && knownSkillNames.has(selectedSkillName)
      ? selectedSkillName
      : stagedAmendments[0]?.skill_name ||
        healthMetrics[0]?.skill_name ||
        skillsQuery.data?.skills[0]?.name ||
        '';

  const historyQuery = useQuery({
    queryKey: [
      'adaptive-skills-history',
      auth.token,
      effectiveSelectedSkillName,
    ],
    queryFn: () =>
      fetchAdaptiveSkillAmendmentHistory(
        auth.token,
        effectiveSelectedSkillName,
      ),
    enabled: Boolean(effectiveSelectedSkillName),
  });

  const filteredSkills = (skillsQuery.data?.skills || []).filter((skill) => {
    if (
      catalogFilter === 'active' &&
      (!skill.enabled || !skill.available || skill.blocked)
    )
      return false;
    if (catalogFilter === 'starred' && !starred.includes(skill.name))
      return false;
    const haystack = [
      skill.name,
      skill.category,
      skill.description,
      skill.shortDescription || '',
      skill.source,
      skill.blocked ? 'blocked' : '',
      skill.blockedReason || '',
      ...(skill.tags || []),
      ...(skill.relatedSkills || []),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(filterNeedle);
  });

  const filteredHealthMetrics = healthMetrics.filter((metrics) => {
    const haystack = [
      metrics.skill_name,
      ...metrics.degradation_reasons,
      ...metrics.error_clusters.map((cluster) => cluster.category),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(filterNeedle);
  });
  const installedSkillRows = filteredSkills.map((skill) => ({
    skill,
    metrics:
      healthMetrics.find((entry) => entry.skill_name === skill.name) || null,
  }));
  const {
    sortedRows: sortedInstalledSkills,
    sortState: installedSkillSortState,
    toggleSort: toggleInstalledSkillSort,
  } = useSortableRows<InstalledSkillRow, InstalledSkillSortKey>(
    installedSkillRows,
    {
      initialSort: {
        key: 'skill',
        direction: 'asc',
      },
      sorters: INSTALLED_SKILL_SORTERS,
      defaultDirections: INSTALLED_SKILL_DEFAULT_DIRECTIONS,
    },
  );
  const {
    sortedRows: sortedHealthMetrics,
    sortState: observedSkillSortState,
    toggleSort: toggleObservedSkillSort,
  } = useSortableRows<AdminAdaptiveSkillHealthMetric, ObservedSkillSortKey>(
    filteredHealthMetrics,
    {
      initialSort: {
        key: 'skill',
        direction: 'asc',
      },
      sorters: OBSERVED_SKILL_SORTERS,
      defaultDirections: OBSERVED_SKILL_DEFAULT_DIRECTIONS,
    },
  );

  const degradedSkillCount = healthMetrics.filter(
    (metrics) => metrics.degraded,
  ).length;
  const blockedSkillCount =
    skillsQuery.data?.skills.filter((skill) => skill.blocked).length || 0;
  const historyEntries = historyQuery.data?.amendments || [];

  return (
    <div className="page-stack">
      <PageHeader
        description="Browse installed skills, review health, and manage amendments."
        actions={
          <>
            <Input
              className="compact-search skills-header-search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter skills"
            />
            <Button
              className="skills-header-button"
              variant="ghost"
              type="button"
              onClick={() => {
                setShowCreate(!showCreate);
                setDraft(createEmptyDraft());
                setZipFile(null);
                setZipForce(false);
                setCreateMode('form');
                createMutation.reset();
                uploadMutation.reset();
              }}
            >
              {showCreate ? 'Cancel' : 'New'}
            </Button>
          </>
        }
      />

      {showCreate ? (
        <Card variant="muted">
          <CardHeader>
            <CardTitle>Create skill</CardTitle>
          </CardHeader>
          <CardContent>
            <SegmentedToggle
              ariaLabel="Create mode"
              value={createMode}
              options={[
                { value: 'form', label: 'Form', activeTone: 'is-on' },
                { value: 'zip', label: 'Upload ZIP', activeTone: 'is-on' },
              ]}
              onChange={(value) => setCreateMode(value)}
            />

            {createMode === 'zip' ? (
              <div className="stack-form" style={{ marginTop: '1rem' }}>
                <Field>
                  <FieldLabel>Skill archive (.zip)</FieldLabel>
                  <Input
                    type="file"
                    accept=".zip,.skill"
                    onChange={(event) =>
                      setZipFile(event.target.files?.[0] || null)
                    }
                  />
                </Field>
                <p className="supporting-text">
                  ZIP must contain a SKILL.md with a valid <code>name</code>{' '}
                  frontmatter field. May include scripts/, references/, and
                  other files.
                </p>
                <label
                  className="supporting-text"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    cursor: 'pointer',
                    width: 'fit-content',
                  }}
                >
                  <Checkbox checked={zipForce} onCheckedChange={setZipForce} />
                  <span>Overwrite existing skill (--force)</span>
                </label>
                <div className="button-row">
                  <Button
                    type="button"
                    loading={uploadMutation.isPending}
                    disabled={uploadMutation.isPending || !zipFile}
                    onClick={() => uploadMutation.mutate()}
                  >
                    {uploadMutation.isPending ? 'Uploading...' : 'Upload skill'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="stack-form" style={{ marginTop: '1rem' }}>
                <div className="field-grid">
                  <Field>
                    <FieldLabel>Name</FieldLabel>
                    <Input
                      value={draft.name}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          name: event.target.value,
                        }))
                      }
                      placeholder="my-skill"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Category</FieldLabel>
                    <NativeSelect
                      value={draft.category}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          category: event.target.value,
                        }))
                      }
                    >
                      <NativeSelectOption value="">
                        Select category
                      </NativeSelectOption>
                      {categoryOptions.map((category) => (
                        <NativeSelectOption key={category} value={category}>
                          {category}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                </div>

                <div className="field-grid">
                  <Field>
                    <FieldLabel>Short description</FieldLabel>
                    <Input
                      value={draft.shortDescription}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          shortDescription: event.target.value,
                        }))
                      }
                      placeholder="One-line summary used in metadata"
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Tags</FieldLabel>
                    <Input
                      value={draft.tags}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          tags: event.target.value,
                        }))
                      }
                      placeholder="tag1, tag2"
                    />
                  </Field>
                </div>

                <Field>
                  <FieldLabel>Description</FieldLabel>
                  <Input
                    value={draft.description}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        description: event.target.value,
                      }))
                    }
                    placeholder="Short description of what this skill does"
                  />
                </Field>

                <div className="field-grid">
                  <Field orientation="horizontal">
                    <Switch
                      checked={draft.userInvocable}
                      onCheckedChange={(userInvocable) =>
                        setDraft((current) => ({ ...current, userInvocable }))
                      }
                    />
                    <FieldContent>
                      <FieldLabel>User invocable</FieldLabel>
                    </FieldContent>
                  </Field>
                  <Field orientation="horizontal">
                    <Switch
                      checked={!draft.disableModelInvocation}
                      onCheckedChange={(modelInvocable) =>
                        setDraft((current) => ({
                          ...current,
                          disableModelInvocation: !modelInvocable,
                        }))
                      }
                    />
                    <FieldContent>
                      <FieldLabel>Model invocable</FieldLabel>
                    </FieldContent>
                  </Field>
                </div>

                <Field>
                  <FieldLabel>Skill body (Markdown)</FieldLabel>
                  <Textarea
                    rows={10}
                    value={draft.body}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        body: event.target.value,
                      }))
                    }
                    placeholder={
                      '# My Skill\n\nUse this skill when the user asks to ...\n\n## Workflow\n\n1. ...\n2. ...'
                    }
                  />
                </Field>

                <div className="panel-header" style={{ marginTop: '0.5rem' }}>
                  <div>
                    <h4>Files</h4>
                    <p className="supporting-text">
                      Add scripts or references (e.g. scripts/run.mjs,
                      references/guide.md)
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        files: [
                          ...current.files,
                          {
                            id: nextFileId++,
                            path: 'scripts/new-file.mjs',
                            content: '',
                          },
                        ],
                      }))
                    }
                  >
                    Add file
                  </Button>
                </div>

                {draft.files.map((file, index) => (
                  <div
                    key={file.id}
                    className="stack-form"
                    style={{ gap: '0.25rem' }}
                  >
                    <div className="field-grid">
                      <Field>
                        <FieldLabel>Path</FieldLabel>
                        <Input
                          value={file.path}
                          onChange={(event) =>
                            setDraft((current) => {
                              const files = [...current.files];
                              files[index] = {
                                ...files[index],
                                path: event.target.value,
                              };
                              return { ...current, files };
                            })
                          }
                          placeholder="scripts/my-tool.mjs"
                        />
                      </Field>
                      <Button
                        variant="danger"
                        type="button"
                        style={{ alignSelf: 'end' }}
                        onClick={() =>
                          setDraft((current) => ({
                            ...current,
                            files: current.files.filter((_, i) => i !== index),
                          }))
                        }
                      >
                        Remove
                      </Button>
                    </div>
                    <Field>
                      <FieldLabel>Content</FieldLabel>
                      <Textarea
                        rows={8}
                        value={file.content}
                        onChange={(event) =>
                          setDraft((current) => {
                            const files = [...current.files];
                            files[index] = {
                              ...files[index],
                              content: event.target.value,
                            };
                            return { ...current, files };
                          })
                        }
                        placeholder="// Script content..."
                        style={{
                          fontFamily: 'monospace',
                          fontSize: '0.85rem',
                        }}
                      />
                    </Field>
                  </div>
                ))}

                <div className="button-row">
                  <Button
                    type="button"
                    loading={createMutation.isPending}
                    disabled={
                      createMutation.isPending ||
                      !draft.name.trim() ||
                      !draft.description.trim() ||
                      !draft.category.trim()
                    }
                    onClick={() => createMutation.mutate()}
                  >
                    {createMutation.isPending ? 'Creating...' : 'Create skill'}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      <LocalContextControls />
      <div className="metric-grid">
        <MetricCard
          label="Installed skills"
          value={String(skillsQuery.data?.skills.length ?? 0)}
          detail={`${skillsQuery.data?.disabled.length ?? 0} disabled${
            blockedSkillCount > 0 ? ` · ${blockedSkillCount} blocked` : ''
          }`}
          loading={!skillsQuery.data}
        />
        <MetricCard
          label="Observed skills"
          value={String(healthMetrics.length)}
          detail="from AdaptiveSkills observations"
          href="#observed-skill-health"
        />
        <MetricCard
          label="Degraded skills"
          value={String(degradedSkillCount)}
          detail="current inspection window"
        />
        <MetricCard
          label="Staged amendments"
          value={String(stagedAmendments.length)}
          detail="awaiting human review"
          href="#staged-amendments"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Installed skills</CardTitle>
          <CardDescription>
            {`${sortedInstalledSkills.length} skill${sortedInstalledSkills.length === 1 ? '' : 's'} visible`}
          </CardDescription>
          <CardAction>
            <LocalContextCatalogFilter
              value={catalogFilter}
              onChange={setCatalogFilter}
            />
          </CardAction>
        </CardHeader>
        <CardContent>
          {skillsQuery.isLoading ? (
            <div className="empty-state">Loading skill catalog...</div>
          ) : (
            <div className="table-shell">
              <table>
                <thead>
                  <tr>
                    <SortableHeader
                      label="Skill"
                      sortKey="skill"
                      sortState={installedSkillSortState}
                      onToggle={toggleInstalledSkillSort}
                    />
                    <SortableHeader
                      label="Category"
                      sortKey="category"
                      sortState={installedSkillSortState}
                      onToggle={toggleInstalledSkillSort}
                    />
                    <SortableHeader
                      label="Source"
                      sortKey="source"
                      sortState={installedSkillSortState}
                      onToggle={toggleInstalledSkillSort}
                    />
                    <SortableHeader
                      label="Health"
                      sortKey="health"
                      sortState={installedSkillSortState}
                      onToggle={toggleInstalledSkillSort}
                    />
                    <SortableHeader
                      label="Tags"
                      sortKey="tags"
                      sortState={installedSkillSortState}
                      onToggle={toggleInstalledSkillSort}
                    />
                    <SortableHeader
                      label="Action"
                      sortKey="action"
                      sortState={installedSkillSortState}
                      onToggle={toggleInstalledSkillSort}
                    />
                  </tr>
                </thead>
                <tbody>
                  {sortedInstalledSkills.map(({ skill, metrics }) => {
                    const feedbackSummary = metrics
                      ? formatFeedbackCounts(metrics)
                      : null;
                    const displayDescription =
                      skill.shortDescription?.trim() ||
                      abbreviateDescription(skill.description);
                    const firstGuardFinding = skill.guardFindings?.[0];
                    const isUnblocking =
                      unblockMutation.isPending &&
                      unblockMutation.variables === skill.name;
                    return (
                      <tr key={skill.name}>
                        <td>
                          <LocalContextStar
                            name={skill.name}
                            unavailable={!skill.available || skill.blocked}
                          />
                          <Link
                            className="table-link-button"
                            to={skillDetailPath(skill.name)}
                          >
                            {skill.name}
                          </Link>
                          <small>{displayDescription}</small>
                          {skill.blocked && firstGuardFinding ? (
                            <small className="row-status-note-danger">
                              {firstGuardFinding.severity}/
                              {firstGuardFinding.category}:{' '}
                              {firstGuardFinding.description}
                            </small>
                          ) : null}
                        </td>
                        <td>{skill.category}</td>
                        <td>{skill.source}</td>
                        <td>
                          {metrics ? (
                            <>
                              <BooleanPill
                                value={!metrics.degraded}
                                trueLabel="healthy"
                                falseLabel="degraded"
                                falseTone="danger"
                              />
                              <small>
                                {metrics.total_executions} runs
                                {metrics.degraded || !feedbackSummary
                                  ? ''
                                  : ' · '}
                                {metrics.degraded
                                  ? `${formatPercent(metrics.success_rate)} full success`
                                  : feedbackSummary}
                              </small>
                            </>
                          ) : null}
                        </td>
                        <td>{skill.tags.join(', ') || 'none'}</td>
                        <td>
                          <div className="row-status-stack">
                            {skill.blocked ? (
                              <>
                                <span
                                  className="skill-blocked-badge"
                                  role="status"
                                  aria-label={`${skill.name} is blocked`}
                                  title={skill.blockedReason || 'guarded'}
                                >
                                  blocked
                                </span>
                                <small className="row-status-note-danger">
                                  {skill.blockedReason || 'guarded'}
                                </small>
                                <button
                                  type="button"
                                  className="skill-unblock-button"
                                  disabled={unblockMutation.isPending}
                                  onClick={() =>
                                    unblockMutation.mutate(skill.name)
                                  }
                                >
                                  {isUnblocking ? 'Unblocking...' : 'Unblock'}
                                </button>
                              </>
                            ) : (
                              <>
                                <Switch
                                  checked={skill.enabled}
                                  aria-label={`${skill.name} status`}
                                  disabled={
                                    toggleMutation.isPending ||
                                    (!skill.available && !skill.enabled)
                                  }
                                  onCheckedChange={(enabled) => {
                                    if (enabled && !skill.available) {
                                      return;
                                    }
                                    toggleMutation.mutate({
                                      name: skill.name,
                                      enabled,
                                    });
                                  }}
                                />
                                {!skill.available ? (
                                  <small className="row-status-note-danger">
                                    {skill.missing.join(', ') ||
                                      'missing requirements'}
                                  </small>
                                ) : null}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {sortedInstalledSkills.length === 0 ? (
                    <tr>
                      <td colSpan={6}>
                        <div className="empty-state">
                          No skills match this filter.
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card id="observed-skill-health">
        <CardHeader>
          <CardTitle>Observed skill health</CardTitle>
        </CardHeader>
        <CardContent>
          {healthQuery.isLoading ? (
            <div className="empty-state">Loading AdaptiveSkills health...</div>
          ) : sortedHealthMetrics.length === 0 ? (
            <div className="empty-state">
              No observed skills match this filter.
            </div>
          ) : (
            <div className="table-shell">
              <table>
                <thead>
                  <tr>
                    <SortableHeader
                      label="Skill"
                      sortKey="skill"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Status"
                      sortKey="status"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Executions"
                      sortKey="executions"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Full success"
                      sortKey="success"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Partial success"
                      sortKey="partial"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Failure"
                      sortKey="failure"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Tool breakage"
                      sortKey="toolBreakage"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Feedback"
                      sortKey="feedback"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                    <SortableHeader
                      label="Reasons"
                      sortKey="reasons"
                      sortState={observedSkillSortState}
                      onToggle={toggleObservedSkillSort}
                    />
                  </tr>
                </thead>
                <tbody>
                  {sortedHealthMetrics.map((metrics) => (
                    <tr key={metrics.skill_name}>
                      <td>
                        <Link
                          className="table-link-button"
                          to={skillDetailPath(metrics.skill_name)}
                        >
                          {metrics.skill_name}
                        </Link>
                        <small>
                          Window ending{' '}
                          {formatDateTime(metrics.window_ended_at)}
                        </small>
                      </td>
                      <td>
                        <BooleanPill
                          value={!metrics.degraded}
                          trueLabel="healthy"
                          falseLabel="degraded"
                          falseTone="danger"
                        />
                      </td>
                      <td>{metrics.total_executions}</td>
                      <td>
                        {formatObservedOutcomeMetric(
                          metrics,
                          metrics.success_count,
                        )}
                      </td>
                      <td>
                        {formatObservedOutcomeMetric(
                          metrics,
                          metrics.partial_count,
                        )}
                      </td>
                      <td>
                        {formatObservedOutcomeMetric(
                          metrics,
                          metrics.failure_count,
                        )}
                      </td>
                      <td>{formatObservedToolBreakageMetric(metrics)}</td>
                      <td>{formatFeedbackCounts(metrics) || null}</td>
                      <td>
                        <small>
                          {metrics.degradation_reasons.join('; ') || 'healthy'}
                        </small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="two-column-grid skills-review-grid">
        <Card id="staged-amendments" variant="muted">
          <CardHeader>
            <CardTitle>Staged amendments</CardTitle>
            <CardDescription>
              {`${stagedAmendments.length} waiting for review`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {stagedAmendmentsQuery.isLoading ? (
              <div className="empty-state">Loading staged amendments...</div>
            ) : stagedAmendments.length === 0 ? (
              <div className="empty-state">
                No staged amendments are waiting for review.
              </div>
            ) : (
              <div className="list-stack selectable-list">
                {stagedAmendments.map((amendment) => (
                  <div className="list-row" key={amendment.id}>
                    <div>
                      <Link
                        className="table-link-button"
                        to={skillDetailPath(amendment.skill_name)}
                      >
                        {amendment.skill_name}
                      </Link>
                      <small>
                        {formatAmendmentStatus(amendment)} ·{' '}
                        {formatAmendmentTiming(amendment)} · guard{' '}
                        {amendment.guard_verdict}/
                        {amendment.guard_findings_count}
                      </small>
                      <small>
                        {amendment.rationale || amendment.diff_summary}
                      </small>
                    </div>
                    <div className="skill-review-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() =>
                          setSelectedSkillName(amendment.skill_name)
                        }
                      >
                        History
                      </Button>
                      <Button
                        type="button"
                        loading={reviewMutation.isPending}
                        disabled={reviewMutation.isPending}
                        onClick={() =>
                          reviewMutation.mutate({
                            action: 'apply',
                            skillName: amendment.skill_name,
                          })
                        }
                      >
                        Apply
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        loading={reviewMutation.isPending}
                        disabled={reviewMutation.isPending}
                        onClick={() =>
                          reviewMutation.mutate({
                            action: 'reject',
                            skillName: amendment.skill_name,
                          })
                        }
                      >
                        Reject
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              {effectiveSelectedSkillName
                ? `Amendment history: ${effectiveSelectedSkillName}`
                : 'Amendment history'}
            </CardTitle>
            <CardDescription>
              Full review trail for the selected skill
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!effectiveSelectedSkillName ? (
              <div className="empty-state">
                Select a skill to inspect its amendment history.
              </div>
            ) : historyQuery.isLoading ? (
              <div className="empty-state">Loading amendment history...</div>
            ) : historyEntries.length === 0 ? (
              <div className="empty-state">
                No amendment history exists for this skill yet.
              </div>
            ) : (
              <div className="list-stack selectable-list">
                {historyEntries.map((amendment) => (
                  <div className="list-row" key={amendment.id}>
                    <div>
                      <strong>
                        {formatAmendmentStatus(amendment)} ·{' '}
                        {formatAmendmentTiming(amendment)}
                      </strong>
                      <small>
                        Guard {amendment.guard_verdict}/
                        {amendment.guard_findings_count} · runs since apply{' '}
                        {amendment.runs_since_apply}
                      </small>
                      <small>
                        {amendment.rationale || 'No rationale recorded.'}
                      </small>
                      <small>
                        {amendment.diff_summary || 'No diff summary recorded.'}
                      </small>
                    </div>
                    <span
                      className={
                        amendment.status === 'applied'
                          ? 'list-status list-status-success'
                          : amendment.status === 'rejected'
                            ? 'list-status list-status-danger'
                            : 'list-status'
                      }
                    >
                      {amendment.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
