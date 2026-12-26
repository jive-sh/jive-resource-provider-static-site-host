# jive-resource-provider-static-site-host

The Jive resource provider for static site hosts. It defines what every static site host looks like to Jive: its
resource type (the sites it serves), the fields a site takes and returns, the permissions a grant can give on it, its
cross-resource `setup` contract, and the functions a connector exposes for it. A connector for a real system, such as
`jive-connector-github` for GitHub Pages, implements it, so a deploy job publishes a site the same way on every host,
and the Jive app shows the same name for sites on every static site host connector's page.

This package extends [`jive-abstract-resource-provider`](https://www.npmjs.com/package/jive-abstract-resource-provider),
which defines `defineResourceProvider` and builds and validates resource provider contracts with the
`jive-resource-provider` CLI. Signing in, the gate that checks every call, and the `jive-connector` CLI that builds a
connector belong to [jive-abstract-connector](https://github.com/jive-sh/jive-abstract-connector), which defines
`defineConnector`.

## Resource types

| Type | Label | Module | Is | Permissions | Setup |
| --- | --- | --- | --- | --- | --- |
| `site` | Sites | `sites` | A static site the host serves from a repository's built files | `publish` (get, `publish`, `publication`), `administer` (create, list, update, remove, `setup`) | Required `repository` (`git-host.repository`); optional `domain` (`string \| null`) |

A site belongs to its repository, so its id is `<owner>/<name>`. `publish` takes the gzipped tar a deploy job built,
at `archiveUrl`, and the connector writes it to the host, so a job never holds a credential that writes to the host.
`publication` says whether a published revision is being served yet.

### Cross-resource `site.setup`

When an organization wires a `static-site-host.site` resource to a `git-host.repository` resource and deploys, the
organization calls `sites.setup` on the bound static site host connector. The `setup` contract:

- authorizes on the site resource (`authorizeOn: "resource"`) with the `administer` permission;
- takes a required linked `repository` resource argument of type `git-host.repository` (`ResourceRefOf<"git-host", "repository">`);
- accepts an optional generic `domain` argument (`string | null`): a string configures a custom domain, `null` clears an existing custom domain, and omitting it leaves the host's default or current domain unchanged;
- returns `ensuredOf(site.resource)` (`ready`, `inProgress`, `personNeeded`, `passkeyApproval`, or `refused`), idempotently ensuring the site exists, is wired to the linked repository, and has its custom domain configured.

To publish a site, a workflow or app declares a named `site` with `publish` permission. Its organization binds that
name to a site on its own static site host connector and wires it to the source `git-host.repository` so deploy-time
`setup` prepares the site before CI runs.

The definition is in `src/internal/public/static-site-host.ts`.

## Implementing it

A connector lists this provider with every other provider its account offers, under one sign-in:

```ts
import { defineConnector } from "jive-abstract-connector";
import { staticSiteHost } from "jive-resource-provider-static-site-host";

export const connector = defineConnector({ providers: [staticSiteHost], system });
```

Its component then exposes `StaticSiteHostComponentApi`, including `sites.setup`, and the connector's build fails when
the component's functions differ from it.
