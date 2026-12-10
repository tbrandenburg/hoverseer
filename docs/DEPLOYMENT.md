# Deployment

Run Hoverseer with Docker Compose or Kubernetes, connect the approval inbox, and manage credentials. Back to the [README](../README.md).

## Choose a deployment

Both deployments run Zigflow for workflow orchestration and `cruncher` for Temporal activities. Zigflow loads every project saved as `workflows/<project>/workflow.yaml` in the shared volume. Cruncher registers `requestApproval` and `runShell` on `hoverseer-activities`. It calls the HITLy service at `hotl:3001` using its own credentials. Both runners connect to the same Temporal namespace.

Prerequisites are Bash, OpenSSL, Docker with Compose v2.24 or later for the Docker path, or a Kubernetes cluster with a default storage class and `kubectl` for the Kubernetes path. The example below uses kind and Docker to build the two upstream app images. First builds download the pinned upstream source and dependencies.

### Docker Compose

```bash
./hoverseer init
./hoverseer docker up
```

On a fresh configuration, `init` generates `HITLY_ADMIN_EMAIL` (default `admin@example.test`) and a random `HITLY_ADMIN_PASSWORD` in the private `.env` file. Edit the email before the first startup if desired. `docker up` waits for HITLy, creates the account using native signup, and sets `HITLY_ADMIN_BOOTSTRAP=0` after success. Sign in with those credentials. This account owns only its own HITLy workspace, not other workspaces or infrastructure. HITLy now requires age confirmation for new accounts. On first Docker startup, the CLI asks the account holder to confirm that they are 13 or over and meet the local minimum age. For noninteractive setup, use `HITLY_ADMIN_AGE_CONFIRMED=1 ./hoverseer docker up` only if you can make that confirmation. Later startups do not prompt. Native signup and invitations enforce the upstream age requirement. Keep `.env` private (mode `0600`); change the initial password in HITLy when appropriate. The saved initial password is not reapplied on later startups.

On fresh single-environment Docker installations, `docker up` also creates the `Hoverseer approvals` Temporal project, configures `temporal:7233` in namespace `default`, generates an ingest key, saves both credentials in `.env` and recreates the approval workers. It sets `HITLY_PROJECT_BOOTSTRAP=0` after persisting credentials. Existing configured credentials are never replaced. Set `HITLY_PROJECT_BOOTSTRAP=0` before the first startup to skip automatic project setup; workspace-mode and Kubernetes provisioning remain manual.

For an existing single-environment installation with both project credentials empty and valid initial HITLy login credentials, run `HITLY_PROJECT_BOOTSTRAP=1 ./hoverseer docker up` once. The initial account must own the selected workspace. A retry reuses only the reserved bootstrap project with the expected name and description. If the process is interrupted after key creation but before the key is saved, the raw key cannot be recovered; revoke the unused key in HITLy after retrying. Project and ingest-key creation use the upstream session REST API introduced by [HITLy PR #339](https://github.com/hitly-net/hitly/pull/339); no local provisioning patch is needed. The pinned upstream also provides native workspace discovery and explicit workspace inbox links ([HITLy PR #350](https://github.com/hitly-net/hitly/pull/350)). Hoverseer retains only the workspace binding check and contextual return link patches. Signed-out HITLy deep links can still lose their destination during login ([HITLy #353](https://github.com/hitly-net/hitly/issues/353)).

Existing `.env` files are not opted into account creation. If initial setup fails, correct the credentials or service issue and rerun `docker up`; it will never reset an existing account or grant roles. Set `HITLY_ADMIN_BOOTSTRAP=0` to skip automatic setup and use manual signup instead. Kubernetes continues to use manual account creation.

Check startup with `docker compose ps`. HITLy runs its database migrations at startup. Shut down with `./hoverseer docker stop`.

### Kubernetes

This example assumes a new or existing kind cluster named `hoverseer`.

```bash
kind create cluster --name hoverseer
kubectl config use-context kind-hoverseer
./hoverseer init
./hoverseer kubernetes build
kind load docker-image hoverseer-studio:local hoverseer-hitly:local hoverseer-api:local hoverseer-cruncher:local --name hoverseer
./hoverseer kubernetes up
./hoverseer kubernetes forward
```

Keep port forwarding running in a separate terminal. Check startup with `kubectl -n hoverseer get pods,pvc`. On another Kubernetes cluster, publish the four images to a registry the cluster can pull from, set the corresponding image names in a Kustomize overlay or in `deploy/kubernetes/stack.yaml`, and run `./hoverseer kubernetes up` using that context. Use only one deployment on the same set of local ports at a time.

### Open the apps

In single-environment mode, start at **[Hoverseer on localhost:8082](http://localhost:8082)**. In managed workspace mode, start at [localhost:8081/](http://localhost:8081/) or choose Open workspace on the shared launchpad. Homepage groups the management tools and shows HTTP reachability for the local services. Each tool handles its own access. The dashboard is local by default and requires no access to Docker, the Kubernetes API or Infisical credentials.

| App | Local URL | Use |
| --- | --- | --- |
| Hoverseer dashboard | [localhost:8082](http://localhost:8082) | Open management tools |
| Zigflow Studio | [localhost:3000](http://localhost:3000) | Create or edit workflow projects |
| HITLy (`hotl`) | [localhost:3001](http://localhost:3001) | Review requests and record decisions |
| Temporal Web | [localhost:8233](http://localhost:8233) | Inspect workflow status, event history and results |
| Workflows | [localhost:8081/workflows](http://localhost:8081/workflows) | Start managed workflows and follow their runs |
| Workflow API | [localhost:8081/openapi.json](http://localhost:8081/openapi.json) | Discover managed workflow routes |
| Infisical (optional) | [localhost:8084](http://localhost:8084) or configured URL | Manage credentials on a separate Infisical instance |

For Docker, configure the dashboard port and allowed hosts via `HOVERSEER_DASHBOARD_PORT` and `HOVERSEER_DASHBOARD_HOSTS`. Set `HOVERSEER_STUDIO_URL`, `HOVERSEER_HOTL_URL`, `HOVERSEER_TEMPORAL_WEB_URL`, `HOVERSEER_API_DOCS_URL`, `HOVERSEER_WORKFLOWS_URL` and `HOVERSEER_INFISICAL_UI_URL` as needed for browser-reachable links. For Kubernetes, patch the corresponding `HOMEPAGE_ALLOWED_HOSTS` and `HOMEPAGE_VAR_*` settings in the dashboard Deployment. The legacy Studio host port defaults to 3000; a different advertised `HOVERSEER_STUDIO_URL` must match your browser-reachable port or reverse proxy. In managed mode, set `HOVERSEER_WORKSPACE_HOME_URL` to the public workspace landing URL if necessary; existing `HOVERSEER_WORKFLOWS_URL` overrides remain a fallback. The Credentials bookmark is omitted unless the local Infisical overlay is selected or an external `HOVERSEER_INFISICAL_UI_URL` is explicitly set. For direct Compose commands with an external UI, add `-f compose.dashboard-credentials.yaml` after the base/workspace files; for Kubernetes, opt in by patching the dashboard bookmarks ConfigMap with `deploy/dashboard/bookmarks.credentials.yaml` and the public URL. Configure [Homepage authentication](https://gethomepage.dev/installation/#security-authentication) or an authenticated reverse proxy before publishing the dashboard.

## Connect the inbox

Fresh single-environment Docker deployments perform this automatically. Use these manual steps for Kubernetes, custom configurations or older deployments without bootstrap credentials.

1. Sign in to HITLy with the generated account (fresh Docker deployment), use an existing account, or create one manually (Kubernetes or older deployments). Create a project using the **Temporal** plugin.
2. In the project's configuration, use `temporal:7233` for **Temporal address** and **Workflow address**, and `default` for **Temporal namespace**. Use `refund-review` if the interface asks for the task queue. No Temporal API key is needed for this local server.
3. Create a project API key. Place the project ID and API key in Infisical as described below or use `HITLY_PROJECT_ID` and `HITLY_API_KEY` in `.env`. Keep the generated database and authentication settings in `.env`.
4. Run `./hoverseer docker configure` or `./hoverseer kubernetes configure`. This reloads the HITLy credentials in Cruncher and the compatibility gateway. If HITLy offers a project SLA setting, set it close to the five-minute workflow wait. The Temporal deadline and HITLy inbox expiry are separate.

### Use Infisical for Cruncher

1. Use an existing Infisical instance or deploy one with the official [Compose setup](https://infisical.com/docs/self-hosting/deployment-options/docker-compose) or [Helm chart](https://infisical.com/docs/self-hosting/deployment-options/kubernetes-helm). Set the dashboard's Infisical link to the URL admins use in their browsers.
2. In Infisical, create a project, an environment such as `prod`, and a folder such as `/cruncher`. Save `HITLY_PROJECT_ID` and `HITLY_API_KEY` there. Give a [Universal Auth machine identity](https://infisical.com/docs/documentation/platform/identities/universal-auth) permission to read secrets in that environment and folder.
3. Create `cruncher/.env.infisical` with permissions `0600` for Docker. The file is ignored by Git. For Kubernetes, use the same keys in the `hoverseer-infisical` Secret. The SDK URL must be reachable from Cruncher. Use HTTPS for a remote instance.

   ```dotenv
   INFISICAL_SITE_URL=https://infisical.example.com
   INFISICAL_PROJECT_ID=<infisical-project-id>
   INFISICAL_CLIENT_ID=<machine-identity-client-id>
   INFISICAL_CLIENT_SECRET=<machine-identity-client-secret>
   INFISICAL_ENVIRONMENT=prod
   INFISICAL_SECRET_PATH=/cruncher
   ```

   With the Kubernetes namespace already created, you can apply the file as follows.

   ```bash
   kubectl -n hoverseer create secret generic hoverseer-infisical \
     --from-env-file=cruncher/.env.infisical --dry-run=client -o yaml |
     kubectl apply --server-side -f -
   ```

4. Run `docker compose up -d --no-deps --force-recreate cruncher` or `kubectl -n hoverseer rollout restart deployment/cruncher` to pick up the settings and after changing either HITLy secret. Cruncher verifies both keys before it starts polling Temporal, then resolves fresh credentials inside each approval activity. Authentication or lookup failures stop worker startup; a later lookup failure fails the activity rather than falling back to direct credentials. The compatibility gateway still uses `.env` for any legacy workflows that call it.

### Upgrade existing deployments

- If you deployed the separate shell worker, update the saved shell tasks to use `hoverseer-activities` and reload the workflows. Remove the old container with `docker stop hoverseer-cruncher-shell-1 && docker rm hoverseer-cruncher-shell-1` for the default Compose project, or remove the old Deployment with `kubectl -n hoverseer delete deployment cruncher-shell --ignore-not-found`.
- For Docker, stop or bring down the previous Compose stack before starting the renamed `hotl` service so both containers do not claim port `3001`. Keep the existing volumes. The database name, credentials, and HITLy volume are reused. On Kubernetes, the existing HITLy Deployment is updated in place and exposed by the new `hotl` Service.
- Seeding preserves workflow files already on the shared volume. The compatibility gateway stays available for those definitions. After their active runs finish, update their review steps to the example in [Add a human approval](AUTHORING.md#add-a-human-approval) and reload Zigflow. Keep the gateway running while any definitions still use its HTTP endpoint.

Open Studio and Temporal Web on localhost through Compose or kubectl port forwarding.

## Workspace navigation

In workspace execution mode, `/` opens the active workspace home and `/workflows` opens the currently selected HITLy workspace and pins the browser URL to `/w/WORKSPACE_ID/workflows`. `/w/WORKSPACE_ID` is its bookmarkable home; the workspace in the URL is checked live, not inferred from a changing browser cookie. Studio displays the HITLy workspace name and links back to that workspace's workflow inventory. Sign in with HITLy in a separate tab and return to the original bookmark; Hoverseer rechecks the live session on focus and refreshes if the identity, permissions or provisioning changed. Ordinary tab changes preserve form inputs. Use Account & sign out to open native HITLy account management and its existing sign-out action; Hoverseer clears the displayed workspace after detecting logout on return. No separate login or sign-out service. The live workspace picker uses HITLy membership discovery; selecting a workspace changes the Hoverseer URL, not the HITLy cookie. The Approvals link passes an explicit workspace ID to HITLy. If the native selected workspace differs, HITLy asks for confirmation using its existing switch action before displaying the requested inbox. Its native inbox and settings still share a selection across HITLy tabs; Hoverseer tabs remain pinned. Use the Back to Hoverseer link in HITLy to return to the selected workspace home. After starting a workflow, use **Open run page** to bookmark `/w/WORKSPACE_ID/runs/WORKFLOW_ID`; refresh resumes status polling with the same live workspace and initiating-user checks. The permalink is not a public share link. The workspace home lists up to 20 recent executions started by the signed-in user in that workspace. Local Docker startup registers one namespaced Temporal Keyword search attribute (`HoverseerRunOwner`) with a hashed user/workspace scope; results are also checked against exact ownership memos. No result or input is returned in the list. Older executions without this attribute remain accessible by their existing bookmarks and are not backfilled. Temporal visibility is eventually consistent. Set `HOVERSEER_RUN_HISTORY=false` to disable registration/history; if visibility is unavailable, starting and reading individual runs remain supported. The shared Homepage remains an infrastructure dashboard. The legacy single-environment mode still shares workflow resources. In workspace mode only owners and admins see Studio links and can access its routes; user execution remains available to members.

## Generated workspace configuration (Docker Compose)

For new trusted-team deployments, the generated overlay derives every namespace, directory, service name and Studio URL from a single ordered list of real HITLy workspace IDs in `.workspaces/ids.json`. Node.js 24 is required on the host for this mode. `./hoverseer docker up` regenerates `.workspaces/compose.yaml`; do not edit that output. IDs use HITLy's `ws_` plus 32 lowercase hexadecimal characters; namespace names replace the underscore with a hyphen. Studio ports start at 3100 and are stable when IDs are appended. Do not reorder or remove IDs from a deployed registry. Each worker reads its own private `.workspaces/ws-….env` file; generated mode requires the file to exist. No secrets appear in the generated overlay.

For a new managed multiuser installation, use `./hoverseer init --workspace` instead of `init`. It starts with no mapped execution workspaces, hides the legacy Studio and Temporal ports, and disables public signup after initial loopback-only account bootstrap. Invite users through HITLy. Existing installations are not migrated. `HITLY_SIGNUP_ENABLED=false` can also be set explicitly in `.env` after account setup. If bootstrap fails, stop the stack before troubleshooting; the temporary signup window stays open until the initial account is created.

Create a workspace in HITLy, then run `./hoverseer docker workspace add WORKSPACE_ID` against the running local Docker stack (finish legacy/default executions before enabling workspace mode). Enter your own HITLy credentials for an owner or admin membership at the prompt; do not ask users to share passwords. The command verifies the exact workspace and administrator role, provisions the namespace, workflow files and a separate approval project/key, and starts the generated deployment. Repeating the command validates and preserves existing resources. Generated worker credentials are stored in the private per-workspace env file; startup and every approval validate key, project, workspace and Temporal binding. A failed/interrupted provisioning can be retried; an unused key may need manual revocation if the response was lost. Remove a stale `.workspaces/.provision-lock` directory only after verifying no provisioning process is running. Do not manually migrate a live legacy workspace into the generated layout: namespace, volume and workflow identities would change. Legacy configuration remains supported below and cannot be mixed with generated mode. Both remain trusted-team execution only.

### Operator maintenance

Run these commands on the Docker host with the existing deployment administrator privileges:

```bash
./hoverseer docker workspace list
./hoverseer docker workspace status WORKSPACE_ID
./hoverseer docker workspace check WORKSPACE_ID
./hoverseer docker reload WORKSPACE_ID
```

The generated-mode inventory reports IDs, derived namespaces and Studio origins without credentials. Status checks the namespace and container state; it does not prove that every task queue has an active poller. Check additionally validates deployed catalogs and saved Studio YAML and verifies the effective worker HITLy key binding (including optional Infisical). It does not restart containers. A workspace owner/admin sees whether saved managed definitions match the loaded API catalog on the home page; this is not a worker deployment attestation. Reload refuses when Temporal visibility reports active executions. Visibility is eventually consistent: stop starting new runs and finish active runs before reload. This is a preflight, not a transactional lock; the shared API still restarts after activation. No browser endpoint can invoke host maintenance commands.

### Saved publication and operator activation

The Hoverseer workflow inventory offers **New workflow**, **Import YAML**, and **Publish / Unpublish** dialogs for live HITLy workspace owners/admins. The API forwards only the authenticated workspace's fixed catalog route to its protected Studio over the internal Compose network; Studio independently authorizes the session and remains the only writer and schema validator. The API requires same-origin cookie writes and does not expose activation. Authors select a saved project in the inventory, choose a runnable name, and stage publication or removal. Studio updates only that workspace's existing saved `catalog.yaml` using an atomic replacement and a version check; a stale author edit is rejected rather than overwriting another author. Publishing never starts a draft. Members cannot read or write this author-only publication route. Authors should review shell-executing workflows before asking for activation.

The operator keeps a separate `workspace-deployed/WORKSPACE_NAMESPACE/current` snapshot of **both** the published mapping and its selected Zigflow definitions; the API and worker mount only this deployed state read-only. Saved changes and unrelated API restarts cannot expose pending aliases, changed input schemas or unpublished shell projects. On `./hoverseer docker reload WORKSPACE_NAMESPACE`, the existing idle preflight runs, a new immutable candidate snapshot is prepared, Zigflow validates the candidate, the operator checks it was not edited during preparation, and the active pointer is atomically replaced before restarting the selected worker and shared API. There is deliberately **no browser-triggered Docker reload or self-service activation**. The preflight is not a transactional lock on starting new runs; stop new runs and finish active executions first. Retired release directories remain on disk for operator inspection and are never silently reused to activate drafts.

For **existing static workspace deployments**, explicitly initialize each workspace's baseline snapshot before applying this version's Compose overlay. Stop new runs and finish in-flight ones before migration, then run:

```sh
./hoverseer docker snapshot init workspace-a
./hoverseer docker snapshot init workspace-b
./hoverseer docker snapshot init workspace-team
./hoverseer docker up
```

These initialization commands copy only catalog-published projects, validate Zigflow and activate a baseline once. Repeating initialization verifies and **preserves** the existing snapshot; it never silently loads changed drafts. Do not copy saved definitions into `workspace-deployed` by hand. Back up the existing `workspace-data` and `workspace-deployed` directories. New workspaces provisioned through `docker workspace add` receive a baseline snapshot automatically as part of the explicit operator action. Plain Compose startup without an initialized snapshot fails closed rather than adopting mutable saved files. Keep `workspace-deployed` writable only to the host deployment operator, not to Studio or the runtime containers.

## Optional static workspace execution (Docker Compose)

The original single-environment stack still works. For a trusted internal multi-workspace deployment, use the included [Compose overlay](../compose.workspaces.yaml). It provides three example Studio instances and worker pairs (two personal workspaces and a shared team); reuse or copy a group when needed. It does not create resources dynamically.

1. Start the regular stack with `./hoverseer init` and `./hoverseer docker up`. Create users/workspaces and memberships in HITLy. Obtain the actual workspace IDs from the authenticated Hoverseer `GET /v1/me`.
2. Create the Temporal namespaces and copy the starter workflows into independent directories:

   ```sh
   for namespace in workspace-a workspace-b workspace-team; do
     docker compose exec -T temporal temporal operator namespace create --namespace "$namespace"
     mkdir -p "workspace-data/$namespace"
     cp -R workflows/. "workspace-data/$namespace/"
     sudo chown -R 1000:1000 "workspace-data/$namespace"
   done
   ```

   Run the copy only for new workspaces; do not overwrite edited workflows on upgrades.

3. Add a one-to-one mapping to `.env` using the real HITLy workspace IDs, for example:

   ```dotenv
   HOVERSEER_WORKSPACE_NAMESPACES={"ws-real-alice":"workspace-a","ws-real-bob":"workspace-b","ws-real-team":"workspace-team"}
   ```

4. If approvals are required, create a separate HITLy project in each workspace, configure the corresponding Temporal namespace and address, and put that project's credentials into the workspace-specific `WORKSPACE_A_HITLY_PROJECT_ID` / `WORKSPACE_A_HITLY_API_KEY` (or B/TEAM) variables in `.env`. Missing keys disable approvals, not shell execution. Do not copy the default workspace's keys.
5. Initialize each workspace snapshot and apply the overlay:

   ```sh
   ./hoverseer docker snapshot init workspace-a
   ./hoverseer docker snapshot init workspace-b
   ./hoverseer docker snapshot init workspace-team
   ./hoverseer docker up
   ```

   After the first setup, `./hoverseer docker up` and `./hoverseer docker stop` automatically select the workspace overlay from the mapping in `.env`, and the Infisical overlay if its server keys are present. For each changed workspace, finish active executions and run `./hoverseer docker reload workspace-a` (substitute the configured namespace). It checks the deployed catalogs, validates and snapshots only the selected workspace's desired published definitions, checks Zigflow and restarts its worker and the API after operator activation. If validation fails, correct or restore the saved draft without changing the active snapshot. This is an operator-controlled preflight, not a transactional deploy; avoid concurrent edits and reloads. A cold startup requires explicit initialized snapshots.

The mapping must be explicit; unmapped user workspaces cannot start or read runs in overlay mode. The service token continues to use only the legacy default namespace. Each workspace can have its own catalog aliases, input schemas, implementations and task queues. Public integration discovery remains the legacy catalog; public start calls require a matching workspace alias and schema. Use the authenticated workspace catalog for independent workflows. Workspace directories and Cruncher volumes are separate. The overlay publishes protected Studio instances on localhost ports 3002, 3003 and 3004, unpublishes the legacy Studio and raw Temporal Web, and makes Open workspace the primary link in the shared Homepage. Sign in to HITLy, switch workspaces there, then use Edit in Studio from Workflows. Each Studio checks live membership for its own fixed namespace on every application request (including its API), requires same-origin writes, and mounts only that workspace's directory. Only live HITLy workspace owners and admins can author in protected Studio; members can run workflows. Deployment maintenance still requires operator access. This role restriction applies to existing workspace-mode installations; promote only trusted authors in HITLy. To add a workspace, copy its Studio and worker services and extend the namespace and both Studio URL mappings (`HOVERSEER_WORKSPACE_STUDIO_URLS` for browser origins and `HOVERSEER_WORKSPACE_STUDIO_INTERNAL_URLS` for internal service origins, e.g. `http://studio-a:3000`); keep Studio's `ORIGIN` and the advertised URL identical, on the same hostname as HITLy. The administrator still activates staged publication/definition edits via the CLI and maintains the legacy public workflow contract separately. Raw Temporal Web has no published host port in workspace mode. Administrators can inspect runs with `docker compose -f compose.yaml -f compose.workspaces.yaml exec -T temporal temporal workflow show --namespace workspace-a --workflow-id RUN_ID`. Do not expose Temporal through an unauthenticated proxy. Temporal namespaces alone are not a security sandbox. No user runs are migrated from the default namespace; finish them before enabling the overlay, and avoid reusing pre-upgrade idempotency keys. Kubernetes continues to use the original single-environment configuration.

### Workspace credentials (optional Infisical)

Use a single existing Infisical installation, or the optional `compose.infisical.yaml` overlay (pinned upstream server, its PostgreSQL database and Redis). Generate independent server secrets, using `openssl rand -hex 16` for `INFISICAL_ENCRYPTION_KEY`, `openssl rand -base64 32` for `INFISICAL_AUTH_SECRET`, and `openssl rand -hex 32` for `INFISICAL_DB_PASSWORD`. Put those three values in the private `.env` file. Start only the optional vault with:

```sh
docker compose -f compose.yaml -f compose.workspaces.yaml -f compose.infisical.yaml up -d infisical
```

Open http://localhost:8084, complete the instance administrator setup immediately and keep it on a trusted network. For each personal or shared workspace, create a **distinct Infisical secret project**, give only its corresponding users access in Infisical, and create a distinct Universal Auth machine identity with the project Viewer role and no organization-wide access. In its `prod` environment create `HITLY_PROJECT_ID` and `HITLY_API_KEY` for that workspace's separate HITLy approval project.

Configure `cruncher/.env.infisical-a`, `cruncher/.env.infisical-b` and `cruncher/.env.infisical-team` individually (mode 0600, ignored by Git). Do not put these files in the writable workflow directory. Example for A:

```dotenv
INFISICAL_SITE_URL=http://infisical:8080
INFISICAL_PROJECT_ID=<only-workspace-a-project-id>
INFISICAL_CLIENT_ID=<workspace-a-machine-client-id>
INFISICAL_CLIENT_SECRET=<workspace-a-machine-client-secret>
INFISICAL_ENVIRONMENT=prod
INFISICAL_SECRET_PATH=/
```

Remove the corresponding direct `WORKSPACE_A_HITLY_PROJECT_ID` and `WORKSPACE_A_HITLY_API_KEY` values (likewise B/TEAM) and run `./hoverseer docker configure workspace-a` for each changed worker. External Infisical installations only need the worker env files and a reachable HTTPS URL; no local vault overlay is needed.

HITLy membership selects the execution workspace. Infisical independently enforces the machine identity's project grants. Personal credentials in the MVP belong to the personal workspace; team credentials are shared with trusted team authors. Infisical user accounts/project grants are administered manually, not synchronized with HITLy. When someone leaves a team, remove their HITLy membership and separately revoke their Infisical project access. Revoke or rotate machine credentials if compromised, and finish or cancel any running workflows as appropriate. Revocation of an interactive membership does not automatically cancel already-running workflows. There is deliberately no per-user override within a team execution, no user impersonation and no general secret-return activity. The existing approval connector consumes the two secret values in Cruncher, never in the workflow input or result. Shell execution is not a security sandbox: trusted authors with arbitrary shell access can potentially access credentials within their worker. Do not treat this arrangement as protection against malicious authors or administrators.
