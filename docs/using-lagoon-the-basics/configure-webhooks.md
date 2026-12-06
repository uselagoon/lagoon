# Configure Webhooks

Your Lagoon administrator will also give you the route to the `webhook-handler`. You will add this to your repository as an outgoing webhook, and choose which events to send to Lagoon. Typically, you will send all push and pull request events. In Lagoon it is possible to add a regular expression to determine which branches and pull requests actually result in a deploy, and your Lagoon administrator can set that up for you. For example, all branches that start with `feature-` could be deployed to Lagoon.

<!-- markdown-link-check-disable -->
???+ Info "Info for amazee.io customers"
    If you are an amazee.io customer, the route to the webhook-handler is: [`https://hooks.lagoon.amazeeio.cloud`](https://hooks.lagoon.amazeeio.cloud).
    <!-- markdown-link-check-enable -->

!!! danger
      Managing the following settings will require you to have a high level of access to these repositories, which will be controlled by your organization. If you cannot access these settings, please contact your systems administrator or the appropriate person within your organization.

## Webhook Tokens

Every project and organization in Lagoon has a webhook token, and the `webhook-handler` uses it to verify that incoming webhooks are genuine. Webhooks that cannot be verified are rejected, so the token must be added to the webhook in your repository using the steps below.

Users can retrieve a project's token from the Lagoon API (`webhookToken` on the project). A project is verified against its own token first, and then against the token of the organization it belongs to.

!!! Info "Project tokens are preferred"
    Project-scoped tokens are the preferred option, as a token that is only valid for one project limits the impact if it is exposed. Organization tokens exist to make webhooks easier to manage for polysites (multiple Lagoon projects that share the same Git repository). In that case a single webhook in the repository can use the organization token to verify deliveries for every project in the organization, instead of needing a webhook per project token.

* Tokens are generated automatically when a project or organization is created.
* A custom token can be set when creating or updating a project or organization. It must be 16 to 64 characters, contain only letters, numbers and hyphens, include at least 10 different characters, and not be dominated by a single repeated character. A randomly generated value is recommended.
* Removing a project's token (setting it to an empty value) disables verification for that project. This is not recommended and should only be a temporary measure. Organization tokens cannot be removed.
* Changing a token requires updating the secret in the repository webhook at the same time.

### Retrieving Your Webhook Token

You will need your project's webhook token when configuring the webhook in your Git provider. You can retrieve it in the Lagoon UI on the project's `Overview` page, or from the Lagoon API by running the following query, replacing `my-project` with the name of your project:

```graphql title="Retrieve a project's webhook token"
query {
  projectByName(name: "my-project") {
    webhookToken
  }
}
```

The `webhookToken` value in the response is the token to use as the secret in your repository webhook.

!!! Info
    For polysite projects, you can use the organization-level token instead of a project token. It can be retrieved by users with access to view the organization in the Lagoon UI on the organization's `Overview` page. Treat the token like a password and do not share it publicly.

## GitHub

1. Proceed to Settings -&gt; Webhooks -&gt; `Add webhook` in your GitHub repository.
  ![Adding webhook in GitHub.](../images/webhooks-2020-01-23-12-40-16.png)
2. The `Payload URL` is the route to the `webhook-handler` of your Lagoon instance, provided by your Lagoon administrator.
3. Set `Content type` to `application/json`.
  ![Add the Payload URL and set the Content type.](../images/gh_webhook_1.png)
4. Choose "`Let me select individual events`."
5. Choose which events will trigger your webhook. We suggest that you send `Push` and `Pull request` events, and then filter further in the Lagoon configuration of your project.
  ![Select the webhook event triggers in GitHub.](../images/gh_webhook_2.png)
6. Set `Secret` to the webhook token for your project or organization. GitHub uses it to sign each delivery.
7. Make sure the webhook is set to `Active`.
8. Click `Add webhook` to save your configuration.

## GitLab

1. Navigate to Settings -&gt; Integrations in your GitLab repository.
  ![Go to Settings &amp;gt; Integrations in your GitLab repository.](../images/gitlab-settings.png)
2. The `URL` is the route to the `webhook-handler` of your Lagoon instance, provided by your Lagoon administrator.
3. Select the `Trigger` events which will send a notification to Lagoon. We suggest that you send `Push events` and `Merge request events`, and then filter further in the Lagoon configuration of your project.
  ![Selecting Trigger events in GitLab.](../images/gitlab_webhook.png)
4. Set `Secret token` to the webhook token for your project or organization.
5. Click `Add webhook` to save your configuration.

## Bitbucket

1. Navigate to Settings -&gt; Webhooks -&gt; Add new webhook in your repository.
2. `Title` is for your reference.
3. `URL` is the route to the `webhook-handler` of your Lagoon instance, provided by your Lagoon administrator, with the webhook token appended as a query parameter, for example `https://<webhook-handler-route>/?secret=<webhook-token>`. Query parameters can appear in access logs, so treat the full URL as a secret.
4. `Choose from a full list of triggers` and select the following:

  * Repository
    * Push
  * Pull Request
    * Created
    * Updated
    * Approved
    * Approval removed
    * Merged
    * Declined

  ![Select the Bitbucket Triggers for your webhook. ](../images/bb_webhook_1.png)
5. Click `Save` to save the webhook configurations for Bitbucket.

## Other Providers

For providers not listed above, add a webhook with the webhook token passed as a query parameter on the URL:

```text title="Webhook URL Example"
https://<webhook-handler-route>/?secret=<webhook-token>
```
