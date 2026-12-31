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

/** One file of a site: its path from the site's root, and the git blob SHA-1 of its bytes (40 lowercase hex digits). */
const siteFile = v.object({ path: v.string(), sha: v.string() });

const stagedFilesArg = { files: v.array(v.object({ path: v.string(), contentBase64: v.string() })) };
const stagedFilesReturn = v.union(v.object({ status: v.literal("staged"), files: v.array(siteFile) }), missing);
const publicationStatus = v.union(
  v.object({ status: v.literal("building") }),
  v.object({ status: v.literal("served") }),
  v.object({ status: v.literal("failed"), reason: v.string() }),
  missing,
);

/**
 * What every static site host connector holds a site's files to, and what a deploy job keeps under. A site's files go
 * to the host through the organization's Convex functions, whose arguments Convex limits to 16 MiB (5 MiB for a Node.js
 * action) and to 8,192 elements per array (https://docs.convex.dev/production/state/limits).
 */
export const siteFileLimits = {
  /** The most files a site may have, which a `publish` manifest and a `publishedFiles` answer list. */
  mostFiles: 5000,
  /**
   * The most bytes of file content one `stageFiles` call carries, counted before base64. Its base64, about 2.7 MiB,
   * stays far under every Convex argument limit, so a file larger than this can't be published.
   */
  mostStagedBytes: 2 * 1024 * 1024,
  /** The most files one `stageFiles` call carries, which bounds how many writes to the host one call makes. */
  mostStagedFiles: 100,
  /** The longest path a file may have, in UTF-16 code units. */
  longestPath: 1024,
} as const;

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
      permissions: ["preview", "publish", "administer"],
      permissionCapabilities: {
        preview: [
          "Stage files and publish isolated branch preview deployments without modifying production",
          "Check preview deployment build and serving status",
        ],
        publish: [
          "Read site details and the list of currently published files",
          "Stage built files and publish new production revisions without changing the custom domain",
          "Check production publication build and serving status",
        ],
        administer: ["Create, list, and delete static sites", "Set up sites linked to a repository", "Bind, update, or clear a site's custom domain"],
      },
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
        /**
         * The files the site serves now: the head of what publishing writes (null before the first publish) and each
         * file's blob, so a deploy job stages only the files that differ.
         */
        publishedFiles: {
          ...OPERATION_DEFAULTS,
          args: {},
          returns: v.union(v.object({ status: v.literal("found"), headSha: v.union(v.string(), v.null()), files: v.array(siteFile) }), missing),
          requires: "publish",
        },
        /**
         * Gives the host files' contents ahead of `publish`, within `siteFileLimits`, and answers each file's blob. A
         * staged file is served only once a `publish` manifest names it.
         */
        stageFiles: {
          ...OPERATION_DEFAULTS,
          args: stagedFilesArg,
          returns: stagedFilesReturn,
          requires: "publish",
        },
        /**
         * Makes the site serve exactly `files`, each a blob the host has (staged, or already published), in one
         * revision on top of the current one. With `expectedHeadSha`, only while the head is still that (null: while
         * nothing is published), so a deploy that read `publishedFiles` never overwrites one that published meanwhile.
         * It never changes the site's domain, which takes `administer`.
         */
        publish: {
          ...OPERATION_DEFAULTS,
          args: { files: v.array(siteFile), message: v.string(), expectedHeadSha: v.optional(v.union(v.string(), v.null())) },
          returns: v.union(v.object({ status: v.literal("published"), revision: v.string() }), missing),
          requires: "publish",
        },
        /** Whether a published revision is being served yet. */
        publication: {
          ...OPERATION_DEFAULTS,
          args: { revision: v.string() },
          returns: publicationStatus,
          requires: "publish",
        },
        /**
         * Gives the host files' contents ahead of `publishPreview`, within `siteFileLimits`, and answers each file's
         * blob. Requires only `preview`, never `publish`, and never changes the production site.
         */
        stagePreviewFiles: {
          ...OPERATION_DEFAULTS,
          args: stagedFilesArg,
          returns: stagedFilesReturn,
          requires: "preview",
        },
        /**
         * Publishes `files`, each a blob the host has, as an isolated preview deployment for `branch` and returns its
         * revision and isolated preview origin URL. Requires only `preview` and never modifies the production site or
         * its custom domain; hosts refuse any `branch` that targets production, and hosts without isolated previews
         * refuse the call.
         */
        publishPreview: {
          ...OPERATION_DEFAULTS,
          args: { branch: v.string(), files: v.array(siteFile), message: v.string() },
          returns: v.union(v.object({ status: v.literal("published"), revision: v.string(), url: v.string() }), missing),
          requires: "preview",
        },
        /** Whether a published preview revision is being served yet. Requires only `preview`. */
        previewPublication: {
          ...OPERATION_DEFAULTS,
          args: { revision: v.string() },
          returns: publicationStatus,
          requires: "preview",
        },
      },
    }),
  },
});

/** The functions a static site host connector exposes, as the build checks them. */
export type StaticSiteHostComponentApi<Name extends ComponentName = ComponentName> = ProviderComponentApi<typeof staticSiteHost, Name>;
