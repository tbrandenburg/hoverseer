# Hoverseer

**A lightweight workflow platform for trusted teams, with durable execution and human approvals.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Checks](https://github.com/tbrandenburg/hoverseer/actions/workflows/checks.yml/badge.svg)](https://github.com/tbrandenburg/hoverseer/actions/workflows/checks.yml)

[User journeys](#user-journeys) · [Quick start](#quick-start) · [Tour](#tour) · [How it works](#how-it-works) · [Documentation](#documentation) · [Contributing](CONTRIBUTING.md)

Hoverseer puts [Zigflow](https://github.com/zigflow/zigflow), [Temporal](https://temporal.io) and [HITLy](https://github.com/hitly-net/hitly) in one self-hosted stack, with a small API and an activity worker. You write a workflow in YAML or draw it in [Zigflow Studio](https://github.com/zigflow/studio), and Temporal runs it durably. When a step needs a person, an approval request appears in the HITLy inbox. The reviewer's decision returns to the same run as a Temporal signal, and the workflow continues.

You can start workflows from a web page, the command line, REST, MCP or A2A, so people, apps and agents can all use the same approvals.

## User journeys

In managed workspace mode, users start at **[localhost:8081](http://localhost:8081/)** (workspace home). The shared infrastructure launchpad at [localhost:8082](http://localhost:8082/) links to it; in single-environment mode, start at that launchpad instead. Credentials is optional and appears only when Infisical is configured. HITLy owns identities, workspace membership and approval permissions. Deployment administrators maintain the shared infrastructure from the host CLI.

Expand each walkthrough for real screenshots from a [successful CI run](https://github.com/tbrandenburg/hoverseer/actions/runs/48148443451) (commit `eacc494`); all accounts and inputs are synthetic. These are reviewed snapshots, not live views. For the latest captures, download the `user-journey` artifact from [Checks](https://github.com/tbrandenburg/hoverseer/actions/workflows/checks.yml).

### Workspace member

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/journey-user-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/journey-user-light.svg">
  <img alt="Workspace member journey: sign in with HITLy, choose a personal or team workspace, open its home, run workflows, revisit own runs or review permitted approvals, and return to the same workspace." src="docs/images/journey-user-light.svg">
</picture>

<details>
<summary>Member walkthrough — 12 screenshots</summary>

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

</details>

### Workspace owner / administrator

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/journey-workspace-admin-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/journey-workspace-admin-light.svg">
  <img alt="Workspace administrator journey: sign in with a live HITLy owner or admin role, manage memberships and approval projects in HITLy or edit and save workflows in Studio, then ask a deployment administrator to validate and reload before members execute the updated definitions." src="docs/images/journey-workspace-admin-light.svg">
</picture>

<details>
<summary>Workspace administrator walkthrough — 4 screenshots</summary>

**1. Manage membership.** A workspace owner uses native HITLy team settings to invite and manage users.

![Manage membership](docs/images/journeys/workspace-admin/01-memberships.png)

**2. Edit and save in Studio.** The owner edits a workflow in the protected Studio instance. Saved YAML is scoped to the workspace.

![Edit and save in Studio](docs/images/journeys/workspace-admin/02-studio-save.png)

**3. Saved changes awaiting deployment.** The workspace home shows that the saved definitions differ from the loaded API catalog.

![Saved changes awaiting deployment](docs/images/journeys/workspace-admin/03-awaiting-deployment.png)

**4. Verify deployment.** After operator validation and reload, the saved definitions match the loaded API catalog.

![Verify deployment](docs/images/journeys/workspace-admin/04-reloaded.png)

</details>

### Deployment administrator

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/journey-deployment-admin-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/journey-deployment-admin-light.svg">
  <img alt="Deployment administrator journey: initialize managed mode and start Docker, sign in and create or invite users in HITLy, provision each workspace with owner or admin credentials, verify workspace checks, then maintain it with inventory, status, check, reload and configure commands. Host access is separate from HITLy roles." src="docs/images/journey-deployment-admin-light.svg">
</picture>

<details>
<summary>Deployment administrator walkthrough — 2 screenshots and CLI</summary>

**1. Shared Homepage.** One shared launchpad links to the application and administrative tools. Raw Temporal Web and legacy Studio ports are hidden in workspace mode.

![Shared Homepage](docs/images/journeys/operator/01-shared-homepage.png)

**2. Optional credential access.** Infisical can restrict machine identity access to a workspace's credential project. No secret values are shown.

![Optional credential access](docs/images/journeys/operator/02-optional-vault-access.png)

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

For the workspace-based experience, see the [user journeys above](#user-journeys). The screenshots below show the original single-environment article-review walkthrough.

### 1. Start at the dashboard

The dashboard at `localhost:8082` links to every tool and shows whether each service is reachable.

![The Hoverseer dashboard with tiles for Workflow Studio, Approval inbox, Workflows, Temporal Web, Workflow API and Credentials](docs/images/dashboard.png)

### 2. Run a workflow

Open **Workflows**, pick **Article review**, fill in the form that is generated from the workflow's input schema, after signing in to HITLy using the same browser and hostname. **Run workflow** starts the run. The screenshot below shows the page after the run finished. It lists the managed workflows, offers an **Edit in Studio** link, and links to the run in Temporal.

![The Hoverseer Workflows page showing a completed article review run with the output ready_to_publish](docs/images/workflows-result.png)

### 3. Review the request

The run stops at its approval step and a request appears in the inbox.

![The HITLy inbox with one pending item named Review article draft](docs/images/inbox.png)

Opening it shows the context and the details the workflow sent. The reviewer chooses **Accept** or **Reject**. A rejection needs a reason.

![The HITLy review page for the article draft with Accept and Reject buttons](docs/images/review.png)

### 4. Follow the result

After the decision, the Workflows page shows `COMPLETED` and the output (`ready_to_publish` for an accepted draft, `changes_requested` for a rejected one). Temporal Web keeps the whole history, including the wait for the `hitly.decision` signal.

![The Temporal Web timeline of the completed run, with the approval wait and the decision signal](docs/images/temporal.png)

### 5. Change the workflow

Open the same workflow in Studio to see its steps and edit them. Studio saves Zigflow YAML to the shared workflow volume. After active runs finish, an administrator runs `./hoverseer docker reload` (single environment) or `./hoverseer docker reload workspace-a` (workspace mode). The CLI checks the catalog contract, checks for active workspace executions, and validates YAML before restarting the selected worker and API. For generated workspaces, use `./hoverseer docker workspace list`, `workspace status WORKSPACE_ID` and `workspace check WORKSPACE_ID` for read-only operator diagnostics.

![Zigflow Studio showing the article review workflow as four connected steps](docs/images/studio.png)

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
| [Authoring workflows](docs/AUTHORING.md) | Importing workflows, approval and shell steps, worker nodes |
| [Architecture](docs/ARCHITECTURE.md) | Services, ports, topology and repository layout |

## Contributing

Adding a workflow, a worker step or a Studio feature? Start with the [contribution map](CONTRIBUTING.md). Run `make help` to see the development commands and `make check` to run the same lint, format and test targets as CI.

## License

[MIT](LICENSE)
