/**
 * Agent configuration tab — the console's editor for one agent's runtime
 * settings (name, model, reasoning effort, workspace and allowlists).
 *
 * Save sends only changed fields in one PUT so editing the effort leaves
 * inherited settings under parent control. Skill and tool allowlists
 * are sent as `null` when unrestricted, which is what clears them server-side.
 *
 * NOT the workspace-file editor (`agents.tsx` owns AGENTS.md and friends) and
 * NOT the global skill/tool catalogs (`/admin/skills`, `/admin/extensions`).
 */
import {
  REASONING_EFFORTS,
  type ReasoningEffort,
} from '@hybridclaw/contracts/reasoning-effort';
import { isReasoningEffort } from '@hybridclaw/shared/reasoning-effort';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  deleteAdminAgent,
  fetchAdminAgents,
  fetchModels,
  fetchSkills,
  fetchTools,
  updateAdminAgent,
} from '../api/client';
import type { AdminAgent, AdminAgentSettingsPayload } from '../api/types';
import { useAuth } from '../auth';
import { Button } from '../components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/dialog';
import { Field, FieldDescription, FieldLabel } from '../components/field';
import { Input } from '../components/input';
import { NativeSelect, NativeSelectOption } from '../components/native-select';
import { useToast } from '../components/toast';
import { SegmentedToggle } from '../components/ui';
import { agentLabel } from '../lib/agent-label';
import { DEFAULT_AGENT_ID } from '../lib/chat-helpers';
import { getErrorMessage } from '../lib/error-message';
import styles from './agent-config.module.css';
import { type AgentScopeGroup, AgentScopePicker } from './agent-scope-picker';
import { ModelSwitchSelect } from './chat/model-switch-select';
import { REASONING_EFFORT_LABELS } from './chat/thinking-effort-control';

interface AgentDraft {
  extends: string;
  name: string;
  model: string;
  reasoningEffort: ReasoningEffort | null;
  workspace: string;
  skills: string[] | null;
  tools: string[] | null;
}

function toDraft(agent: AdminAgent): AgentDraft {
  return {
    extends: agent.extends || '',
    name: agent.name || '',
    model: agent.model || '',
    reasoningEffort: agent.reasoningEffort ?? null,
    workspace: agent.workspace || '',
    skills: agent.skills ? [...agent.skills] : null,
    tools: agent.tools ? [...agent.tools] : null,
  };
}

function sameSelection(a: string[] | null, b: string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

function changedSettings(
  draft: AgentDraft,
  agent: AdminAgent,
): AdminAgentSettingsPayload {
  const base = toDraft(agent);
  const patch: AdminAgentSettingsPayload = {};
  if (draft.extends !== base.extends) patch.extends = draft.extends || null;
  if (draft.name !== base.name) patch.name = draft.name.trim();
  if (draft.model !== base.model) patch.model = draft.model.trim();
  if (draft.reasoningEffort !== base.reasoningEffort)
    patch.reasoningEffort = draft.reasoningEffort;
  if (draft.workspace !== base.workspace)
    patch.workspace = draft.workspace.trim();
  if (!sameSelection(draft.skills, base.skills)) patch.skills = draft.skills;
  if (!sameSelection(draft.tools, base.tools)) patch.tools = draft.tools;
  return patch;
}

/** Appends configured entries the catalog cannot account for. */
function withUnknownEntries(
  groups: AgentScopeGroup[],
  selected: string[] | null,
): AgentScopeGroup[] {
  if (!selected) return groups;
  const known = new Set(groups.flatMap((g) => g.items.map((item) => item.id)));
  const unknown = selected.filter((entry) => !known.has(entry));
  if (unknown.length === 0) return groups;
  return [
    ...groups,
    {
      label: 'Not in catalog',
      items: unknown.map((entry) => ({
        id: entry,
        label: entry,
        badges: ['unlisted'],
      })),
    },
  ];
}

function AgentOverview(props: {
  agents: AdminAgent[];
  onSelect: (agentId: string) => void;
}) {
  return (
    <div className={styles.overviewGrid}>
      {props.agents.map((agent) => (
        <button
          className={styles.overviewCard}
          key={agent.id}
          type="button"
          onClick={() => props.onSelect(agent.id)}
        >
          <strong>{agentLabel(agent)}</strong>
          <code>{agent.id}</code>
          <span className="supporting-text">
            {agent.model || 'default model'}
          </span>
          <span className={styles.overviewCounts}>
            <em>
              {agent.skills ? `${agent.skills.length} skills` : 'all skills'}
            </em>
            <em>{agent.tools ? `${agent.tools.length} tools` : 'all tools'}</em>
          </span>
        </button>
      ))}
    </div>
  );
}

export function AgentConfigPage(props: {
  selectedAgentId?: string;
  onAgentChange: (agentId: string) => void;
}) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<AgentDraft | null>(null);
  const [draftAgentId, setDraftAgentId] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');

  const agentsQuery = useQuery({
    queryKey: ['admin-agents', auth.token],
    queryFn: () => fetchAdminAgents(auth.token),
  });
  const skillsQuery = useQuery({
    queryKey: ['admin-skills', auth.token],
    queryFn: () => fetchSkills(auth.token),
  });
  const toolsQuery = useQuery({
    queryKey: ['admin-tools', auth.token],
    queryFn: () => fetchTools(auth.token),
  });
  const modelsQuery = useQuery({
    queryKey: ['admin-models', auth.token],
    queryFn: () => fetchModels(auth.token),
  });

  const activeAgents = useMemo(
    () => (agentsQuery.data || []).filter((agent) => !agent.archived),
    [agentsQuery.data],
  );
  const agent =
    activeAgents.find((entry) => entry.id === props.selectedAgentId) || null;

  if (agent && draftAgentId !== agent.id) {
    setDraftAgentId(agent.id);
    setDraft(toDraft(agent));
  }

  const skillGroups = useMemo<AgentScopeGroup[]>(() => {
    const byCategory = new Map<string, AgentScopeGroup>();
    for (const skill of skillsQuery.data?.skills || []) {
      const label = skill.category || 'Uncategorized';
      let group = byCategory.get(label);
      if (!group) {
        group = { label, items: [] };
        byCategory.set(label, group);
      }
      const badges: string[] = [];
      if (!skill.available) badges.push('unavailable');
      else if (!skill.enabled) badges.push('off globally');
      if (skill.blocked) badges.push('blocked');
      group.items.push({
        id: skill.name,
        label: skill.name,
        description: skill.shortDescription || skill.description,
        ...(badges.length > 0 ? { badges } : {}),
      });
    }
    return [...byCategory.values()].sort((left, right) =>
      left.label.localeCompare(right.label),
    );
  }, [skillsQuery.data]);

  const toolGroups = useMemo<AgentScopeGroup[]>(
    () =>
      (toolsQuery.data?.groups || []).map((group) => ({
        label: group.label,
        items: group.tools.map((tool) => ({
          id: tool.name,
          label: tool.name,
          ...(tool.kind === 'builtin' ? {} : { badges: [tool.kind] }),
        })),
      })),
    [toolsQuery.data],
  );

  const saveMutation = useMutation({
    mutationFn: (input: {
      agentId: string;
      patch: AdminAgentSettingsPayload;
    }) => updateAdminAgent(auth.token, input.agentId, input.patch),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({
        queryKey: ['admin-agents', auth.token],
      });
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      setDraftAgentId(saved.id);
      setDraft(toDraft(saved));
      toast.success('Agent saved', `${agentLabel(saved)} updated.`);
    },
    onError: (error) => {
      toast.error('Save failed', getErrorMessage(error));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (agentId: string) =>
      deleteAdminAgent(auth.token, agentId),
    onSuccess: (_result, agentId) => {
      void queryClient.invalidateQueries({
        queryKey: ['admin-agents', auth.token],
      });
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      setDeleteDialogOpen(false);
      setDeleteConfirmation('');
      props.onAgentChange('');
      toast.success('Agent deleted', `${agentId} was removed.`);
    },
    onError: (error) => {
      toast.error('Delete failed', getErrorMessage(error));
    },
  });

  if (agentsQuery.isLoading) {
    return <div className="empty-state">Loading agents...</div>;
  }
  if (agentsQuery.isError) {
    return (
      <div className="empty-state">
        Failed to load agents: {getErrorMessage(agentsQuery.error)}
      </div>
    );
  }
  if (!agent || !draft) {
    return (
      <div className="detail-stack">
        <p className="supporting-text">Pick an agent to configure.</p>
        <AgentOverview agents={activeAgents} onSelect={props.onAgentChange} />
      </div>
    );
  }

  const patch = changedSettings(draft, agent);
  const dirty = Object.keys(patch).length > 0;
  const defaultModel = modelsQuery.data?.defaultModel || 'the default model';

  return (
    <div className="detail-stack">
      <section className={styles.scopeCard}>
        <header className={styles.scopeHeader}>
          <div>
            <h3 className={styles.scopeTitle}>Identity</h3>
            <p className="supporting-text">
              How this agent introduces itself and where its workspace lives.
            </p>
          </div>
          <code className={styles.agentId}>{agent.id}</code>
        </header>

        <div className="field-grid">
          <Field>
            <FieldLabel>Display name</FieldLabel>
            <Input
              value={draft.name}
              placeholder={agent.displayName || agent.id}
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
            />
            <FieldDescription>
              Shown in chat, selectors, and the org chart.
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel>Workspace</FieldLabel>
            <Input
              value={draft.workspace}
              placeholder={agent.id}
              onChange={(event) =>
                setDraft({ ...draft, workspace: event.target.value })
              }
            />
            <FieldDescription>
              Workspace directory name. Empty uses the agent id.
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel>Inherits settings from</FieldLabel>
            <NativeSelect
              aria-label="Parent agent"
              value={draft.extends}
              onChange={(event) =>
                setDraft({ ...draft, extends: event.target.value })
              }
            >
              <NativeSelectOption value="">No parent</NativeSelectOption>
              {activeAgents
                .filter((entry) => entry.id !== agent.id && !entry.extends)
                .map((entry) => (
                  <NativeSelectOption key={entry.id} value={entry.id}>
                    {agentLabel(entry)}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
            <FieldDescription>
              {draft.extends
                ? `Model, skills, tools, chatbot, RAG and budget follow ${draft.extends} unless set here.`
                : 'Pick a parent to follow its model, skills, tools, chatbot, RAG and budget.'}
            </FieldDescription>
          </Field>
        </div>

        <Field>
          <FieldLabel>Model</FieldLabel>
          <div className={styles.modelRow}>
            <SegmentedToggle
              ariaLabel="Model source"
              size="sm"
              value={draft.model ? 'pinned' : 'default'}
              options={[
                { value: 'default', label: 'Runtime default' },
                { value: 'pinned', label: 'Pinned model' },
              ]}
              onChange={(mode) =>
                setDraft({
                  ...draft,
                  model:
                    mode === 'default'
                      ? ''
                      : draft.model || modelsQuery.data?.defaultModel || '',
                })
              }
            />
            {draft.model ? (
              <ModelSwitchSelect
                models={modelsQuery.data?.models || []}
                selectedModelId={draft.model}
                disabled={modelsQuery.isLoading}
                onSwitch={(model) => setDraft({ ...draft, model })}
              />
            ) : (
              <span className="supporting-text">
                Follows the runtime default ({defaultModel}).
              </span>
            )}
          </div>
        </Field>

        <Field>
          <FieldLabel>Default reasoning effort</FieldLabel>
          <NativeSelect
            aria-label="Default reasoning effort"
            value={draft.reasoningEffort ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              setDraft({
                ...draft,
                reasoningEffort: isReasoningEffort(value) ? value : null,
              });
            }}
          >
            <NativeSelectOption value="">
              {draft.extends
                ? `Inherit from ${draft.extends}`
                : 'Model default'}
            </NativeSelectOption>
            {REASONING_EFFORTS.map((effort) => (
              <NativeSelectOption key={effort} value={effort}>
                {REASONING_EFFORT_LABELS[effort]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription>
            Applies across channels when the model supports it. Individual
            requests and scheduled tasks can override it.
          </FieldDescription>
        </Field>
      </section>

      <AgentScopePicker
        key={`skills:${agent.id}`}
        title="Skills"
        description="Skills this agent may load. Everything else stays out of its prompt."
        allLabel="All skills"
        allNote="Every installed skill, including ones installed later."
        restrictedNote="Only the skills on the list. New installs stay off until added."
        searchPlaceholder="Search skills"
        groups={withUnknownEntries(skillGroups, draft.skills)}
        value={draft.skills}
        loading={skillsQuery.isLoading}
        onChange={(skills) => setDraft({ ...draft, skills })}
      />

      <AgentScopePicker
        key={`tools:${agent.id}`}
        title="Tools"
        description="Tools this agent may call. Globally disabled tools stay off regardless."
        allLabel="All tools"
        allNote="Every available tool, including plugin and MCP tools added later."
        restrictedNote="Only the tools on the list. New plugin and MCP tools stay off until added."
        searchPlaceholder="Search tools"
        groups={withUnknownEntries(toolGroups, draft.tools)}
        value={draft.tools}
        loading={toolsQuery.isLoading}
        allowCustomEntries
        onChange={(tools) => setDraft({ ...draft, tools })}
      />

      {agent.id === DEFAULT_AGENT_ID ? null : (
        <section className={styles.dangerCard}>
          <div>
            <strong>Delete this agent</strong>
            <p className="supporting-text">
              Removes the agent registration. Its workspace files stay on disk.
              Archive instead to keep it out of selectors without deleting.
            </p>
          </div>
          <Button variant="outline" onClick={() => setDeleteDialogOpen(true)}>
            Delete agent
          </Button>
        </section>
      )}

      {dirty ? (
        <div className={styles.saveBar}>
          <span>Unsaved changes</span>
          <div className="button-row">
            <Button
              variant="ghost"
              disabled={saveMutation.isPending}
              onClick={() => setDraft(toDraft(agent))}
            >
              Discard
            </Button>
            <Button
              loading={saveMutation.isPending}
              onClick={() => saveMutation.mutate({ agentId: agent.id, patch })}
            >
              Save changes
            </Button>
          </div>
        </div>
      ) : null}

      <Dialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          setDeleteDialogOpen(open);
          if (!open) setDeleteConfirmation('');
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {agentLabel(agent)}</DialogTitle>
            <DialogDescription>
              Sessions keep their history, but the agent disappears from every
              selector and can no longer be addressed. Type the agent id to
              confirm.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel>Agent id</FieldLabel>
            <Input
              value={deleteConfirmation}
              placeholder={agent.id}
              onChange={(event) => setDeleteConfirmation(event.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deleteConfirmation.trim() !== agent.id}
              loading={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate(agent.id)}
            >
              Delete agent
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
