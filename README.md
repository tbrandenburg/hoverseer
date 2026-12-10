# Hoverseer

**A lightweight workflow platform for trusted teams, with durable execution and human approvals.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Checks](https://github.com/tbrandenburg/hoverseer/actions/workflows/checks.yml/badge.svg)](https://github.com/tbrandenburg/hoverseer/actions/workflows/checks.yml)

[User journeys](#user-journeys) · [Quick start](#quick-start) · [Tour](#tour) · [How it works](#how-it-works) · [Documentation](#documentation) · [Contributing](CONTRIBUTING.md)

Hoverseer puts [Zigflow](https://github.com/zigflow/zigflow), [Temporal](https://temporal.io) and [HITLy](https://github.com/hitly-net/hitly) in one self-hosted stack, with a small API and an activity worker. You write a workflow in YAML or draw it in [Zigflow Studio](https://github.com/zigflow/studio), and Temporal runs it durably. When a step needs a person, an approval request appears in the HITLy inbox. The reviewer's decision returns to the same run as a Temporal signal, and the workflow continues.

You can start workflows from a web page, the command line, REST, MCP or A2A, so people, apps and agents can all use the same approvals.

## User journeys

In managed workspace mode, users start at **[localhost:8081](http://localhost:8081/)** (workspace home). The shared infrastructure launchpad at [localhost:8082](http://localhost:8082/) links to it; in single-environment mode, start at that launchpad instead. Credentials is optional and appears only when Infisical is configured. HITLy owns identities, workspace membership and approval permissions. Deployment administrators maintain the shared infrastructure from the host CLI.

Expand each walkthrough for real screenshots from a [successful CI run](https://github.com/tbrandenburg/hoverseer/actions/runs/48381531455) (Checks #116, commit `c4c1be5`); all accounts and inputs are synthetic. These are reviewed snapshots, not live views. For the latest captures, download the `user-journey` artifact from [Checks](https://github.com/tbrandenburg/hoverseer/actions/workflows/checks.yml).

### Workspace member

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/journey-user-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/journey-user-light.svg">
  <img alt="Workspace member journey: sign in with HITLy, choose a personal or team workspace, open its home, run workflows, revisit own runs or review permitted approvals, and return to the same workspace." src="docs/images/journey-user-light.svg">
</picture>

<details>
<summary>Member walkthrough — 14 screenshots</summary>

**1. Open a workspace bookmark.** Hoverseer requires a live HITLy session before displaying workspace data.

![Open a workspace bookmark](docs/images/journeys/user/01-sign-in-required.png)

**2. Sign in.** Use the native HITLy login. No credentials have been entered in this screenshot.

![Sign in](docs/images/journeys/user/02-native-login.png)

**3. Personal workspace.** The workspace home shows the active identity, available tools and personal run history.

![Personal workspace](docs/images/journeys/user/03-personal-workspace.png)

**4. Switch to a shared workspace.** The picker changes the workspace URL. Ordinary members do not see Studio; the personal workspace owner does.

![Switch to a shared workspace](docs/images/journeys/user/04-team-member.png)

**5. Choose Article review.** Return to the personal workspace, select Article review and supply the headline and draft.

![Choose Article review](docs/images/journeys/user/05-workflow-input.png)

**6. Start the workflow.** The run stays running while Temporal waits for the human decision.

![Start the workflow](docs/images/journeys/user/06-awaiting-approval.png)

**7. Open the inbox.** The reviewer opens the HITLy inbox for that workspace. Approval access follows native project permissions.

![Open the inbox](docs/images/journeys/user/07-inbox.png)

**8. Review the draft.** Inspect the request and its context. Accept or reject according to the review.

![Review the draft](docs/images/journeys/user/08-review-request.png)

**9. Decision recorded.** HITLy records the acceptance and resumes the same Temporal execution.

![Decision recorded](docs/images/journeys/user/09-decision-recorded.png)

**10. Completed workflow.** The original run finishes with the result `ready_to_publish`.

![Completed workflow](docs/images/journeys/user/10-completed-run.png)

**11. Reopen the run.** The workspace-scoped run URL can be bookmarked and opened again by its initiating user.

![Reopen the run](docs/images/journeys/user/11-run-bookmark.png)

**12. Return to the workspace.** My recent runs lists the completed article review alongside the user's other recent executions.

![Return to the workspace](docs/images/journeys/user/12-my-runs.png)

**13. Run a private workflow.** A different workspace has its own published workflow and input schema.

![Private workflow input](docs/images/journeys/user/13-private-workflow-input.png)

**14. Inspect the private run.** The execution completes in its own workspace.

![Private workflow result](docs/images/journeys/user/14-private-workflow-result.png)

</details>

### Workspace owner / administrator

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/journey-workspace-admin-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/journey-workspace-admin-light.svg">
  <img alt="Workspace administrator journey: sign in with a live HITLy owner or admin role, manage memberships and approval projects in HITLy or edit and save workflows in Studio, then ask a deployment administrator to validate and reload before members execute the updated definitions." src="docs/images/journey-workspace-admin-light.svg">
</picture>

<details>
<summary>Workspace administrator walkthrough — 24 screenshots</summary>

**1. Manage membership.** Use native HITLy settings to invite and manage workspace users.

![Manage membership](docs/images/journeys/workspace-admin/01-memberships.png)

**2. Open the workflow inventory.** Manage workflows shows drafts and published workflows together.

![Open the workflow inventory](docs/images/journeys/workspace-admin/04-initial-inventory.png)

**3. Create a workflow.** New workflow opens a dialog in the dashboard. Enter a name, then choose Create & edit.

![Create a workflow](docs/images/journeys/workspace-admin/05-new-workflow.png)

**4. Edit and save.** The protected graphical editor opens directly. Save the new workflow.

![Edit and save](docs/images/journeys/workspace-admin/06-edit-new-draft.png)

**5. Return to the inventory.** Back to Hoverseer returns to the same inventory; the saved draft can be edited, exported or published.

![Return to the inventory](docs/images/journeys/workspace-admin/07-export-draft.png)

**6. Reopen the saved draft.** Edit opens the same saved definition, including the previous changes.

![Reopen the saved draft](docs/images/journeys/workspace-admin/20-reopen-draft.png)

**7. Import YAML.** Paste YAML or choose a file in the dashboard dialog, then select Import & edit.

![Import YAML](docs/images/journeys/workspace-admin/08-import-yaml.png)

**8. Stage publication.** Choose a runnable name. The dialog explains that operator activation is still required.

![Stage publication](docs/images/journeys/workspace-admin/22-publication-dialog.png)

**9. Await activation.** The draft is not runnable until the deployment administrator validates and activates it.

![Await activation](docs/images/journeys/workspace-admin/10-pending-activation.png)

**10. Stage another workflow.** The existing shell example can also be staged under a private runnable name.

![Stage another workflow](docs/images/journeys/workspace-admin/11-shell-publication-staged.png)

**11. Run the activated workflow.** After operator activation, enter the workflow input and start the run.

![Run the activated workflow](docs/images/journeys/workspace-admin/12-ready-run-input.png)

**12. Inspect the result.** The newly authored workflow completes and returns the supplied message.

![Inspect the result](docs/images/journeys/workspace-admin/13-completed-authored-run.png)

**13. Verify deployment.** The workspace home confirms the saved catalog matches the loaded API catalog.

![Verify deployment](docs/images/journeys/workspace-admin/14-reloaded.png)

**14. Stage removal.** Unpublish keeps the draft but stages removal of its runnable name.

![Stage removal](docs/images/journeys/workspace-admin/23-unpublish-dialog.png)

**15. Await removal.** The active version remains runnable until the operator activates removal.

![Await removal](docs/images/journeys/workspace-admin/15-pending-removal.png)

**16. Return to draft.** The saved workflow remains editable and exportable after removal.

![Return to draft](docs/images/journeys/workspace-admin/16-unpublished.png)

**17. Check member access.** An ordinary member can run published workflows but cannot author.

![Check member access](docs/images/journeys/workspace-admin/09-member-inventory.png)

**18. Check signed-in identity.** Bob sees his own HITLy identity, distinct from the workspace.

![Check signed-in identity](docs/images/journeys/workspace-admin/17-dashboard-bob.png)

**19. Sign out.** Native HITLy sign-out removes identity and private workspace content.

![Sign out](docs/images/journeys/workspace-admin/18-dashboard-signed-out.png)

**20. Handle duplicate names.** The dashboard reports the conflict without discarding the entered name.

![Handle duplicate names](docs/images/journeys/workspace-admin/19-create-conflict.png)

**21. Handle invalid YAML.** The import dialog keeps the input available for correction.

![Handle invalid YAML](docs/images/journeys/workspace-admin/21-import-error.png)

**22. Create on a narrow screen.** The dashboard dialog fits a 390-pixel viewport.

![Create on a narrow screen](docs/images/journeys/workspace-admin/24-narrow-create.png)

**23. Edit an existing workflow.** The workspace owner can also edit a previously published workflow in protected Studio.

![Edit an existing workflow](docs/images/journeys/workspace-admin/02-studio-save.png)

**24. Check saved changes.** The workspace home warns that saved changes have not been activated.

![Check saved changes](docs/images/journeys/workspace-admin/03-awaiting-deployment.png)

</details>

### Deployment administrator

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/journey-deployment-admin-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/journey-deployment-admin-light.svg">
  <img alt="Deployment administrator journey: initialize managed mode and start Docker, sign in and create or invite users in HITLy, provision each workspace with owner or admin credentials, verify workspace checks, then maintain it with inventory, status, check, reload and configure commands. Host access is separate from HITLy roles." src="docs/images/journey-deployment-admin-light.svg">
</picture>

<details>
<summary>Deployment administrator walkthrough — 4 screenshots and CLI</summary>

**1. Shared Homepage.** One shared launchpad links to the application and administrative tools. Raw Temporal Web and legacy Studio ports are hidden in workspace mode.

![Shared Homepage](docs/images/journeys/operator/01-shared-homepage.png)

**2. Optional credential access.** Infisical can restrict machine identity access to a workspace's credential project. No secret values are shown.

![Optional credential access](docs/images/journeys/operator/02-optional-vault-access.png)

**3. Credentials enabled.** The shared launchpad shows the optional Credentials link when configured.

![Credentials enabled](docs/images/journeys/operator/03-credentials-enabled.png)

**4. Shared legacy mode.** The workflow inventory explains that private authoring and workspace publication are not supported in this mode.

![Legacy mode](docs/images/journeys/operator/00-legacy-mode.png)

Provision and maintain workspaces on the deployment host (not through the browser):

```bash
./hoverseer docker workspace add WORKSPACE_ID
./hoverseer docker workspace list
./hoverseer docker workspace status WORKSPACE_ID
./hoverseer docker workspace check WORKSPACE_ID
./hoverseer docker reload WORKSPACE_ID
```

Use your own workspace owner/admin credentials for provisioning, and finish active runs before reload. Host access is separate from HITLy roles.

</details>

A personal or shared workspace must be provisioned before it can execute workflows. Run history is private to the initiating user; approvals follow HITLy permissions. Saved Studio changes require operator validation and reload. Workspace isolation is for trusted teams, not a sandbox for hostile tenants.

See [managed workspace setup](#enable-trusted-multiuser-mode) and [operator maintenance](docs/DEPLOYMENT.md#operator-maintenance).

## Status

The shared launchpad and workspace dashboard display the Hoverseer release version in their headers, sourced from [VERSION](VERSION). This is the release version, not the upstream Homepage version or a Git commit identifier.

- Docker Compose is the reference deployment, including optional multi-workspace mode. Kubernetes manifests remain single-environment and are not covered by the full-stack acceptance test.
- Zigflow is pre-1.0 and pinned to `0.18.1`. Its maintainers say backwards-incompatible changes may still occur before v1.0.
- Zigflow Studio is a work in progress and is treated here as an authoring convenience. Workflows are standard Zigflow YAML, and stock Zigflow runs them.
- Shell steps run with the same user, filesystem and network as the approval worker. Use them only with trusted workflow authors.
- The dashboard is a shared launchpad; HITLy verifies individual sessions and memberships. Workspace mode uses independent Studio instances, YAML directories, workers, Temporal namespaces and optional Infisical projects. Raw Temporal Web and the legacy Studio are not published in workspace mode. This is a trusted-team MVP, not a sandbox or public multi-tenant SaaS.

## Features

| | |
| --- | --- |
| **Human approval built in** | The `requestApproval` step creates an inbox item. A reviewer accepts or rejects it, and the run resumes with the decision. |
| **Durable by default** | Temporal stores history, timers and signals, so a run that waits for a reviewer is a normal, inspectable execution. |
| **Author in YAML or visually** | Studio edits plain Zigflow YAML and adds **Request approval** and **Run shell** to its palette. |
| **Start from anywhere** | The Workflows page, the `./hoverseer` CLI, REST with OpenAPI, MCP tools and A2A skills share one catalog and the same runs. |
| **Shell steps** | Run multi-line scripts that share a working directory across the steps of one run. |
| **Self-hosted** | Docker Compose with optional workspace and Infisical overlays; single-environment Kubernetes manifests are also included. |
| **Personal and shared workspaces** | Reuse HITLy memberships, separate authoring and execution, and optionally scope approval credentials through Infisical. |

## Quick start

You need Bash, OpenSSL, Docker and Docker Compose v2.24.4 or later. Ports `3000`, `3001`, `8081`, `8082` and `8233` must be free on `localhost`.

```bash
git clone https://github.com/tbrandenburg/hoverseer
cd hoverseer
./hoverseer init          # creates .env with generated secrets and HITLy login
./hoverseer docker up     # builds the stack, creates the account and connects approvals
```

On first startup, confirm that you meet HITLy's minimum age requirement when prompted; see the [deployment guide](docs/DEPLOYMENT.md#docker-compose) for noninteractive setup.

For this single-environment setup, open **[localhost:8082](http://localhost:8082)** for the shared dashboard and choose **Run workflows** (managed workspace deployments instead start at :8081/). Then run a workflow that needs no reviewer:

```bash
./hoverseer docker start 5000 order-small
```

The refund workflow approves amounts up to $100.00 automatically. Open the run in [Temporal Web](http://localhost:8233) to see the result `auto_approved`.

### Try an approval

Larger amounts, and the article review, wait for a person. Fresh Docker installations automatically create the approval project and key. Sign in to [HITLy](http://localhost:3001) using the initial credentials in `.env` to review requests. For an older installation with an initial account but no project/key, run `HITLY_PROJECT_BOOTSTRAP=1 ./hoverseer docker up` once (see the [deployment guide](docs/DEPLOYMENT.md#docker-compose)).

Then start the article review from the Workflows page, as shown in the tour below, or from the command line:

```bash
./hoverseer docker start articleReview '{"headline":"Release notes","draft":"What changed this week."}'
```

Details, Kubernetes and credential management with Infisical are in the [deployment guide](docs/DEPLOYMENT.md).

### Enable trusted multiuser mode

For new managed deployments, run `./hoverseer init --workspace` and `./hoverseer docker up`, then create or invite users in HITLy and run `./hoverseer docker workspace add WORKSPACE_ID` using your own workspace owner/admin credentials. Public signup is disabled after initial bootstrap; members can run workflows and only owners/admins can author them. See [generated workspace configuration](docs/DEPLOYMENT.md#generated-workspace-configuration-docker-compose). Existing static deployments can continue to use the [legacy checklist](docs/DEPLOYMENT.md#optional-static-workspace-execution-docker-compose). Use real HITLy workspace IDs, separate directories and worker groups, and optionally Infisical projects. Finish legacy runs before switching modes. The CLI uses the configured overlays when you run `./hoverseer docker up` again. All managed workspaces currently share the public workflow names and input schemas; each can change its own implementation. Team runs remain owned by their initiating user.

## Tour

Explore the current managed workspace experience using actual screenshots from [Checks #116](https://github.com/tbrandenburg/hoverseer/actions/runs/48381531455). The first six steps follow the creation and execution of a new workflow; the final two demonstrate the separate built-in article-review workflow with human approval. All accounts and inputs are synthetic.

### 1. Sign in and choose a workspace

Open [Hoverseer](http://localhost:8081/), sign in with HITLy and choose a provisioned workspace. The workspace home shows your signed-in identity, tools and your own recent runs.

![Signed-in workspace home](docs/images/journeys/user/03-personal-workspace.png)

### 2. Browse workflows

Choose **Manage workflows** as a workspace owner or administrator. Saved drafts and published workflows appear in one inventory. Ordinary members can run published workflows but cannot author them.

![Unified workflow inventory](docs/images/journeys/workspace-admin/04-initial-inventory.png)

### 3. Create a workflow

Select **New workflow**, enter a project name, and choose **Create & edit**. The creation dialog stays in the dashboard. Alternatively, **Import YAML** accepts a file or pasted workflow definition.

![Create a workflow in the dashboard](docs/images/journeys/workspace-admin/05-new-workflow.png)

### 4. Edit and save

The graphical editor opens directly in the protected Studio instance. Edit the workflow and save its standard Zigflow YAML. **Back to Hoverseer** returns to the same workflow inventory, where the draft can be reopened or exported.

![Edit and save the new workflow](docs/images/journeys/workspace-admin/06-edit-new-draft.png)

![Saved workflow in the inventory](docs/images/journeys/workspace-admin/07-export-draft.png)

### 5. Publish and activate

Choose **Publish**, review the runnable name and stage publication. A workspace owner can save and stage changes, but cannot activate them from the browser. The deployment administrator validates and activates the workspace using the host CLI after active runs finish.

![Stage publication in the dashboard](docs/images/journeys/workspace-admin/22-publication-dialog.png)

![Draft awaiting operator activation](docs/images/journeys/workspace-admin/10-pending-activation.png)

### 6. Run the new workflow

Once activated, the workflow appears as ready to run. Supply its input, select **Run workflow**, and inspect the completed result. This starter workflow echoes the supplied message without a human approval.

![Run the newly created workflow](docs/images/journeys/workspace-admin/12-ready-run-input.png)

![Completed newly authored workflow](docs/images/journeys/workspace-admin/13-completed-authored-run.png)

### 7. Review a human approval

For a workflow that needs a person, try the separate built-in **Article review** example. Start it with a headline and draft. Temporal waits while an authorized reviewer opens the request in the HITLy inbox and accepts or rejects it.

![Review an article in HITLy](docs/images/journeys/user/08-review-request.png)

### 8. Inspect the result

The review decision resumes the same durable execution. The completed article-review run shows its result, and **Open run page** provides a workspace-scoped bookmark for the initiating user.

![Completed article-review workflow](docs/images/journeys/user/10-completed-run.png)

For more screenshots, including YAML import/export, unpublishing, workspace isolation and error handling, see the [expanded user journeys](#user-journeys). The [historical single-environment tour](docs/LEGACY-TOUR.md) is available separately.

## How it works

```mermaid
flowchart LR
    Author["Author<br/>Zigflow Studio"] -->|"saves YAML"| Zigflow
    Callers["Workflows page, CLI,<br/>REST, MCP, A2A"] --> API["Hoverseer API"]
    API -->|"starts runs"| Temporal
    Zigflow["Zigflow<br/>workflow runner"] <-->|"workflow tasks"| Temporal
    Cruncher["Cruncher<br/>activity runner"] <-->|"activities"| Temporal
    Cruncher -->|"creates approval"| HITLy["HITLy inbox"]
    Reviewer --> HITLy
    HITLy -->|"hitly.decision signal"| Temporal
```

Zigflow runs the workflow definition. When it reaches a `call: activity` step, Temporal hands the activity to Cruncher, a small Node.js worker that creates the HITLy request or runs the shell script. The workflow then waits for the `hitly.decision` signal, with a timeout that the workflow itself defines. The full service list, ports and repository layout are in the [architecture guide](docs/ARCHITECTURE.md).

<details>
<summary>Single-environment architecture diagram</summary>

```mermaid
flowchart TD
    Callers["Apps and agents"] -->|"REST, MCP, A2A"| API
    People["Authors, reviewers and admins"] --> Dashboard["Hoverseer dashboard"]
    Dashboard -.-> Studio
    Dashboard -.-> HOTL
    Dashboard -.-> API
    Dashboard -.-> Temporal
    Dashboard -.-> Infisical["Infisical admin"]
    Cruncher -->|"Validate at startup; read during approval"| Infisical

    subgraph Workflows["Workflow services"]
        Studio["Zigflow Studio"]
        YAML[("Shared workflow YAML")]
        API["Hoverseer API"]
        Zigflow["Zigflow workflow runner"]
        Studio -->|"Save definitions"| YAML
        YAML -->|"Read schemas and workflow types"| API
        YAML -->|"Load workflow definitions"| Zigflow
    end

    API -->|"Start runs and read results"| Temporal["Temporal Server and history"]
    Zigflow -->|"Poll workflow queues and schedule activities"| Temporal
    Cruncher["Cruncher activity runner"] -->|"Poll hoverseer-activities"| Temporal
    Cruncher -->|"Create approval request"| HOTL["HITLy inbox · hotl"]
    HOTL -->|"Send hitly.decision signal"| Temporal
    HOTL -->|"Store review data"| Postgres[("HITLy Postgres")]
    Zigflow -.->|"Older HTTP workflows"| Gateway["Compatibility approval gateway"]
    Gateway -.-> HOTL
```

</details>

For the multiuser topology and trust boundaries, see [Architecture](docs/ARCHITECTURE.md#workspace-mode).

## Documentation

| Guide | Covers |
| --- | --- |
| [Deployment](docs/DEPLOYMENT.md) | Docker Compose, Kubernetes, the inbox connection, Infisical and upgrades |
| [Running workflows](docs/WORKFLOWS.md) | The Workflows page, the CLI and the refund example |
| [Workflow API](docs/API.md) | The managed catalog, REST, OpenAPI, MCP and A2A |
| [Authoring workflows](docs/AUTHORING.md) | Creating, importing, editing and publishing workflows; approval and shell steps |
| [Architecture](docs/ARCHITECTURE.md) | Services, ports, topology and repository layout |
| [Historical tour](docs/LEGACY-TOUR.md) | Original single-environment screenshots (historical reference) |

## Contributing

Adding a workflow, a worker step or a Studio feature? Start with the [contribution map](CONTRIBUTING.md). Run `make help` to see the development commands and `make check` to run the same lint, format and test targets as CI.

## License

[MIT](LICENSE)
