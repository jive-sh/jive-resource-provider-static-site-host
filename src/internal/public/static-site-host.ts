import { v } from "convex/values";
import {
  defineResourceProvider,
  defineResourceType,
  ensuredOf,
  missing,
  OPERATION_DEFAULTS,
  segmentedId,
  SETUP_DEFAULTS,
  type ComponentName,
  type ProviderComponentApi,
} from "jive-abstract-resource-provider";

const ownerId = segmentedId({
  parts: [{ name: "owner", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ }],
  ignoresCase: true,
  reach: "owner",
});
const siteId = segmentedId({
  parts: [
    { name: "owner", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ },
    { name: "name", allowed: /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/ },
  ],
  ignoresCase: true,
  reach: "owner",
});

const siteResource = v.object({
  id: v.string(),
  url: v.string(),
  domain: v.union(v.string(), v.null()),
  /** What publishing put there last. */
  revision: v.union(v.string(), v.null()),
});

/**
 * A static site host: the sites it serves. The connector writes the files a deploy job built, so a job never holds a
 * credential that writes to the host. A site is its repository's, so its id is "owner/name".
 */
export const staticSiteHost = defineResourceProvider({
  kind: "static-site-host",
  resourceTypes: {
    site: defineResourceType({
      module: "sites",
      label: "Sites",
      description: "Static sites the host serves from a repository's built files",
      spec: v.object({
        repository: v.object({ owner: v.string(), name: v.string() }),
        /** The site's own domain, e.g. "docs.example.org"; absent for the host's own address. */
        domain: v.optional(v.string()),
      }),
      resource: siteResource,
      changes: v.object({ domain: v.optional(v.union(v.string(), v.null())) }),
      parent: v.object({ owner: v.string() }),
      id: siteId,
      createdIn: {
        id: siteId,
        readId: ({ repository }) => siteId.fromParts(repository),
        write: (spec, { parts }) => ({ ...spec, repository: { owner: parts.owner, name: parts.name } }),
      },
      listedIn: {
        id: ownerId,
        readId: ({ owner }) => ownerId.parseId(owner),
        write: (parent, { parts }) => ({ ...parent, owner: parts.owner }),
      },
      idAfterChanges: () => "unchanged",
      permissions: ["publish", "administer"],
      requires: { create: "administer", get: "publish", list: "administer", update: "administer", remove: "administer" },
      setup: {
        ...SETUP_DEFAULTS,
        requires: "administer",
        resourceArguments: [{ argument: "repository", provider: "git-host", resourceType: "repository", optional: false }],
        args: {
          /** Custom domain to bind to the site; `null` clears an existing custom domain, omitted leaves it unchanged. */
          domain: v.optional(v.union(v.string(), v.null())),
        },
        returns: ensuredOf(siteResource),
      },
      operations: {
        /** Publishes the built site in the gzipped tar at `archiveUrl`, its root the site's root. */
        publish: {
          ...OPERATION_DEFAULTS,
          args: { archiveUrl: v.string(), message: v.string() },
          returns: v.union(v.object({ status: v.literal("published"), revision: v.string() }), missing),
          requires: "publish",
        },
        /** Whether a published revision is being served yet. */
        publication: {
          ...OPERATION_DEFAULTS,
          args: { revision: v.string() },
          returns: v.union(
            v.object({ status: v.literal("building") }),
            v.object({ status: v.literal("served") }),
            v.object({ status: v.literal("failed"), reason: v.string() }),
            missing,
          ),
          requires: "publish",
        },
      },
    }),
  },
});

/** The functions a static site host connector exposes, as the build checks them. */
export type StaticSiteHostComponentApi<Name extends ComponentName = ComponentName> = ProviderComponentApi<typeof staticSiteHost, Name>;
