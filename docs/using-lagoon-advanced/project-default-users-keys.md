# Project Default Users and SSH Keys

When a Lagoon project is created, by default an associated SSH "project key" is generated and the private key made available inside the CLI pods of the project. A service account `default-user@project` is also created and given `MAINTAINER` access to the project. The SSH "project key" is attached to that `default-user@project`.

The result of this is that from inside the CLI pod of any environment it is possible to SSH to any other environment within the same project. This access is used for running tasks from the command line such as synchronizing databases between environments \(e.g. drush `sql-sync`\).

There is more information on the `MAINTAINER` role available in the [RBAC](../interacting/rbac.md) documentation.

## Specifying the project key

It is possible to specify an SSH private key when creating a project, but this is not recommended as it has security implications.

## Rotating the project key

You can replace a project's key with a newly generated one. This uses the `rotateProjectPrivateKey` mutation in the [GraphQL API](../interacting/graphql.md), and requires permission to update the project.

```graphql title="Rotate the project key"
mutation {
  rotateProjectPrivateKey(input: { project: { name: "<YOUR-PROJECT-NAME>" } }) {
    id
    name
    publicKey
  }
}
```

The `project` can be identified by `name` or `id`.

!!! Warning
    Do not request the `privateKey` field in the response unless you need it, as this displays the new private key in your terminal or GraphQL client.

Lagoon generates the new key and replaces the old one on `default-user@project`. Rotation does not update your Git repository or your running environments, so complete these steps afterwards:

1. Add the new public key as a deploy key in your Git repository, and remove the old one. You can use the `publicKey` returned by the mutation, or run:

    ```bash title="Get project-key"
    lagoon get project-key --project <YOUR-PROJECT-NAME>
    ```

2. If you use the project key anywhere else, such as to access [private repositories](private-repositories.md) during a build, update the key there too.
3. Redeploy your environments. Until an environment is redeployed it still holds the old key, so SSH access from it to other environments in the project will fail.
