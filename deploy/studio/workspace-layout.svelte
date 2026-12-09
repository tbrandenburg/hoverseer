<script lang="ts">
  import favicon from '#lib/assets/favicon.svg';
  import { onMount } from 'svelte';
  import type { LayoutData } from './$types';

  let { children, data }: { children: import('svelte').Snippet; data: LayoutData } = $props();
  type Catalog = { mapping: Record<string, string>; projects: string[]; etag: string };
  let saved = $state<Catalog>({ mapping: {}, projects: [], etag: '' });
  let selectedProject = $state('');
  let alias = $state('');
  let message = $state('');
  let writing = $state(false);
  let projectName = $state('');
  let yaml = $state('');
  let createOpen = $state(false);
  let publicationOpen = $state(false);
  let importMode = $state(false);
  let createMessage = $state('');
  async function createProject() {
    if (writing) return;
    writing = true;
    createMessage = '';
    try {
      if (importMode && !yaml.trim()) throw Error('Enter workflow YAML to import');
      const response = await fetch('/api/hoverseer/catalog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create', project: projectName, yaml: importMode ? yaml : '' }) });
      const value = await response.json();
      if (!response.ok) throw Error(value.message ?? 'Creation failed');
      window.location.assign('/workflows/' + encodeURIComponent(projectName));
    } catch (error) { createMessage = error instanceof Error ? error.message : 'Creation failed'; }
    finally { writing = false; }
  }

  async function refresh() {
    try {
      const response = await fetch('/api/hoverseer/catalog', { cache: 'no-store' });
      const value = await response.json();
      if (!response.ok) throw Error(value.message ?? 'Saved catalog unavailable');
      saved = value;
      if (!saved.projects.includes(selectedProject)) selectedProject = saved.projects[0] ?? '';
    } catch (error) {
      message = error instanceof Error ? error.message : 'Saved catalog unavailable';
    }
  }

  async function stage(action: 'publish' | 'unpublish', name: string, project?: string) {
    if (writing || !saved.etag) return;
    writing = true;
    message = '';
    try {
      const response = await fetch('/api/hoverseer/catalog', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, alias: name, project, etag: saved.etag }),
      });
      const value = await response.json();
      if (!response.ok) throw Error(value.message ?? 'Publication failed');
      saved = value;
      message = 'Saved catalog updated. An operator must validate and activate this workspace before runs change.';
    } catch (error) {
      message = error instanceof Error ? error.message : 'Publication failed';
      await refresh();
    } finally { writing = false; }
  }

  onMount(async () => {
    if (!data.workspaceNamespace) return;
    const params = new URLSearchParams(window.location.search);
    createOpen = ['#new-workflow', '#import-yaml'].includes(window.location.hash);
    importMode = window.location.hash === '#import-yaml';
    publicationOpen = window.location.hash === '#publication';
    await refresh();
    const project = params.get('project') ?? '';
    if (saved.projects.includes(project)) {
      selectedProject = project;
      alias = Object.entries(saved.mapping).find(([, value]) => value === project)?.[0] ?? project.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    }
  });
</script>

<svelte:head>
  <link rel="icon" href={favicon} />
</svelte:head>

{#if data.workspaceNamespace}
  <div class="workspace-mode">
    <div class="workspace-bar">
      <strong>Workspace: {data.workspaceName}</strong>
      <span>Save is a draft; publication requires operator activation.</span>
      <a href={data.workflowsUrl}>Back to Hoverseer</a>
    </div>
    <details class="publication" id="new-workflow" bind:open={createOpen}>
      <summary>New workflow / Import YAML</summary>
      <form onsubmit={(event) => { event.preventDefault(); void createProject(); }}>
        <label>Project name <input bind:value={projectName} required pattern="[a-z][a-z0-9]*(-[a-z0-9]+)*" maxlength="60" /></label>
        <label><input type="checkbox" bind:checked={importMode} /> Import YAML</label>
        {#if importMode}
          <label>Workflow YAML<textarea bind:value={yaml} required rows="6"></textarea></label>
        {/if}
        <button type="submit" disabled={writing}>{importMode ? 'Import workflow' : 'Create workflow'}</button>
      </form>
      <p role="status">{createMessage}</p>
    </details>
    <details class="publication" id="publication" bind:open={publicationOpen}>
      <summary>Publish or unpublish workflows</summary>
      <p>Publish makes the saved workflow available after operator activation. Unpublish removes it from the runnable inventory after activation, but keeps your draft. Trusted authors may publish shell-executing workflows; review definitions before activation.</p>
      <form onsubmit={(event) => { event.preventDefault(); void stage('publish', alias, selectedProject); }}>
        <label>Saved project
          <select bind:value={selectedProject} disabled={writing}>
            {#each saved.projects as project (project)}
              <option value={project}>{project}</option>
            {/each}
          </select>
        </label>
        <label>Workflow name
          <input bind:value={alias} required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="80" placeholder="my-workflow" />
        </label>
        <button type="submit" disabled={writing || !selectedProject}>Stage publication</button>
        <button type="button" disabled={writing} onclick={() => void refresh()}>Refresh</button>
      </form>
      <ul>
        {#each Object.entries(saved.mapping) as entry (entry[0])}
          <li>
            <strong>{entry[1]}</strong> <span>({entry[0]})</span>
            <button type="button" disabled={writing} onclick={() => void stage('unpublish', entry[0])}>Stage unpublish {entry[0]}</button>
          </li>
        {/each}
      </ul>
      <p role="status">{message}</p>
    </details>
    {@render children()}
  </div>
{:else}
  {@render children()}
{/if}

<style>
  :global(body) { margin: 0; }
  .workspace-bar { box-sizing: border-box; display: flex; align-items: center; flex-wrap: wrap; gap: .4rem 1rem; min-height: 3rem; padding: .5rem 1rem; font: 13px ui-sans-serif, system-ui, sans-serif; background: #e2e8f0; color: #334155; border-bottom: 1px solid #cbd5e1; }
  .workspace-bar a { color: #075985; margin-left: auto; }
  .workspace-mode :global(.editor) { height: calc(100vh - 3rem); }
  .publication { font: 13px ui-sans-serif, system-ui, sans-serif; border-bottom: 1px solid #cbd5e1; padding: .55rem 1rem; background: #f8fafc; color: #1e293b; }
  .publication summary { cursor: pointer; font-weight: 650; }
  .publication p { margin: .6rem 0; }
  .publication form { display: flex; flex-wrap: wrap; align-items: end; gap: .65rem; }
  .publication label { display: grid; gap: .25rem; }
  .publication select, .publication input, .publication button { padding: .4rem; font: inherit; }
  .publication li { margin: .3rem 0; }
</style>
