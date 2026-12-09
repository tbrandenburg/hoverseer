function joinedUrl(base, path) {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${path}`;
  url.search = '';
  url.hash = '';
  return url.href;
}

export function readFields(fields) {
  return Object.fromEntries(fields.flatMap(([name, type, value]) => {
    if (value === '') return [];
    if (type === 'boolean') return [[name, value === 'true']];
    if (type === 'number' || type === 'integer') return [[name, Number(value)]];
    return [[name, value]];
  }));
}

export function supportsFields(schema) {
  return schema?.type === 'object' && schema.properties && !schema.$ref
    && !schema.oneOf && !schema.anyOf && !schema.allOf
    && Object.values(schema.properties).every(field => (
      ['string', 'number', 'integer', 'boolean'].includes(field?.type) && !field.enum && !field.const
    ));
}

export function workspaceFromPath(pathname) {
  const match = /^\/w\/([A-Za-z0-9_-]{1,80})(?:\/workflows|\/runs\/hoverseer-[a-f0-9]{48})?\/?$/.exec(pathname);
  return match?.[1] ?? null;
}

export function workspacePath(id, workflows = false) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('Invalid workspace ID');
  return '/w/' + id + (workflows ? '/workflows' : '');
}

export function runFromPath(pathname) {
  return /^\/w\/[A-Za-z0-9_-]{1,80}\/runs\/(hoverseer-[a-f0-9]{48})\/?$/.exec(pathname)?.[1] ?? null;
}

export function runPath(workspaceId, workflowId) {
  if (typeof workflowId !== 'string' || !/^hoverseer-[a-f0-9]{48}$/.test(workflowId)) throw Error('Invalid run ID');
  return workspacePath(workspaceId) + '/runs/' + workflowId;
}

export function sameSessionContext(previous, current) {
  return previous?.kind === 'user' && current?.kind === 'user' &&
    previous.id === current.id && previous.name === current.name &&
    previous.workspace?.id === current.workspace?.id &&
    previous.workspace?.name === current.workspace?.name &&
    previous.workspace?.role === current.workspace?.role &&
    previous.executionNamespace === current.executionNamespace &&
    previous.workspaceExecution === current.workspaceExecution &&
    previous.studioUrl === current.studioUrl;
}

async function getJson(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.message || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  if (data === null) throw new Error('The workflow API returned an invalid response.');
  return data;
}

function fieldControl(property, required) {
  const { type, default: initial, minimum, maximum, minLength, maxLength } = property;
  const control = document.createElement(type === 'boolean' ? 'select' : 'input');
  if (type === 'boolean') {
    for (const [value, title] of [['', 'Select…'], ['true', 'True'], ['false', 'False']]) {
      control.add(new Option(title, value));
    }
  } else if (type === 'string') {
    control.type = 'text';
    if (minLength !== undefined) control.minLength = minLength;
    if (maxLength !== undefined) control.maxLength = maxLength;
  } else {
    control.type = 'number';
    control.step = type === 'integer' ? '1' : 'any';
    if (minimum !== undefined) control.min = minimum;
    if (maximum !== undefined) control.max = maximum;
  }
  control.required = required;
  if (initial !== undefined) control.value = initial;
  return control;
}

function setup() {
  const find = id => document.getElementById(id);
  const { hitly, studio, temporal, namespace } = document.body.dataset;
  const requestedWorkspace = workspaceFromPath(window.location.pathname);
  const requestedRun = runFromPath(window.location.pathname);
  const explicitHome = window.location.pathname === '/' || Boolean(requestedWorkspace && !requestedRun && !window.location.pathname.replace(/\/$/, '').endsWith('/workflows'));
  find('retry-sign-in').addEventListener('click', () => window.location.reload());
  find('account-link').href = joinedUrl(hitly, 'settings/profile');
  find('workspace-switch').href = joinedUrl(hitly, 'inbox');
  const picker = find('workspace-picker');
  picker.addEventListener('change', () => { if (picker.value) window.location.assign(workspacePath(picker.value)); });
  find('login-link').href = joinedUrl(hitly, 'login');
  let studioUrl = studio;
  find('temporal-link').href = temporal;
  const catalog = find('catalog');
  const form = find('run-form');
  const fields = find('fields');
  const rawMode = find('raw-mode');
  const rawInput = find('raw-input');
  const start = find('start');
  const requestStatus = find('request-status');
  let selection;
  let workspaceId;
  let executionNamespace = namespace;
  let workspaceMode = false;
  let controls = [];
  let pending;
  let activeRun;
  let starting = false;
  let currentIdentity;
  let anonymous = false;
  let sessionReady = false;
  let rechecking = false;

  const authorDialog = find('author-dialog');
  const authorForm = find('author-form');
  const authorSubmit = find('author-submit');
  const authorMessage = find('author-message');
  const authorName = find('author-project-name');
  const authorYaml = find('author-yaml');
  const authorAlias = find('author-alias');
  const authorFile = find('author-yaml-file');
  let authorMode, authorProject, authorState, authorBusy = false;
  const authorHeaders = () => ({ 'x-hitly-workspace-id': workspaceId });
  const authorRequest = body => getJson('/v1/workspace/authoring', body === undefined ? { headers: authorHeaders() } : {
    method: 'POST', headers: { ...authorHeaders(), 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  function authorPending(busy) {
    authorBusy = busy;
    authorSubmit.disabled = busy || (authorMode === 'publication' && !authorState);
    // Never let a user type a publication name before its initial value is
    // resolved, or edit the request while a write is in flight.
    authorAlias.disabled = busy || authorMode !== 'publication' || !authorState;
    authorName.disabled = busy || authorMode === 'publication';
    authorYaml.disabled = busy || authorMode !== 'import';
    authorFile.disabled = busy || authorMode !== 'import';
    find('author-cancel').disabled = busy;
    for (const control of find('author-published-aliases').querySelectorAll('button')) control.disabled = busy;
  }

  function showAuthorFeedback(message) {
    const feedback = find('author-feedback');
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function showPublication(state) {
    authorState = state;
    const aliases = Object.entries(state.mapping).filter(([, project]) => project === authorProject).map(([name]) => name);
    authorAlias.value = aliases[0] ?? authorProject.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const list = find('author-published-aliases');
    list.replaceChildren();
    for (const alias of aliases) {
      const row = document.createElement('div');
      row.className = 'alias-row';
      const name = document.createElement('span');
      name.textContent = alias;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = 'Stage unpublish ' + alias;
      button.addEventListener('click', () => void submitAuthor({ action: 'unpublish', alias, etag: authorState.etag }));
      row.append(name, button);
      list.append(row);
    }
  }

  async function openAuthor(mode, project) {
    if (!workspaceMode || !studioUrl || authorBusy || rechecking || authorDialog.open) return;
    authorMode = mode;
    authorProject = project;
    authorState = undefined;
    authorForm.reset();
    authorMessage.classList.remove('error');
    authorMessage.textContent = '';
    showAuthorFeedback('');
    const publication = mode === 'publication';
    const importing = mode === 'import';
    find('author-title').textContent = publication ? 'Manage publication' : importing ? 'Import YAML' : 'Create a new workflow';
    find('author-description').textContent = publication
      ? 'Choose the runnable name for this saved workflow, or stage removal of an existing name.'
      : importing ? 'Paste a workflow definition or choose a YAML file. It will be saved as a private draft.'
      : 'Create a private starter workflow, then customize it in the graphical editor.';
    find('author-create-fields').hidden = publication;
    find('author-publication-fields').hidden = !publication;
    find('author-yaml-label').hidden = !importing;
    find('author-file-label').hidden = !importing;
    authorName.disabled = publication;
    authorYaml.disabled = !importing;
    authorYaml.required = importing;
    authorFile.disabled = !importing;
    authorAlias.disabled = !publication;
    find('author-saved-project').value = project ?? '';
    find('author-published-aliases').replaceChildren();
    authorSubmit.textContent = publication ? 'Stage publication' : importing ? 'Import & edit' : 'Create & edit';
    authorPending(publication);
    authorDialog.showModal();
    if (publication) {
      authorMessage.textContent = 'Loading saved publication…';
      try {
        const state = await authorRequest();
        if (!state.projects.includes(project)) throw Error('This saved project is no longer available.');
        showPublication(state);
        authorMessage.textContent = '';
      } catch (error) {
        authorMessage.textContent = error.message;
      } finally {
        authorPending(false);
        if (authorState) authorAlias.focus();
        else find('author-cancel').focus();
      }
    } else authorName.focus();
  }

  async function submitAuthor(body) {
    if (!authorDialog.open || authorBusy || rechecking) return;
    authorPending(true);
    authorMessage.classList.remove('error');
    authorMessage.textContent = 'Saving…';
    try {
      const value = await authorRequest(body);
      if (body.action === 'create') {
        window.location.assign(joinedUrl(studioUrl, 'workflows/' + encodeURIComponent(value.project)));
        return;
      }
      authorDialog.close();
      const change = body.action === 'publish' ? 'Publication staged: ' : 'Removal staged: ';
      showAuthorFeedback('Saved catalog updated. ' + change + body.alias + '. An operator must validate and activate this workspace before runs change.');
      await loadCatalog();
    } catch (error) {
      authorMessage.classList.add('error');
      authorMessage.textContent = error.message;
      // Do not silently retry a stale publication; refresh and require a new confirmation.
      if (authorMode === 'publication' && error.status === 409) {
        authorState = undefined;
        try {
          const state = await authorRequest();
          if (!state.projects.includes(authorProject)) throw Error('Saved project is no longer available.');
          showPublication(state);
          authorMessage.textContent += ' Current publication loaded; review and confirm again.';
        } catch { authorMessage.textContent += ' Close and reopen this dialog to retry.'; }
      }
    } finally { authorPending(false); }
  }

  find('new-workflow-link').addEventListener('click', () => void openAuthor('new'));
  find('import-workflow-link').addEventListener('click', () => void openAuthor('import'));
  find('author-cancel').addEventListener('click', () => { if (!authorBusy) authorDialog.close(); });
  authorDialog.addEventListener('cancel', event => { if (authorBusy) event.preventDefault(); });
  authorDialog.addEventListener('close', () => {
    if (!authorDialog.open) { authorForm.reset(); authorMessage.textContent = ''; }
  });
  for (const control of [authorName, authorYaml]) {
    control.addEventListener('input', () => {
      if (!authorBusy && authorMode !== 'publication') authorMessage.textContent = '';
    });
  }
  authorFile.addEventListener('change', async () => {
    const file = authorFile.files[0];
    if (!file) return;
    if (file.size > 256000) { authorMessage.textContent = 'Choose a YAML file smaller than 256 KB.'; return; }
    try {
      const source = await file.text();
      if (authorDialog.open && authorMode === 'import' && authorFile.files[0] === file) {
        authorYaml.value = source;
        authorMessage.textContent = '';
      }
    } catch { authorMessage.textContent = 'Could not read the selected file.'; }
  });
  authorForm.addEventListener('submit', event => {
    event.preventDefault();
    if (authorMode === 'publication') {
      if (authorState) void submitAuthor({ action: 'publish', alias: authorAlias.value, project: authorProject, etag: authorState.etag });
    } else {
      if (authorMode === 'import' && !authorYaml.value.trim()) { authorMessage.textContent = 'Enter workflow YAML to import.'; return; }
      void submitAuthor({ action: 'create', project: authorName.value, yaml: authorMode === 'import' ? authorYaml.value : '' });
    }
  });

  const fieldValues = () => readFields(controls.map(([name, type, control]) => [name, type, control.value]));

  function showInputMode(raw) {
    find('raw-input-label').hidden = !raw;
    rawInput.disabled = !raw;
    fields.hidden = raw;
    for (const [, , control] of controls) control.disabled = raw;
  }

  function select(workflow, button, schema) {
    selection = workflow;
    pending = undefined;
    requestStatus.textContent = '';
    for (const item of catalog.querySelectorAll('.workflow-choice')) {
      item.setAttribute('aria-pressed', String(item === button));
    }
    find('workflow-title').textContent = workflow.title;
    find('summary').textContent = workflow.summary ?? '';
    find('edit-link').hidden = !studioUrl;
    if (studioUrl) find('edit-link').href = joinedUrl(studioUrl, `workflows/${encodeURIComponent(workflow.project)}`);
    const revision = find('revision');
    revision.textContent = [workflow.version && `v${workflow.version}`, workflow.revision.slice(0, 12)]
      .filter(Boolean).join(' · ');
    revision.title = workflow.revision;
    find('deploy-note').hidden = !studioUrl;
    fields.replaceChildren();
    controls = [];
    const simple = supportsFields(schema);
    find('raw-mode-label').hidden = !simple;
    rawMode.checked = !simple;
    if (simple) {
      for (const [name, property] of Object.entries(schema.properties)) {
        const control = fieldControl(property, schema.required?.includes(name) ?? false);
        const label = document.createElement('label');
        label.append(property.title ?? name, control);
        fields.append(label);
        controls.push([name, property.type, control]);
      }
      if (!controls.length) fields.textContent = 'This workflow has no required inputs.';
    }
    rawInput.value = '{}';
    showInputMode(!simple);
    find('details').hidden = false;
  }

  rawMode.addEventListener('change', () => {
    if (rawMode.checked) rawInput.value = JSON.stringify(fieldValues(), null, 2);
    showInputMode(rawMode.checked);
  });

  async function poll(run, signal) {
    try {
      const info = await getJson(run.statusUrl, { signal, headers: { 'x-hitly-workspace-id': workspaceId } });
      if (signal.aborted) return;
      find('run-status').textContent = info.status;
      if (requestedRun) find('run-title').textContent = info.workflow;
      find('run-id').textContent = info.workflowId;
      if (Object.hasOwn(info, 'result')) {
        const result = find('run-result');
        result.textContent = JSON.stringify(info.result, null, 2);
        result.hidden = false;
      }
      if (info.status === 'RUNNING') {
        setTimeout(() => {
          if (!signal.aborted) void poll(run, signal);
        }, 2000);
      }
    } catch (error) {
      if (!signal.aborted) {
        find('run-status').textContent = error.message;
        find('run-result').textContent = '';
        find('run-result').hidden = true;
      }
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selection || starting || rechecking) return;
    let body;
    try {
      body = JSON.stringify(rawMode.checked ? JSON.parse(rawInput.value) : fieldValues());
    } catch {
      requestStatus.textContent = 'Enter valid JSON input.';
      return;
    }
    const workflow = selection;
    if (pending?.body !== body) {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      pending = { body, key };
    }
    starting = true;
    start.disabled = true;
    requestStatus.textContent = 'Starting workflow…';
    try {
      const run = await getJson(workflow.startUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': pending.key,
          'x-hitly-workspace-id': workspaceId,
        },
        body,
      });
      pending = undefined;
      requestStatus.textContent = 'Workflow started.';
      find('run-title').textContent = workflow.title;
      find('run-status').textContent = 'Checking run status…';
      find('run-id').textContent = run.workflowId;
      find('run-permalink').href = runPath(workspaceId, run.workflowId);
      find('run-permalink').hidden = false;
      if (!workspaceMode) {
        const path = [executionNamespace, run.workflowId, run.runId].map(encodeURIComponent);
        find('run-link').href = joinedUrl(temporal, `namespaces/${path[0]}/workflows/${path[1]}/${path[2]}/history`);
        find('run-link').hidden = false;
      }
      find('run-result').hidden = true;
      find('run').hidden = false;
      activeRun?.abort();
      activeRun = new AbortController();
      void poll(run, activeRun.signal);
    } catch (error) {
      requestStatus.textContent = error.message;
    } finally {
      starting = false;
      start.disabled = false;
    }
  });

  async function loadCatalog() {
    const status = find('catalog-status');
    status.hidden = false;
    status.textContent = 'Loading workflows…';
    catalog.replaceChildren();
    find('details').hidden = true;
    selection = undefined;
    const headers = { 'x-hitly-workspace-id': workspaceId };
    const canAuthor = workspaceMode && Boolean(studioUrl);
    const labels = {
      unpublished: 'Draft — not published',
      pending: 'Pending activation — operator required',
      'pending-removal': 'Pending removal — still runnable until operator activation',
      changed: 'Saved changes — operator activation required; runs use the previous version',
      missing: 'Saved definition missing — runs use the previous version',
      loaded: 'Published — ready to run',
    };
    try {
      const workflows = await getJson('/v1/workspace/workflows', { headers });
      let projects = [];
      if (canAuthor) {
        try { projects = await getJson('/v1/workspace/projects', { headers }); }
        catch { status.textContent = 'Saved drafts are unavailable. Showing published workflows only.'; }
      }
      const groups = new Map(projects.map(project => [project.project, { ...project, workflows: [] }]));
      for (const workflow of workflows) {
        if (!groups.has(workflow.project)) groups.set(workflow.project, { project: workflow.project, state: 'loaded', workflows: [] });
        groups.get(workflow.project).workflows.push(workflow);
      }
      function action(label, href) {
        const link = document.createElement('a');
        link.textContent = label;
        link.href = href;
        return link;
      }
      for (const { project, state, workflows: published } of groups.values()) {
        const item = document.createElement('li');
        item.className = 'inventory-item';
        if (canAuthor || !published.length) {
          const name = document.createElement('strong');
          name.textContent = project;
          item.append(name);
        }
        for (const workflow of published) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'workflow-choice';
          button.textContent = workflow.title;
          button.title = 'Choose workflow to run';
          button.addEventListener('click', () => { if (!starting) select(workflow, button, workflow.inputSchema); });
          item.append(button);
        }
        const detail = document.createElement('span');
        detail.textContent = workspaceMode ? (state === 'pending' && published.length ? 'Pending activation — existing versions remain runnable' : labels[state]) : 'Shared workflow';
        item.append(detail);
        if (canAuthor && state !== 'missing') {
          const actions = document.createElement('div');
          actions.className = 'inventory-actions';
          const edit = joinedUrl(studioUrl, 'workflows/' + encodeURIComponent(project));
          const publication = document.createElement('button');
          publication.type = 'button';
          publication.className = 'inventory-publication';
          publication.textContent = state === 'unpublished' || state === 'pending-removal' ? 'Publish' : 'Publish / Unpublish';
          publication.addEventListener('click', () => void openAuthor('publication', project));
          const exportUrl = new URL(joinedUrl(studioUrl, 'api/hoverseer/catalog'));
          exportUrl.searchParams.set('export', project);
          actions.append(action('Edit', edit), publication, action('Export YAML', exportUrl.href));
          item.append(actions);
        }
        catalog.append(item);
      }
      if (groups.size) {
        if (status.textContent === 'Loading workflows…') status.hidden = true;
        catalog.querySelector('.workflow-choice')?.click();
      } else {
        status.textContent = canAuthor ? 'No workflows yet. Create or import a draft to get started.' : 'No published workflows.';
      }
    } catch (error) {
      status.textContent = error.message;
    }
  }

  async function loadDeploymentState() {
    try {
      const { state } = await getJson('/v1/workspace/deployment', { headers: { 'x-hitly-workspace-id': workspaceId } });
      const messages = {
        current: 'Saved managed definitions match the loaded API catalog.',
        changed: 'Saved workflow changes are not loaded. Ask the deployment administrator to validate and reload.',
        invalid: 'Saved workflow catalog cannot be loaded. Correct definitions before deploying.',
      };
      if (messages[state]) {
        find('deployment-state').textContent = messages[state];
        find('deployment-state').hidden = false;
      }
    } catch { /* Optional admin diagnostics must not block workflow navigation. */ }
  }

  async function loadRecentRuns() {
    find('recent-runs').hidden = false;
    try {
      const runs = await getJson('/v1/workspace/runs', { headers: { 'x-hitly-workspace-id': workspaceId } });
      find('recent-status').textContent = runs.length ? 'Latest executions in this workspace.' : 'No indexed runs yet. Choose Run workflows to start an execution.';
      for (const run of runs) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = runPath(workspaceId, run.workflowId);
        link.textContent = run.workflow;
        const summary = document.createElement('span');
        summary.textContent = run.status + ' · ' + new Date(run.startTime).toLocaleString();
        item.append(link, summary);
        find('recent-list').append(item);
      }
    } catch {
      find('recent-status').textContent = 'Recent runs are unavailable. Existing run bookmarks still work.';
    }
  }

  async function loadWorkspaces() {
    try {
      const { workspaces } = await getJson('/v1/workspaces');
      const placeholder = new Option('Choose a workspace…', '');
      placeholder.disabled = true;
      picker.replaceChildren(placeholder);
      for (const workspace of workspaces) {
        const name = workspace.name + ' · ' + workspace.role + (workspace.configured ? '' : ' · Setup required');
        picker.add(new Option(name, workspace.id));
      }
      picker.value = workspaces.some(w => w.id === workspaceId) ? workspaceId : '';
      picker.hidden = false;
    } catch {
      // The existing HITLy management link remains available when discovery fails.
      picker.hidden = true;
    }
  }

  async function authenticate() {
    try {
      if (window.location.pathname.startsWith('/w/') && !requestedWorkspace) throw new Error('Invalid workspace URL.');
      const identity = await getJson('/v1/me', requestedWorkspace ? { headers: { 'x-hitly-workspace-id': requestedWorkspace } } : undefined);
      if (identity.kind !== 'user') throw new Error('Sign in with a HITLy user account.');
      find('identity').textContent = `Signed in as ${identity.name}`;
      find('account-link').hidden = false;
      if (!identity.workspace) throw new Error('No authorized workspace.');
      if (requestedWorkspace && identity.workspace.id !== requestedWorkspace) throw new Error('Workspace access denied.');
      currentIdentity = identity;
      workspaceId = identity.workspace.id;
      workspaceMode = identity.workspaceExecution;
      find('temporal-link').hidden = workspaceMode;
      find('workspace-name').textContent = `${identity.workspace.name} (${identity.workspace.role})`;
      find('workspace-context').hidden = false;
      if (workspaceMode) {
        const home = workspacePath(workspaceId);
        find('home-link').href = home;
        find('workflows-card').href = workspacePath(workspaceId, true);
        find('runs-card').href = home + '#recent-runs';
        const inbox = new URL(joinedUrl(hitly, 'inbox'));
        inbox.searchParams.set('workspaceId', workspaceId);
        find('approvals-card').href = inbox.href;
        find('workspace-switch').href = inbox.href;
        find('workspace-switch').textContent = 'Manage this workspace in HITLy';
        find('approvals-card').hidden = false;
        find('workspace-home').hidden = false;
        find('openapi-link').hidden = true;
        find('page-title').textContent = explicitHome ? identity.workspace.name : 'Workflows';
        if (explicitHome) find('page-description').textContent = 'Choose a workspace tool or resume one of your recent executions.';
        document.title = (explicitHome ? identity.workspace.name : 'Workflows · ' + identity.workspace.name) + ' · Hoverseer';
        // A bookmark retains its workspace even if HITLy's shared cookie changes.
        if (!requestedWorkspace) window.history.replaceState(null, '', workspacePath(workspaceId, !explicitHome) + window.location.search + window.location.hash);
      }
      void loadWorkspaces();
      if (identity.executionNamespace === null) {
        find('workflows-card').hidden = true;
        find('execution-context').textContent = 'Workflow execution is not configured yet. Ask your deployment administrator to provision this workspace.';
        return;
      }
      if (workspaceMode) {
        find('workflows-card').hidden = false;
        find('runs-card').hidden = false;
      }
      executionNamespace = identity.executionNamespace ?? namespace;
      find('execution-context').textContent = identity.workspaceExecution
        ? 'Runs are private to the person who starts them.'
        : 'Shared / legacy mode: workflow resources are shared. Workspace publication and private authoring are not available here.';
      if (identity.workspaceExecution) studioUrl = identity.studioUrl;
      if (identity.workspaceExecution && !studioUrl) find('execution-context').textContent += ' Workspace administrators manage workflow definitions.';
      find('studio-link').hidden = !studioUrl;
      if (studioUrl) {
        if (workspaceMode) {
          find('workflows-card').querySelector('strong').textContent = 'Manage workflows';
          find('workflows-card').querySelector('span').textContent = 'Create, import, edit, publish or run workflows';
        }
        find('studio-link').href = studioUrl;
        find('studio-card').href = studioUrl;
        find('studio-card').hidden = false;
        find('workspace-admin').hidden = !workspaceMode || !explicitHome;
      }
      if (workspaceMode) find('workspace-home').hidden = false;
      if (explicitHome && workspaceMode) {
        void loadRecentRuns().then(() => {
          if (window.location.hash === '#recent-runs') find('recent-runs').scrollIntoView();
        });
        if (studioUrl) void loadDeploymentState();
      }
      if (requestedRun) {
        find('page-title').textContent = 'Run details';
        find('page-description').textContent = 'Follow this execution in your workspace.';
        find('run-title').textContent = 'Workflow execution';
        find('run-status').textContent = 'Checking run status…';
        find('run').hidden = false;
        activeRun = new AbortController();
        void poll({ statusUrl: '/v1/runs/' + requestedRun }, activeRun.signal);
      } else if (!explicitHome || !workspaceMode) {
        find('workspace').hidden = false;
        if (studioUrl && workspaceMode) {
          find('author-actions').hidden = false;
          find('new-workflow-link').hidden = false;
        }
        await loadCatalog();
      }
    } catch (error) {
      anonymous = error.status === 401;
      find('identity').textContent = anonymous ? 'Sign in required' : error.message;
      find('account-link').hidden = true;
      find('sign-in').hidden = !anonymous;
      find('workspace-error').hidden = error.status === 401;
      if (error.status === 403) {
        find('workspace-context').hidden = false;
        find('workspace-name').textContent = 'Workspace unavailable';
        void loadWorkspaces();
      }
    } finally {
      sessionReady = true;
    }
  }

  // Native HITLy login/logout remains the sole session lifecycle. On returning
  // from its tab, refresh only if identity, permissions or provisioning changed.
  // Normal tab changes must not discard unsaved inputs.
  async function recheckSession() {
    if (!sessionReady || rechecking || (!currentIdentity && !anonymous)) return;
    rechecking = true;
    try {
      const target = requestedWorkspace ?? workspaceId;
      const identity = await getJson('/v1/me', target ? { headers: { 'x-hitly-workspace-id': target } } : undefined);
      if (anonymous || !sameSessionContext(currentIdentity, identity)) {
        activeRun?.abort();
        window.location.reload();
      }
    } catch (error) {
      if (currentIdentity || (anonymous && error.status === 403)) {
        activeRun?.abort();
        window.location.reload();
      }
    } finally {
      rechecking = false;
    }
  }
  window.addEventListener('focus', () => void recheckSession());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void recheckSession();
  });

  // A return from HITLy via browser history must not display a stale workspace.
  window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
  void authenticate();
}

if (typeof document !== 'undefined') setup();
