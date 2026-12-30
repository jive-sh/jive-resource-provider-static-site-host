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
| `site` | Sites | `sites` | A static site the host serves from a repository's built files | `preview` (`stagePreviewFiles`, `publishPreview`, `previewPublication`), `publish` (get, `publishedFiles`, `stageFiles`, `publish`, `publication`), `administer` (create, list, update, remove, `setup`) | Required `repository` (`git-host.repository`); optional `domain` (`string \| null`) |

A site belongs to its repository, so its id is `<owner>/<name>`. A deploy job publishes the files it built through
the connector, which writes them to the host, so a job never holds a credential that writes to the host. Each file is
named by its path from the site's root and its git blob SHA-1: the SHA-1 of `blob <byte length>\0` followed by its
bytes, as 40 lowercase hex digits.

| Operation | Permission | Takes | Answers |
| --- | --- | --- | --- |
| `publishedFiles` | `publish` | nothing but the site's `id` | `{ status: "found", headSha, files: [{ path, sha }] }`: the revision the site serves now (`null` before the first publish) and its files; or `missing` |
| `stageFiles` | `publish` | `files: [{ path, contentBase64 }]` | `{ status: "staged", files: [{ path, sha }] }` once the host has each file's contents; or `missing` |
| `publish` | `publish` | `files: [{ path, sha }]`, `message`, optional `expectedHeadSha` (`string \| null`) | `{ status: "published", revision }`; or `missing` |
| `publication` | `publish` | `revision` | `building`, `served`, `failed` with a `reason`, or `missing` |
| `stagePreviewFiles` | `preview` | `files: [{ path, contentBase64 }]` | `{ status: "staged", files: [{ path, sha }] }` once the host has each file's contents for a preview; or `missing` |
| `publishPreview` | `preview` | `branch`, `files: [{ path, sha }]`, `message` | `{ status: "published", revision, url }` where `url` is the host's isolated preview origin (e.g. `https://<hash>.<project>.pages.dev`); or `missing` |
| `previewPublication` | `preview` | `revision` | `building`, `served`, `failed` with a `reason`, or `missing` |

A deploy job reads `publishedFiles`, stages only the files whose blob the site doesn't serve already, then publishes
the whole manifest: every file the site is to serve, and nothing else. `publish` refuses a manifest naming a blob the
host doesn't have. Passed `expectedHeadSha`, the head `publishedFiles` answered (`null` when it answered `null`), it
publishes only while the site still serves that revision, so two deploys never overwrite each other. A manifest never
changes the site's domain: changing it takes `administer`, through `update` or `setup`.

A pull-request preview job holds only the `preview` permission — never `publish` or `administer` — so it can stage files
with `stagePreviewFiles`, publish an isolated preview deployment on a non-production `branch` with `publishPreview`, and
poll `previewPublication`, without ever being able to overwrite the production site or change its domain. Hosts that do
not support isolated preview deployments (such as GitHub Pages) refuse the preview operations.

`siteFileLimits` holds what the connectors enforce and a deploy job keeps under. Convex carries every call's arguments
(at most 16 MiB, and 5 MiB in a Node.js action) with at most 8,192 elements per array
([Convex's limits](https://docs.convex.dev/production/state/limits)):

| Limit | Value | Why |
| --- | --- | --- |
| `mostFiles` | 5,000 | Files in a site: the elements of a `publish` manifest or a `publishedFiles` answer |
| `mostStagedBytes` | 2 MiB | File content in one `stageFiles` call, counted before base64 (about 2.7 MiB after it). A larger file can't be published |
| `mostStagedFiles` | 100 | Files in one `stageFiles` call, which bounds the writes to the host one call makes |
| `longestPath` | 1,024 | UTF-16 code units in a file's path |

Versions before 0.3.0 published a gzipped tar from `archiveUrl` instead. Nothing stored that archive for a deploy job,
so `publish` now takes the manifest instead.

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
