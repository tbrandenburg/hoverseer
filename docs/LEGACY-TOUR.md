# Original single-environment tour

This historical walkthrough shows the original shared, single-environment article-review experience. These screenshots predate the current workspace dashboard and are retained for reference. For the current managed experience, see the [README tour](../README.md#tour). For current deployment and authoring instructions, see [Deployment](DEPLOYMENT.md) and [Authoring workflows](AUTHORING.md).

### 1. Start at the dashboard

The dashboard at `localhost:8082` links to every tool and shows whether each service is reachable.

![The Hoverseer dashboard with tiles for Workflow Studio, Approval inbox, Workflows, Temporal Web, Workflow API and Credentials](images/dashboard.png)

### 2. Run a workflow

Open **Workflows**, pick **Article review**, fill in the form that is generated from the workflow's input schema, after signing in to HITLy using the same browser and hostname. **Run workflow** starts the run. The screenshot below shows the page after the run finished. It lists the managed workflows, offers an **Edit in Studio** link, and links to the run in Temporal.

![The Hoverseer Workflows page showing a completed article review run with the output ready_to_publish](images/workflows-result.png)

### 3. Review the request

The run stops at its approval step and a request appears in the inbox.

![The HITLy inbox with one pending item named Review article draft](images/inbox.png)

Opening it shows the context and the details the workflow sent. The reviewer chooses **Accept** or **Reject**. A rejection needs a reason.

![The HITLy review page for the article draft with Accept and Reject buttons](images/review.png)

### 4. Follow the result

After the decision, the Workflows page shows `COMPLETED` and the output (`ready_to_publish` for an accepted draft, `changes_requested` for a rejected one). Temporal Web keeps the whole history, including the wait for the `hitly.decision` signal.

![The Temporal Web timeline of the completed run, with the approval wait and the decision signal](images/temporal.png)

### 5. Change the workflow

Open the same workflow in Studio to see its steps and edit them. Studio saves Zigflow YAML to the shared workflow volume. After active runs finish, an administrator runs `./hoverseer docker reload` in single-environment mode. See [operator maintenance](DEPLOYMENT.md#operator-maintenance) for managed workspaces.

![Zigflow Studio showing the article review workflow as four connected steps](images/studio.png)
